from __future__ import annotations

import asyncio
import hashlib
import hmac
import html
import re
import uuid
from pathlib import Path
from typing import Any

from aiohttp import web

from app import db
from app.config import (
    ADMIN_PASSWORD,
    PORT,
    SITE_SUBTITLE,
    SITE_TITLE,
    STORAGE_DIR,
    STORAGE_MODE,
    WEB_DIR,
)
from app.imaging import process_image_bytes, sha256_bytes
from app.storage import get_storage

COOKIE_NAME = "pg_admin_session"


def _make_session_token(password: str) -> str:
    return hmac.new(
        f"photo-gallery-secret::{password}".encode("utf-8"),
        b"admin-session-v1",
        hashlib.sha256,
    ).hexdigest()


def _is_authenticated(request: web.Request) -> bool:
    expected = _make_session_token(ADMIN_PASSWORD)
    cookie_val = request.cookies.get(COOKIE_NAME, "")
    header_val = request.headers.get("X-Admin-Token", "")
    return hmac.compare_digest(cookie_val, expected) or hmac.compare_digest(header_val, expected)


def _require_admin(request: web.Request) -> None:
    if not _is_authenticated(request):
        raise web.HTTPUnauthorized(
            text='{"error":"未登录管理后台"}',
            content_type="application/json",
        )


def _slugify(text: str) -> str:
    ascii_part = re.sub(r"[^a-zA-Z0-9]+", "-", text.lower()).strip("-")
    short_hash = hashlib.md5(f"{text}-{uuid.uuid4().hex[:4]}".encode("utf-8")).hexdigest()[:6]
    if ascii_part and len(ascii_part) >= 3:
        return f"{ascii_part[:36]}-{short_hash}"
    return f"album-{short_hash}"


# --- Public API ---

async def api_config(request: web.Request) -> web.Response:
    return web.json_response(
        {
            "site_title": SITE_TITLE,
            "site_subtitle": SITE_SUBTITLE,
            "storage_mode": STORAGE_MODE,
        }
    )


async def api_facets(request: web.Request) -> web.Response:
    return web.json_response(db.get_filter_facets())


async def api_albums(request: web.Request) -> web.Response:
    year = request.query.get("year") or None
    region = request.query.get("region") or None
    return web.json_response({"albums": db.list_albums(year=year, region=region)})


async def api_album_detail(request: web.Request) -> web.Response:
    slug = request.match_info["slug"]
    album = db.get_album_detail(slug, include_hidden=False)
    if not album or not album["is_published"]:
        return web.json_response({"error": "相册不存在"}, status=404)
    return web.json_response(album)


async def api_map_points(request: web.Request) -> web.Response:
    year = request.query.get("year") or None
    points = db.get_map_points(year=year)
    return web.json_response({"points": points, "count": len(points)})


async def api_photo_detail(request: web.Request) -> web.Response:
    photo = db.get_photo_by_id(request.match_info["id"])
    if not photo or not photo["is_visible"]:
        return web.json_response({"error": "照片不存在"}, status=404)
    return web.json_response(photo)


# --- Admin API ---

async def api_admin_login(request: web.Request) -> web.Response:
    body = await request.json()
    password = str(body.get("password", ""))
    if not hmac.compare_digest(password, ADMIN_PASSWORD):
        return web.json_response({"error": "密码不正确"}, status=401)

    token = _make_session_token(ADMIN_PASSWORD)
    resp = web.json_response({"ok": True, "token": token})
    resp.set_cookie(
        COOKIE_NAME,
        token,
        httponly=True,
        samesite="Lax",
        max_age=60 * 60 * 24 * 14,
        path="/",
    )
    return resp


async def api_admin_logout(request: web.Request) -> web.Response:
    resp = web.json_response({"ok": True})
    resp.del_cookie(COOKIE_NAME, path="/")
    return resp


async def api_admin_session(request: web.Request) -> web.Response:
    return web.json_response({"authenticated": _is_authenticated(request)})


async def api_admin_list_albums(request: web.Request) -> web.Response:
    _require_admin(request)
    return web.json_response({"albums": db.list_albums(include_unpublished=True)})


