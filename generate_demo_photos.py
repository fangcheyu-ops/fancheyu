#!/usr/bin/env python3
"""
Generate atmospheric procedural photography samples with authentic EXIF dates & GPS
so you can immediately preview the timeline, justified grid, footprint map, and admin map-pinning.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from PIL.TiffImagePlugin import IFDRational

from app.config import ROOT_DIR

EXPORT_DIR = ROOT_DIR / "sample_exports"


def _dec_to_dms(value: float) -> tuple[IFDRational, IFDRational, IFDRational]:
    abs_val = abs(value)
    deg = int(abs_val)
    rem = (abs_val - deg) * 60.0
    minute = int(rem)
    sec = int(round((rem - minute) * 60.0 * 100))
    return (IFDRational(deg, 1), IFDRational(minute, 1), IFDRational(sec, 100))


def _build_exif(taken_at: str, lat: float | None, lng: float | None) -> bytes:
    exif = Image.Exif()
    # DateTime (306) and DateTimeOriginal (36867)
    exif[306] = taken_at
    exif.get_ifd(0x8769)[36867] = taken_at
    if lat is not None and lng is not None:
        gps_ifd = exif.get_ifd(0x8825)
        gps_ifd[1] = "N" if lat >= 0 else "S"
        gps_ifd[2] = _dec_to_dms(lat)
        gps_ifd[3] = "E" if lng >= 0 else "W"
        gps_ifd[4] = _dec_to_dms(lng)
    return exif.tobytes()


def _render_scene(
    width: int,
    height: int,
    palette: list[tuple[int, int, int]],
    scene_type: str,
    seed: int,
) -> Image.Image:
    rng = np.random.default_rng(seed)

    # Smooth vertical atmospheric sky gradient
    y = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, width, dtype=np.float32)[None, :]

    c0 = np.array(palette[0], dtype=np.float32)
    c1 = np.array(palette[1], dtype=np.float32)
    c2 = np.array(palette[2], dtype=np.float32)

    horizon = 0.56 if scene_type != "night" else 0.64
    top_mix = np.clip(y / horizon, 0.0, 1.0)[..., None]
    bot_mix = np.clip((y - horizon) / (1.0 - horizon), 0.0, 1.0)[..., None]

    sky = c0 * (1.0 - top_mix) + c1 * top_mix
    ground = c1 * (1.0 - bot_mix) + c2 * bot_mix
    canvas = np.where((y < horizon)[..., None], sky, ground)

    # Soft directional sun/moon glow
    sun_x = float(rng.uniform(0.22, 0.78))
    sun_y = float(rng.uniform(0.18, horizon - 0.08))
    dist = np.sqrt(((x - sun_x) * (width / height)) ** 2 + (y - sun_y) ** 2)
    glow = np.exp(-dist * 3.8)[..., None]
    glow_color = np.array(palette[3], dtype=np.float32)
    canvas = np.clip(canvas + glow * glow_color * 0.52, 0, 255)

    # Subtle radial vignette
    vig_dist = np.sqrt((x - 0.5) ** 2 + (y - 0.5) ** 2)
    vignette = np.clip(1.0 - (vig_dist ** 1.8) * 0.55, 0.58, 1.0)[..., None]
    canvas = canvas * vignette

    # Fine analog film grain
    grain = rng.normal(0.0, 3.2, size=(height, width, 1)).astype(np.float32)
    canvas = np.clip(canvas + grain, 0, 255).astype(np.uint8)
    img = Image.fromarray(canvas, mode="RGB")
    draw = ImageDraw.Draw(img, "RGBA")

    if scene_type in ("mountain", "autumn", "night"):
        # Multi-layer atmospheric mountain ridges
        layers = 4
        for layer in range(layers):
            t = layer / (layers - 1)
            base_y = int(height * (horizon - 0.08 + t * 0.24))
            amp = height * (0.14 - t * 0.025)
            xs = np.linspace(0, 1, 64)
            phase1 = rng.uniform(0, math.tau)
            phase2 = rng.uniform(0, math.tau)
            freq1 = rng.uniform(1.6, 3.0)
            freq2 = rng.uniform(4.5, 8.5)
            ys = (
                base_y
                - np.sin(xs * math.tau * freq1 + phase1) * amp * 0.6
                - np.cos(xs * math.tau * freq2 + phase2) * amp * 0.25
                + rng.normal(0, amp * 0.05, size=xs.shape)
            )
            pts = [(int(px * width), int(py)) for px, py in zip(xs, ys)]
            pts.extend([(width, height), (0, height)])
            shade = 0.28 + 0.55 * (1.0 - t)
            col = tuple(int(c2[i] * shade * 0.72 + c0[i] * 0.12) for i in range(3)) + (235,)
            draw.polygon(pts, fill=col)

        if scene_type == "night":
            for _ in range(180):
                sx = int(rng.integers(0, width))
                sy = int(rng.integers(0, int(height * (horizon - 0.05))))
                r = int(rng.choice([1, 1, 1, 2]))
                alpha = int(rng.integers(110, 240))
                draw.ellipse((sx - r, sy - r, sx + r, sy + r), fill=(255, 250, 235, alpha))

    elif scene_type in ("lake", "coast"):
        # Distant mountain/island silhouette + serene water shimmer
        hy = int(height * horizon)
        xs = np.linspace(0, 1, 48)
        ys = hy - np.abs(np.sin(xs * math.pi * rng.uniform(1.2, 2.4) + rng.uniform(0, 2))) * (height * 0.08)
        pts = [(int(px * width), int(py)) for px, py in zip(xs, ys)] + [(width, hy), (0, hy)]
        sil_col = tuple(int(c2[i] * 0.65) for i in range(3)) + (210,)
        draw.polygon(pts, fill=sil_col)

        # Horizontal light ripples on water
        for _ in range(90):
            ry = int(rng.integers(hy + 4, height - 6))
            spread = 0.08 + ((ry - hy) / max(1, height - hy)) * 0.35
            rx = int(width * np.clip(rng.normal(sun_x, spread), 0.05, 0.95))
            rw = int(rng.integers(18, 95))
            alpha = int(rng.integers(25, 85))
            draw.line((rx - rw, ry, rx + rw, ry), fill=tuple(palette[3]) + (alpha,), width=2)

    elif scene_type == "street":
        # Architectural perspective silhouettes + warm lantern bokeh
        hy = int(height * 0.68)
        for bx in range(0, width, max(45, width // 11)):
            bw = int(rng.integers(width // 18, width // 8))
            bh = int(rng.integers(int(height * 0.22), int(height * 0.62)))
            col = tuple(int(c2[i] * rng.uniform(0.35, 0.65)) for i in range(3)) + (235,)
            draw.rectangle((bx, hy - bh, bx + bw, height), fill=col)
        # Warm bokeh lights
        bokeh = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        bdraw = ImageDraw.Draw(bokeh, "RGBA")
        for _ in range(28):
            lx = int(rng.integers(int(width * 0.1), int(width * 0.9)))
            ly = int(rng.integers(int(height * 0.25), int(height * 0.85)))
            lr = int(rng.integers(6, 26))
            bdraw.ellipse((lx - lr, ly - lr, lx + lr, ly + lr), fill=tuple(palette[3]) + (120,))
        bokeh = bokeh.filter(ImageFilter.GaussianBlur(radius=6))
        img = Image.alpha_composite(img.convert("RGBA"), bokeh).convert("RGB")

    # Subtle optical softness pass
    img = img.filter(ImageFilter.GaussianBlur(radius=0.4))
    return img


DEMO_ALBUMS = [
    {
        "folder": "2026-10_四川甘孜_川西秋色",
        "meta": {
            "slug": "2026-10-chuanxi-autumn",
            "title": "川西秋色",
            "description": "十月中旬沿 318 国道穿行新都桥、塔公草原与稻城亚丁，在高原晴朗与暮色之间记录金色杨林与雪峰。",
            "location_name": "四川 · 甘孜",
            "country": "中国",
            "region": "四川",
            "city": "甘孜",
            "default_lat": 30.052,
            "default_lng": 101.491,
        },
        "photos": [
            ("IMG_4011.jpg", 1800, 1200, "2026:10:12 07:18:22", 30.0562, 101.4945, "autumn", [(42, 58, 92), (218, 146, 86), (52, 34, 24), (255, 210, 140)]),
            ("IMG_4025.jpg", 1200, 1800, "2026:10:12 16:42:10", 30.3168, 101.5221, "mountain", [(34, 52, 86), (176, 134, 104), (36, 30, 32), (252, 200, 152)]),
            ("IMG_4049.jpg", 1920, 1080, "2026:10:13 06:54:03", 30.0491, 101.4883, "autumn", [(24, 34, 62), (230, 132, 74), (48, 28, 20), (255, 198, 125)]),
            ("IMG_4088.jpg", 1440, 1800, "2026:10:13 18:19:45", None, None, "mountain", [(28, 36, 58), (156, 98, 84), (30, 24, 30), (240, 175, 140)]),
            ("IMG_4112.jpg", 1800, 1200, "2026:10:14 10:15:30", 28.4596, 100.3418, "lake", [(46, 84, 132), (178, 202, 216), (34, 62, 82), (255, 245, 220)]),
            ("IMG_4140.jpg", 1800, 1200, "2026:10:14 17:58:11", 28.4422, 100.3511, "autumn", [(58, 72, 98), (222, 158, 78), (64, 42, 24), (255, 220, 150)]),
            ("IMG_4177.jpg", 1200, 1600, "2026:10:15 21:40:09", None, None, "night", [(10, 16, 32), (26, 40, 68), (12, 16, 26), (180, 210, 255)]),
            ("IMG_4203.jpg", 1920, 1200, "2026:10:16 07:35:19", 29.0355, 100.2981, "mountain", [(54, 78, 114), (212, 178, 146), (44, 40, 38), (255, 232, 195)]),
        ],
    },
    {
        "folder": "2026-08_日本京都_夏日鸭川与岚山",
        "meta": {
            "slug": "2026-08-kyoto-summer",
            "title": "夏日鸭川与岚山",
            "description": "八月傍晚的风掠过鸭川水面，木屋町的暖灯逐一亮起。",
            "location_name": "日本 · 京都",
            "country": "日本",
            "region": "京都",
            "city": "京都市",
            "default_lat": 35.0116,
            "default_lng": 135.7681,
        },
        "photos": [
            ("DSC02104.jpg", 1800, 1200, "2026:08:14 18:45:12", 35.0094, 135.7712, "street", [(24, 32, 56), (92, 74, 88), (22, 20, 28), (255, 186, 104)]),
            ("DSC02138.jpg", 1200, 1800, "2026:08:15 06:28:40", 35.0168, 135.6713, "mountain", [(42, 74, 66), (144, 172, 152), (26, 46, 38), (235, 245, 215)]),
            ("DSC02179.jpg", 1800, 1200, "2026:08:15 19:22:08", 35.0037, 135.7785, "street", [(18, 24, 42), (76, 58, 72), (18, 16, 22), (255, 172, 92)]),
            ("DSC02210.jpg", 1440, 1800, "2026:08:16 17:12:51", 34.9949, 135.7850, "street", [(52, 62, 86), (208, 124, 96), (38, 28, 32), (255, 206, 146)]),
            ("DSC02244.jpg", 1920, 1080, "2026:08:16 19:50:19", 35.0124, 135.7705, "coast", [(20, 32, 58), (82, 94, 124), (18, 24, 38), (255, 202, 138)]),
            ("DSC02289.jpg", 1200, 1500, "2026:08:17 08:10:02", None, None, "lake", [(78, 112, 138), (196, 212, 220), (46, 68, 82), (255, 250, 238)]),
        ],
    },
    {
        "folder": "2026-06_青海湖_高原蓝调时刻",
        "meta": {
            "slug": "2026-06-qinghai-bluehour",
            "title": "高原蓝调时刻",
            "description": "环湖西路的开阔地平线，风声与蓝调时刻的静谧湖面。",
            "location_name": "青海 · 海南州",
            "country": "中国",
            "region": "青海",
            "city": "青海湖",
            "default_lat": 36.8833,
            "default_lng": 100.1833,
        },
        "photos": [
            ("R5_0812.jpg", 1920, 1080, "2026:06:19 19:48:33", 36.8891, 99.7824, "lake", [(24, 52, 96), (112, 162, 206), (20, 48, 82), (225, 238, 255)]),
            ("R5_0835.jpg", 1800, 1200, "2026:06:19 20:26:17", 36.8952, 99.7910, "lake", [(16, 28, 64), (72, 106, 164), (16, 28, 54), (255, 192, 148)]),
            ("R5_0871.jpg", 1200, 1800, "2026:06:20 06:12:04", 36.6524, 100.4612, "coast", [(32, 62, 104), (194, 168, 148), (28, 54, 82), (255, 226, 178)]),
            ("R5_0904.jpg", 1800, 1200, "2026:06:20 14:35:29", None, None, "mountain", [(54, 98, 152), (186, 204, 218), (68, 82, 74), (255, 250, 232)]),
            ("R5_0942.jpg", 1800, 1200, "2026:06:20 22:18:55", 36.8840, 99.7860, "night", [(8, 14, 30), (22, 42, 78), (10, 18, 34), (175, 215, 255)]),
            ("R5_0966.jpg", 1440, 1800, "2026:06:21 07:40:10", None, None, "lake", [(42, 86, 136), (164, 198, 218), (28, 64, 96), (255, 244, 216)]),
        ],
    },
    {
        "folder": "2026-04_福建厦门_海雾与老巷",
        "meta": {
            "slug": "2026-04-xiamen-mist",
            "title": "海雾与老巷",
            "description": "春末湿润的平流雾漫过海面，红砖老墙在低饱和日光里格外安静。",
            "location_name": "福建 · 厦门",
            "country": "中国",
            "region": "福建",
            "city": "厦门",
            "default_lat": 24.4478,
            "default_lng": 118.0672,
        },
        "photos": [
            ("X100_011.jpg", 1800, 1200, "2026:04:05 07:05:14", 24.4452, 118.0648, "coast", [(124, 142, 156), (206, 212, 214), (82, 98, 108), (252, 246, 236)]),
            ("X100_029.jpg", 1200, 1800, "2026:04:05 15:40:28", 24.4488, 118.0695, "street", [(118, 104, 96), (194, 142, 118), (74, 52, 46), (255, 214, 174)]),
            ("X100_044.jpg", 1800, 1200, "2026:04:05 18:14:52", 24.4321, 118.1014, "coast", [(58, 72, 96), (224, 148, 122), (48, 56, 72), (255, 206, 162)]),
            ("X100_068.jpg", 1440, 1800, "2026:04:06 09:22:16", 24.4465, 118.0661, "street", [(96, 118, 126), (186, 194, 192), (58, 68, 68), (248, 236, 214)]),
            ("X100_082.jpg", 1920, 1080, "2026:04:06 17:52:41", 24.4285, 118.1282, "coast", [(46, 68, 94), (218, 162, 126), (38, 54, 72), (255, 218, 168)]),
            ("X100_095.jpg", 1800, 1200, "2026:04:06 19:08:05", None, None, "coast", [(26, 40, 66), (108, 116, 142), (24, 34, 52), (255, 198, 152)]),
        ],
    },
]


def main() -> None:
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    seed = 1001
    total = 0

    for album in DEMO_ALBUMS:
        folder = EXPORT_DIR / album["folder"]
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "_album.json").write_text(
            json.dumps(album["meta"], ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        for fname, w, h, taken_at, lat, lng, scene_type, palette in album["photos"]:
            seed += 17
            img = _render_scene(w, h, palette, scene_type, seed)
            exif_bytes = _build_exif(taken_at, lat, lng)
            out_path = folder / fname
            img.save(out_path, format="JPEG", quality=92, exif=exif_bytes)
            total += 1
        print(f"生成演示相册: {album['folder']} ({len(album['photos'])} 张)")

    print(f"\n共生成 {total} 张带 EXIF/GPS 的模拟照片，保存于: {EXPORT_DIR}")


if __name__ == "__main__":
    main()
