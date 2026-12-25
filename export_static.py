#!/usr/bin/env python3
"""
Export a self-contained static production bundle (`dist/` + `photo-globe-pages.zip`)
ready for Cloudflare Pages Direct Upload (free tier, unlimited bandwidth, HTTPS).

Usage:
    python export_static.py          # Default ~50MB fast-upload bundle (560px + 1280px)
    python export_static.py --full   # Full ~220MB bundle including 2400px large tier
"""
from __future__ import annotations

import argparse
import html
import json
import re
import shutil
import zipfile
from pathlib import Path

from app import db
from app.config import ROOT_DIR, SITE_SUBTITLE, SITE_TITLE, STORAGE_DIR, WEB_DIR

DIST_DIR = ROOT_DIR / "dist"
ZIP_PATH = ROOT_DIR / "photo-globe-pages.zip"


def _write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def _render_static_html(template: str, *, title: str, desc: str, og_image: str) -> str:
    cleaned = re.sub(
        r'<a\s+href="/admin"[^>]*>.*?</a>',
        "",
        template,
        flags=re.DOTALL,
    )
    return (
        cleaned.replace("{{PAGE_TITLE}}", html.escape(title))
        .replace("{{OG_TITLE}}", html.escape(title))
        .replace("{{OG_DESC}}", html.escape(desc))
        .replace("{{OG_IMAGE}}", html.escape(og_image))
    )


def _copy_media_url(url: str | None, media_dst: Path, copied: set[str]) -> None:
    if not url or not url.startswith("/media/"):
        return
    rel = url[len("/media/"):].lstrip("/")
    if rel in copied:
        return
    src = STORAGE_DIR / rel
    if src.is_file():
        dst = media_dst / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        copied.add(rel)