async def api_admin_create_album(request: web.Request) -> web.Response:
    _require_admin(request)
    body = await request.json()
    title = str(body.get("title", "")).strip()
    if not title:
        return web.json_response({"error": "相册标题不能为空"}, status=400)

    slug = str(body.get("slug", "")).strip() or _slugify(title)
    lat = body.get("default_lat")
    lng = body.get("default_lng")
    album = db.upsert_album(
        slug=slug,
        title=title,
        description=str(body.get("description", "")).strip(),
        location_name=str(body.get("location_name", "")).strip(),
        country=str(body.get("country", "")).strip(),
        region=str(body.get("region", "")).strip(),
        city=str(body.get("city", "")).strip(),
        default_lat=float(lat) if lat not in (None, "") else None,
        default_lng=float(lng) if lng not in (None, "") else None,
        start_date=str(body.get("start_date", "")).strip() or None,
        is_published=bool(body.get("is_published", True)),
    )
    return web.json_response({"album": album}, status=201)


async def api_admin_update_album(request: web.Request) -> web.Response:
    _require_admin(request)
    album_id = request.match_info["id"]
    body = await request.json()
    if "default_lat" in body and body["default_lat"] == "":
        body["default_lat"] = None
    if "default_lng" in body and body["default_lng"] == "":
        body["default_lng"] = None
    updated = db.update_album_fields(album_id, body)
    if not updated:
        return web.json_response({"error": "未找到相册或无有效字段"}, status=404)
    return web.json_response({"album": updated})


async def api_admin_album_detail(request: web.Request) -> web.Response:
    _require_admin(request)
    album = db.get_album_detail(request.match_info["slug"], include_hidden=True)
    if not album:
        return web.json_response({"error": "相册不存在"}, status=404)
    return web.json_response(album)


def _ingest_uploaded_file(
    *,
    raw_bytes: bytes,
    filename: str,
    album_id: str,
    album_slug: str,
) -> dict[str, Any]:
    file_hash = sha256_bytes(raw_bytes)
    existing = db.photo_exists_by_hash(file_hash)
    if existing:
        return {"filename": filename, "status": "duplicate", "photo_id": existing["id"]}

    processed = process_image_bytes(raw_bytes)
    photo_id = f"ph_{uuid.uuid4().hex[:12]}"
    key_thumb = f"{album_slug}/thumb/{photo_id}.webp"
    key_medium = f"{album_slug}/medium/{photo_id}.webp"
    key_large = f"{album_slug}/large/{photo_id}.webp"

    storage = get_storage()
    storage.put_bytes(key_thumb, processed.thumb_bytes)
    storage.put_bytes(key_medium, processed.medium_bytes)
    storage.put_bytes(key_large, processed.large_bytes)

    coord_source = "exif" if (processed.lat is not None and processed.lng is not None) else "none"
    photo = db.insert_photo(
        photo_id=photo_id,
        album_id=album_id,
        filename=filename,
        file_hash=file_hash,
        taken_at=processed.taken_at,
        lat=processed.lat,
        lng=processed.lng,
        coord_source=coord_source,
        location_name="",
        width=processed.width,
        height=processed.height,
        lqip=processed.lqip,
        key_thumb=key_thumb,
        key_medium=key_medium,
        key_large=key_large,
    )
    return {
        "filename": filename,
        "status": "uploaded",
        "photo": photo,
        "has_gps": processed.lat is not None and processed.lng is not None,
    }


async def api_admin_upload_photos(request: web.Request) -> web.Response:
    _require_admin(request)
    slug = request.match_info["slug"]
    album = db.get_album_detail(slug, include_hidden=True)
    if not album:
        return web.json_response({"error": "目标相册不存在"}, status=404)

    reader = await request.multipart()
    results = []
    loop = asyncio.get_running_loop()

    while True:
        part = await reader.next()
        if part is None:
            break
        if part.name != "files" and not part.filename:
            continue
        filename = part.filename or f"upload_{uuid.uuid4().hex[:6]}.jpg"
        chunks = []
        while True:
            chunk = await part.read_chunk(size=1024 * 256)
            if not chunk:
                break
            chunks.append(chunk)
        raw_bytes = b"".join(chunks)
        if not raw_bytes:
            continue
        try:
            res = await loop.run_in_executor(
                None,
                lambda b=raw_bytes, fn=filename: _ingest_uploaded_file(
                    raw_bytes=b,
                    filename=fn,
                    album_id=album["id"],
                    album_slug=album["slug"],
                ),
            )
            results.append(res)
        except Exception as exc:
            results.append({"filename": filename, "status": "error", "error": str(exc)})

    db.recompute_album_stats(album["id"])
    return web.json_response({"results": results})


