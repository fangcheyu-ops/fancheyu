from __future__ import annotations

import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from app.config import DATA_DIR, DB_PATH, media_url


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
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
        )


def _format_photo(row: sqlite3.Row, album_row: dict[str, Any] | None = None) -> dict[str, Any]:
    d = dict(row)
    lat = d.get("lat")
    lng = d.get("lng")
    coord_source = d.get("coord_source") or "none"
    loc = (d.get("location_name") or "").strip()

    if album_row is not None:
        if (lat is None or lng is None) and album_row.get("default_lat") is not None and album_row.get("default_lng") is not None:
            lat = album_row["default_lat"]
            lng = album_row["default_lng"]
            coord_source = "album_inherited"
        if not loc:
            loc = album_row.get("location_name") or ""

    return {
        "id": d["id"],
        "album_id": d["album_id"],
        "filename": d["filename"],
        "taken_at": d["taken_at"],
        "lat": d["lat"],
        "lng": d["lng"],
        "effective_lat": lat,
        "effective_lng": lng,
        "coord_source": coord_source,
        "location_name": loc,
        "own_location_name": d.get("location_name") or "",
        "width": d["width"],
        "height": d["height"],
        "lqip": d["lqip"],
        "url_thumb": media_url(d["key_thumb"]),
        "url_medium": media_url(d["key_medium"]),
        "url_large": media_url(d["key_large"]),
        "sort_order": d["sort_order"],
        "is_visible": bool(d["is_visible"]),
    }