def export_bundle(include_large: bool = False) -> None:
    db.init_db()
    if DIST_DIR.exists():
        shutil.rmtree(DIST_DIR)
    DIST_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Copy only actively used static web assets
    skip_assets: set[str] = set()
    skip_vendor = {"three.module.min.js"}
    for folder in ("css", "js", "assets", "vendor", "atlas-app"):
        src_dir = WEB_DIR / folder
        if not src_dir.exists():
            continue
        dst_dir = DIST_DIR / folder
        dst_dir.mkdir(parents=True, exist_ok=True)
        for f in src_dir.rglob("*"):
            if not f.is_file():
                continue
            if folder == "assets" and f.name in skip_assets:
                continue
            if folder == "vendor" and f.name in skip_vendor:
                continue
            rel = f.relative_to(src_dir)
            out = dst_dir / rel
            out.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, out)

    # 2. Export pre-baked static API JSON files & copy ONLY active visible media files
    albums = db.list_albums(include_unpublished=False)
    facets = db.get_filter_facets()
    points = db.get_map_points()
    media_dst = DIST_DIR / "media"
    copied_media: set[str] = set()

    for p in points:
        if not include_large:
            p["url_large"] = p["url_medium"]
        _copy_media_url(p.get("url_thumb"), media_dst, copied_media)
        _copy_media_url(p.get("url_medium"), media_dst, copied_media)
        if include_large:
            _copy_media_url(p.get("url_large"), media_dst, copied_media)

    _write_json(
        DIST_DIR / "api" / "config.json",
        {
            "site_title": SITE_TITLE,
            "site_subtitle": SITE_SUBTITLE,
            "storage_mode": "static",
        },
    )
    _write_json(DIST_DIR / "api" / "facets.json", facets)
    _write_json(DIST_DIR / "api" / "albums.json", {"albums": albums})
    _write_json(DIST_DIR / "api" / "map" / "points.json", {"points": points, "count": len(points)})

    template = (WEB_DIR / "index.html").read_text(encoding="utf-8")

    (DIST_DIR / "index.html").write_text(
        _render_static_html(
            template,
            title=f"{SITE_TITLE} · 旅行记录",
            desc="无法预知某个瞬间的价值 直到ta成为回忆⋯",
            og_image="/assets/hero-alpine-night-v2.webp",
        ),
        encoding="utf-8",
    )

    atlas_page_dir = DIST_DIR / "atlas"
    atlas_page_dir.mkdir(parents=True, exist_ok=True)
    (atlas_page_dir / "index.html").write_text(
        _render_static_html(
            template,
            title=f"旅行工坊 · {SITE_TITLE}",
            desc="基于站内真实摄影相册生成路线海报、旅程小票、照片拼贴、3D 立体浮岛与动态回放",
            og_image="/assets/hero-alpine-night-v2.webp",
        ),
        encoding="utf-8",
    )

    for alb in albums:
        detail = db.get_album_detail(alb["slug"], include_hidden=False)
        if not detail:
            continue
        for ph in detail["photos"]:
            if not include_large:
                ph["url_large"] = ph["url_medium"]
            _copy_media_url(ph.get("url_thumb"), media_dst, copied_media)
            _copy_media_url(ph.get("url_medium"), media_dst, copied_media)
            if include_large:
                _copy_media_url(ph.get("url_large"), media_dst, copied_media)

        _write_json(DIST_DIR / "api" / "albums" / f"{alb['slug']}.json", detail)

        album_page_dir = DIST_DIR / "albums" / alb["slug"]
        album_page_dir.mkdir(parents=True, exist_ok=True)
        (album_page_dir / "index.html").write_text(
            _render_static_html(
                template,
                title=f"{alb['title']} · {SITE_TITLE}",
                desc=alb["description"] or alb["location_name"] or SITE_SUBTITLE,
                og_image=alb.get("cover_url") or "/assets/hero-alpine-night-v2.webp",
            ),
            encoding="utf-8",
        )

    # 3. Export hidden admin.html + PWA files (manifest.webmanifest, sw.js) + Cloudflare Pages Worker (_worker.js & _routes.json) & caching (_headers)
    admin_src = WEB_DIR / "admin.html"
    if admin_src.is_file():
        admin_html = admin_src.read_text(encoding="utf-8").replace("{{SITE_TITLE}}", html.escape(SITE_TITLE))
        (DIST_DIR / "admin.html").write_text(admin_html, encoding="utf-8")

    for pwa_file in ("manifest.webmanifest", "sw.js"):
        pwa_src = WEB_DIR / pwa_file
        if pwa_src.is_file():
            shutil.copy2(pwa_src, DIST_DIR / pwa_file)

    cf_dir = ROOT_DIR / "cloudflare"
    has_worker = (cf_dir / "_worker.js").is_file()
    if has_worker:
        shutil.copy2(cf_dir / "_worker.js", DIST_DIR / "_worker.js")
        if (cf_dir / "_routes.json").is_file():
            shutil.copy2(cf_dir / "_routes.json", DIST_DIR / "_routes.json")
    else:
        (DIST_DIR / "_redirects").write_text(
            "\n".join(
                [
                    "/api/config /api/config.json 200",
                    "/api/facets /api/facets.json 200",
                    "/api/albums /api/albums.json 200",
                    "/api/albums/:slug /api/albums/:slug.json 200",
                    "/api/map/points /api/map/points.json 200",
                    "/albums/* /index.html 200",
                    "/atlas /index.html 200",
                    "/atlas/* /index.html 200",
                    "/map /index.html 200",
                ]
            )
            + "\n",
            encoding="utf-8",
        )

    (DIST_DIR / "_headers").write_text(
        "\n".join(
            [
                "/media/*",
                "  Cache-Control: public, max-age=31536000, immutable",
                "/assets/*",
                "  Cache-Control: public, max-age=31536000, immutable",
                "/vendor/*",
                "  Cache-Control: public, max-age=31536000, immutable",
                "/atlas-app/assets/*",
                "  Cache-Control: public, max-age=31536000, immutable",
                "/sw.js",
                "  Cache-Control: no-cache, no-store, must-revalidate",
                "/manifest.webmanifest",
                "  Content-Type: application/manifest+json; charset=utf-8",
                "  Cache-Control: public, max-age=3600",
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    # 4. Pack into a single Cloudflare Pages Direct Upload ZIP archive
    if ZIP_PATH.exists():
        ZIP_PATH.unlink()
    files = sorted([f for f in DIST_DIR.rglob("*") if f.is_file()])
    with zipfile.ZipFile(ZIP_PATH, "w", compression=zipfile.ZIP_STORED) as zf:
        for f in files:
            zf.write(f, arcname=f.relative_to(DIST_DIR).as_posix())

    total_mb = sum(f.stat().st_size for f in files) / (1024 * 1024)
    zip_mb = ZIP_PATH.stat().st_size / (1024 * 1024)
    mode_str = "FULL (含2400px)" if include_large else "LITE 极速高清版 (560px + 1280px)"
    print(f"\n==> 静态生产包导出完成！[{mode_str}]")
    print(f"    文件夹目录: {DIST_DIR}")
    print(f"    单文件 ZIP: {ZIP_PATH} ({zip_mb:.2f} MB)")
    print(f"    相册数量: {len(albums)} 组 | 照片: {len(points)} 幅 | 文件数: {len(files)} 个 | 总计: {total_mb:.2f} MB\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="导出 Cloudflare Pages 静态成品包")
    parser.add_argument("--full", action="store_true", help="包含 2400px 超大图（体积约 220MB）")
    args = parser.parse_args()
    export_bundle(include_large=args.full)


if __name__ == "__main__":
    main()
