from __future__ import annotations

import base64
import hashlib
import io
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from PIL import ExifTags, Image, ImageFilter, ImageOps

EXIF_DATE_TAGS = (36867, 36868, 306)  # DateTimeOriginal, DateTimeDigitized, DateTime
GPS_IFD_TAG = 0x8825


@dataclass
class ProcessedImage:
    width: int
    height: int
    taken_at: str | None
    lat: float | None
    lng: float | None
    lqip: str
    thumb_bytes: bytes
    medium_bytes: bytes
    large_bytes: bytes


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _to_float(val: Any) -> float | None:
    try:
        if hasattr(val, "numerator") and hasattr(val, "denominator"):
            return float(val.numerator) / float(val.denominator) if val.denominator else 0.0
        if isinstance(val, tuple) and len(val) == 2:
            return float(val[0]) / float(val[1]) if val[1] else 0.0
        return float(val)
    except Exception:
        return None


def _dms_to_decimal(dms: Any, ref: Any) -> float | None:
    if not dms or len(dms) != 3:
        return None
    d = _to_float(dms[0])
    m = _to_float(dms[1])
    s = _to_float(dms[2])
    if d is None or m is None or s is None:
        return None
    dec = d + (m / 60.0) + (s / 3600.0)
    ref_str = ref.decode("utf-8", errors="ignore").strip().upper() if isinstance(ref, bytes) else str(ref or "").strip().upper()
    if ref_str in ("S", "W"):
        dec = -dec
    return round(dec, 6)


def _normalize_exif_datetime(raw: Any) -> str | None:
    if not raw:
        return None
    text = raw.decode("utf-8", errors="ignore").strip() if isinstance(raw, bytes) else str(raw).strip()
    for fmt in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%Y:%m:%d"):
        try:
            dt = datetime.strptime(text[:19], fmt)
            return dt.strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    return None


def extract_exif_metadata(img: Image.Image) -> tuple[str | None, float | None, float | None]:
    """Extract only shooting timestamp and GPS coordinates (WGS-84) from EXIF."""
    taken_at: str | None = None
    lat: float | None = None
    lng: float | None = None

    try:
        exif = img.getexif()
        if not exif:
            return None, None, None

        # Check root IFD and Exif sub-IFD (0x8769)
        sub_ifd = {}
        try:
            sub_ifd = exif.get_ifd(0x8769) or {}
        except Exception:
            sub_ifd = {}

        for tag_id in EXIF_DATE_TAGS:
            raw_date = sub_ifd.get(tag_id) or exif.get(tag_id)
            if raw_date:
                taken_at = _normalize_exif_datetime(raw_date)
                if taken_at:
                    break

        gps_ifd = {}
        try:
            gps_ifd = exif.get_ifd(GPS_IFD_TAG) or {}
        except Exception:
            gps_ifd = {}

        if gps_ifd:
            gps_named = {ExifTags.GPSTAGS.get(k, k): v for k, v in gps_ifd.items()}
            lat_val = _dms_to_decimal(gps_named.get("GPSLatitude"), gps_named.get("GPSLatitudeRef"))
            lng_val = _dms_to_decimal(gps_named.get("GPSLongitude"), gps_named.get("GPSLongitudeRef"))
            if lat_val is not None and lng_val is not None and (-90 <= lat_val <= 90) and (-180 <= lng_val <= 180):
                if not (lat_val == 0.0 and lng_val == 0.0):
                    lat, lng = lat_val, lng_val
    except Exception:
        pass

    return taken_at, lat, lng


def _encode_webp(img: Image.Image, max_edge: int, quality: int) -> bytes:
    copy = img.copy()
    copy.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    # Explicitly do not pass exif -> strips technical metadata & keeps files ultra-lean
    copy.save(buf, format="WEBP", quality=quality, method=4)
    return buf.getvalue()


def _encode_lqip(img: Image.Image) -> str:
    tiny = img.copy()
    tiny.thumbnail((24, 24), Image.Resampling.BILINEAR)
    tiny = tiny.filter(ImageFilter.GaussianBlur(radius=1.0))
    buf = io.BytesIO()
    tiny.save(buf, format="WEBP", quality=45, method=4)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/webp;base64,{b64}"


def process_image_bytes(raw_bytes: bytes) -> ProcessedImage:
    with Image.open(io.BytesIO(raw_bytes)) as src:
        taken_at, lat, lng = extract_exif_metadata(src)
        oriented = ImageOps.exif_transpose(src)
        if oriented.mode not in ("RGB",):
            oriented = oriented.convert("RGB")
        width, height = oriented.size

        thumb_bytes = _encode_webp(oriented, max_edge=560, quality=78)
        medium_bytes = _encode_webp(oriented, max_edge=1280, quality=82)
        large_bytes = _encode_webp(oriented, max_edge=2400, quality=85)
        lqip = _encode_lqip(oriented)

    return ProcessedImage(
        width=width,
        height=height,
        taken_at=taken_at,
        lat=lat,
        lng=lng,
        lqip=lqip,
        thumb_bytes=thumb_bytes,
        medium_bytes=medium_bytes,
        large_bytes=large_bytes,
    )
