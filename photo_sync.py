#!/usr/bin/env python3
"""
Local batch compression & incremental sync CLI for Photo Gallery.

Usage:
    python photo_sync.py ./sample_exports
    python photo_sync.py D:/LightroomExports --workers 6
    python photo_sync.py D:/LightroomExports --dry-run

Folder naming conventions (each direct subfolder becomes an album):
    YYYY-MM_地点_相册名          e.g. 2026-10_四川甘孜_川西秋色
    YYYY-MM-DD_地点_相册名       e.g. 2026-08-15_京都_夏日街拍
    任意名称                     e.g. 周末扫街

Optional `_album.json` inside an album folder can override metadata:
    {
      "slug": "2026-10-chuanxi",
      "title": "川西秋色",
      "description": "十月中旬沿 318 国道穿行新都桥与稻城亚丁。",
      "location_name": "四川 · 甘孜",
      "country": "中国",
      "region": "四川",
      "city": "甘孜",
      "default_lat": 30.052,
      "default_lng": 101.491
    }
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any

from app.config import STORAGE_MODE
from app.db import (
    init_db,
    insert_photo,
    photo_exists_by_hash,
    recompute_album_stats,
    upsert_album,
)
from app.imaging import process_image_bytes, sha256_bytes
from app.storage import StorageBackend, get_storage

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"}


def _slugify(text: str) -> str:
    ascii_part = re.sub(r"[^a-zA-Z0-9]+", "-", text.lower()).strip("-")
    short_hash = hashlib.md5(text.encode("utf-8")).hexdigest()[:6]
    if ascii_part and len(ascii_part) >= 4:
        return f"{ascii_part[:40]}-{short_hash}"
    return f"album-{short_hash}"


def _parse_folder_name(name: str) -> dict[str, Any]:
    """Parse YYYY-MM_Location_Title or YYYY-MM-DD_Location_Title folder names."""
    meta: dict[str, Any] = {
        "title": name,
        "location_name": "",
        "region": "",
        "start_date": None,
    }
    m = re.match(r"^(\d{4}-\d{2}(?:-\d{2})?)[_\-\s]+([^_\-]+)[_\-\s]+(.+)$", name)
    if m:
        raw_date, loc, title = m.groups()
        meta["start_date"] = raw_date if len(raw_date) == 10 else f"{raw_date}-01"
        meta["location_name"] = loc.strip()
        meta["region"] = loc.strip().split("·")[0].strip()
        meta["title"] = title.strip()
        return meta

    m2 = re.match(r"^(\d{4}-\d{2}(?:-\d{2})?)[_\-\s]+(.+)$", name)
    if m2:
        raw_date, title = m2.groups()
        meta["start_date"] = raw_date if len(raw_date) == 10 else f"{raw_date}-01"
        meta["title"] = title.strip()
    return meta


def _load_album_meta(folder: Path) -> dict[str, Any]:
    parsed = _parse_folder_name(folder.name)
    meta_file = folder / "_album.json"
    overrides: dict[str, Any] = {}
    if meta_file.exists():
        overrides = json.loads(meta_file.read_text(encoding="utf-8"))

    slug = overrides.get("slug") or _slugify(folder.name)
    return {
        "slug": slug,
        "title": overrides.get("title") or parsed["title"],
        "description": overrides.get("description", ""),
        "location_name": overrides.get("location_name") or parsed["location_name"],
        "country": overrides.get("country", ""),
        "region": overrides.get("region") or parsed["region"],
        "city": overrides.get("city", ""),
        "default_lat": overrides.get("default_lat"),
        "default_lng": overrides.get("default_lng"),
        "start_date": overrides.get("start_date") or parsed["start_date"],
        "end_date": overrides.get("end_date"),
        "photo_overrides": overrides.get("photos", {}),
    }


def _process_single_file(
    img_path: Path,
    album_slug: str,
    storage: StorageBackend | None,
    dry_run: bool,
) -> dict[str, Any]:
    raw_bytes = img_path.read_bytes()
    file_hash = sha256_bytes(raw_bytes)
    orig_size = len(raw_bytes)

    if photo_exists_by_hash(file_hash):
        return {
            "status": "skipped",
            "filename": img_path.name,
            "orig_size": orig_size,
            "out_size": 0,
        }

    if dry_run:
        return {
            "status": "dry_run",
            "filename": img_path.name,
            "orig_size": orig_size,
            "out_size": 0,
        }

    processed = process_image_bytes(raw_bytes)
    photo_id = f"ph_{uuid.uuid4().hex[:12]}"

    taken_at = processed.taken_at
    if not taken_at:
        mtime = datetime.fromtimestamp(img_path.stat().st_mtime)
        taken_at = mtime.strftime("%Y-%m-%d %H:%M:%S")

    key_thumb = f"{album_slug}/thumb/{photo_id}.webp"
    key_medium = f"{album_slug}/medium/{photo_id}.webp"
    key_large = f"{album_slug}/large/{photo_id}.webp"

    assert storage is not None
    storage.put_bytes(key_thumb, processed.thumb_bytes)
    storage.put_bytes(key_medium, processed.medium_bytes)
    storage.put_bytes(key_large, processed.large_bytes)

    out_size = len(processed.thumb_bytes) + len(processed.medium_bytes) + len(processed.large_bytes)
    coord_source = "exif" if (processed.lat is not None and processed.lng is not None) else "none"

    return {
        "status": "imported",
        "photo_id": photo_id,
        "filename": img_path.name,
        "file_hash": file_hash,
        "taken_at": taken_at,
        "lat": processed.lat,
        "lng": processed.lng,
        "coord_source": coord_source,
        "width": processed.width,
        "height": processed.height,
        "lqip": processed.lqip,
        "key_thumb": key_thumb,
        "key_medium": key_medium,
        "key_large": key_large,
        "orig_size": orig_size,
        "out_size": out_size,
    }


def sync_directory(source_dir: Path, workers: int = 4, dry_run: bool = False) -> None:
    if not source_dir.exists() or not source_dir.is_dir():
        print(f"[Error] 目录不存在: {source_dir}", file=sys.stderr)
        sys.exit(1)

    init_db()
    storage = None if dry_run else get_storage()

    subfolders = sorted(
        [p for p in source_dir.iterdir() if p.is_dir() and not p.name.startswith(".")]
    )
    if not subfolders:
        # Allow pointing directly at a single album folder containing images
        subfolders = [source_dir]

    started = time.perf_counter()
    total_imported = 0
    total_skipped = 0
    total_missing_gps = 0
    total_orig_bytes = 0
    total_out_bytes = 0

    mode_label = "DRY-RUN" if dry_run else f"STORAGE={STORAGE_MODE.upper()}"
    print(f"\n==> 开始同步照片库 [{mode_label}] | 源目录: {source_dir} | 并发数: {workers}\n")

    for folder in subfolders:
        images = sorted(
            [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS]
        )
        if not images:
            continue

        meta = _load_album_meta(folder)
        photo_overrides = meta.pop("photo_overrides", {})
        print(f"[相册] {meta['title']} ({meta['location_name'] or '未指定地点'}) - 发现 {len(images)} 张图片")

        album = None
        if not dry_run:
            album = upsert_album(**meta)

        imported_here = 0
        skipped_here = 0

        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {
                pool.submit(_process_single_file, img, meta["slug"], storage, dry_run): (idx, img)
                for idx, img in enumerate(images)
            }
            results_ordered: list[tuple[int, dict[str, Any]]] = []
            for fut in as_completed(futures):
                idx, img = futures[fut]
                try:
                    res = fut.result()
                    results_ordered.append((idx, res))
                except Exception as exc:
                    print(f"  [!] 处理失败 {img.name}: {exc}", file=sys.stderr)

        results_ordered.sort(key=lambda item: item[0])

        for idx, res in results_ordered:
            status = res["status"]
            if status == "skipped":
                skipped_here += 1
                total_skipped += 1
            elif status == "dry_run":
                imported_here += 1
                total_imported += 1
                total_orig_bytes += res["orig_size"]
            elif status == "imported" and album is not None:
                override = photo_overrides.get(res["filename"], {})
                loc_name = override.get("location_name", "")
                lat = override.get("lat", res["lat"])
                lng = override.get("lng", res["lng"])
                coord_src = "manual" if ("lat" in override and "lng" in override) else res["coord_source"]
                if lat is None or lng is None:
                    total_missing_gps += 1

                insert_photo(
                    photo_id=res["photo_id"],
                    album_id=album["id"],
                    filename=res["filename"],
                    file_hash=res["file_hash"],
                    taken_at=override.get("taken_at", res["taken_at"]),
                    lat=lat,
                    lng=lng,
                    coord_source=coord_src,
                    location_name=loc_name,
                    width=res["width"],
                    height=res["height"],
                    lqip=res["lqip"],
                    key_thumb=res["key_thumb"],
                    key_medium=res["key_medium"],
                    key_large=res["key_large"],
                    sort_order=idx,
                )
                imported_here += 1
                total_imported += 1
                total_orig_bytes += res["orig_size"]
                total_out_bytes += res["out_size"]

        if not dry_run and album is not None:
            recompute_album_stats(album["id"])

        print(f"  -> 新增 {imported_here} 张，跳过重复 {skipped_here} 张")

    elapsed = time.perf_counter() - started
    orig_mb = total_orig_bytes / (1024 * 1024)
    out_mb = total_out_bytes / (1024 * 1024)
    saved_pct = ((1 - (total_out_bytes / total_orig_bytes)) * 100) if total_orig_bytes and total_out_bytes else 0.0

    print("\n" + "=" * 56)
    print(f"同步完成！耗时 {elapsed:.2f}s")
    print(f"  新增照片: {total_imported} 张 | 增量跳过: {total_skipped} 张")
    if not dry_run and total_orig_bytes:
        print(f"  体积优化: {orig_mb:.2f} MB -> {out_mb:.2f} MB（三档 WebP 合计节省 {saved_pct:.1f}%）")
    if total_missing_gps:
        print(f"  无独立 EXIF GPS: {total_missing_gps} 张（已自动共用同文件夹 GPS，仍无坐标的可前往 /admin 标点）")
    print("=" * 56 + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="极简摄影作品集 · 本地批量压缩与增量同步 CLI")
    parser.add_argument("source", type=Path, help="包含各行程相册子目录的源文件夹路径")
    parser.add_argument("--workers", type=int, default=4, help="并发转码线程数（默认 4）")
    parser.add_argument("--dry-run", action="store_true", help="仅扫描预览，不写入存储与数据库")
    args = parser.parse_args()
    sync_directory(args.source, workers=max(1, args.workers), dry_run=args.dry_run)


if __name__ == "__main__":
    main()