def upsert_album(
    *,
    slug: str,
    title: str,
    description: str = "",
    location_name: str = "",
    country: str = "",
    region: str = "",
    city: str = "",
    default_lat: float | None = None,
    default_lng: float | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    is_published: bool = True,
) -> dict[str, Any]:
    now = _utc_now()
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM albums WHERE slug = ? OR title = ? LIMIT 1",
            (slug, title),
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE albums
                SET title = COALESCE(NULLIF(?, ''), title),
                    description = CASE WHEN ? != '' THEN ? ELSE description END,
                    location_name = CASE WHEN ? != '' THEN ? ELSE location_name END,
                    country = CASE WHEN ? != '' THEN ? ELSE country END,
                    region = CASE WHEN ? != '' THEN ? ELSE region END,
                    city = CASE WHEN ? != '' THEN ? ELSE city END,
                    default_lat = COALESCE(?, default_lat),
                    default_lng = COALESCE(?, default_lng),
                    start_date = COALESCE(?, start_date),
                    end_date = COALESCE(?, end_date),
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    title,
                    description,
                    description,
                    location_name,
                    location_name,
                    country,
                    country,
                    region,
                    region,
                    city,
                    city,
                    default_lat,
                    default_lng,
                    start_date,
                    end_date,
                    now,
                    existing["id"],
                ),
            )
            row = conn.execute("SELECT * FROM albums WHERE id = ?", (existing["id"],)).fetchone()
            return dict(row)

        album_id = f"alb_{uuid.uuid4().hex[:10]}"
        conn.execute(
            """
            INSERT INTO albums (
                id, slug, title, description, start_date, end_date,
                location_name, country, region, city,
                default_lat, default_lng, is_published, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                album_id,
                slug,
                title,
                description,
                start_date,
                end_date,
                location_name,
                country,
                region,
                city,
                default_lat,
                default_lng,
                1 if is_published else 0,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone()
        return dict(row)


def photo_exists_by_hash(file_hash: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM photos WHERE file_hash = ?", (file_hash,)).fetchone()
        return dict(row) if row else None


def insert_photo(
    *,
    photo_id: str,
    album_id: str,
    filename: str,
    file_hash: str,
    taken_at: str | None,
    lat: float | None,
    lng: float | None,
    coord_source: str,
    location_name: str,
    width: int,
    height: int,
    lqip: str,
    key_thumb: str,
    key_medium: str,
    key_large: str,
    sort_order: int = 0,
) -> dict[str, Any]:
    now = _utc_now()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO photos (
                id, album_id, filename, file_hash, taken_at, lat, lng,
                coord_source, location_name, width, height, lqip,
                key_thumb, key_medium, key_large, sort_order, is_visible, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (
                photo_id,
                album_id,
                filename,
                file_hash,
                taken_at,
                lat,
                lng,
                coord_source,
                location_name,
                width,
                height,
                lqip,
                key_thumb,
                key_medium,
                key_large,
                sort_order,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
        album = conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone()
        return _format_photo(row, dict(album) if album else None)


def sync_folder_shared_gps(album_id: str) -> int:
    """
    Propagate a shared GPS coordinate to all GPS-less photos within the same folder/album:
    1. If any photo(s) in this album have EXIF or manual GPS, use their average as the folder's shared GPS
       (and backfill album.default_lat/default_lng if unset).
    2. Otherwise, use the album's default_lat/default_lng.
    """
    with get_conn() as conn:
        album = conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone()
        if not album:
            return 0

        gps_rows = conn.execute(
            """
            SELECT lat, lng FROM photos
            WHERE album_id = ?
              AND lat IS NOT NULL AND lng IS NOT NULL
              AND coord_source IN ('exif', 'manual')
            """,
            (album_id,),
        ).fetchall()

        shared_lat = album["default_lat"]
        shared_lng = album["default_lng"]

        if gps_rows:
            shared_lat = round(sum(r["lat"] for r in gps_rows) / len(gps_rows), 6)
            shared_lng = round(sum(r["lng"] for r in gps_rows) / len(gps_rows), 6)
            if album["default_lat"] is None or album["default_lng"] is None:
                conn.execute(
                    "UPDATE albums SET default_lat = ?, default_lng = ?, updated_at = ? WHERE id = ?",
                    (shared_lat, shared_lng, _utc_now(), album_id),
                )

        if shared_lat is None or shared_lng is None:
            return 0

        cur = conn.execute(
            """
            UPDATE photos
            SET lat = ?, lng = ?, coord_source = 'folder_shared'
            WHERE album_id = ?
              AND (lat IS NULL OR lng IS NULL OR coord_source = 'folder_shared')
            """,
            (shared_lat, shared_lng, album_id),
        )
        return cur.rowcount


def recompute_album_stats(album_id: str) -> None:
    now = _utc_now()
    with get_conn() as conn:
        dates = conn.execute(
            """
            SELECT MIN(substr(taken_at, 1, 10)) AS min_d,
                   MAX(substr(taken_at, 1, 10)) AS max_d
            FROM photos
            WHERE album_id = ? AND is_visible = 1 AND taken_at IS NOT NULL AND taken_at != ''
            """,
            (album_id,),
        ).fetchone()
        album = conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone()
        if not album:
            return

        cover_id = album["cover_photo_id"]
        if cover_id:
            exists = conn.execute(
                "SELECT 1 FROM photos WHERE id = ? AND album_id = ? AND is_visible = 1",
                (cover_id, album_id),
            ).fetchone()
            if not exists:
                cover_id = None

        if not cover_id:
            # Prefer a landscape photo as album cover when available
            best = conn.execute(
                """
                SELECT id FROM photos
                WHERE album_id = ? AND is_visible = 1
                ORDER BY CASE WHEN width >= height THEN 0 ELSE 1 END, sort_order ASC, taken_at ASC
                LIMIT 1
                """,
                (album_id,),
            ).fetchone()
            if best:
                cover_id = best["id"]

        start_d = dates["min_d"] if dates and dates["min_d"] else album["start_date"]
        end_d = dates["max_d"] if dates and dates["max_d"] else album["end_date"]

        conn.execute(
            """
            UPDATE albums
            SET start_date = ?, end_date = ?, cover_photo_id = ?, updated_at = ?
            WHERE id = ?
            """,
            (start_d, end_d, cover_id, now, album_id),
        )

    sync_folder_shared_gps(album_id)


def list_albums(*, include_unpublished: bool = False, year: str | None = None, region: str | None = None) -> list[dict[str, Any]]:
    with get_conn() as conn:
        clauses = []
        params: list[Any] = []
        if not include_unpublished:
            clauses.append("a.is_published = 1")
        if year:
            clauses.append("substr(a.start_date, 1, 4) = ?")
            params.append(year)
        if region:
            clauses.append("(a.region = ? OR a.city = ? OR a.country = ? OR a.location_name LIKE ?)")
            params.extend([region, region, region, f"%{region}%"])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = conn.execute(
            f"""
            SELECT a.*,
                   (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id AND p.is_visible = 1) AS photo_count,
                   (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id) AS total_photo_count,
                   c.key_medium AS cover_medium,
                   c.key_thumb AS cover_thumb,
                   c.lqip AS cover_lqip,
                   c.width AS cover_width,
                   c.height AS cover_height
            FROM albums a
            LEFT JOIN photos c ON c.id = a.cover_photo_id
            {where_sql}
            ORDER BY COALESCE(a.start_date, a.created_at) DESC, a.sort_order DESC
            """,
            params,
        ).fetchall()

        result = []
        for r in rows:
            d = dict(r)
            result.append(
                {
                    "id": d["id"],
                    "slug": d["slug"],
                    "title": d["title"],
                    "description": d["description"] or "",
                    "cover_photo_id": d["cover_photo_id"],
                    "cover_url": media_url(d["cover_medium"] or d["cover_thumb"]),
                    "cover_lqip": d["cover_lqip"] or "",
                    "cover_width": d["cover_width"],
                    "cover_height": d["cover_height"],
                    "start_date": d["start_date"],
                    "end_date": d["end_date"],
                    "location_name": d["location_name"] or "",
                    "country": d["country"] or "",
                    "region": d["region"] or "",
                    "city": d["city"] or "",
                    "default_lat": d["default_lat"],
                    "default_lng": d["default_lng"],
                    "photo_count": d["photo_count"],
                    "total_photo_count": d["total_photo_count"],
                    "is_published": bool(d["is_published"]),
                }
            )
        return result


def get_album_detail(slug: str, *, include_hidden: bool = False) -> dict[str, Any] | None:
    with get_conn() as conn:
        album = conn.execute("SELECT * FROM albums WHERE slug = ?", (slug,)).fetchone()
        if not album:
            return None
        album_dict = dict(album)
        vis_clause = "" if include_hidden else "AND is_visible = 1"
        photo_rows = conn.execute(
            f"""
            SELECT * FROM photos
            WHERE album_id = ? {vis_clause}
            ORDER BY sort_order ASC, taken_at ASC, filename ASC
            """,
            (album_dict["id"],),
        ).fetchall()

        photos = [_format_photo(r, album_dict) for r in photo_rows]
        cover_url = None
        for p in photos:
            if p["id"] == album_dict.get("cover_photo_id"):
                cover_url = p["url_medium"]
                break
        if not cover_url and photos:
            cover_url = photos[0]["url_medium"]

        return {
            "id": album_dict["id"],
            "slug": album_dict["slug"],
            "title": album_dict["title"],
            "description": album_dict["description"] or "",
            "cover_photo_id": album_dict["cover_photo_id"],
            "cover_url": cover_url,
            "start_date": album_dict["start_date"],
            "end_date": album_dict["end_date"],
            "location_name": album_dict["location_name"] or "",
            "country": album_dict["country"] or "",
            "region": album_dict["region"] or "",
            "city": album_dict["city"] or "",
            "default_lat": album_dict["default_lat"],
            "default_lng": album_dict["default_lng"],
            "is_published": bool(album_dict["is_published"]),
            "photo_count": len([p for p in photos if p["is_visible"]]),
            "photos": photos,
        }


def get_photo_by_id(photo_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
        if not row:
            return None
        album = conn.execute("SELECT * FROM albums WHERE id = ?", (row["album_id"],)).fetchone()
        formatted = _format_photo(row, dict(album) if album else None)
        if album:
            formatted["album_slug"] = album["slug"]
            formatted["album_title"] = album["title"]
        return formatted


def get_map_points(year: str | None = None) -> list[dict[str, Any]]:
    with get_conn() as conn:
        year_clause = "AND substr(COALESCE(p.taken_at, a.start_date), 1, 4) = ?" if year else ""
        params: list[Any] = [year] if year else []
        rows = conn.execute(
            f"""
            SELECT p.*,
                   a.slug AS album_slug,
                   a.title AS album_title,
                   a.location_name AS album_location,
                   a.default_lat AS album_lat,
                   a.default_lng AS album_lng
            FROM photos p
            JOIN albums a ON a.id = p.album_id
            WHERE p.is_visible = 1
              AND a.is_published = 1
              AND COALESCE(p.lat, a.default_lat) IS NOT NULL
              AND COALESCE(p.lng, a.default_lng) IS NOT NULL
              {year_clause}
            ORDER BY p.taken_at DESC
            """,
            params,
        ).fetchall()

        points = []
        for r in rows:
            d = dict(r)
            eff_lat = d["lat"] if d["lat"] is not None else d["album_lat"]
            eff_lng = d["lng"] if d["lng"] is not None else d["album_lng"]
            eff_loc = (d["location_name"] or "").strip() or (d["album_location"] or "").strip()
            points.append(
                {
                    "id": d["id"],
                    "album_id": d["album_id"],
                    "album_slug": d["album_slug"],
                    "album_title": d["album_title"],
                    "taken_at": d["taken_at"],
                    "lat": eff_lat,
                    "lng": eff_lng,
                    "coord_source": d["coord_source"] if d["lat"] is not None else "album_inherited",
                    "location_name": eff_loc,
                    "width": d["width"],
                    "height": d["height"],
                    "lqip": d["lqip"],
                    "url_thumb": media_url(d["key_thumb"]),
                    "url_medium": media_url(d["key_medium"]),
                    "url_large": media_url(d["key_large"]),
                }
            )
        return points


def get_filter_facets() -> dict[str, Any]:
    with get_conn() as conn:
        years = [
            r[0]
            for r in conn.execute(
                """
                SELECT DISTINCT substr(start_date, 1, 4) AS y
                FROM albums
                WHERE is_published = 1 AND start_date IS NOT NULL AND start_date != ''
                ORDER BY y DESC
                """
            ).fetchall()
            if r[0]
        ]
        regions = [
            r[0]
            for r in conn.execute(
                """
                SELECT DISTINCT COALESCE(NULLIF(region, ''), NULLIF(city, ''), NULLIF(country, ''), location_name) AS loc
                FROM albums
                WHERE is_published = 1
                ORDER BY loc ASC
                """
            ).fetchall()
            if r[0]
        ]
        stats = conn.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM albums WHERE is_published = 1) AS album_count,
                (SELECT COUNT(*) FROM photos p JOIN albums a ON a.id = p.album_id WHERE p.is_visible = 1 AND a.is_published = 1) AS photo_count
            """
        ).fetchone()
        return {
            "years": years,
            "regions": regions,
            "album_count": stats["album_count"] if stats else 0,
            "photo_count": stats["photo_count"] if stats else 0,
        }


