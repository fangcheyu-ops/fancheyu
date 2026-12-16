#!/usr/bin/env python3
"""
Cloudflare Pages 并发断点续传部署脚本（纯 Python，零 Node.js / Git 依赖）

绕过国内浏览器拖拽上传大目录卡死问题：
  1. 本地 BLAKE3 哈希 + /pages/assets/check-missing 自动跳过已上传文件（真正增量/断点续传）
  2. 将缺失文件按小分片（默认每批 ~2.5 MB）并发上传，单批失败自动退避重试 + JWT 自动续期
  3. 终端实时显示进度条、速度（MB/s）、已完成文件数与预计剩余时间
  4. 上传完毕后自动提交 manifest + _redirects + _headers，直接上线 https://<your-project>.pages.dev

用法：
    python deploy_cf.py                   # 直接部署当前 dist/ 目录
    python deploy_cf.py --export          # 先重新导出 dist/ 再部署
    python deploy_cf.py --export --full   # 导出含 2400px 大图的完整版并部署
    python deploy_cf.py --dry-run         # 本地演练（检查文件、哈希与分片，不实际上传）
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import getpass
import json
import mimetypes
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import aiohttp

try:
    import blake3
except ImportError:
    print(
        "[错误] 缺少 blake3 依赖，请先运行：\n    python -m pip install blake3",
        file=sys.stderr,
    )
    sys.exit(1)

from app.config import ROOT_DIR

API_BASE = "https://api.cloudflare.com/client/v4"
DEFAULT_ACCOUNT_ID = ""
DEFAULT_PROJECT_NAME = "photo-globe"
DEFAULT_BRANCH = "main"
DIST_DIR = ROOT_DIR / "dist"
ENV_FILE = ROOT_DIR / ".env"

# Cloudflare Pages 特殊配置文件：不放进 manifest，改为作为 deployments 的 multipart 字段提交
SPECIAL_ROOT_FILES = {
    "_headers": "text/plain",
    "_redirects": "text/plain",
    "_routes.json": "application/json",
    "_worker.js": "application/javascript+module",
}

# 显式 MIME 映射，防止 Windows 注册表导致 .js / .webp 等识别异常
MIME_OVERRIDES = {
    ".html": "text/html",
    ".htm": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".mjs": "application/javascript",
    ".json": "application/json",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".avif": "image/avif",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".txt": "text/plain",
    ".xml": "application/xml",
    ".map": "application/json",
}


@dataclass(slots=True)
class AssetEntry:
    web_path: str       # e.g. "/index.html"
    file_path: Path
    content_type: str
    size: int
    asset_hash: str     # 32-char hex blake3(base64(content) + ext)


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


def guess_content_type(file_path: Path) -> str:
    ext = file_path.suffix.lower()
    if ext in MIME_OVERRIDES:
        return MIME_OVERRIDES[ext]
    guessed, _ = mimetypes.guess_type(str(file_path))
    return guessed or "application/octet-stream"


def compute_pages_hash(raw_bytes: bytes, ext_no_dot: str) -> str:
    """
    与 Wrangler Pages 完全一致的资产哈希算法：
    hex(blake3(base64(content) + extension_without_dot))[:32]
    """
    b64_bytes = base64.b64encode(raw_bytes)
    hasher = blake3.blake3(b64_bytes)
    if ext_no_dot:
        hasher.update(ext_no_dot.encode("utf-8"))
    return hasher.hexdigest()[:32]


def scan_dist(dist_dir: Path) -> tuple[list[AssetEntry], dict[str, Path]]:
    if not dist_dir.is_dir():
        raise FileNotFoundError(
            f"未找到静态目录 {dist_dir}，请先运行 `python export_static.py` 或加 `--export` 参数。"
        )

    assets: list[AssetEntry] = []
    special_files: dict[str, Path] = {}

    for f in sorted(dist_dir.rglob("*")):
        if not f.is_file():
            continue
        rel = f.relative_to(dist_dir).as_posix()
        # 跳过隐藏元数据文件（如 .DS_Store）
        if any(part.startswith(".") for part in rel.split("/")):
            continue
        if rel in SPECIAL_ROOT_FILES:
            special_files[rel] = f
            continue
        raw = f.read_bytes()
        ext_no_dot = f.suffix.lstrip(".")
        h = compute_pages_hash(raw, ext_no_dot)
        assets.append(
            AssetEntry(
                web_path="/" + rel,
                file_path=f,
                content_type=guess_content_type(f),
                size=len(raw),
                asset_hash=h,
            )
        )
    return assets, special_files


def make_upload_batches(
    entries: list[AssetEntry],
    max_batch_bytes: int,
    max_batch_files: int = 25,
) -> list[list[AssetEntry]]:
    """按 base64 后的估算体积切分上传批次，保证每个请求稳定且响应快。"""
    batches: list[list[AssetEntry]] = []
    cur: list[AssetEntry] = []
    cur_bytes = 0

    for entry in entries:
        # base64 膨胀约 4/3，外加少量 JSON 包装
        est_bytes = int(entry.size * 1.35) + 256
        if cur and (cur_bytes + est_bytes > max_batch_bytes or len(cur) >= max_batch_files):
            batches.append(cur)
            cur = []
            cur_bytes = 0
        cur.append(entry)
        cur_bytes += est_bytes

    if cur:
        batches.append(cur)
    return batches


def format_mb(num_bytes: int) -> str:
    return f"{num_bytes / (1024 * 1024):.2f} MB"


class CloudflarePagesDeployer:
    def __init__(
        self,
        account_id: str,
        api_token: str,
        project_name: str,
        branch: str = DEFAULT_BRANCH,
        concurrency: int = 4,
        batch_mb: float = 2.5,
        timeout_sec: int = 120,
    ) -> None:
        self.account_id = account_id
        self.api_token = api_token
        self.project_name = project_name
        self.branch = branch
        self.concurrency = max(1, concurrency)
        self.max_batch_bytes = max(512 * 1024, int(batch_mb * 1024 * 1024))
        self.timeout_sec = timeout_sec
        self._jwt: str = ""
        self._jwt_lock = asyncio.Lock()
        self._jwt_fetched_at: float = 0.0

    def _auth_headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_token}",
            "User-Agent": "photo-globe-deployer/1.0",
        }

    async def _api_json(
        self,
        session: aiohttp.ClientSession,
        method: str,
        path: str,
        *,
        headers: dict[str, str] | None = None,
        json_body: object | None = None,
        allow_status: tuple[int, ...] = (200, 201),
    ) -> tuple[int, dict]:
        url = f"{API_BASE}{path}"
        hdrs = headers or self._auth_headers()
        async with session.request(method, url, headers=hdrs, json=json_body) as resp:
            text = await resp.text()
            try:
                data = json.loads(text) if text else {}
            except json.JSONDecodeError:
                data = {"success": False, "errors": [{"message": text[:300]}]}
            if resp.status not in allow_status:
                errs = data.get("errors") or [{"message": text[:300]}]
                raise RuntimeError(f"HTTP {resp.status} {method} {path}: {errs}")
            return resp.status, data

    async def ensure_project(self, session: aiohttp.ClientSession) -> str:
        status, data = await self._api_json(
            session,
            "GET",
            f"/accounts/{self.account_id}/pages/projects/{self.project_name}",
            allow_status=(200, 404),
        )
        if status == 200 and data.get("success"):
            subdomain = data["result"].get("subdomain") or f"{self.project_name}.pages.dev"
            print(f"[1/5] 已找到 Pages 项目: {self.project_name} (https://{subdomain})")
            return subdomain

        print(f"[1/5] 项目 {self.project_name} 不存在，正在自动创建...")
        _, created = await self._api_json(
            session,
            "POST",
            f"/accounts/{self.account_id}/pages/projects",
            json_body={
                "name": self.project_name,
                "production_branch": self.branch,
            },
        )
        if not created.get("success"):
            raise RuntimeError(f"创建项目失败: {created.get('errors')}")
        subdomain = created["result"].get("subdomain") or f"{self.project_name}.pages.dev"
        print(f"      创建成功！访问域名将是 https://{subdomain}")
        return subdomain

    async def refresh_jwt(self, session: aiohttp.ClientSession, force: bool = False) -> str:
        async with self._jwt_lock:
            now = time.monotonic()
            if not force and self._jwt and (now - self._jwt_fetched_at) < 240:
                return self._jwt
            _, data = await self._api_json(
                session,
                "GET",
                f"/accounts/{self.account_id}/pages/projects/{self.project_name}/upload-token",
            )
            if not data.get("success") or not data.get("result", {}).get("jwt"):
                raise RuntimeError(f"获取上传令牌失败: {data.get('errors')}")
            self._jwt = data["result"]["jwt"]
            self._jwt_fetched_at = now
            return self._jwt

    async def check_missing(
        self,
        session: aiohttp.ClientSession,
        all_hashes: list[str],
    ) -> set[str]:
        jwt = await self.refresh_jwt(session)
        missing: set[str] = set()
        # 每次最多检查 3000 个 hash，安全留余量
        for i in range(0, len(all_hashes), 3000):
            chunk = all_hashes[i : i + 3000]
            _, data = await self._api_json(
                session,
                "POST",
                "/pages/assets/check-missing",
                headers={
                    "Authorization": f"Bearer {jwt}",
                    "Content-Type": "application/json",
                },
                json_body={"hashes": chunk},
            )
            if not data.get("success"):
                raise RuntimeError(f"check-missing 失败: {data.get('errors')}")
            missing.update(data.get("result") or [])
        return missing

    async def _upload_single_batch(
        self,
        session: aiohttp.ClientSession,
        batch: list[AssetEntry],
        max_retries: int = 5,
    ) -> int:
        payload = []
        batch_raw_bytes = 0
        for item in batch:
            raw = item.file_path.read_bytes()
            batch_raw_bytes += len(raw)
            payload.append(
                {
                    "key": item.asset_hash,
                    "value": base64.b64encode(raw).decode("ascii"),
                    "metadata": {"contentType": item.content_type},
                    "base64": True,
                }
            )
        body_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")

        last_err: Exception | None = None
        for attempt in range(1, max_retries + 1):
            jwt = await self.refresh_jwt(session, force=(attempt > 1))
            try:
                async with session.post(
                    f"{API_BASE}/pages/assets/upload",
                    headers={
                        "Authorization": f"Bearer {jwt}",
                        "Content-Type": "application/json",
                    },
                    data=body_bytes,
                ) as resp:
                    text = await resp.text()
                    if resp.status == 401:
                        await self.refresh_jwt(session, force=True)
                        raise RuntimeError("上传令牌过期 (401)，已自动刷新")
                    data = json.loads(text) if text else {}
                    if resp.status == 200 and data.get("success"):
                        return batch_raw_bytes
                    raise RuntimeError(f"HTTP {resp.status}: {data.get('errors') or text[:200]}")
            except Exception as exc:
                last_err = exc
                if attempt < max_retries:
                    backoff = min(20, 2 ** attempt)
                    await asyncio.sleep(backoff)
        raise RuntimeError(f"批次上传连续失败 {max_retries} 次: {last_err}")

    async def upload_missing_assets(
        self,
        session: aiohttp.ClientSession,
        missing_entries: list[AssetEntry],
    ) -> None:
        if not missing_entries:
            print("[3/5] 所有文件均已存在于 Cloudflare 节点，无需重复上传！（秒级部署）")
            return

        batches = make_upload_batches(missing_entries, self.max_batch_bytes)
        total_bytes = sum(e.size for e in missing_entries)
        total_files = len(missing_entries)

        print(
            f"[3/5] 开始并发上传缺失文件：{total_files} 个文件 ({format_mb(total_bytes)})，"
            f"拆分为 {len(batches)} 个分片，并发数 {self.concurrency}"
        )

        done_bytes = 0
        done_files = 0
        done_batches = 0
        started = time.monotonic()
        sem = asyncio.Semaphore(self.concurrency)

        def render_progress(final: bool = False) -> None:
            elapsed = max(0.01, time.monotonic() - started)
            speed_mbs = (done_bytes / (1024 * 1024)) / elapsed
            pct = (done_bytes / total_bytes * 100) if total_bytes else 100.0
            bar_len = 28
            filled = int(bar_len * pct / 100)
            bar = "█" * filled + "░" * (bar_len - filled)
            remain_bytes = max(0, total_bytes - done_bytes)
            eta = f"{remain_bytes / (done_bytes / elapsed):.0f}s" if done_bytes > 0 else "--"
            line = (
                f"\r      [{bar}] {pct:5.1f}% | "
                f"{done_files}/{total_files} 文件 | "
                f"{format_mb(done_bytes)}/{format_mb(total_bytes)} | "
                f"{speed_mbs:.2f} MB/s | 剩余 {eta}   "
            )
            sys.stdout.write(line)
            if final:
                sys.stdout.write("\n")
            sys.stdout.flush()

        async def worker(batch: list[AssetEntry]) -> None:
            nonlocal done_bytes, done_files, done_batches
            async with sem:
                uploaded = await self._upload_single_batch(session, batch)
                done_bytes += uploaded
                done_files += len(batch)
                done_batches += 1
                render_progress()

        render_progress()
        await asyncio.gather(*(worker(b) for b in batches))
        render_progress(final=True)

    async def upsert_hashes(self, session: aiohttp.ClientSession, all_hashes: list[str]) -> None:
        jwt = await self.refresh_jwt(session)
        print(f"[4/5] 正在登记 {len(all_hashes)} 个资产哈希以加速后续增量更新...")
        for i in range(0, len(all_hashes), 3000):
            chunk = all_hashes[i : i + 3000]
            _, data = await self._api_json(
                session,
                "POST",
                "/pages/assets/upsert-hashes",
                headers={
                    "Authorization": f"Bearer {jwt}",
                    "Content-Type": "application/json",
                },
                json_body={"hashes": chunk},
            )
            if not data.get("success"):
                raise RuntimeError(f"upsert-hashes 失败: {data.get('errors')}")

    async def create_deployment(
        self,
        session: aiohttp.ClientSession,
        manifest: dict[str, str],
        special_files: dict[str, Path],
    ) -> dict:
        print(f"[5/5] 正在发布生产版本（分支: {self.branch}，共 {len(manifest)} 条路由映射）...")
        form = aiohttp.FormData()
        form.add_field(
            "manifest",
            json.dumps(manifest, separators=(",", ":")),
            content_type="application/json",
        )
        form.add_field("branch", self.branch)

        for name, path in special_files.items():
            form.add_field(
                name,
                path.read_bytes(),
                filename=name,
                content_type=SPECIAL_ROOT_FILES[name],
            )

        url = f"{API_BASE}/accounts/{self.account_id}/pages/projects/{self.project_name}/deployments"
        async with session.post(url, headers=self._auth_headers(), data=form) as resp:
            text = await resp.text()
            try:
                data = json.loads(text)
            except json.JSONDecodeError:
                raise RuntimeError(f"部署返回非 JSON (HTTP {resp.status}): {text[:300]}")
            if resp.status not in (200, 201) or not data.get("success"):
                raise RuntimeError(f"创建部署失败 (HTTP {resp.status}): {data.get('errors') or text[:300]}")
            return data["result"]

    async def deploy(self, assets: list[AssetEntry], special_files: dict[str, Path]) -> dict:
        # 去重：内容完全相同且扩展名相同的资产只需上传一次
        unique_by_hash: dict[str, AssetEntry] = {}
        manifest: dict[str, str] = {}
        for item in assets:
            manifest[item.web_path] = item.asset_hash
            if item.asset_hash not in unique_by_hash:
                unique_by_hash[item.asset_hash] = item

        all_hashes = list(unique_by_hash.keys())
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=30, sock_read=self.timeout_sec)
        connector = aiohttp.TCPConnector(limit=self.concurrency + 4)

        async with aiohttp.ClientSession(
            timeout=timeout,
            connector=connector,
            trust_env=True,  # 自动读取系统/终端代理（如 HTTPS_PROXY）
        ) as session:
            subdomain = await self.ensure_project(session)

            print(f"[2/5] 正在比对云端已有缓存（共 {len(all_hashes)} 个唯一资产）...")
            missing_hashes = await self.check_missing(session, all_hashes)
            missing_entries = [unique_by_hash[h] for h in all_hashes if h in missing_hashes]
            skipped = len(all_hashes) - len(missing_entries)
            if skipped:
                print(f"      断点续传生效：已跳过云端存在的 {skipped} 个文件！")

            await self.upload_missing_assets(session, missing_entries)
            await self.upsert_hashes(session, all_hashes)
            result = await self.create_deployment(session, manifest, special_files)
            result["_subdomain"] = subdomain
            return result


def resolve_credentials(args: argparse.Namespace) -> tuple[str, str, str]:
    env_file_vars = load_dotenv(ENV_FILE)

    def get_var(key: str, default: str = "") -> str:
        return (os.environ.get(key) or env_file_vars.get(key) or default).strip()

    account_id = args.account_id or get_var("CLOUDFLARE_ACCOUNT_ID", DEFAULT_ACCOUNT_ID)
    project_name = args.project or get_var("CLOUDFLARE_PAGES_PROJECT", DEFAULT_PROJECT_NAME)
    api_token = args.token or get_var("CLOUDFLARE_API_TOKEN", "")

    if not api_token and not args.dry_run:
        print("\n未检测到 CLOUDFLARE_API_TOKEN。")
        print("请打开 https://dash.cloudflare.com/profile/api-tokens 创建自定义 Token：")
        print("  权限选择：Account -> Cloudflare Pages -> Edit")
        api_token = getpass.getpass("\n请粘贴你的 Cloudflare API Token（输入时隐藏，回车确认）: ").strip()
        if not api_token:
            print("[取消] 未输入 Token，已退出。")
            sys.exit(1)
        try:
            ans = input("是否将此 Token 保存到本地 .env 文件，方便以后一键部署？[Y/n]: ").strip().lower()
        except EOFError:
            ans = "n"
        if ans in ("", "y", "yes"):
            save_env_key(ENV_FILE, "CLOUDFLARE_ACCOUNT_ID", account_id)
            save_env_key(ENV_FILE, "CLOUDFLARE_PAGES_PROJECT", project_name)
            save_env_key(ENV_FILE, "CLOUDFLARE_API_TOKEN", api_token)
            print(f"已保存到 {ENV_FILE}（仅本机使用，切勿上传到公开仓库）。\n")

    return account_id, project_name, api_token


def main() -> None:
    parser = argparse.ArgumentParser(description="Cloudflare Pages 并发断点续传部署工具")
    parser.add_argument("--export", action="store_true", help="部署前先重新运行 export_static.py 导出 dist/")
    parser.add_argument("--full", action="store_true", help="配合 --export 使用，导出含 2400px 大图的完整版")
    parser.add_argument("--project", default="", help=f"Cloudflare Pages 项目名（默认 {DEFAULT_PROJECT_NAME}）")
    parser.add_argument("--account-id", default="", help="Cloudflare Account ID")
    parser.add_argument("--token", default="", help="Cloudflare API Token（优先读取环境变量或 .env）")
    parser.add_argument("--concurrency", type=int, default=4, help="并发上传批次数（默认 4）")
    parser.add_argument("--batch-mb", type=float, default=2.5, help="每批最大体积 MB（默认 2.5，网络不稳定可调小到 1.5）")
    parser.add_argument("--dry-run", action="store_true", help="仅本地扫描、计算哈希与分片，不发起网络请求")
    args = parser.parse_args()

    if args.export:
        from export_static import export_bundle

        export_bundle(include_large=args.full)

    account_id, project_name, api_token = resolve_credentials(args)

    t0 = time.monotonic()
    print(f"==> 正在扫描并计算本地文件 BLAKE3 哈希: {DIST_DIR}")
    assets, special_files = scan_dist(DIST_DIR)
    total_bytes = sum(a.size for a in assets)
    unique_hashes = {a.asset_hash for a in assets}
    batches = make_upload_batches(
        list({a.asset_hash: a for a in assets}.values()),
        max(512 * 1024, int(args.batch_mb * 1024 * 1024)),
    )
    print(
        f"    共 {len(assets)} 个静态资源（唯一哈希 {len(unique_hashes)} 个，总大小 {format_mb(total_bytes)}），"
        f"特殊配置文件: {', '.join(sorted(special_files)) or '无'}，"
        f"预计分片: {len(batches)} 批，耗时 {time.monotonic() - t0:.2f}s"
    )

    if args.dry_run:
        print("\n[Dry-Run 完成] 全部文件、MIME 类型、BLAKE3 哈希与分片检验通过！")
        print(f"    目标账号: {account_id}")
        print(f"    目标项目: {project_name} -> https://{project_name}.pages.dev")
        sample = assets[:5]
        for s in sample:
            print(f"    示例: {s.web_path}  ({s.content_type}, {s.size}B) -> {s.asset_hash}")
        return

    deployer = CloudflarePagesDeployer(
        account_id=account_id,
        api_token=api_token,
        project_name=project_name,
        concurrency=args.concurrency,
        batch_mb=args.batch_mb,
    )

    try:
        result = asyncio.run(deployer.deploy(assets, special_files))
    except KeyboardInterrupt:
        print("\n[已中断] 已上传的文件保存在云端缓存，下次重新运行 `python deploy_cf.py` 会自动断点续传！")
        sys.exit(130)
    except Exception as exc:
        print(f"\n[部署失败] {exc}", file=sys.stderr)
        print("提示：已成功上传的批次会自动缓存，重新运行 `python deploy_cf.py` 即可断点续传。", file=sys.stderr)
        sys.exit(1)

    prod_url = f"https://{result.get('_subdomain', f'{project_name}.pages.dev')}"
    deploy_url = result.get("url") or prod_url
    print("\n========================================================")
    print("  🎉 部署成功！现在可以把下面网址直接分享给朋友了：")
    print(f"  正式地址：{prod_url}")
    if deploy_url != prod_url:
        print(f"  本次预览：{deploy_url}")
    print(f"  部署 ID ：{result.get('id', '-')}")
    print("========================================================\n")


if __name__ == "__main__":
    main()
