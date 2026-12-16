from __future__ import annotations

from pathlib import Path
from typing import Protocol

from app.config import (
    R2_ACCESS_KEY_ID,
    R2_BUCKET,
    R2_ENDPOINT,
    R2_SECRET_ACCESS_KEY,
    STORAGE_DIR,
    STORAGE_MODE,
)


class StorageBackend(Protocol):
    def put_bytes(self, key: str, data: bytes, content_type: str = "image/webp") -> None:
        ...


class LocalStorage:
    def __init__(self, base_dir: Path = STORAGE_DIR) -> None:
        self.base_dir = base_dir
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def put_bytes(self, key: str, data: bytes, content_type: str = "image/webp") -> None:
        target = (self.base_dir / key.lstrip("/")).resolve()
        if not str(target).startswith(str(self.base_dir.resolve())):
            raise ValueError("Invalid storage key")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


class R2Storage:
    def __init__(self) -> None:
        try:
            import boto3  # type: ignore
        except ImportError as exc:
            raise RuntimeError(
                "STORAGE_MODE=r2 需要安装 boto3，请先运行: pip install boto3"
            ) from exc

        if not (R2_ENDPOINT and R2_BUCKET and R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY):
            raise RuntimeError("请先在 .env 中完整填写 R2_ENDPOINT / R2_BUCKET / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY")

        self.bucket = R2_BUCKET
        self.client = boto3.client(
            "s3",
            endpoint_url=R2_ENDPOINT,
            aws_access_key_id=R2_ACCESS_KEY_ID,
            aws_secret_access_key=R2_SECRET_ACCESS_KEY,
            region_name="auto",
        )

    def put_bytes(self, key: str, data: bytes, content_type: str = "image/webp") -> None:
        self.client.put_object(
            Bucket=self.bucket,
            Key=key.lstrip("/"),
            Body=data,
            ContentType=content_type,
            CacheControl="public, max-age=31536000, immutable",
        )


def get_storage() -> StorageBackend:
    if STORAGE_MODE == "r2":
        return R2Storage()
    return LocalStorage()