async def api_admin_upload_client(request: web.Request) -> web.Response:
    _require_admin(request)
    slug = request.match_info["slug"]
    album = db.get_album_detail(slug, include_hidden=True)
    if not album:
        return web.json_response({"error": "目标相册不存在"}, status=404)

    reader = await request.multipart()
    parts: dict[str, bytes] = {}
    while True:
        part = await reader.next()
        if part is None:
            break
        parts[part.name] = await part.read(decode=False)

    if "meta" not in parts or "thumb" not in parts or "medium" not in parts:
        return web.json_response({"error": "缺少图片或元数据"}, status=400)

    meta = json.loads(parts["meta"].decode("utf-8"))
    file_hash = str(meta.get("file_hash") or "")
    if not file_hash:
        return web.json_response({"error": "缺少 file_hash"}, status=400)
    if db.photo_exists_by_hash(file_hash):
        return web.json_response({"filename": meta.get("filename", "photo"), "status": "duplicate"})

    ext = "jpg" if meta.get("ext") == "jpg" else "webp"
    ctype = "image/jpeg" if ext == "jpg" else "image/webp"
    storage = get_storage()
    base = f"{album['slug']}/{file_hash[:16]}"
    key_thumb = f"thumb/{base}.{ext}"
    key_medium = f"medium/{base}.{ext}"
    storage.save_bytes(key_thumb, parts["thumb"], content_type=ctype)
    storage.save_bytes(key_medium, parts["medium"], content_type=ctype)

    photo_id = f"ph_{uuid.uuid4().hex[:12]}"
    photo = db.insert_photo(
        photo_id=photo_id,
        album_id=album["id"],
        filename=str(meta.get("filename") or f"{photo_id}.{ext}"),
        file_hash=file_hash,
        taken_at=meta.get("taken_at"),
        lat=meta.get("lat"),
        lng=meta.get("lng"),
        coord_source=str(meta.get("coord_source") or "none"),
        location_name=str(meta.get("location_name") or ""),
        width=int(meta.get("width") or 1280),
        height=int(meta.get("height") or 853),
        lqip=str(meta.get("lqip") or ""),
        key_thumb=key_thumb,
        key_medium=key_medium,
        key_large=key_medium,
    )
    db.sync_folder_shared_gps(album["id"])
    db.recompute_album_stats(album["id"])
    return web.json_response({"filename": meta.get("filename"), "status": "uploaded", "photo": photo})


async def api_admin_update_photo(request: web.Request) -> web.Response:
    _require_admin(request)
    photo_id = request.match_info["id"]
    body = await request.json()
    updated = db.update_photo_fields(photo_id, body)
    if not updated:
        return web.json_response({"error": "照片不存在"}, status=404)
    return web.json_response({"photo": updated})


async def api_admin_missing_gps(request: web.Request) -> web.Response:
    _require_admin(request)
    photos = db.list_photos_missing_gps()
    return web.json_response({"photos": photos, "count": len(photos)})


async def api_admin_batch_coords(request: web.Request) -> web.Response:
    _require_admin(request)
    body = await request.json()
    photo_ids = body.get("photo_ids") or []
    lat = body.get("lat")
    lng = body.get("lng")
    location_name = str(body.get("location_name", ""))
    if not photo_ids or lat is None or lng is None:
        return web.json_response({"error": "请选择照片并在地图上指定坐标"}, status=400)
    updated_count = db.batch_update_photo_coords(
        [str(pid) for pid in photo_ids],
        float(lat),
        float(lng),
        location_name,
    )
    return web.json_response({"updated": updated_count})


# --- Static & Dynamic HTML Routes ---

async def serve_media(request: web.Request) -> web.StreamResponse:
    rel = request.match_info["path"]
    target = (STORAGE_DIR / rel).resolve()
    base = STORAGE_DIR.resolve()
    if not str(target).startswith(str(base)) or not target.is_file():
        raise web.HTTPNotFound()
    resp = web.FileResponse(target)
    resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return resp


def _render_index_with_og(request: web.Request, slug: str | None = None) -> web.Response:
    template = (WEB_DIR / "index.html").read_text(encoding="utf-8")
    og_title = SITE_TITLE
    og_desc = SITE_SUBTITLE
    og_image = ""

    photo_id = request.query.get("photo")
    if photo_id:
        p = db.get_photo_by_id(photo_id)
        if p and p["is_visible"]:
            date_str = (p["taken_at"] or "")[:10]
            loc = p.get("location_name") or ""
            og_title = f"{p.get('album_title', SITE_TITLE)} · {SITE_TITLE}"
            og_desc = " · ".join([x for x in (date_str, loc) if x]) or SITE_SUBTITLE
            og_image = p.get("url_medium") or ""
    elif slug:
        album = db.get_album_detail(slug, include_hidden=False)
        if album and album["is_published"]:
            og_title = f"{album['title']} · {SITE_TITLE}"
            og_desc = album["description"] or album["location_name"] or SITE_SUBTITLE
            og_image = album.get("cover_url") or ""

    if og_image and og_image.startswith("/"):
        og_image = f"{request.scheme}://{request.host}{og_image}"

    rendered = (
        template.replace("{{PAGE_TITLE}}", html.escape(og_title))
        .replace("{{OG_TITLE}}", html.escape(og_title))
        .replace("{{OG_DESC}}", html.escape(og_desc))
        .replace("{{OG_IMAGE}}", html.escape(og_image))
    )
    return web.Response(text=rendered, content_type="text/html")


