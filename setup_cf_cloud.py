#!/usr/bin/env python3
"""
Provision Cloudflare D1 + Workers KV, migrate local SQLite gallery.db -> D1,
and bind DB / MEDIA_KV + secrets to the Cloudflare Pages project.

Usage:
    python setup_cf_cloud.py
"""
from __future__ import annotations

import asyncio
import json
import os
import secrets
import sqlite3
import sys
from pathlib import Path

import aiohttp

from app.config import DB_PATH, ROOT_DIR

API_BASE = "https://api.cloudflare.com/client/v4"
DEFAULT_ACCOUNT_ID = ""
DEFAULT_PROJECT_NAME = "photo-globe"
D1_NAME = "photo-globe-gallery"
KV_TITLE = "photo-globe-media"
ENV_FILE = ROOT_DIR / ".env"


def load_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        values[k.strip()] = v.strip().strip('"').strip("'")
    return values


def save_env_key(path: Path, key: str, value: str) -> None:
    lines: list[str] = []
    found = False
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith(f"{key}="):
                lines.append(f"{key}={value}")
                found = True
            else:
                lines.append(line)
    if not found:
        if lines and lines[-1].strip():
            lines.append("")
        lines.append(f"{key}={value}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


async def cf_json(
    session: aiohttp.ClientSession,
    token: str,
    method: str,
    path: str,
    *,
    json_body: object | None = None,
    allow_status: tuple[int, ...] = (200, 201),
) -> tuple[int, dict]:
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    async with session.request(method, f"{API_BASE}{path}", headers=headers, json=json_body) as resp:
        text = await resp.text()
        try:
            data = json.loads(text) if text else {}
        except json.JSONDecodeError:
            data = {"success": False, "errors": [{"message": text[:400]}]}
        if resp.status not in allow_status or not data.get("success", True):
            raise RuntimeError(f"HTTP {resp.status} {method} {path}: {data.get('errors') or text[:400]}")
        return resp.status, data


async def ensure_d1(session: aiohttp.ClientSession, account_id: str, token: str) -> str:
    _, lst = await cf_json(session, token, "GET", f"/accounts/{account_id}/d1/database")
    for item in lst.get("result") or []:
        if item.get("name") == D1_NAME:
            print(f"[1/5] 已存在 D1 数据库: {D1_NAME} ({item['uuid']})")
            return item["uuid"]

    _, created = await cf_json(
        session,
        token,
        "POST",
        f"/accounts/{account_id}/d1/database",
        json_body={"name": D1_NAME, "primary_location_hint": "apac"},
    )
    uuid = created["result"]["uuid"]
    print(f"[1/5] 已创建 D1 数据库: {D1_NAME} ({uuid})")
    return uuid


async def ensure_kv(session: aiohttp.ClientSession, account_id: str, token: str) -> str:
    _, lst = await cf_json(session, token, "GET", f"/accounts/{account_id}/storage/kv/namespaces?per_page=100")
    for item in lst.get("result") or []:
        if item.get("title") == KV_TITLE:
            print(f"[2/5] 已存在 KV 命名空间: {KV_TITLE} ({item['id']})")
            return item["id"]

    _, created = await cf_json(
        session,
        token,
        "POST",
        f"/accounts/{account_id}/storage/kv/namespaces",
        json_body={"title": KV_TITLE},
    )
    kv_id = created["result"]["id"]
    print(f"[2/5] 已创建 KV 命名空间: {KV_TITLE} ({kv_id})")
    return kv_id


async def d1_query(
    session: aiohttp.ClientSession,
    account_id: str,
    token: str,
    d1_id: str,
    sql: str,
    params: list[object] | None = None,
) -> list[dict]:
    body: dict[str, object] = {"sql": sql}
    if params is not None:
        # Cloudflare D1 HTTP API accepts JSON primitives; coerce explicitly
        body["params"] = params
    _, data = await cf_json(
        session,
        token,
        "POST",
        f"/accounts/{account_id}/d1/database/{d1_id}/query",
        json_body=body,
    )
    return data.get("result") or []


async def d1_batch(
    session: aiohttp.ClientSession,
    account_id: str,
    token: str,
    d1_id: str,
    statements: list[dict[str, object]],
) -> None:
    if not statements:
        return
    await cf_json(
        session,
        token,
        "POST",
        f"/accounts/{account_id}/d1/database/{d1_id}/query",
        json_body={"batch": statements},
    )


async def init_d1_schema(session: aiohttp.ClientSession, account_id: str, token: str, d1_id: str) -> None:
    print("[3/5] 正在初始化 D1 数据表与索引...")
    ddl = """
    CREATE TABLE IF NOT EXISTS albums (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        cover_photo_id TEXT,
        start_date TEXT,
        end_date TEXT,
        location_name TEXT DEFAULT '',
        country TEXT DEFAULT '',
        region TEXT DEFAULT '',
        city TEXT DEFAULT '',
        default_lat REAL,
        default_lng REAL,
        sort_order INTEGER DEFAULT 0,
        is_published INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS photos (
        id TEXT PRIMARY KEY,
        album_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        file_hash TEXT UNIQUE NOT NULL,
        taken_at TEXT,
        lat REAL,
        lng REAL,
        coord_source TEXT DEFAULT 'none',
        location_name TEXT DEFAULT '',
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        lqip TEXT DEFAULT '',
        key_thumb TEXT NOT NULL,
        key_medium TEXT NOT NULL,
        key_large TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        is_visible INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_photos_album ON photos(album_id, sort_order, taken_at);
    CREATE INDEX IF NOT EXISTS idx_photos_taken_at ON photos(taken_at);
    CREATE INDEX IF NOT EXISTS idx_albums_dates ON albums(start_date DESC, sort_order DESC);
    """
    await d1_query(session, account_id, token, d1_id, ddl)


async def migrate_sqlite_to_d1(
    session: aiohttp.ClientSession,
    account_id: str,
    token: str,
    d1_id: str,
) -> None:
    if not DB_PATH.is_file():
        raise FileNotFoundError(f"未找到本地 SQLite 数据库: {DB_PATH}")

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    albums = [dict(r) for r in conn.execute("SELECT * FROM albums").fetchall()]
    photos = [dict(r) for r in conn.execute("SELECT * FROM photos").fetchall()]
    conn.close()

    print(f"[4/5] 正在同步本地 {len(albums)} 个相册、{len(photos)} 张照片元数据到 D1...")

    alb_sql = """
    INSERT OR IGNORE INTO albums (
        id, slug, title, description, cover_photo_id, start_date, end_date,
        location_name, country, region, city, default_lat, default_lng,
        sort_order, is_published, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """
    alb_stmts = [
        {
            "sql": alb_sql,
            "params": [
                a["id"], a["slug"], a["title"], a.get("description") or "",
                a.get("cover_photo_id"), a.get("start_date"), a.get("end_date"),
                a.get("location_name") or "", a.get("country") or "",
                a.get("region") or "", a.get("city") or "",
                a.get("default_lat"), a.get("default_lng"),
                int(a.get("sort_order") or 0), int(a.get("is_published") if a.get("is_published") is not None else 1),
                a["created_at"], a["updated_at"],
            ],
        }
        for a in albums
    ]
    await d1_batch(session, account_id, token, d1_id, alb_stmts)

    ph_sql = """
    INSERT OR IGNORE INTO photos (
        id, album_id, filename, file_hash, taken_at, lat, lng, coord_source,
        location_name, width, height, lqip, key_thumb, key_medium, key_large,
        sort_order, is_visible, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """
    for i in range(0, len(photos), 20):
        chunk = photos[i : i + 20]
        stmts = [
            {
                "sql": ph_sql,
                "params": [
                    p["id"], p["album_id"], p["filename"], p["file_hash"],
                    p.get("taken_at"), p.get("lat"), p.get("lng"),
                    p.get("coord_source") or "none", p.get("location_name") or "",
                    int(p["width"]), int(p["height"]), p.get("lqip") or "",
                    p["key_thumb"], p["key_medium"], p["key_large"],
                    int(p.get("sort_order") or 0), int(p.get("is_visible") if p.get("is_visible") is not None else 1),
                    p["created_at"],
                ],
            }
            for p in chunk
        ]
        await d1_batch(session, account_id, token, d1_id, stmts)
        done = min(len(photos), i + len(chunk))
        print(f"      已同步照片记录 {done}/{len(photos)}")

    c1 = await d1_query(session, account_id, token, d1_id, "SELECT COUNT(*) AS cnt FROM albums")
    c2 = await d1_query(session, account_id, token, d1_id, "SELECT COUNT(*) AS cnt FROM photos")
    alb_cnt = c1[0]["results"][0]["cnt"]
    ph_cnt = c2[0]["results"][0]["cnt"]
    print(f"      D1 校验通过：albums={alb_cnt}, photos={ph_cnt}")


async def bind_pages_project(
    session: aiohttp.ClientSession,
    account_id: str,
    token: str,
    project_name: str,
    d1_id: str,
    kv_id: str,
    admin_password: str,
    auth_secret: str,
    site_title: str,
    site_subtitle: str,
) -> None:
    print(f"[5/5] 正在为 Pages 项目 {project_name} 绑定 DB + MEDIA_KV 与环境变量...")
    cfg = {
        "compatibility_date": "2026-12-13",
        "d1_databases": {"DB": {"id": d1_id}},
        "kv_namespaces": {"MEDIA_KV": {"namespace_id": kv_id}},
        "env_vars": {
            "ADMIN_PASSWORD": {"type": "secret_text", "value": admin_password},
            "AUTH_SECRET": {"type": "secret_text", "value": auth_secret},
            "SITE_TITLE": {"type": "plain_text", "value": site_title},
            "SITE_SUBTITLE": {"type": "plain_text", "value": site_subtitle},
        },
    }
    await cf_json(
        session,
        token,
        "PATCH",
        f"/accounts/{account_id}/pages/projects/{project_name}",
        json_body={
            "deployment_configs": {
                "production": cfg,
                "preview": cfg,
            }
        },
    )
    print("      Pages 生产与预览环境绑定成功！")


async def main_async() -> None:
    env_vars = load_dotenv(ENV_FILE)
    account_id = (os.environ.get("CLOUDFLARE_ACCOUNT_ID") or env_vars.get("CLOUDFLARE_ACCOUNT_ID") or DEFAULT_ACCOUNT_ID).strip()
    project_name = (os.environ.get("CLOUDFLARE_PAGES_PROJECT") or env_vars.get("CLOUDFLARE_PAGES_PROJECT") or DEFAULT_PROJECT_NAME).strip()
    token = (os.environ.get("CLOUDFLARE_API_TOKEN") or env_vars.get("CLOUDFLARE_API_TOKEN") or "").strip()
    admin_password = (os.environ.get("ADMIN_PASSWORD") or env_vars.get("ADMIN_PASSWORD") or "admin123").strip()
    auth_secret = (os.environ.get("AUTH_SECRET") or env_vars.get("AUTH_SECRET") or "").strip()
    site_title = (os.environ.get("SITE_TITLE") or env_vars.get("SITE_TITLE") or "PHOTOGLOBE").strip()
    site_subtitle = (os.environ.get("SITE_SUBTITLE") or env_vars.get("SITE_SUBTITLE") or "旅行记录").strip()

    if not auth_secret:
        auth_secret = secrets.token_hex(32)
        save_env_key(ENV_FILE, "AUTH_SECRET", auth_secret)

    if not token:
        print("[错误] 未找到 CLOUDFLARE_API_TOKEN", file=sys.stderr)
        sys.exit(1)

    timeout = aiohttp.ClientTimeout(total=120)
    async with aiohttp.ClientSession(timeout=timeout, trust_env=True) as session:
        d1_id = await ensure_d1(session, account_id, token)
        kv_id = await ensure_kv(session, account_id, token)
        await init_d1_schema(session, account_id, token, d1_id)
        await migrate_sqlite_to_d1(session, account_id, token, d1_id)
        await bind_pages_project(
            session,
            account_id,
            token,
            project_name,
            d1_id,
            kv_id,
            admin_password,
            auth_secret,
            site_title,
            site_subtitle,
        )

    save_env_key(ENV_FILE, "CLOUDFLARE_D1_DATABASE_ID", d1_id)
    save_env_key(ENV_FILE, "CLOUDFLARE_KV_NAMESPACE_ID", kv_id)
    print("\n==> 云端数据库 D1 与 KV 准备就绪，资源 ID 已写入 .env！\n")


if __name__ == "__main__":
    asyncio.run(main_async())
