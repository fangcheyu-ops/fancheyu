from __future__ import annotations

import os
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "gallery.db"
STORAGE_DIR = ROOT_DIR / "storage"
WEB_DIR = ROOT_DIR / "web"


def _load_dotenv() -> None:
    env_path = ROOT_DIR / ".env"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


_load_dotenv()

SITE_TITLE = os.getenv("SITE_TITLE", "PHOTOGLOBE")
SITE_SUBTITLE = os.getenv("SITE_SUBTITLE", "光影足迹")
PORT = int(os.getenv("PORT", "8080"))
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin123")

STORAGE_MODE = os.getenv("STORAGE_MODE", "local").lower()
R2_ENDPOINT = os.getenv("R2_ENDPOINT", "").rstrip("/")
R2_BUCKET = os.getenv("R2_BUCKET", "")
R2_ACCESS_KEY_ID = os.getenv("R2_ACCESS_KEY_ID", "")
R2_SECRET_ACCESS_KEY = os.getenv("R2_SECRET_ACCESS_KEY", "")
R2_PUBLIC_URL = os.getenv("R2_PUBLIC_URL", "").rstrip("/")


def media_url(key: str | None) -> str | None:
    if not key:
        return None
    clean_key = key.lstrip("/")
    if STORAGE_MODE == "r2" and R2_PUBLIC_URL:
        return f"{R2_PUBLIC_URL}/{clean_key}"
    return f"/media/{clean_key}"