async def serve_index(request: web.Request) -> web.Response:
    return _render_index_with_og(request)


async def serve_album_page(request: web.Request) -> web.Response:
    return _render_index_with_og(request, slug=request.match_info.get("slug"))


async def serve_admin_page(request: web.Request) -> web.Response:
    content = (WEB_DIR / "admin.html").read_text(encoding="utf-8")
    content = content.replace("{{SITE_TITLE}}", html.escape(SITE_TITLE))
    return web.Response(text=content, content_type="text/html")


async def serve_preview_25d(request: web.Request) -> web.Response:
    content = (WEB_DIR / "preview-25d.html").read_text(encoding="utf-8")
    return web.Response(text=content, content_type="text/html")


async def serve_manifest(request: web.Request) -> web.Response:
    content = (WEB_DIR / "manifest.webmanifest").read_text(encoding="utf-8")
    return web.Response(text=content, content_type="application/manifest+json")


async def serve_sw(request: web.Request) -> web.Response:
    content = (WEB_DIR / "sw.js").read_text(encoding="utf-8")
    return web.Response(
        text=content,
        content_type="application/javascript",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


def create_app() -> web.Application:
    db.init_db()
    app = web.Application(client_max_size=1024 * 1024 * 120)  # 120MB batch upload limit

    # Public API
    app.router.add_get("/api/config", api_config)
    app.router.add_get("/api/facets", api_facets)
    app.router.add_get("/api/albums", api_albums)
    app.router.add_get("/api/albums/{slug}", api_album_detail)
    app.router.add_get("/api/map/points", api_map_points)
    app.router.add_get("/api/photos/{id}", api_photo_detail)

    # Admin API
    app.router.add_post("/api/admin/login", api_admin_login)
    app.router.add_post("/api/admin/logout", api_admin_logout)
    app.router.add_get("/api/admin/session", api_admin_session)
    app.router.add_get("/api/admin/albums", api_admin_list_albums)
    app.router.add_post("/api/admin/albums", api_admin_create_album)
    app.router.add_patch("/api/admin/albums/{id}", api_admin_update_album)
    app.router.add_get("/api/admin/albums/{slug}", api_admin_album_detail)
    app.router.add_post("/api/admin/albums/{slug}/upload", api_admin_upload_photos)
    app.router.add_post("/api/admin/albums/{slug}/upload-client", api_admin_upload_client)
    app.router.add_patch("/api/admin/photos/{id}", api_admin_update_photo)
    app.router.add_get("/api/admin/photos/missing-gps", api_admin_missing_gps)
    app.router.add_post("/api/admin/photos/batch-coords", api_admin_batch_coords)

    # Media & Static Assets
    app.router.add_get("/media/{path:.*}", serve_media)
    app.router.add_static("/css", WEB_DIR / "css")
    app.router.add_static("/js", WEB_DIR / "js")
    app.router.add_static("/assets", WEB_DIR / "assets")
    app.router.add_static("/vendor", WEB_DIR / "vendor")
    if (WEB_DIR / "atlas-app").is_dir():
        app.router.add_static("/atlas-app", WEB_DIR / "atlas-app")

    # Pages
    app.router.add_get("/", serve_index)
    app.router.add_get("/map", serve_index)
    app.router.add_get("/atlas", serve_index)
    app.router.add_get("/atlas/", serve_index)
    app.router.add_get("/albums/{slug}", serve_album_page)
    app.router.add_get("/admin", serve_admin_page)
    app.router.add_get("/preview-25d", serve_preview_25d)
    app.router.add_get("/manifest.webmanifest", serve_manifest)
    app.router.add_get("/sw.js", serve_sw)

    return app


def run_server() -> None:
    app = create_app()
    print(f"\n  极简摄影画廊已启动 -> http://127.0.0.1:{PORT}")
    print(f"  管理后台入口       -> http://127.0.0.1:{PORT}/admin  (默认密码: {ADMIN_PASSWORD})")
    print(f"  当前存储模式       -> {STORAGE_MODE.upper()}\n")
    web.run_app(app, host="127.0.0.1", port=PORT, print=None)