def list_photos_missing_gps() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT p.*, a.slug AS album_slug, a.title AS album_title,
                   a.location_name AS album_location, a.default_lat, a.default_lng
            FROM photos p
            JOIN albums a ON a.id = p.album_id
            WHERE p.lat IS NULL OR p.lng IS NULL
            ORDER BY a.start_date DESC, p.taken_at ASC
            """
        ).fetchall()
        results = []
        for r in rows:
            d = dict(r)
            item = _format_photo(r, {"default_lat": d["default_lat"], "default_lng": d["default_lng"], "location_name": d["album_location"]})
            item["album_slug"] = d["album_slug"]
            item["album_title"] = d["album_title"]
            item["has_album_fallback"] = d["default_lat"] is not None and d["default_lng"] is not None
            results.append(item)
        return results


def batch_update_photo_coords(photo_ids: list[str], lat: float, lng: float, location_name: str = "") -> int:
    if not photo_ids:
        return 0
    affected_albums: set[str] = set()
    with get_conn() as conn:
        placeholders = ",".join("?" for _ in photo_ids)
        rows = conn.execute(
            f"SELECT DISTINCT album_id FROM photos WHERE id IN ({placeholders})",
            photo_ids,
        ).fetchall()
        affected_albums = {r["album_id"] for r in rows}

        if location_name.strip():
            cur = conn.execute(
                f"""
                UPDATE photos
                SET lat = ?, lng = ?, coord_source = 'manual', location_name = ?
                WHERE id IN ({placeholders})
                """,
                [lat, lng, location_name.strip(), *photo_ids],
            )
        else:
            cur = conn.execute(
                f"""
                UPDATE photos
                SET lat = ?, lng = ?, coord_source = 'manual'
                WHERE id IN ({placeholders})
                """,
                [lat, lng, *photo_ids],
            )
        updated = cur.rowcount

    for alb_id in affected_albums:
        sync_folder_shared_gps(alb_id)
    return updated


def update_album_fields(album_id: str, fields: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {
        "title",
        "description",
        "location_name",
        "country",
        "region",
        "city",
        "default_lat",
        "default_lng",
        "cover_photo_id",
        "is_published",
        "sort_order",
    }
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return None
    updates["updated_at"] = _utc_now()
    if "is_published" in updates:
        updates["is_published"] = 1 if updates["is_published"] else 0

    set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
    values = list(updates.values()) + [album_id]
    with get_conn() as conn:
        conn.execute(f"UPDATE albums SET {set_clause} WHERE id = ?", values)
        row = conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone()
        res = dict(row) if row else None
    if res and ("default_lat" in updates or "default_lng" in updates):
        sync_folder_shared_gps(album_id)
    return res


def update_photo_fields(photo_id: str, fields: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {"is_visible", "location_name", "lat", "lng", "sort_order", "taken_at"}
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return None
    if "is_visible" in updates:
        updates["is_visible"] = 1 if updates["is_visible"] else 0
    if "lat" in updates and "lng" in updates and updates["lat"] is not None and updates["lng"] is not None:
        updates["coord_source"] = "manual"

    set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
    values = list(updates.values()) + [photo_id]
    with get_conn() as conn:
        conn.execute(f"UPDATE photos SET {set_clause} WHERE id = ?", values)
        row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
        if not row:
            return None
        album_id = row["album_id"]
    recompute_album_stats(album_id)
    return get_photo_by_id(photo_id)
