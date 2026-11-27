#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
冷调 CG 合成 / 调色（RESET · S01 后台夜 / S05 出库台 / 两张 640x480 证据照）

只读输入：
  src/assets/scene-backstage.webp   (1600x900, 后台实拍底)
  src/assets/scene-desk.webp        (1600x900, 仅取台面/纸纤维纹理)
输出：
  src/assets/cg/s01.webp            1600x900  q82
  src/assets/cg/s05.webp            1600x900  q82
  src/assets/cg/ev_s01_seam.webp    640x480
  src/assets/cg/ev_s05_btag.webp    640x480

用法（幂等，可反复运行）：
  python -I scripts/cg_cold.py            # 全部
  python -I scripts/cg_cold.py s01 s05    # 指定

不执行 untrusted/ref-v44 下的任何脚本；ref 仅用于人工比对，不拷图。
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.ndimage import gaussian_filter, median_filter

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "src" / "assets"
OUT = ASSETS / "cg"

W, H = 1600, 900
SAFE_TOP, SAFE_BOT = 115, 785          # 2.39:1 安全区 1600x670

# ----------------------------------------------------------------------------
# 参数集中区（改这里即可复现/微调）
# ----------------------------------------------------------------------------
P = {
    "s01": {
        "src": "scene-backstage.webp",
        "exposure": 0.365,
        "contrast": 1.24,
        "shadow": (0.014, 0.032, 0.042),     # #04080b 偏青
        "high": (0.72, 0.85, 0.88),          # 冷白高光
        "chroma_keep": 0.12,                  # 保留原始色相比例
        "lamp_center": (128, 330), "lamp_radius": (360, 430),
        "lamp_warm": (1.00, 0.63, 0.35),      # 2400K
        "lamp_screen": 0.56,
        "toplight": 0.26,
        "led_dim": 0.085,                     # LED 墙 8.5% 亮度
        "fog": 0.065,
        "grain": 0.026,
        "vignette": 0.27,
        "q": 82,
    },
    "s05": {
        "exposure": 0.72,
        "contrast": 1.22,
        "saturation": 0.70,
        "sodium": (1.00, 0.66, 0.30),         # 2200K
        "cold": (0.72, 0.86, 0.92),           # 5000K
        "grain": 0.030,
        "vignette": 0.25,
        "q": 82,
    },
    "ev": {"q": 89, "border": 12},
}


# ----------------------------------------------------------------------------
# 基础工具
# ----------------------------------------------------------------------------
def A(im: Image.Image) -> np.ndarray:
    return np.asarray(im.convert("RGB"), dtype=np.float32) / 255.0


def IM(a: np.ndarray) -> Image.Image:
    return Image.fromarray(np.clip(a * 255.0 + 0.5, 0, 255).astype(np.uint8), "RGB")


def gauss(a: np.ndarray, s) -> np.ndarray:
    if isinstance(s, tuple):
        return gaussian_filter(a, s, mode="nearest")
    if s <= 0:
        return a
    if a.ndim == 2:
        return gaussian_filter(a, s, mode="nearest")
    return gaussian_filter(a, (s, s, 0), mode="nearest")


def screen(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return 1.0 - (1.0 - a) * (1.0 - b)


def luma(a: np.ndarray) -> np.ndarray:
    return a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722


def smoothstep(x: np.ndarray, lo: float = 0.0, hi: float = 1.0) -> np.ndarray:
    t = np.clip((x - lo) / max(hi - lo, 1e-6), 0, 1)
    return t * t * (3 - 2 * t)


def radial(w: int, h: int, cx, cy, rx, ry, feather=0.65) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    r = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    inner = max(0.0, 1.0 - feather)
    return 1.0 - smoothstep(r, inner, 1.0)


def hgrad(h: int, w: int, top: float, bottom: float) -> np.ndarray:
    return np.linspace(top, bottom, h, dtype=np.float32)[:, None] * np.ones((1, w), np.float32)


def vgrad(h: int, w: int, left: float, right: float) -> np.ndarray:
    return np.linspace(left, right, w, dtype=np.float32)[None, :] * np.ones((h, 1), np.float32)


def poly_mask(w, h, pts, feather=1.5) -> np.ndarray:
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).polygon([(float(x), float(y)) for x, y in pts], fill=255)
    if feather:
        m = m.filter(ImageFilter.GaussianBlur(feather))
    return np.asarray(m, dtype=np.float32) / 255.0


def rect_mask(w, h, box, feather=6.0) -> np.ndarray:
    x0, y0, x1, y1 = [int(round(v)) for v in box]
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).rectangle([x0, y0, x1, y1], fill=255)
    if feather:
        m = m.filter(ImageFilter.GaussianBlur(feather))
    return np.asarray(m, dtype=np.float32) / 255.0


def put(a: np.ndarray, img: np.ndarray, mask: np.ndarray) -> np.ndarray:
    m = mask[..., None]
    return a * (1 - m) + img * m


def median_rect(a: np.ndarray, box, size=15, mix=1.0, blur=0.0) -> None:
    x0, y0, x1, y1 = [int(v) for v in box]
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(a.shape[1], x1), min(a.shape[0], y1)
    if x1 <= x0 or y1 <= y0:
        return
    reg = a[y0:y1, x0:x1]
    med = median_filter(reg, size=(size, size, 1), mode="nearest")
    out = mix * med + (1 - mix) * reg
    if blur:
        out = gauss(out, blur)
    a[y0:y1, x0:x1] = out


def paper_texture(w, h, seed, base, fiber=0.05):
    rng = np.random.default_rng(seed)
    n = rng.normal(0, 1, (h, w)).astype(np.float32)
    n = gauss(n, 1.2) * 0.6 + gauss(n, 6.0) * 0.4
    n = (n - n.min()) / max(np.ptp(n), 1e-6) - 0.5
    t = np.asarray(Image.fromarray(((n + 0.5) * 255).clip(0, 255).astype(np.uint8))
                   .filter(ImageFilter.GaussianBlur(0.4)), np.float32) / 255.0 - 0.5
    base = np.array(base, np.float32)
    img = base[None, None, :] + t[..., None] * fiber
    return np.clip(img, 0, 1)


def noise_field(w, h, seed, scales=(3, 9, 27, 81)):
    rng = np.random.default_rng(seed)
    out = np.zeros((h, w), np.float32)
    for s in scales:
        sh, sw = max(2, h // s), max(2, w // s)
        n = rng.normal(0, 1, (sh, sw)).astype(np.float32)
        n = (n - n.min()) / max(np.ptp(n), 1e-6)
        im = Image.fromarray((n * 255).astype(np.uint8)).resize((w, h), Image.BICUBIC)
        out += np.asarray(im, np.float32) / 255.0
    out /= len(scales)
    return (out - out.min()) / max(np.ptp(out), 1e-6)


def draw_layer(w, h, ss, fn, blur=0.0):
    """ss 倍超采样绘制，返回 float RGB(A) 与 alpha。fn(draw, S) 在超采样坐标作画。"""
    S = (w * ss, h * ss)
    layer = Image.new("RGBA", S, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    fn(d, ss, S)
    layer = layer.resize((w, h), Image.LANCZOS)
    if blur:
        layer = layer.filter(ImageFilter.GaussianBlur(blur))
    arr = np.asarray(layer, np.float32) / 255.0
    return arr[..., :3], arr[..., 3]


def apply_layer(a: np.ndarray, rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    al = np.clip(alpha, 0, 1)[..., None]
    return a * (1 - al) + rgb * al


def grain(a: np.ndarray, amount: float, seed: int, soft=0.55) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = rng.normal(0, 1, a.shape[:2]).astype(np.float32)
    n = gauss(n, soft)
    n /= max(n.std(), 1e-6)
    # 明部颗粒弱、暗部颗粒强，模仿胶片
    mod = 0.55 + 0.45 * (1.0 - np.clip(luma(a), 0, 1))
    return np.clip(a + (n * amount * mod)[..., None], 0, 1)


def soft_highlight_cap(a: np.ndarray, cap=0.878) -> np.ndarray:
    # 只压超过 88 IRE 的部分，避免整体变灰
    over = np.maximum(a - cap, 0)
    a = a - over + over / (1.0 + over * 14.0)
    return np.minimum(np.clip(a, 0, 1), cap)


def vignette(a: np.ndarray, strength: float, cx=800, cy=450, rx=980, ry=600) -> np.ndarray:
    yy, xx = np.mgrid[0:a.shape[0], 0:a.shape[1]].astype(np.float32)
    r = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    v = 1.0 - strength * np.clip((r - 0.28) / 0.95, 0, 1) ** 1.35
    return a * v[..., None]


def chroma_aberration(a: np.ndarray, px=1.0) -> np.ndarray:
    yy, xx = np.mgrid[0:a.shape[0], 0:a.shape[1]].astype(np.float32)
    r = np.sqrt(((xx - a.shape[1] / 2) / (a.shape[1] / 2)) ** 2 +
                ((yy - a.shape[0] / 2) / (a.shape[0] / 2)) ** 2)
    edge = np.clip((r - 0.55) / 0.75, 0, 1) ** 1.5
    out = a.copy()
    out[..., 0] = a[..., 0] * (1 - edge) + np.roll(a[..., 0], int(px), axis=1) * edge
    out[..., 2] = a[..., 2] * (1 - edge) + np.roll(a[..., 2], -int(px), axis=1) * edge
    return out


def save_webp(im: Image.Image, path: Path, q: int, method=6) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "WEBP", quality=q, method=method, exact=True)
    return path.stat().st_size


# ----------------------------------------------------------------------------
# S01 · 23:59 预演后台
# ----------------------------------------------------------------------------
def s01_retouch(a: np.ndarray) -> np.ndarray:
    """抹掉底片里的可读字 / logo（只保留无字纸样、色块、金属牌）。"""
    a = a.copy()

    # 1) 左上电子屏：整块换成暗屏（无字），保留边框
    board = [(186, 45), (392, 47), (392, 268), (186, 266)]
    m = poly_mask(W, H, board, 2.0)
    yy = np.mgrid[0:H, 0:W][0].astype(np.float32)
    grad = np.clip((yy - 45) / 223.0, 0, 1)
    scr = np.zeros((H, W, 3), np.float32)
    for i, (lo, hi) in enumerate([(0.040, 0.115), (0.058, 0.150), (0.068, 0.165)]):
        scr[..., i] = lo + (hi - lo) * grad
    # 极暗的待机光带与噪点，不构成文字
    scr += (noise_field(W, H, 11, (2, 6, 18))[..., None] - 0.5) * 0.012
    scr = screen(scr, np.array([0.05, 0.12, 0.14]) * (0.35 * grad)[..., None])
    a = put(a, scr, m)

    # 2) LED 墙：压到 8% 亮度，重绘为无字抽象光带
    led = [(1247, 203), (1513, 203), (1513, 374), (1252, 374)]
    m = poly_mask(W, H, led, 2.2)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    u = (xx - 1247) / 266.0
    v = (yy - 203) / 171.0
    wave = 0.5 + 0.5 * np.sin(u * 5.2 + v * 1.7 + 0.8)
    wave2 = 0.5 + 0.5 * np.sin(u * 9.0 - v * 3.0 + 2.2)
    base = 0.175 + 0.065 * v + 0.085 * wave * (0.3 + 0.7 * v) + 0.040 * wave2
    led_img = np.stack([base * 0.58, base * 0.94, base * 1.0], -1)
    # 屏幕内侧一圈更暗的边
    inner = rect_mask(W, H, (1254, 209, 1506, 368), 3.0)
    led_img *= (0.85 + 0.15 * inner)[..., None]
    a = put(a, led_img, m)

    # 3) 两侧 R 吊旗：去掉字母，保留布纹
    for box in [(772, 18, 898, 302), (926, 88, 1058, 392)]:
        median_rect(a, box, 21, 0.92, 2.0)
        x0, y0, x1, y1 = box
        # 布褶：纵向明暗 + 极轻噪点
        ww, hh = x1 - x0, y1 - y0
        fold = (np.sin(np.linspace(0, 7.0, ww))[None, :] * 0.012 +
                np.sin(np.linspace(0, 3.2, hh))[:, None] * 0.008)
        a[y0:y1, x0:x1] += fold[..., None]
    # 4) A / B 组立牌：换成空白纸卡
    for pts, seed in [
        ([(201, 304), (303, 310), (310, 387), (202, 382)], 21),
        ([(672, 304), (746, 305), (746, 376), (674, 373)], 22),
    ]:
        m = poly_mask(W, H, pts, 1.2)
        tex = paper_texture(W, H, seed, (0.345, 0.330, 0.290), 0.055)
        # 卡片下缘投影
        shadow = np.roll(m, 4, axis=0)
        a = a * (1 - 0.45 * np.clip(shadow - m, 0, 1)[..., None])
        a = put(a, tex, m * 0.98)
    # 5) 箱体贴字：换成无字金属铭牌
    plate = [(1180, 431), (1392, 431), (1390, 527), (1178, 527)]
    m = poly_mask(W, H, plate, 1.4)
    metal = paper_texture(W, H, 31, (0.058, 0.070, 0.077), 0.030)
    a = put(a, metal, m * 0.97)
    edge = np.abs(np.asarray(Image.fromarray((m * 255).astype(np.uint8))
                             .filter(ImageFilter.FIND_EDGES), np.float32) / 255.0)
    a = screen(a, np.array([0.20, 0.24, 0.26]) * gauss(edge, 1.0)[..., None] * 0.55)

    # 6) 红色“紧急修改”贴纸：保留红色贴纸形状，去掉字
    sticker = [(1240, 612), (1332, 600), (1348, 681), (1252, 694)]
    median_rect(a, (1236, 598, 1352, 698), 15, 0.85, 1.0)
    m = poly_mask(W, H, sticker, 1.2)
    red = paper_texture(W, H, 41, (0.43, 0.115, 0.095), 0.05)
    a = put(a, red, m * 0.80)

    # 7) 箱子边的大夹板：纸面去字，保留夹子
    clipboard = [(1394, 518), (1576, 505), (1600, 733), (1411, 762)]
    m = poly_mask(W, H, clipboard, 1.5)
    median_rect(a, (1390, 500, 1600, 785), 21, 0.95, 2.0)
    paper = paper_texture(W, H, 51, (0.285, 0.275, 0.250), 0.05)
    a = put(a, paper, m * 0.86)

    # 8) 台面纸张 / 别处细字：中值+轻模糊，变成无字纸面
    for box in [(240, 708, 700, 800), (110, 760, 330, 840), (0, 690, 140, 800)]:
        median_rect(a, box, 17, 0.9, 2.0)
    # 9) 软木板上手稿区：只杀小字，保留草图
    median_rect(a, (478, 40, 612, 332), 7, 0.55, 0.8)
    # 10) 顶部小字 / 标签
    median_rect(a, (330, 120, 470, 300), 9, 0.45, 1.0)
    return a


def s01() -> Image.Image:
    src = Image.open(ASSETS / P["s01"]["src"]).convert("RGB").resize((W, H), Image.LANCZOS)
    a0 = A(src)
    a0 = s01_retouch(a0)
    p = P["s01"]

    # --- 日拍夜：冷青双色调 ---
    exp = a0 * p["exposure"]
    g = np.clip(luma(exp), 0, 1)
    lo = np.array(p["shadow"], np.float32)
    hi = np.array(p["high"], np.float32)
    toned = lo[None, None, :] + (g ** 1.12)[..., None] * (hi - lo)[None, None, :]
    # 保留一点原始色相，避免死灰
    chroma = exp - luma(exp)[..., None]
    a = toned + p["chroma_keep"] * chroma
    a = np.clip((a - 0.16) * p["contrast"] + 0.16, 0, 1)

    # --- 2400K 台灯：画面唯一暖源 ---
    lm = radial(W, H, p["lamp_center"][0], p["lamp_center"][1],
                p["lamp_radius"][0], p["lamp_radius"][1], 0.72)
    warm_src = np.clip(a0 * 0.95, 0, 1) * np.array(p["lamp_warm"], np.float32)[None, None, :]
    a = screen(a, warm_src * lm[..., None] * p["lamp_screen"])
    globe = radial(W, H, 112, 250, 120, 120, 0.5)
    a = screen(a, np.array([1.0, 0.72, 0.42])[None, None, :] * globe[..., None] * 0.46)
    core = radial(W, H, 112, 258, 42, 40, 0.45)
    a = screen(a, np.array([1.0, 0.86, 0.62])[None, None, :] * core[..., None] * 0.55)

    # --- 5600K 顶部冷光 ---
    top = np.clip(1.0 - np.mgrid[0:H, 0:W][0] / 520.0, 0, 1) ** 1.4
    a = screen(a, np.array([0.16, 0.27, 0.32])[None, None, :] * top[..., None] * p["toplight"] * 2.2)

    # 顶部灯具冷光带（不是字）
    lightl = Image.new("L", (W, H), 0)
    dl = ImageDraw.Draw(lightl)
    for box in [(470, 18, 700, 26), (860, 8, 1010, 16), (1080, 30, 1210, 37)]:
        dl.rounded_rectangle(box, radius=3, fill=255)
    lightl = lightl.filter(ImageFilter.GaussianBlur(14))
    a = screen(a, np.array([0.55, 0.72, 0.78])[None, None, :] *
               (np.asarray(lightl, np.float32) / 255.0)[..., None] * 0.45)

    # 体积光柱（从顶部灯位斜下）
    shafts = Image.new("L", (W, H), 0)
    ds = ImageDraw.Draw(shafts)
    for pts in [
        [(872, 60), (960, 58), (1128, 620), (918, 640)],
        [(1048, 70), (1108, 66), (1290, 600), (1110, 620)],
        [(690, 34), (728, 32), (820, 520), (748, 540)],
    ]:
        ds.polygon(pts, fill=120)
    shafts = shafts.filter(ImageFilter.GaussianBlur(46))
    a = screen(a, np.array([0.42, 0.60, 0.66])[None, None, :] *
               (np.asarray(shafts, np.float32) / 255.0)[..., None] * 0.22)

    # --- 空气感 / 蒸汽冷雾 ---
    mist = noise_field(W, H, 7, (5, 15, 45, 120))
    bottom = np.clip((np.mgrid[0:H, 0:W][0].astype(np.float32) - 380) / 520.0, 0, 1)
    mist = mist * (0.22 + 0.78 * bottom)
    a = screen(a, np.array([0.40, 0.55, 0.60])[None, None, :] * mist[..., None] * p["fog"])

    # 熨斗蒸汽：自下而上的冷雾柱
    steam = Image.new("L", (W, H), 0)
    dst = ImageDraw.Draw(steam)
    for i, (cx, cy, rx, ry) in enumerate([
        (652, 500, 26, 20), (660, 466, 34, 26), (650, 430, 30, 24),
        (672, 396, 38, 28), (662, 360, 30, 25), (684, 330, 42, 30),
    ]):
        dst.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=105 + i * 10)
    steam = steam.filter(ImageFilter.GaussianBlur(26))
    sm = np.asarray(steam, np.float32) / 255.0
    sm = sm * (0.35 + 0.65 * noise_field(W, H, 12, (6, 18, 50)))
    a = screen(a, np.array([0.60, 0.74, 0.78])[None, None, :] * sm[..., None] * 0.48)

    # --- 湿地面反光 ---
    floor_pts = [(560, 900), (640, 700), (860, 560), (1120, 545), (1380, 585),
                 (1600, 660), (1600, 900)]
    fm = poly_mask(W, H, floor_pts, 42)
    a = a * (1 - 0.24 * fm[..., None])
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    vfall = np.clip((yy - 545) / 355.0, 0, 1) ** 1.3
    for cx, col, strength, width in [
        (1390, (0.20, 0.42, 0.48), 0.34, 85),
        (1105, (0.18, 0.32, 0.38), 0.20, 55),
        (760, (0.16, 0.26, 0.30), 0.16, 70),
        (150, (0.55, 0.32, 0.16), 0.18, 80),
    ]:
        streak = np.exp(-((xx - cx) / width) ** 2) * vfall * fm
        # 竖向拉丝
        streak = gauss(streak, 3.0)
        a = screen(a, np.array(col, np.float32)[None, None, :] * streak[..., None] * strength)
    # 5600K 顶部灯在地面的冷光池
    pool = radial(W, H, 1010, 655, 330, 135, 0.8) * fm
    a = screen(a, np.array([0.16, 0.26, 0.30])[None, None, :] * pool[..., None] * 0.30)
    # LED 墙在地面的长条冷反光
    led_ref = radial(W, H, 1430, 720, 140, 180, 0.7) * fm
    a = screen(a, np.array([0.18, 0.34, 0.40])[None, None, :] * led_ref[..., None] * 0.22)
    # 水洼镜面
    pud = smoothstep(noise_field(W, H, 17, (20, 60, 180)), 0.52, 0.78) * fm
    a = screen(a, np.array([0.22, 0.34, 0.40])[None, None, :] * pud[..., None] * 0.20)
    # 人台倒影
    refl = a[200:560, 880:1040][::-1]
    refl = gauss(refl, 3.5)
    refl_im = Image.fromarray(np.clip(refl * 255, 0, 255).astype(np.uint8)).resize((150, 260), Image.BILINEAR)
    refl_arr = np.zeros((H, W, 3), np.float32)
    refl_arr[610:870, 890:1040] = np.asarray(refl_im, np.float32) / 255.0
    dst_mask = rect_mask(W, H, (890, 610, 1040, 870), 32) * fm
    a = screen(a, refl_arr * 0.34 * dst_mask[..., None])

    # --- 人台白外套提亮 / 冷轮廓 ---
    dress = rect_mask(W, H, (892, 208, 1018, 585), 26)
    dg = np.clip((luma(a) - 0.16) / 0.30, 0, 1)
    dress = dress * (0.45 + 0.55 * dg)
    a = a + (1 - a) * np.array([0.30, 0.40, 0.43])[None, None, :] * (dress * 0.30)[..., None]
    # 左缘 2400K 暖轮廓
    edge_warm = np.clip(np.gradient(gauss(luma(a), 2.0), axis=1), 0, 1) * dress
    a = screen(a, np.array([0.55, 0.30, 0.12])[None, None, :] * edge_warm[..., None] * 1.2)
    # 右缘冷轮廓
    edge_cool = np.clip(-np.gradient(gauss(luma(a), 2.0), axis=1), 0, 1) * dress
    a = screen(a, np.array([0.22, 0.40, 0.45])[None, None, :] * edge_cool[..., None] * 1.4)

    # --- 星海07 白外套（人台）---
    a = _coat_overlay(a)

    # --- 开线 + 垂线 + 地面散线 ---
    thread_rgb, thread_a = draw_layer(W, H, 4, lambda d, ss, S: _draw_threads(d, ss, S), 1.1)
    a = apply_layer(a, thread_rgb, thread_a * 0.85)

    # --- 前景衣架遮挡（左上，虚焦）---
    fg_rgb, fg_a = draw_layer(W, H, 2, lambda d, ss, S: _draw_fg_rack(d, ss, S), 4.5)
    a = apply_layer(a, fg_rgb, fg_a * 0.94)

    # --- 景深：四周轻虚，中心保持 ---
    dof = gauss(a, 2.0)
    dm = (1 - radial(W, H, 800, 470, 760, 520, 0.35))
    a = a * (1 - dm[..., None] * 0.55) + dof * (dm[..., None] * 0.55)

    # --- 辉光 ---
    hl = luma(a)
    bright = np.clip((hl - 0.62) / 0.38, 0, 1)
    bloom = gauss(a * bright[..., None], 12) * 0.22 + gauss(a * bright[..., None], 42) * 0.12
    a = screen(a, np.clip(bloom, 0, 1))
    # 横向镜头光斑
    streak = gauss(bright, 30)
    streak = np.clip(streak, 0, 1)
    streak = gauss(streak, (1, 26), ) if False else streak
    a = screen(a, np.array([0.35, 0.45, 0.50])[None, None, :] *
               np.clip(streak, 0, 1)[..., None] * 0.06)

    # --- 收尾：色差、颗粒、暗角、高光帽 ---
    a = np.clip((a - 0.004) / 0.996, 0, 1)
    a = chroma_aberration(a, 1)
    a = grain(a, p["grain"], 101)
    a = vignette(a, p["vignette"], 800, 450, 1000, 620)
    a = soft_highlight_cap(a, 0.84)
    return IM(a)


def _coat_overlay(a: np.ndarray) -> np.ndarray:
    """在人台上补一件无字白羊毛外套（袖子/驳头/门襟/腰带/扣/右袖窿开线）。"""
    body = [(963, 260), (986, 265), (992, 286), (989, 310), (982, 332),
            (992, 372), (1006, 448), (1004, 461), (922, 461), (918, 448),
            (936, 372), (944, 332), (940, 310), (936, 286), (942, 265)]
    sleeve_l = [(941, 265), (929, 281), (921, 322), (916, 392), (916, 425),
                (930, 427), (934, 360), (938, 302), (941, 282)]
    sleeve_r = [(985, 265), (997, 281), (1005, 322), (1010, 392), (1010, 425),
                (996, 427), (992, 360), (988, 302), (985, 282)]
    collar = [(948, 249), (978, 249), (982, 265), (944, 265)]
    m_body = poly_mask(W, H, body, 0.9)
    m_sleeve = np.maximum(poly_mask(W, H, sleeve_l, 0.9), poly_mask(W, H, sleeve_r, 0.9))
    m_collar = poly_mask(W, H, collar, 0.8)
    m = np.maximum(np.maximum(m_body, m_sleeve), m_collar)

    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    warm = np.clip((962 - xx) / 50.0, 0, 1)
    cool = np.clip((xx - 966) / 50.0, 0, 1)
    shade = 0.455 + 0.085 * warm - 0.030 * cool
    # 上亮下暗 + 胸/腰/摆的软阴影
    shade = shade + 0.030 * np.clip((320 - yy) / 80.0, 0, 1) - 0.035 * np.clip((yy - 400) / 60.0, 0, 1)
    shade = shade - 0.045 * radial(W, H, 963, 300, 34, 22, 0.7)
    shade = shade - 0.035 * radial(W, H, 963, 336, 26, 12, 0.6)
    fold = (1.0 + 0.055 * np.sin((xx - 934) / 4.6 + yy / 75.0)
            + 0.030 * np.sin(yy / 7.8 + 0.9)
            + 0.014 * np.sin((xx - 960) / 2.3))
    n = noise_field(W, H, 77, (2, 5, 13)) - 0.5
    # 取底片白裙的高频纹理，让外套有真实织物颗粒
    base_g = luma(a)
    hp = base_g - gauss(base_g, 2.2)
    rgb = np.stack([shade * 0.962, shade * 0.988, shade * 1.005], -1) * fold[..., None]
    rgb = rgb + n[..., None] * 0.022 + hp[..., None] * 0.55
    rgb[..., 0] += warm * 0.045 + cool * 0.002
    rgb[..., 1] += warm * 0.018 + cool * 0.022
    rgb[..., 2] += cool * 0.048 - warm * 0.004

    # 领口 / 腋下 / 下摆接触阴影
    occ = 1.0 - 0.42 * radial(W, H, 963, 260, 24, 12, 0.5)
    occ = occ * (1.0 - 0.26 * np.clip((yy - 445) / 16.0, 0, 1))
    under = np.exp(-(((xx - 941) / 6.0) ** 2) - (((yy - 322) / 34.0) ** 2))
    under += np.exp(-(((xx - 985) / 6.0) ** 2) - (((yy - 322) / 34.0) ** 2))
    occ = occ * (1.0 - 0.34 * np.clip(under, 0, 1))
    rgb = np.clip(rgb * occ[..., None], 0, 1)

    # 外套先压出边缘暗影，再合成
    halo = np.clip(gauss(m, 2.5) - m, 0, 1)
    a = a * (1 - 0.30 * halo[..., None])
    a = a * (1 - m[..., None]) + rgb * m[..., None]

    # 缝线 / 驳头 / 腰带 / 扣子（4x 抗锯齿）
    ss = 4
    layer = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    def L(pts, col, w):
        d.line([(x * ss, y * ss) for x, y in pts], fill=col, width=max(1, int(round(w * ss))))

    seam = (30, 35, 37, 110)
    hi = (228, 230, 222, 60)
    L([(963, 270), (961, 330), (960, 458)], seam, 0.9)
    L([(963, 270), (948, 300), (954, 318)], seam, 0.9)
    L([(963, 270), (978, 300), (972, 318)], seam, 0.9)
    L([(954, 318), (952, 458)], seam, 0.6)
    L([(972, 318), (971, 458)], seam, 0.6)
    # 腰带
    L([(944, 331), (982, 331)], (26, 31, 33, 165), 1.5)
    L([(944, 336), (982, 336)], (26, 31, 33, 135), 1.0)
    L([(944, 331), (982, 331)], (200, 203, 196, 45), 0.5)
    # 口袋
    L([(933, 371), (951, 371)], seam, 0.8)
    L([(975, 371), (993, 371)], seam, 0.8)
    L([(916, 421), (931, 423)], seam, 0.9)
    L([(996, 421), (1010, 423)], seam, 0.9)
    # 门襟高光
    L([(963, 272), (962, 458)], hi, 0.35)
    for by in (352, 382, 412):
        d.ellipse(((963 - 2.0) * ss, (by - 2.0) * ss, (963 + 2.0) * ss, (by + 2.0) * ss),
                  fill=(24, 28, 30, 215))
    # 右袖窿开线
    L([(989, 284), (991, 296), (992, 306)], (14, 18, 20, 235), 1.5)
    L([(988, 285), (990, 297), (991, 307)], (170, 174, 170, 115), 0.5)
    arr = np.asarray(layer.resize((W, H), Image.LANCZOS), np.float32) / 255.0
    ma = arr[..., 3] * m
    a = a * (1 - ma[..., None]) + arr[..., :3] * ma[..., None]

    # 左暖右冷轮廓
    gx = np.gradient(gauss(m, 1.2), axis=1)
    a = screen(a, np.array([0.55, 0.30, 0.12])[None, None, :] *
               np.clip(gx, 0, 1)[..., None] * 0.32)
    a = screen(a, np.array([0.20, 0.36, 0.40])[None, None, :] *
               np.clip(-gx, 0, 1)[..., None] * 0.78)
    gy = np.gradient(gauss(m, 1.2), axis=0)
    a = screen(a, np.array([0.30, 0.46, 0.50])[None, None, :] *
               np.clip(gy, 0, 1)[..., None] * 0.40)
    return a


def _draw_threads(d: ImageDraw.ImageDraw, ss: int, S):
    """袖窿开线、垂线、地面散线（超采样坐标）。"""
    def P_(x, y):
        return (x * ss, y * ss)

    # 袖窿缺口（深色内里 + 磨白边）
    d.line([P_(989, 286), P_(991, 298), P_(992, 308)], fill=(14, 17, 18, 235), width=3 * ss)
    d.line([P_(988, 287), P_(990, 299), P_(991, 309)], fill=(168, 172, 167, 150), width=ss)
    # 断线：从袖窿垂到身侧，带一点弯
    d.line([P_(992, 306), P_(997, 330), P_(995, 352), P_(1001, 372), P_(999, 390)],
           fill=(5, 7, 8, 200), width=2 * ss)
    d.line([P_(992, 305), P_(996, 329), P_(994, 351), P_(1000, 371), P_(998, 389)],
           fill=(209, 214, 206, 235), width=ss // 2 + 1)
    # 线头分叉
    d.line([P_(999, 390), P_(1004, 396)], fill=(196, 201, 194, 200), width=ss // 2)
    d.line([P_(999, 390), P_(995, 397)], fill=(196, 201, 194, 170), width=ss // 2)
    # 第二根短线
    d.line([P_(986, 300), P_(980, 318), P_(982, 330)], fill=(8, 10, 11, 190), width=2 * ss)
    d.line([P_(986, 299), P_(981, 317), P_(983, 329)], fill=(184, 190, 184, 210), width=1)

    # 地面散线：短线 + 弯 + 线头
    floor_threads = [
        [(936, 682), (960, 690), (982, 686), (1006, 695)],
        [(898, 726), (922, 733), (942, 728), (958, 738)],
        [(1004, 648), (1024, 660), (1046, 656), (1068, 666)],
        [(840, 704), (858, 712), (876, 708), (888, 716)],
        [(972, 752), (996, 760), (1024, 756)],
        [(762, 678), (782, 685), (798, 681)],
        [(1050, 720), (1068, 728), (1086, 724)],
    ]
    for pts in floor_threads:
        sh = [(x + 1.2, y + 1.6) for x, y in pts]
        d.line([P_(*q) for q in sh], fill=(4, 6, 7, 170), width=2 * ss)
        d.line([P_(*q) for q in pts], fill=(198, 205, 197, 215), width=ss // 2 + 1)
        x, y = pts[-1]
        d.line([P_(x, y), P_(x + 2.5, y - 3.5)], fill=(188, 195, 188, 170), width=ss // 2)
    # 两个小线圈，读作线团
    d.arc((P_(956, 724), P_(968, 736)), 20, 330, fill=(190, 197, 190, 190), width=ss // 2 + 1)
    d.arc((P_(1052, 748), P_(1064, 760)), 30, 300, fill=(184, 191, 184, 170), width=ss // 2)


def _draw_fg_rack(d: ImageDraw.ImageDraw, ss: int, S):
    """前景衣架：横杆 + 钩 + 四件深色衣物（之后整体虚焦）。"""
    def P_(x, y):
        return (x * ss, y * ss)

    # 横杆 + 高光 + 竖杆
    d.line([P_(140, 100), P_(690, 62)], fill=(7, 10, 12, 255), width=6 * ss)
    d.line([P_(140, 97), P_(690, 59)], fill=(48, 66, 72, 150), width=ss)
    d.line([P_(144, 100), P_(138, 2)], fill=(5, 8, 10, 255), width=5 * ss)
    d.line([P_(146, 100), P_(140, 2)], fill=(36, 50, 55, 110), width=ss)

    # (cx, top, width, length, kind)
    items = [
        (228, 112, 96, 158, 0),   # 长大衣
        (330, 104, 74, 120, 1),   # 连衣裙
        (428, 96, 108, 182, 0),   # 大衣
        (548, 84, 86, 146, 2),    # 短夹克
    ]
    for i, (cx, top, wid, hei, kind) in enumerate(items):
        # 挂钩
        d.arc((P_(cx - 14, top - 30), P_(cx + 14, top)), 200, 520,
              fill=(9, 12, 14, 255), width=2 * ss)
        d.line([P_(cx, top - 2), P_(cx, top + 18)], fill=(9, 12, 14, 255), width=2 * ss)
        # 衣架三角
        d.line([P_(cx, top + 4), P_(cx - wid * 0.34, top + 22)], fill=(14, 18, 20, 240), width=2 * ss)
        d.line([P_(cx, top + 4), P_(cx + wid * 0.34, top + 22)], fill=(14, 18, 20, 240), width=2 * ss)

        sh = top + 20
        if kind == 0:
            body = [(cx, sh - 4), (cx + wid * 0.40, sh + 8), (cx + wid * 0.44, sh + 34),
                    (cx + wid * 0.40, sh + hei), (cx - wid * 0.38, sh + hei + 6),
                    (cx - wid * 0.44, sh + 32), (cx - wid * 0.42, sh + 10)]
            # 袖子
            d.polygon([P_(cx - wid * 0.40, sh + 10), P_(cx - wid * 0.52, sh + 54),
                       P_(cx - wid * 0.50, sh + 128), P_(cx - wid * 0.40, sh + 132),
                       P_(cx - wid * 0.36, sh + 50)], fill=(11, 16, 19, 255))
            d.polygon([P_(cx + wid * 0.40, sh + 8), P_(cx + wid * 0.52, sh + 54),
                       P_(cx + wid * 0.50, sh + 128), P_(cx + wid * 0.40, sh + 132),
                       P_(cx + wid * 0.36, sh + 50)], fill=(8, 12, 15, 255))
        elif kind == 1:
            body = [(cx, sh - 4), (cx + wid * 0.36, sh + 8), (cx + wid * 0.24, sh + 40),
                    (cx + wid * 0.40, sh + hei), (cx - wid * 0.38, sh + hei + 4),
                    (cx - wid * 0.24, sh + 40), (cx - wid * 0.36, sh + 8)]
        else:
            body = [(cx, sh - 4), (cx + wid * 0.42, sh + 8), (cx + wid * 0.34, sh + 20),
                    (cx + wid * 0.38, sh + hei), (cx - wid * 0.34, sh + hei + 3),
                    (cx - wid * 0.40, sh + 22), (cx - wid * 0.44, sh + 8)]
        d.polygon([P_(*q) for q in body], fill=(12, 17, 20, 255))
        # 内层更深的褶
        for k in range(3):
            fx = cx - wid * 0.24 + k * wid * 0.20
            d.line([P_(fx, sh + 26), P_(fx + 2.5, sh + hei - 12)],
                   fill=(4, 7, 9, 170), width=2 * ss)
        # 肩/领口冷轮廓
        d.line([P_(cx - wid * 0.36, sh + 10), P_(cx, sh - 3), P_(cx + wid * 0.38, sh + 10)],
               fill=(64, 84, 90, 110), width=ss)
        # 右侧压暗
        d.line([P_(cx + wid * 0.30, sh + 20), P_(cx + wid * 0.34, sh + hei)],
               fill=(2, 4, 5, 190), width=3 * ss)



# ----------------------------------------------------------------------------
# S05 · 18:42 出库台
# ----------------------------------------------------------------------------
S05_VP = (900, 478)


def _metal_tube(d, ss, p1, p2, w, base=(96, 110, 116), hi=(182, 198, 202)):
    x1, y1 = p1
    x2, y2 = p2
    dx, dy = x2 - x1, y2 - y1
    ln = max((dx * dx + dy * dy) ** 0.5, 1e-3)
    nx, ny = -dy / ln, dx / ln
    for off, col, ww in [(-w * 0.34, (18, 23, 25), w),
                         (0.0, base, w * 0.72),
                         (-w * 0.16, hi, w * 0.24)]:
        d.line([((x1 + nx * off) * ss, (y1 + ny * off) * ss),
                ((x2 + nx * off) * ss, (y2 + ny * off) * ss)],
               fill=col + (255,), width=max(1, int(ww * ss)))


def _s05_textures():
    """从现有后台底片取地面/金属的高频纹理（只取纹理，不拷剧情内容）。"""
    bs = A(Image.open(ASSETS / "scene-backstage.webp").convert("RGB").resize((W, H), Image.LANCZOS))
    floor = luma(bs[600:760, 700:1200])
    metal = luma(bs[520:650, 1160:1360])
    wall = luma(bs[0:220, 1120:1500])
    return floor, metal, wall


_S05TEX = None


def _tex():
    global _S05TEX
    if _S05TEX is None:
        _S05TEX = _s05_textures()
    return _S05TEX


def _s05_ceiling():
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    n = noise_field(W, H, 561, (3, 9, 27, 81))
    base = 0.062 + (n - 0.5) * 0.022
    rib = 0.5 - 0.5 * np.cos((yy - 0.0) / 11.0 * 2 * np.pi)
    base = base + 0.010 * rib
    out = np.zeros((H, W, 3), np.float32)
    out[..., 0] = base * 0.92
    out[..., 1] = base * 0.98
    out[..., 2] = base
    # 横向钢梁
    for y0, y1, tone in [(84, 106, 0.115), (122, 138, 0.100)]:
        m = rect_mask(W, H, (0, y0, 1600, y1), 0.7)
        beam = np.zeros((H, W, 3), np.float32)
        beam[:] = np.array([tone, tone * 1.14, tone * 1.2])
        beam *= (0.55 + 0.45 * np.exp(-((yy - (y0 + 4)) / 3.0) ** 2))[..., None]
        out = put(out, beam, m)
        out = screen(out, np.array([0.06, 0.08, 0.09])[None, None, :] *
                     rect_mask(W, H, (0, y1 - 2, 1600, y1), 0.5)[..., None] * 0.6)
    # 竖向吊杆
    for x in (300, 860, 1420):
        v = rect_mask(W, H, (x - 3, 0, x + 3, 140), 0.6)
        out = put(out, np.array([0.055, 0.065, 0.07])[None, None, :] * np.ones((1, 1, 3)), v)
    # 线性高天灯：金属罩 + 冷白灯管
    for x0, x1, cy in [(432, 648, 132), (1008, 1224, 142)]:
        rod1 = rect_mask(W, H, (x0 + 24, 0, x0 + 28, cy - 16), 0.4)
        rod2 = rect_mask(W, H, (x1 - 28, 0, x1 - 24, cy - 16), 0.4)
        out = put(out, np.array([0.07, 0.08, 0.085])[None, None, :] * np.ones((1, 1, 3)), np.clip(rod1 + rod2, 0, 1))
        shade = [(x0 - 6, cy - 18), (x1 + 6, cy - 18), (x1 - 6, cy), (x0 + 6, cy)]
        mm = poly_mask(W, H, shade, 0.5)
        shade_img = np.zeros((H, W, 3), np.float32)
        shade_img[:] = np.array([0.16, 0.175, 0.182])
        shade_img *= (0.5 + 0.5 * np.clip((cy - yy) / 18.0, 0, 1))[..., None]
        out = put(out, shade_img, mm)
        out = screen(out, np.array([0.30, 0.36, 0.38])[None, None, :] *
                     rect_mask(W, H, (x0, cy - 18, x1, cy - 16), 0.5)[..., None] * 0.6)
        tube = rect_mask(W, H, (x0 + 6, cy, x1 - 6, cy + 7), 0.7)
        out = screen(out, np.array([0.95, 1.0, 1.0])[None, None, :] * tube[..., None] * 0.95)
    # 天花板只覆盖顶部，以下与墙交接
    top = rect_mask(W, H, (0, 0, 1600, 142), 1.2)
    a = out * top[..., None]
    return a


def _s05_wall():
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    floor_t, metal_t, wall_t = _tex()
    n = noise_field(W, H, 501, (4, 12, 36, 108, 320))
    wt = np.asarray(Image.fromarray((wall_t * 255).astype(np.uint8)).resize((W, H), Image.BICUBIC),
                    np.float32) / 255.0
    wall = np.zeros((H, W, 3), np.float32)
    wall[..., 0] = 0.108 + (n - 0.5) * 0.060 + (wt - 0.5) * 0.035
    wall[..., 1] = 0.132 + (n - 0.5) * 0.065 + (wt - 0.5) * 0.038
    wall[..., 2] = 0.143 + (n - 0.5) * 0.070 + (wt - 0.5) * 0.040
    st = noise_field(W, H, 502, (2, 6, 18, 60))
    streak = np.clip(1.0 - np.abs((xx - 600) / 900.0), 0, 1) * (0.5 + 0.5 * np.sin(xx / 37.0))
    wall *= (1.0 - 0.20 * st * streak)[..., None]
    base = np.clip((yy - 500) / 56.0, 0, 1)
    wall *= (1.0 - 0.38 * base)[..., None]

    # 高窗：深蓝 dusk 玻璃 + 室内反光
    win = rect_mask(W, H, (38, 150, 196, 330), 1.6)
    mull = (rect_mask(W, H, (112, 150, 120, 330), 0.8) +
            rect_mask(W, H, (38, 238, 196, 246), 0.8))
    win = win * (1 - np.clip(mull, 0, 1) * 0.85)
    glass = np.zeros((H, W, 3), np.float32)
    gv = np.clip((yy - 96) / 190.0, 0, 1)
    glass[..., 0] = 0.090 + 0.070 * gv + 0.012 * (n - 0.5)
    glass[..., 1] = 0.150 + 0.110 * gv + 0.014 * (n - 0.5)
    glass[..., 2] = 0.190 + 0.140 * gv + 0.016 * (n - 0.5)
    refl = np.clip(1 - np.abs((xx - 70) - (yy - 100) * 0.35) / 26.0, 0, 1) * 0.05
    glass += refl[..., None]
    wall = put(wall, glass, win * 0.95)
    frame = np.zeros((H, W), np.float32)
    for box in [(30, 142, 204, 153), (30, 328, 204, 339), (30, 142, 41, 339), (193, 142, 204, 339)]:
        frame += rect_mask(W, H, box, 0.8)
    frame = np.clip(frame, 0, 1)
    wall = put(wall, np.array([0.055, 0.068, 0.075])[None, None, :] * np.ones((1, 1, 3)), frame * 0.95)

    # 竖向线管 + 接线盒（无字）
    pipe = rect_mask(W, H, (244, 150, 256, 560), 0.8)
    pipe_hl = rect_mask(W, H, (245, 62, 249, 560), 0.8)
    wall = put(wall, np.array([0.10, 0.115, 0.12])[None, None, :] * np.ones((1, 1, 3)), pipe)
    wall = screen(wall, np.array([0.10, 0.13, 0.14])[None, None, :] * pipe_hl[..., None] * 0.7)
    jb = rect_mask(W, H, (262, 330, 316, 390), 1.0)
    wall = put(wall, np.array([0.085, 0.098, 0.102])[None, None, :] * np.ones((1, 1, 3)), jb)
    wall = screen(wall, np.array([0.07, 0.09, 0.10])[None, None, :] *
                  rect_mask(W, H, (262, 330, 316, 334), 0.6)[..., None] * 0.8)
    return wall


def _s05_shutter():
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    floor_t, metal_t, wall_t = _tex()
    mt = np.asarray(Image.fromarray((metal_t * 255).astype(np.uint8)).resize((W, H), Image.BICUBIC),
                    np.float32) / 255.0
    n = noise_field(W, H, 511, (3, 9, 28, 84, 240))
    mod = (yy - 164.0) % 15.0
    slat = (0.5 - 0.5 * np.cos(mod / 15.0 * 2 * np.pi))
    base = 0.085 + 0.080 * slat
    base += 0.080 * np.exp(-((mod - 1.0) / 0.9) ** 2)
    base -= 0.042 * np.exp(-((mod - 13.4) / 1.7) ** 2)
    base += (n - 0.5) * 0.045 + (mt - 0.5) * 0.045
    grime = noise_field(W, H, 512, (3, 10, 30, 90))
    base *= (1.0 - 0.42 * grime * np.clip((xx - 380) / 1220.0, 0, 1))
    for gx0, gw in [(690, 26), (960, 42), (1210, 18), (1430, 30)]:
        base *= (1.0 - 0.09 * np.exp(-((xx - gx0) / gw) ** 2))
    # 顶部冷光 / 底部钠光渗色
    base += 0.105 * np.clip((280 - yy) / 280.0, 0, 1) ** 1.2
    base += 0.020 * np.clip(1 - np.abs(xx - 900) / 500.0, 0, 1) * np.clip((yy - 300) / 240.0, 0, 1)
    rust = np.clip((yy - 470) / 70.0, 0, 1) * smoothstep(noise_field(W, H, 513, (6, 18, 50)), 0.50, 0.80)
    sh = np.zeros((H, W, 3), np.float32)
    sh[..., 0] = base * 1.00 + rust * 0.060
    sh[..., 1] = base * 0.980 + rust * 0.022
    sh[..., 2] = base * 0.955 - rust * 0.018
    warm_bottom = np.clip((yy - 440) / 100.0, 0, 1) ** 1.4 * (0.55 + 0.45 * np.exp(-((xx - 980) / 520.0) ** 2))
    sh[..., 0] += warm_bottom * 0.055
    sh[..., 1] += warm_bottom * 0.022
    sh[..., 2] -= warm_bottom * 0.012
    housing_shadow = np.clip(1 - np.abs(yy - 182) / 20.0, 0, 1) * 0.45
    sh *= (1 - housing_shadow[..., None])
    # 大块凹陷 / 斜向投影
    sh *= (1 - radial(W, H, 820, 320, 240, 150, 1.0)[..., None] * 0.13)
    sh *= (1 - np.exp(-((xx - 1180) / 320.0) ** 2)[..., None] * 0.05)
    area = rect_mask(W, H, (380, 160, 1600, 540), 1.8)
    out = np.zeros((H, W, 3), np.float32)
    out[:] = np.array([0.045, 0.052, 0.056])
    out = put(out, sh, area)
    # 卷帘盒
    box = rect_mask(W, H, (360, 140, 1600, 166), 1.0)
    box_img = np.zeros((H, W, 3), np.float32)
    box_img[:] = np.array([0.070, 0.080, 0.086])
    box_img *= (0.75 + 0.25 * np.clip((yy - 62) / 46.0, 0, 1))[..., None]
    out = put(out, box_img, box)
    # 导轨 + 螺栓
    for x0, x1 in [(366, 392), (1588, 1600)]:
        rail = rect_mask(W, H, (x0, 146, x1, 556), 0.9)
        rail_img = np.zeros((H, W, 3), np.float32)
        rail_img[:] = np.array([0.105, 0.120, 0.126])
        rail_img *= (0.65 + 0.35 * np.exp(-((xx - (x0 + x1) / 2) / 7.0) ** 2))[..., None]
        out = put(out, rail_img, rail)
    # 卷帘底边（暗金属）+ 钠光上缘
    edge = rect_mask(W, H, (384, 528, 1600, 541), 0.7)
    out = put(out, np.array([0.035, 0.040, 0.042])[None, None, :] * np.ones((1, 1, 3)), edge)
    rim = np.clip(1 - np.abs(yy - 535) / 4.0, 0, 1) * np.clip((xx - 384) / 30.0, 0, 1)
    out = screen(out, np.array([0.55, 0.30, 0.13])[None, None, :] * rim[..., None] * 0.55)

    # 手拉链条（无字）
    chain = Image.new("L", (W, H), 0)
    dch = ImageDraw.Draw(chain)
    for i in range(0, 42):
        cy = 180 + i * 9.2
        dch.ellipse((410 - 3, cy - 2, 410 + 3, cy + 2), outline=170, width=1)
    chain = chain.filter(ImageFilter.GaussianBlur(0.4))
    out = screen(out, np.array([0.13, 0.15, 0.15])[None, None, :] *
                 (np.asarray(chain, np.float32) / 255.0)[..., None] * 0.55)

    gy = np.clip(1.0 - np.abs(yy - 548) / 8.0, 0, 1)
    gx = np.clip(1.0 - np.abs(xx - 980) / 660.0, 0, 1) ** 0.35
    gap = gy * gx * np.clip((xx - 380) / 20.0, 0, 1)
    sodium = np.array([1.0, 0.66, 0.30], np.float32)
    out = screen(out, sodium[None, None, :] * gap[..., None] * 1.15)
    return out, gap


def _s05_floor():
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    floor_t, metal_t, wall_t = _tex()
    z = 700.0 / np.maximum(yy - 556.0, 1.0)
    u = ((xx - S05_VP[0]) * z * 0.00155 + 0.5) % 1.0
    v = ((z * 0.00125) + 0.17) % 1.0
    src = noise_field(1024, 1024, 521, (2, 5, 15, 45, 135))
    src2 = noise_field(1024, 1024, 522, (3, 9, 27))
    from scipy.ndimage import map_coordinates
    coords = np.stack([v * 1023.0, u * 1023.0])
    tex = map_coordinates(src, coords, order=1, mode="wrap")
    tex2 = map_coordinates(src2, coords, order=1, mode="wrap")
    # 实拍地面高频
    ft = np.asarray(Image.fromarray((floor_t * 255).astype(np.uint8)).resize((1024, 1024), Image.BICUBIC),
                    np.float32) / 255.0
    ftex = map_coordinates(ft, coords, order=1, mode="reflect")
    floor = np.zeros((H, W, 3), np.float32)
    base = 0.135 + 0.055 * (tex - 0.5) + 0.022 * (tex2 - 0.5) + 0.038 * (ftex - 0.5)
    floor[..., 0] = base * 0.93
    floor[..., 1] = base * 1.00
    floor[..., 2] = base * 1.04
    stain = smoothstep(noise_field(W, H, 523, (20, 60, 180)), 0.58, 0.82)
    floor *= (1 - 0.28 * stain)[..., None]
    tire = np.exp(-((xx - 760) / 110.0) ** 2) * np.clip((yy - 600) / 260.0, 0, 1)
    tire += np.exp(-((xx - 1100) / 90.0) ** 2) * np.clip((yy - 620) / 260.0, 0, 1)
    floor *= (1 - 0.18 * np.clip(tire, 0, 1))[..., None]
    fm = np.clip((yy - 556) / 14.0, 0, 1)
    out = floor * fm[..., None] + np.array([0.030, 0.037, 0.040]) * (1 - fm[..., None])

    # 地面排水格栅（无字）
    grate = rect_mask(W, H, (714, 636, 828, 672), 1.0)
    grate_img = np.zeros((H, W, 3), np.float32)
    grate_img[:] = np.array([0.030, 0.035, 0.037])
    out = put(out, grate_img, grate * 0.9)
    for gx in range(720, 828, 9):
        bar = rect_mask(W, H, (gx, 638, gx + 2, 670), 0.4)
        out = screen(out, np.array([0.10, 0.12, 0.12])[None, None, :] * bar[..., None] * 0.5)
    return out


def _s05_tape(a):
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for bx, tx in [(470, 812), (1060, 986)]:
        d.polygon([(bx - 12, 900), (bx + 12, 900), (tx + 4, 560), (tx - 4, 560)],
                  fill=(150, 128, 70, 175))
    d.polygon([(0, 762), (1600, 742), (1600, 758), (0, 782)], fill=(150, 128, 70, 160))
    d.polygon([(0, 838), (1600, 812), (1600, 824), (0, 852)], fill=(140, 120, 66, 105))
    arr = np.asarray(layer, np.float32) / 255.0
    wear = smoothstep(noise_field(W, H, 531, (4, 12, 36)), 0.22, 0.70)
    al = arr[..., 3] * (0.35 + 0.65 * wear) * np.clip((yy - 556) / 12.0, 0, 1)
    rgb = arr[..., :3] * (0.8 + 0.35 * np.clip((yy - 560) / 300.0, 0, 1))[..., None]
    return apply_layer(a, np.clip(rgb, 0, 1), al * 0.9)


def _c_lerp(c1, c2, t):
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(3))


def _grad_quad(d, ss, pts, c_top, c_bot, alpha=255, steps=10):
    """pts: tl,tr,br,bl（屏幕上）——竖向渐变填充。"""
    for i in range(steps):
        t0 = i / steps
        t1 = (i + 1) / steps
        tl = (pts[0][0], pts[0][1] + (pts[3][1] - pts[0][1]) * t0)
        tr = (pts[1][0], pts[1][1] + (pts[2][1] - pts[1][1]) * t0)
        bl = (pts[0][0], pts[0][1] + (pts[3][1] - pts[0][1]) * t1)
        br = (pts[1][0], pts[1][1] + (pts[2][1] - pts[1][1]) * t1)
        col = _c_lerp(c_top, c_bot, (t0 + t1) / 2)
        d.polygon([(tl[0] * ss, tl[1] * ss), (tr[0] * ss, tr[1] * ss),
                   (br[0] * ss, br[1] * ss), (bl[0] * ss, bl[1] * ss)],
                  fill=col + (alpha,))


def _s05_box(d, ss, x0, y0, x1, y1, dx, dy, tone=1.0, tape=True, label=False):
    cF_t = (int(122 * tone), int(96 * tone), int(64 * tone))
    cF_b = (int(78 * tone), int(59 * tone), int(39 * tone))
    cT_f = (int(132 * tone), int(105 * tone), int(72 * tone))
    cT_b = (int(152 * tone), int(123 * tone), int(87 * tone))
    cS_t = (int(72 * tone), int(55 * tone), int(37 * tone))
    cS_b = (int(48 * tone), int(36 * tone), int(25 * tone))
    _grad_quad(d, ss, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], cF_t, cF_b, 255, 12)
    _grad_quad(d, ss, [(x0, y0), (x1, y0), (x1 + dx, y0 - dy), (x0 + dx, y0 - dy)],
               cT_f, cT_b, 255, 8)
    _grad_quad(d, ss, [(x1, y0), (x1 + dx, y0 - dy), (x1 + dx, y1 - dy), (x1, y1)],
               cS_t, cS_b, 255, 8)
    # 棱边：顶部冷高光 / 底部暗
    d.line([(x0 * ss, y0 * ss), ((x1 + dx) * ss, (y0 - dy) * ss)],
           fill=(196, 170, 130, 120), width=ss)
    d.line([(x1 * ss, y0 * ss), ((x1 + dx) * ss, (y0 - dy) * ss)],
           fill=(210, 184, 142, 100), width=ss)
    d.line([(x0 * ss, y1 * ss), (x1 * ss, y1 * ss)], fill=(28, 21, 14, 200), width=ss)
    d.line([(x1 * ss, y0 * ss), (x1 * ss, y1 * ss)], fill=(44, 34, 22, 120), width=ss)
    # 封箱胶带
    if tape:
        mx = (x0 + x1) / 2
        _grad_quad(d, ss, [(mx - 9, y0), (mx + 9, y0), (mx + 9, y1), (mx - 9, y1)],
                   (158, 140, 104), (122, 106, 76), 135, 6)
        d.line([((mx - 8) * ss, y0 * ss), ((mx - 8) * ss, y1 * ss)],
               fill=(208, 190, 148, 70), width=ss)
        d.line([((mx + 8) * ss, y0 * ss), ((mx + 8) * ss, y1 * ss)],
               fill=(38, 31, 20, 80), width=ss)
        # 顶部横向胶带
        top_tape = [(x0 + 18, y0 - (dy * 18.0 / max(x1 - x0, 1))),
                    (x0 + 26, y0 - (dy * 26.0 / max(x1 - x0, 1))),
                    (x1 - 20, y0 - dy + 3), (x1 - 28, y0 - dy + 3)]
        d.polygon([(x * ss, y * ss) for x, y in top_tape], fill=(150, 132, 96, 90))
    # 纸箱翻盖接缝
    d.line([(x0 * ss, (y0 + (y1 - y0) * 0.26) * ss),
            (x1 * ss, (y0 + (y1 - y0) * 0.27) * ss)], fill=(54, 41, 26, 90), width=ss)
    # 纤维 / 磨损
    for i in range(5):
        yy0 = y0 + (y1 - y0) * (0.12 + 0.17 * i)
        d.line([((x0 + 8) * ss, yy0 * ss), ((x1 - 10) * ss, (yy0 + 1.2) * ss)],
               fill=(70, 55, 38, 26), width=ss)
    # 无字白色标签
    if label:
        lx0, ly0 = x0 + 14, y0 + 18
        d.polygon([(lx0 * ss, ly0 * ss), ((lx0 + 34) * ss, ly0 * ss),
                   ((lx0 + 34) * ss, (ly0 + 18) * ss), (lx0 * ss, (ly0 + 18) * ss)],
                  fill=(196, 190, 172, 215))
        d.line([(lx0 * ss, ly0 * ss), ((lx0 + 34) * ss, ly0 * ss)],
               fill=(232, 226, 208, 100), width=ss)


def _s05_pallet(d, ss, x0, x1, y0):
    # 顶部板条
    for i in range(3):
        px0 = x0 + i * 2
        y = y0 + i * 0.0
        d.polygon([(px0 * ss, y * ss), ((px0 + (x1 - x0) / 3 - 5) * ss, y * ss),
                   ((px0 + (x1 - x0) / 3 - 5) * ss, (y + 10) * ss), (px0 * ss, (y + 10) * ss)],
                  fill=(84, 66, 45, 235))
    # 纵梁
    for px in (x0 + 8, x1 - 22):
        d.polygon([(px * ss, (y0 + 10) * ss), ((px + 14) * ss, (y0 + 10) * ss),
                   ((px + 14) * ss, (y0 + 26) * ss), (px * ss, (y0 + 26) * ss)],
                  fill=(58, 45, 30, 245))
    # 底部板条
    d.polygon([(x0 * ss, (y0 + 26) * ss), (x1 * ss, (y0 + 26) * ss),
               (x1 * ss, (y0 + 34) * ss), (x0 * ss, (y0 + 34) * ss)],
              fill=(70, 54, 36, 245))
    d.line([(x0 * ss, (y0 + 26) * ss), (x1 * ss, (y0 + 26) * ss)],
           fill=(120, 98, 66, 90), width=ss)


def _mesh_shelf(d, ss, x0, x1, y_front, y_back, depth):
    # 台面
    d.polygon([(x0 * ss, y_front * ss), (x1 * ss, y_front * ss),
               ((x1 + depth) * ss, y_back * ss), ((x0 + depth) * ss, y_back * ss)],
              fill=(46, 56, 60, 235))
    # 网格
    for x in range(int(x0) + 10, int(x1), 16):
        d.line([(x * ss, y_front * ss), ((x + depth) * ss, y_back * ss)],
               fill=(112, 128, 132, 90), width=ss)
    d.line([(x0 * ss, y_front * ss), (x1 * ss, y_front * ss)],
           fill=(160, 176, 178, 140), width=ss)
    d.line([((x0 + depth) * ss, y_back * ss), ((x1 + depth) * ss, y_back * ss)],
           fill=(74, 86, 90, 140), width=ss)


def _s05_cart_draw(d: ImageDraw.ImageDraw, ss: int, S):
    xl, xr = 1194, 1440
    xbl, xbr = 1178, 1456
    top_y = 386
    top_b = 392
    shelf1, shelf1b = 552, 546
    shelf2, shelf2b = 662, 656
    depth = 16
    # 后框
    for p1, p2, w in [((xbl, top_b), (xbr, top_b), 7), ((xbl, top_b), (xbl, 714), 7),
                      ((xbr, top_b), (xbr, 714), 7), ((xbl, shelf1b), (xbr, shelf1b), 4),
                      ((xbl, shelf2b), (xbr, shelf2b), 4)]:
        _metal_tube(d, ss, p1, p2, w, base=(58, 68, 72), hi=(128, 142, 146))
    # 层板
    _mesh_shelf(d, ss, xbl, xbr, shelf1b, shelf1b + 4, 0)
    _mesh_shelf(d, ss, xbl, xbr, shelf2b, shelf2b + 4, 0)
    # 前框
    for p1, p2, w in [((xl, top_y), (xr, top_y), 9), ((xl, top_y), (xl, 722), 9),
                      ((xr, top_y), (xr, 722), 9), ((xl, shelf1), (xr, shelf1), 5),
                      ((xl, shelf2), (xr, shelf2), 5)]:
        _metal_tube(d, ss, p1, p2, w)
    for p1, p2 in [((xl, top_y), (xbl, top_b)), ((xr, top_y), (xbr, top_b))]:
        _metal_tube(d, ss, p1, p2, 6)
    # 交叉撑
    _metal_tube(d, ss, (xl + 6, 404), (xl + 6, 540), 3)
    _metal_tube(d, ss, (xr - 6, 404), (xr - 6, 540), 3)
    _metal_tube(d, ss, (xl + 8, 670), (xr - 8, 670), 3, base=(70, 82, 86), hi=(150, 164, 168))
    # 脚轮
    for wx, wy, rr in [(xl + 20, 724, 15), (xr - 20, 724, 15),
                       (xbl + 14, 716, 12), (xbr - 14, 716, 12)]:
        d.ellipse(((wx - rr) * ss, (wy - rr) * ss, (wx + rr) * ss, (wy + rr) * ss),
                  fill=(20, 24, 26, 255))
        d.ellipse(((wx - rr + 4) * ss, (wy - rr + 4) * ss, (wx + rr - 4) * ss, (wy + rr - 4) * ss),
                  fill=(58, 70, 76, 255))
        d.arc(((wx - rr + 6) * ss, (wy - rr + 6) * ss, (wx + rr - 6) * ss, (wy + rr - 6) * ss),
              20, 160, fill=(150, 168, 172, 130), width=ss)
    # 下层白坯布
    _grad_quad(d, ss, [(1214, 644), (1310, 638), (1338, 652), (1242, 658)],
               (182, 186, 178), (132, 138, 132), 255, 4)
    for k in range(3):
        d.line([((1218 + k * 30) * ss, 646 * ss), ((1318 + k * 24) * ss, 640 * ss)],
               fill=(106, 112, 108, 80), width=ss)
    # 右侧推手
    _metal_tube(d, ss, (xr + 2, 430), (xr + 26, 430), 5)
    _metal_tube(d, ss, (xr + 24, 430), (xr + 24, 500), 5)

    # ---- 透明袋 ----
    # 袋影
    d.polygon([(1236 * ss, 418 * ss), (1374 * ss, 416 * ss), (1370 * ss, 648 * ss),
               (1240 * ss, 650 * ss)], fill=(8, 10, 12, 90))
    # 挂钩 / 衣架
    _metal_tube(d, ss, (1305, 372), (1305, 398), 3, base=(148, 160, 164), hi=(226, 236, 238))
    d.arc((1294 * ss, 360 * ss, 1316 * ss, 380 * ss), 190, 520, fill=(178, 190, 194, 255), width=2 * ss)
    d.line([(1305 * ss, 398 * ss), (1266 * ss, 420 * ss)], fill=(176, 188, 192, 220), width=2 * ss)
    d.line([(1305 * ss, 398 * ss), (1346 * ss, 420 * ss)], fill=(176, 188, 192, 220), width=2 * ss)
    d.line([(1266 * ss, 420 * ss), (1346 * ss, 420 * ss)], fill=(150, 162, 166, 190), width=2 * ss)

    # 塑料袋体（半透明底）
    bag = [(1236, 412), (1374, 410), (1382, 598), (1360, 648), (1250, 652), (1226, 600)]
    d.polygon([(x * ss, y * ss) for x, y in bag], fill=(178, 202, 210, 48))
    d.line([(x * ss, y * ss) for x, y in bag] + [(bag[0][0] * ss, bag[0][1] * ss)],
           fill=(218, 234, 238, 150), width=ss)

    # 袋内白外套（B 版样品）
    coat = [(1258, 430), (1286, 424), (1314, 430), (1340, 446), (1346, 540),
            (1338, 606), (1310, 620), (1270, 618), (1248, 598), (1244, 512), (1248, 450)]
    d.polygon([(x * ss, y * ss) for x, y in coat], fill=(208, 212, 204, 245))
    # 左暗右亮
    d.polygon([(1258 * ss, 430 * ss), (1286 * ss, 424 * ss), (1284 * ss, 612 * ss),
               (1252 * ss, 598 * ss), (1248 * ss, 450 * ss)], fill=(170, 176, 170, 185))
    d.polygon([(1314 * ss, 430 * ss), (1340 * ss, 446 * ss), (1344 * ss, 542 * ss),
               (1336 * ss, 606 * ss), (1310 * ss, 618 * ss)], fill=(226, 230, 222, 190))
    # 领子 / 门襟 / 袖 / 褶
    d.line([(1298 * ss, 434 * ss), (1296 * ss, 614 * ss)], fill=(108, 116, 112, 160), width=ss)
    d.polygon([(1286 * ss, 424 * ss), (1298 * ss, 436 * ss), (1284 * ss, 456 * ss),
               (1276 * ss, 438 * ss)], fill=(186, 192, 186, 220))
    d.polygon([(1314 * ss, 430 * ss), (1298 * ss, 436 * ss), (1312 * ss, 456 * ss),
               (1320 * ss, 438 * ss)], fill=(212, 216, 210, 220))
    d.line([(1250 * ss, 456 * ss), (1242 * ss, 560 * ss)], fill=(104, 112, 108, 110), width=ss)
    d.line([(1342 * ss, 458 * ss), (1346 * ss, 560 * ss)], fill=(126, 134, 130, 90), width=ss)
    for k in range(4):
        d.line([((1254 + k * 22) * ss, 474 * ss), ((1252 + k * 22) * ss, 602 * ss)],
               fill=(126, 134, 130, 52), width=ss)
    d.line([(1252 * ss, 596 * ss), (1338 * ss, 604 * ss)], fill=(120, 128, 124, 60), width=ss)

    # B 吊牌（纯色块、无字）
    d.polygon([(1264 * ss, 466 * ss), (1306 * ss, 464 * ss),
               (1310 * ss, 534 * ss), (1268 * ss, 536 * ss)], fill=(78, 110, 118, 255))
    d.line([(1264 * ss, 466 * ss), (1306 * ss, 464 * ss), (1310 * ss, 534 * ss),
            (1268 * ss, 536 * ss), (1264 * ss, 466 * ss)],
           fill=(56, 76, 82, 255), width=ss)
    d.line([(1267 * ss, 468 * ss), (1269 * ss, 532 * ss)],
           fill=(196, 216, 220, 120), width=ss)
    d.polygon([(1268 * ss, 468 * ss), (1284 * ss, 467 * ss), (1285 * ss, 480 * ss),
               (1269 * ss, 481 * ss)], fill=(92, 116, 122, 255))
    d.ellipse((1271 * ss, 470 * ss, 1279 * ss, 478 * ss), fill=(24, 32, 34, 255))
    d.line([(1275 * ss, 470 * ss), (1298 * ss, 420 * ss)], fill=(218, 222, 214, 180), width=ss)
    d.polygon([(1269 * ss, 538 * ss), (1311 * ss, 536 * ss), (1313 * ss, 544 * ss),
               (1271 * ss, 546 * ss)], fill=(60, 68, 66, 90))

    # 红色退库牌（外挂、无字）——画在袋体之后，读作挂在袋外
    d.polygon([(1320 * ss, 432 * ss), (1366 * ss, 428 * ss),
               (1372 * ss, 490 * ss), (1326 * ss, 494 * ss)], fill=(196, 62, 46, 255))
    d.line([(1320 * ss, 432 * ss), (1366 * ss, 428 * ss), (1372 * ss, 490 * ss),
            (1326 * ss, 494 * ss), (1320 * ss, 432 * ss)],
           fill=(104, 28, 20, 255), width=ss)
    d.polygon([(1324 * ss, 434 * ss), (1339 * ss, 433 * ss), (1340 * ss, 446 * ss),
               (1325 * ss, 447 * ss)], fill=(226, 96, 76, 255))
    d.ellipse((1326 * ss, 436 * ss, 1335 * ss, 445 * ss), fill=(32, 22, 18, 255))
    d.line([(1331 * ss, 436 * ss), (1312 * ss, 410 * ss)], fill=(220, 212, 198, 180), width=ss)
    d.line([(1323 * ss, 436 * ss), (1328 * ss, 490 * ss)], fill=(246, 148, 126, 130), width=ss)
    d.polygon([(1324 * ss, 494 * ss), (1370 * ss, 490 * ss), (1372 * ss, 498 * ss),
               (1326 * ss, 502 * ss)], fill=(80, 20, 14, 90))

    # 塑料高光 / 褶（最后，压在衣与牌上，销售“透明袋”）
    for pts, w, al in [
        ([(1242, 424), (1236, 520), (1248, 632)], 3, 105),
        ([(1366, 420), (1372, 520), (1356, 640)], 2, 90),
        ([(1258, 472), (1252, 548), (1260, 606)], 1, 60),
        ([(1320, 448), (1334, 520), (1322, 590)], 1, 45),
        ([(1274, 440), (1300, 470), (1290, 610)], 1, 35),
    ]:
        d.line([(x * ss, y * ss) for x, y in pts], fill=(236, 246, 248, al), width=w * ss)
    d.arc((1240 * ss, 406 * ss, 1366 * ss, 446 * ss), 200, 340,
          fill=(236, 246, 248, 110), width=ss)
    d.line([(1250 * ss, 640 * ss), (1352 * ss, 636 * ss)],
           fill=(222, 234, 236, 70), width=2 * ss)
    for dx, dy in [(1264, 500), (1284, 556), (1338, 486), (1316, 610), (1350, 570)]:
        d.ellipse(((dx - 1.2) * ss, (dy - 1.8) * ss, (dx + 1.2) * ss, (dy + 0.6) * ss),
                  fill=(240, 248, 250, 110))

def _s05_props(a):
    ss = 2
    # 投影（先落在地面上，再压道具）
    cast = Image.new("L", (W, H), 0)
    dc = ImageDraw.Draw(cast)
    for pts in [
        [(6, 700), (200, 700), (250, 900), (0, 900)],
        [(1010, 705), (1180, 705), (1220, 900), (960, 900)],
        [(1170, 724), (1466, 724), (1540, 900), (1110, 900)],
    ]:
        dc.polygon(pts, fill=150)
    cast = cast.filter(ImageFilter.GaussianBlur(24))
    a = a * (1 - 0.42 * (np.asarray(cast, np.float32) / 255.0)[..., None])

    rgb, al = draw_layer(W, H, ss, lambda d, ss_, S: (
        _s05_pallet(d, ss, 18, 190, 702),
        _s05_box(d, ss, 30, 552, 176, 702, 28, 26, 0.94, True, True),
        _s05_box(d, ss, 48, 458, 166, 552, 26, 24, 1.04, True, False),
        _s05_box(d, ss, 1032, 578, 1168, 708, 24, 22, 0.90, True, False),
    ), 0.45)
    a = apply_layer(a, rgb, al)

    rgb2, al2 = draw_layer(W, H, ss, lambda d, ss_, S: _s05_cart_draw(d, ss, S), 0.5)
    a = apply_layer(a, rgb2, al2)

    # 湿地面倒影（把道具层翻转、压暗后 screen 回地面）
    def refl(a, lrgb, lal, box, strength=0.16):
        x0, y0, x1, y1 = box
        reg = lrgb[y0:y1, x0:x1][::-1]
        ra = lal[y0:y1, x0:x1][::-1]
        h = min(y1 - y0, H - y1)
        dest = np.zeros((H, W, 3), np.float32)
        dalpha = np.zeros((H, W), np.float32)
        dest[y1:y1 + h, x0:x1] = reg[:h]
        dalpha[y1:y1 + h, x0:x1] = ra[:h]
        fade = np.clip(1.0 - np.arange(h, dtype=np.float32) / max(h, 1), 0, 1) ** 1.8
        dalpha[y1:y1 + h, x0:x1] *= fade[:, None]
        ym = np.zeros((H, W), np.float32)
        ym[y1:, :] = 1
        return screen(a, dest * (dalpha * strength)[..., None] * ym[..., None])

    a = refl(a, rgb2, al2, (1140, 360, 1490, 730), 0.22)
    a = refl(a, rgb, al, (0, 440, 220, 700), 0.14)
    a = refl(a, rgb, al, (1000, 560, 1200, 708), 0.12)

    # 接触阴影
    sh = Image.new("L", (W, H), 0)
    ds = ImageDraw.Draw(sh)
    for cx, cy, rx, ry in [(108, 704, 100, 14), (1100, 710, 86, 12), (1320, 728, 160, 18)]:
        ds.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=180)
    sh = sh.filter(ImageFilter.GaussianBlur(14))
    a = a * (1 - 0.55 * (np.asarray(sh, np.float32) / 255.0)[..., None])
    return a

def _s05_gap_base(a):
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    sodium = np.array([1.0, 0.62, 0.26], np.float32)
    hot = np.array([1.0, 0.88, 0.66], np.float32)
    cold = np.array([0.76, 0.90, 0.96], np.float32)
    # 门缝：亮芯 + 橙边
    band = np.clip(1 - np.abs(yy - 550) / 14.0, 0, 1) ** 1.7
    band *= np.clip(1 - np.abs(xx - 980) / 690.0, 0, 1) ** 0.22
    band *= np.clip((xx - 380) / 26.0, 0, 1)
    a = screen(a, sodium[None, None, :] * band[..., None] * 1.10)
    a = screen(a, hot[None, None, :] * (band ** 4)[..., None] * 0.40)
    a = screen(a, sodium[None, None, :] * gauss(band, 5.0)[..., None] * 0.30)
    # 门缝在金属底边的反射（上缘）
    rim = np.clip(1 - np.abs(yy - 537) / 3.0, 0, 1) * np.clip(1 - np.abs(xx - 980) / 700.0, 0, 1)
    a = screen(a, sodium[None, None, :] * rim[..., None] * 0.55)
    # 地面钠光池
    pool = np.clip((yy - 556) / 344.0, 0, 1) ** 1.7
    pool *= np.exp(-((xx - 1000) / 500.0) ** 2) * 0.92 + 0.08
    pool *= np.clip(1 - np.abs(xx - 980) / 760.0, 0, 1)
    a = screen(a, sodium[None, None, :] * pool[..., None] * 0.36)
    # 湿地面：门缝镜面拉丝
    refl = np.exp(-((xx - 1000) / 130.0) ** 2) * np.clip((yy - 560) / 300.0, 0, 1) ** 1.15
    a = screen(a, sodium[None, None, :] * refl[..., None] * 0.62)
    # 湿地面横向水光
    sheen = np.exp(-((yy - 640) / 80.0) ** 2) * np.clip(1 - np.abs(xx - 900) / 700.0, 0, 1)
    a = screen(a, sodium[None, None, :] * sheen[..., None] * 0.06)
    # 门槛钢板：压暗，靠门缝一侧留暖边
    thr = rect_mask(W, H, (380, 556, 1600, 572), 1.2)
    a = a * (1 - 0.55 * thr[..., None])
    a = screen(a, sodium[None, None, :] * rect_mask(W, H, (380, 556, 1600, 560), 0.8)[..., None] * 0.28)
    return a


def _s05_light(a, gap):
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    sodium = np.array([1.0, 0.62, 0.26], np.float32)
    hot = np.array([1.0, 0.88, 0.66], np.float32)
    cold = np.array([0.76, 0.90, 0.96], np.float32)
    # 冷白顶灯：光锥 + 地面光池
    cone = Image.new("L", (W, H), 0)
    dc = ImageDraw.Draw(cone)
    for x0, x1 in [(432, 648), (1008, 1224)]:
        dc.polygon([(x0 + 20, 138), (x1 - 20, 148), (x1 + 260, 900), (x0 - 280, 900)], fill=110)
    cone = cone.filter(ImageFilter.GaussianBlur(46))
    a = screen(a, cold[None, None, :] * (np.asarray(cone, np.float32) / 255.0)[..., None] * 0.13)
    for cx, cy, rx in [(540, 138, 150), (1116, 148, 150)]:
        a = screen(a, cold[None, None, :] * radial(W, H, cx, cy, rx, 48, 0.45)[..., None] * 0.38)
        a = screen(a, np.array([0.95, 1.0, 1.0])[None, None, :] *
                   radial(W, H, cx, cy, 108, 10, 0.25)[..., None] * 0.80)
    # 冷光落在地面
    for cx, cy, rx, ry, st in [(560, 700, 330, 120, 0.22), (1140, 690, 300, 110, 0.18)]:
        p = radial(W, H, cx, cy, rx, ry, 0.85) * np.clip((yy - 556) / 30.0, 0, 1)
        a = screen(a, cold[None, None, :] * p[..., None] * st)
        spec = radial(W, H, cx, cy + 30, rx * 0.42, ry * 0.35, 0.7) * np.clip((yy - 556) / 30.0, 0, 1)
        a = screen(a, np.array([0.45, 0.58, 0.62])[None, None, :] * spec[..., None] * st * 0.42)
    # 冷雾
    mist = noise_field(W, H, 541, (6, 18, 54, 160))
    mist *= np.clip((yy - 260) / 520.0, 0, 1) * 0.7 + 0.15
    a = screen(a, cold[None, None, :] * mist[..., None] * 0.07)
    # 门缝暖雾 + 大范围暖辉
    warm_haze = gauss(np.clip(1 - np.abs(yy - 535) / 95.0, 0, 1) *
                      np.clip(1 - np.abs(xx - 980) / 700.0, 0, 1), 32)
    a = screen(a, sodium[None, None, :] * warm_haze[..., None] * 0.14)
    glow = radial(W, H, 980, 545, 620, 190, 1.0) * 0.5 + radial(W, H, 980, 560, 300, 90, 0.6) * 0.5
    a = screen(a, sodium[None, None, :] * glow[..., None] * 0.16)
    # 顶部冷光渐层
    topgrad = np.clip((360 - yy) / 300.0, 0, 1) ** 1.2
    a = screen(a, cold[None, None, :] * topgrad[..., None] * 0.115)
    # 卷帘上的冷光斑 / 底部钠光
    shut = rect_mask(W, H, (380, 150, 1600, 540), 24)
    for cx, cy in [(540, 180), (1116, 190)]:
        a = screen(a, cold[None, None, :] * (radial(W, H, cx, cy, 560, 420, 0.9) * shut)[..., None] * 0.055)
    a = screen(a, sodium[None, None, :] *
               (np.clip((yy - 380) / 160.0, 0, 1) * shut)[..., None] * 0.085)
    # 冷环境补光（把暗部从死黑里提一点）
    a = screen(a, np.array([0.030, 0.045, 0.052])[None, None, :] * (1 - 0.5 * topgrad)[..., None])
    # 钠光在下半场的整体渗色
    warm_amb = np.clip((yy - 470) / 430.0, 0, 1) ** 1.5 * np.clip(1 - np.abs(xx - 980) / 950.0, 0, 1)
    a = screen(a, sodium[None, None, :] * warm_amb[..., None] * 0.17)
    # 门缝线沿 x 的亮度起伏，避免像霓虹灯管
    band_x = 0.82 + 0.12 * np.sin(xx / 83.0) + 0.06 * np.sin(xx / 23.0 + 1.4)
    a = screen(a, sodium[None, None, :] *
               (np.clip(1 - np.abs(yy - 548) / 7.0, 0, 1) *
                np.clip(1 - np.abs(xx - 980) / 690.0, 0, 1) *
                band_x * 0.35)[..., None])
    # 车/箱底部暖边
    for box in [(1192, 600, 1448, 740), (20, 620, 200, 730), (1020, 640, 1180, 730)]:
        m = rect_mask(W, H, box, 18)
        warm_edge = m * np.clip((yy - box[1]) / (box[3] - box[1] + 1), 0, 1) ** 2
        a = screen(a, sodium[None, None, :] * warm_edge[..., None] * 0.24)
    return a


def _s05_chain(d: ImageDraw.ImageDraw, ss: int):
    x0 = 1520
    for i in range(0, 34):
        cy = 8 + i * 9.5
        d.arc(((x0 - 5) * ss, (cy - 4) * ss, (x0 + 5) * ss, (cy + 4) * ss),
              200, 520, fill=(46, 52, 54, 230), width=2 * ss)
        d.arc(((x0 - 3) * ss, (cy - 3) * ss, (x0 + 3) * ss, (cy + 3) * ss),
              20, 200, fill=(132, 144, 146, 150), width=ss)
    d.line([(x0 * ss, 330 * ss), (x0 * ss, 352 * ss)], fill=(52, 58, 60, 230), width=2 * ss)
    d.arc((1508 * ss, 348 * ss, 1532 * ss, 372 * ss), 190, 520, fill=(90, 100, 102, 220), width=2 * ss)


def _s05_grade(a: np.ndarray) -> np.ndarray:
    warm = np.clip((a[..., 0] - a[..., 2]) * 4.0, 0, 1) * np.clip(luma(a) * 1.6, 0, 1)
    warm = gauss(warm, 2.0)
    cold_base = np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
                           .convert("L"), np.float32)[..., None] / 255.0
    tint = np.array([0.72, 0.86, 0.92], np.float32)
    shadow = np.array([0.020, 0.036, 0.044], np.float32)
    cool = shadow[None, None, :] + cold_base * (tint[None, None, :] - shadow[None, None, :])
    a = cool * (1 - warm[..., None] * 0.80) + a * (warm[..., None] * 0.80)
    a = a * 0.95
    a = np.clip((a - 0.16) * 1.16 + 0.16, 0, 1)
    a[..., 2] += 0.018 * np.clip((luma(a) - 0.50) / 0.3, 0, 1)
    return a


def s05() -> Image.Image:
    a = _s05_wall()
    sh, gap = _s05_shutter()
    a = put(a, sh, rect_mask(W, H, (380, 160, 1600, 540), 1.5))
    fl = _s05_floor()
    a = put(a, fl, rect_mask(W, H, (0, 556, 1600, 900), 1.0))
    a = _s05_tape(a)
    a = _s05_gap_base(a)
    a = _s05_props(a)
    a = _s05_grade(a)
    a = screen(a, _s05_ceiling())
    a = _s05_light(a, gap)
    # 前景吊链（右缘，轻微虚焦）
    ch_rgb, ch_a = draw_layer(W, H, 2, lambda d, ss_, S: _s05_chain(d, ss_), 2.2)
    a = apply_layer(a, ch_rgb, ch_a * 0.85)
    # bloom
    hl = luma(a)
    bright = np.clip((hl - 0.55) / 0.45, 0, 1)
    bloom = gauss(a * bright[..., None], 10) * 0.38 + gauss(a * bright[..., None], 36) * 0.20
    a = screen(a, np.clip(bloom, 0, 1))
    # 门缝横向光斑
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    core = np.clip(1 - np.abs(yy - 548) / 5.0, 0, 1) * np.clip(1 - np.abs(xx - 980) / 720.0, 0, 1)
    streak = gauss(core, (1.0, 32))
    a = screen(a, np.array([1.0, 0.68, 0.34])[None, None, :] * np.clip(streak, 0, 1)[..., None] * 0.18)
    # 轻微景深：卷帘/远景虚，车与吊牌实
    dof = gauss(a, 1.8)
    dm = np.clip((yy - 300) / 260.0, 0, 1) * 0.55
    dm *= (1 - radial(W, H, 1300, 520, 260, 260, 0.5))
    a = a * (1 - dm[..., None] * 0.55) + dof * (dm[..., None] * 0.55)
    a = chroma_aberration(a, 1)
    a = grain(a, P["s05"]["grain"], 505)
    a = vignette(a, P["s05"]["vignette"], 800, 450, 1020, 640)
    a = soft_highlight_cap(a, 0.84)
    return IM(a)

# ----------------------------------------------------------------------------
# 证据照 640x480（白边、无字）
# ----------------------------------------------------------------------------
def _ev_border(inner: Image.Image) -> Image.Image:
    """12px 白边照片；纸面微纹 + 内侧压边，不烘字。"""
    iw, ih = inner.size
    out = Image.new("RGB", (iw + 24, ih + 24), (242, 239, 230))
    # 边框纸纹
    n = noise_field(iw + 24, ih + 24, 901, (4, 12, 40))
    arr = np.asarray(out, np.float32) / 255.0
    arr += (n[..., None] - 0.5) * 0.018
    out = IM(arr)
    out.paste(inner, (12, 12))
    # 照片内缘细线 + 柔和投影
    d = ImageDraw.Draw(out)
    d.rectangle((11, 11, iw + 12, ih + 12), outline=(208, 204, 194), width=1)
    d.rectangle((12, 12, iw + 11, ih + 11), outline=(150, 150, 145), width=1)
    return out


def _ev_base(w, h, ss, seed, bg_top=(0.035, 0.050, 0.058), bg_bot=(0.015, 0.024, 0.030)):
    yy, xx = np.mgrid[0:h * ss, 0:w * ss].astype(np.float32)
    t = np.clip(yy / (h * ss), 0, 1)
    base = np.zeros((h * ss, w * ss, 3), np.float32)
    for i in range(3):
        base[..., i] = bg_top[i] * (1 - t) + bg_bot[i] * t
    n = noise_field(w * ss, h * ss, seed, (3, 9, 30, 90))
    base += (n[..., None] - 0.5) * 0.012
    return base


def _ev_fabric(w, h, ss, seed=1):
    """白羊毛织物：底色 + 斜纹 + 绒面噪声。"""
    yy, xx = np.mgrid[0:h * ss, 0:w * ss].astype(np.float32)
    n = noise_field(w * ss, h * ss, seed, (2, 5, 14, 40))
    n2 = noise_field(w * ss, h * ss, seed + 1, (3, 8, 22))
    weave = 0.011 * np.sin(xx * 2.9) * np.sin(yy * 2.6) + 0.006 * np.sin((xx + yy) * 4.1)
    base = 0.715 + 0.075 * (n - 0.5) + 0.030 * (n2 - 0.5) + weave
    return base


def ev_s01_seam() -> Image.Image:
    w, h = 616, 456
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # 冷白侧光 + 白羊毛
    shade = 1.05 - 0.17 * (xx / w) - 0.05 * (yy / h)
    folds = np.zeros((h, w), np.float32)
    for x0, slope, amp, wd in [(80, 0.05, 0.06, 26), (185, -0.04, 0.05, 20),
                               (300, 0.05, 0.04, 18), (540, 0.01, 0.05, 24),
                               (592, -0.02, 0.04, 18)]:
        folds -= amp * np.exp(-((xx - (x0 + slope * yy)) / wd) ** 2)
    n = noise_field(w, h, 931, (2, 5, 14, 40)) - 0.5
    n2 = noise_field(w, h, 932, (3, 8, 22)) - 0.5
    weave = 0.022 * np.sin(xx * 3.15) * np.sin(yy * 3.0) + 0.010 * np.sin((xx + yy) * 4.7)
    fab = 0.86 * shade * (1.0 + folds) + weave + n * 0.048 + n2 * 0.024
    rgb = np.stack([fab * 1.00, fab * 0.993, fab * 0.968], -1)
    rgb[..., 2] += np.clip(0.9 - fab, 0, 1) * 0.07

    # 袖片（缝右侧）略暗，身片（左侧）亮
    sleeve = [(540, 0), (w, 0), (w, h), (500, h), (460, 420), (430, 350),
              (420, 280), (430, 210), (460, 140), (500, 70)]
    ms = poly_mask(w, h, sleeve, 2.0)
    rgb *= (1 - 0.075 * ms)[..., None]

    # 袖窿缝：折痕 + 身侧高光
    seam_pts = [(540, 0), (500, 70), (460, 140), (430, 210), (420, 280),
                (430, 350), (460, 420), (500, 456)]
    sm = Image.new("L", (w, h), 0)
    ImageDraw.Draw(sm).line([(x, y) for x, y in seam_pts], fill=255, width=11)
    sm = sm.filter(ImageFilter.GaussianBlur(4.0))
    crease = np.asarray(sm, np.float32) / 255.0
    rgb *= (1 - 0.28 * crease)[..., None]
    hi = Image.new("L", (w, h), 0)
    ImageDraw.Draw(hi).line([(x - 9, y) for x, y in seam_pts], fill=255, width=3)
    hi = hi.filter(ImageFilter.GaussianBlur(2.2))
    rgb = screen(rgb, np.array([0.18, 0.21, 0.21])[None, None, :] *
                 (np.asarray(hi, np.float32) / 255.0)[..., None] * 0.55)

    q = 4
    lay = Image.new("RGBA", (w * q, h * q), (0, 0, 0, 0))
    dl = ImageDraw.Draw(lay)
    # 缝线（在开线口处断开）
    dl.line([(x * q, y * q) for x, y in seam_pts[:4]], fill=(56, 60, 58, 165),
            width=max(1, int(0.9 * q)))
    dl.line([(x * q, y * q) for x, y in seam_pts[5:]], fill=(56, 60, 58, 165),
            width=max(1, int(0.9 * q)))
    # 针孔（两侧交错）
    import math
    def sample(seg, step):
        out = []
        for (x1, y1), (x2, y2) in zip(seg, seg[1:]):
            d = math.hypot(x2 - x1, y2 - y1)
            for t in np.arange(2, d, step):
                out.append((x1 + (x2 - x1) * t / d, y1 + (y2 - y1) * t / d,
                            (x2 - x1) / d, (y2 - y1) / d))
        return out
    holes = sample(seam_pts[:4], 14) + sample(seam_pts[5:], 14)
    for i, (x, y, tx, ty) in enumerate(holes):
        nx, ny = -ty, tx
        off = 4.6 if i % 2 == 0 else -4.6
        hx, hy = x + nx * off, y + ny * off
        dl.ellipse(((hx - 1.4) * q, (hy - 1.4) * q, (hx + 1.4) * q, (hy + 1.4) * q),
                   fill=(48, 52, 50, 235))
        dl.arc(((hx - 2.8) * q, (hy - 2.8) * q, (hx + 2.8) * q, (hy + 2.8) * q),
               190, 350, fill=(200, 204, 195, 80), width=max(1, int(0.5 * q)))
    # 3cm 开线口：沿缝的斜裂，两层布分开，暗影
    gap = [(408, 222), (428, 226), (432, 300), (412, 304)]
    dl.polygon([(x * q, y * q) for x, y in gap], fill=(15, 18, 18, 245))
    # 缝份边缘：左片翻边 + 右片毛边
    dl.line([(409 * q, 223 * q), (413 * q, 303 * q)], fill=(222, 224, 214, 165), width=max(1, int(1.0 * q)))
    dl.line([(427 * q, 227 * q), (431 * q, 299 * q)], fill=(190, 194, 186, 125), width=q)
    for i in range(10):
        gy = 226 + i * 7
        dl.line([(412 * q, gy * q), ((404 - (i % 3) * 2) * q, (gy + 3) * q)],
                fill=(238, 240, 230, 120), width=max(1, int(0.5 * q)))
        dl.line([(428 * q, gy * q), ((436 + (i % 2) * 2) * q, (gy + 4) * q)],
                fill=(230, 232, 222, 95), width=max(1, int(0.5 * q)))
    # 断线：平滑贝塞尔，从开线口下缘垂落
    def _bez(p0, p1, p2, p3, n=46):
        t = np.linspace(0, 1, n)[:, None]
        p0, p1, p2, p3 = [np.array(q, np.float32) for q in (p0, p1, p2, p3)]
        pts = ((1 - t) ** 3) * p0 + 3 * ((1 - t) ** 2) * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3
        return [(float(a), float(b)) for a, b in pts]
    thread = _bez((422, 300), (404, 340), (452, 388), (436, 434))
    dl.line([((x + 1.6) * q, (y + 1.9) * q) for x, y in thread],
            fill=(6, 8, 8, 160), width=max(1, int(1.7 * q)))
    dl.line([(x * q, y * q) for x, y in thread],
            fill=(230, 232, 222, 245), width=max(1, int(1.25 * q)))
    dl.line([(436 * q, 434 * q), (444 * q, 442 * q)], fill=(226, 228, 218, 210), width=max(1, int(0.9 * q)))
    dl.line([(436 * q, 434 * q), (427 * q, 444 * q)], fill=(226, 228, 218, 170), width=max(1, int(0.8 * q)))
    # 第二根短线
    thread2 = _bez((418, 296), (398, 330), (416, 360), (404, 386), n=30)
    dl.line([((x + 1.4) * q, (y + 1.7) * q) for x, y in thread2],
            fill=(6, 8, 8, 150), width=max(1, int(1.4 * q)))
    dl.line([(x * q, y * q) for x, y in thread2],
            fill=(214, 218, 208, 225), width=max(1, int(1.0 * q)))

    # 肩缝 / 袖缝，增加“这是袖窿”的结构
    sh = [(330, 18), (360, 58), (392, 96), (418, 132)]
    dl.line([(x * q, y * q) for x, y in sh], fill=(60, 64, 62, 140), width=max(1, int(0.8 * q)))
    for i, (x, y) in enumerate([(340, 32), (352, 48), (364, 64), (378, 80), (392, 96)]):
        dl.ellipse(((x - 1.2) * q, (y - 1.2) * q, (x + 1.2) * q, (y + 1.2) * q),
                   fill=(52, 56, 54, 215))
    sl = [(470, 130), (500, 200), (520, 280), (532, 360), (528, 436)]
    dl.line([(x * q, y * q) for x, y in sl], fill=(66, 70, 68, 120), width=max(1, int(0.7 * q)))
    for i, (x, y) in enumerate([(476, 146), (490, 190), (504, 236), (516, 284),
                                (524, 332), (528, 380), (528, 420)]):
        dl.ellipse(((x - 1.2) * q, (y - 1.2) * q, (x + 1.2) * q, (y + 1.2) * q),
                   fill=(52, 56, 54, 210))
    arr = np.asarray(lay.resize((w, h), Image.LANCZOS), np.float32) / 255.0
    ma = arr[..., 3]
    rgb = rgb * (1 - ma[..., None]) + arr[..., :3] * ma[..., None]

    # 冷侧光 / 浅景深 / 颗粒
    rgb = screen(rgb, np.array([0.06, 0.10, 0.11])[None, None, :] *
                 np.clip((330 - xx) / 700.0, 0, 1)[..., None] * 0.30)
    dof = gauss(rgb, 2.4)
    dm = np.clip((np.abs(xx - (445 - yy * 0.12)) - 110) / 120.0, 0, 1) * 0.8
    rgb = rgb * (1 - dm[..., None]) + dof * dm[..., None]
    rgb = grain(rgb, 0.022, 933)
    rgb = vignette(rgb, 0.32, 308, 228, 370, 300)
    rgb = soft_highlight_cap(rgb, 0.878)
    return _ev_border(IM(rgb))


def ev_s05_btag() -> Image.Image:
    w, h = 616, 456
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # 背景：冷暗卷帘虚化
    a = np.zeros((h, w, 3), np.float32)
    a[..., 0] = 0.028 + 0.015 * np.clip((220 - yy) / 420.0, 0, 1)
    a[..., 1] = 0.044 + 0.020 * np.clip((220 - yy) / 420.0, 0, 1)
    a[..., 2] = 0.054 + 0.024 * np.clip((220 - yy) / 420.0, 0, 1)
    slat = 0.5 - 0.5 * np.cos(yy / 8.0 * 2 * np.pi)
    a += (slat * 0.012)[..., None] * np.array([0.5, 0.7, 0.75], np.float32)
    a += (noise_field(w, h, 951, (3, 9, 30))[..., None] - 0.5) * 0.012
    a = gauss(a, 1.2)

    # 袋内白外套袖口（右下）
    cuff = [(356, 286), (568, 274), (590, 414), (374, 432)]
    mc = poly_mask(w, h, cuff, 2.0)
    fab = _ev_fabric(w, h, 1, 961)
    cd = 0.90 - 0.07 * np.clip(yy / 456.0, 0, 1) + 0.03 * np.clip((xx - 330) / 280.0, 0, 1)
    fabric = np.stack([fab * cd, fab * cd * 0.995, fab * cd * 0.97], -1)
    a = a * (1 - mc[..., None]) + fabric * mc[..., None]
    # 袖口罗纹（横向弧线）
    rib = Image.new("L", (w, h), 0)
    drb = ImageDraw.Draw(rib)
    for i in range(9):
        yy0 = 300 + i * 15
        drb.arc((330, yy0 - 12, 610, yy0 + 8), 0, 180, fill=130, width=1)
    rib = rib.filter(ImageFilter.GaussianBlur(0.8))
    a *= (1 - 0.10 * (np.asarray(rib, np.float32) / 255.0)[..., None] * mc[..., None])
    a *= (1 - 0.10 * np.clip((yy - 360) / 100.0, 0, 1)[..., None] * mc[..., None])

    # 半透明袋体
    bag = [(82, 44), (552, 36), (580, 414), (112, 438), (74, 300)]
    mb = poly_mask(w, h, bag, 3.0)
    a = screen(a, np.array([0.11, 0.155, 0.165])[None, None, :] * mb[..., None] * 0.55)

    q = 4
    lay = Image.new("RGBA", (w * q, h * q), (0, 0, 0, 0))
    dl = ImageDraw.Draw(lay)

    # 衣架 / 挂钩（袋顶）
    dl.arc((300 * q, 6 * q, 336 * q, 44 * q), 190, 520, fill=(190, 202, 204, 255), width=max(1, int(2.2 * q)))
    dl.line([(318 * q, 42 * q), (264 * q, 78 * q)], fill=(184, 196, 198, 240), width=max(1, int(2.0 * q)))
    dl.line([(318 * q, 42 * q), (378 * q, 76 * q)], fill=(184, 196, 198, 240), width=max(1, int(2.0 * q)))
    dl.line([(264 * q, 78 * q), (378 * q, 76 * q)], fill=(160, 172, 176, 220), width=max(1, int(2.0 * q)))

    # B 吊牌：纯色块、无字，袋内
    tag = [(278, 118), (392, 112), (400, 276), (286, 282)]
    dl.polygon([((x + 4) * q, (y + 6) * q) for x, y in tag], fill=(8, 10, 11, 110))
    dl.polygon([(x * q, y * q) for x, y in tag], fill=(126, 154, 160, 255))
    dl.line([(x * q, y * q) for x, y in tag] + [(tag[0][0] * q, tag[0][1] * q)],
            fill=(52, 72, 78, 255), width=max(1, int(1.3 * q)))
    # 斜面
    dl.line([(280 * q, 122 * q), (280 * q, 280 * q)], fill=(208, 228, 232, 130), width=max(1, int(0.9 * q)))
    dl.line([(278 * q, 120 * q), (392 * q, 114 * q)], fill=(198, 220, 224, 100), width=max(1, int(0.7 * q)))
    # 孔 + 挂绳
    dl.ellipse((326 * q, 132 * q, 348 * q, 154 * q), fill=(26, 34, 36, 255))
    dl.ellipse((330 * q, 136 * q, 344 * q, 150 * q), fill=(150, 176, 180, 255))
    dl.line([(337 * q, 134 * q), (330 * q, 52 * q)], fill=(230, 232, 222, 220), width=max(1, int(1.1 * q)))
    dl.line([(337 * q, 134 * q), (330 * q, 52 * q)], fill=(60, 66, 62, 80), width=max(1, int(0.5 * q)))

    # 袖口开线（斜裂 + 磨边 + 线头）
    dl.line([(430 * q, 318 * q), (454 * q, 350 * q), (470 * q, 388 * q), (480 * q, 430 * q)],
            fill=(28, 32, 32, 235), width=max(1, int(2.4 * q)))
    dl.line([(428 * q, 320 * q), (452 * q, 352 * q), (468 * q, 390 * q), (478 * q, 430 * q)],
            fill=(228, 230, 220, 160), width=max(1, int(1.0 * q)))
    for i in range(7):
        gy = 350 + i * 12
        dl.line([(450 * q, gy * q), ((442 - (i % 3) * 2) * q, (gy + 4) * q)],
                fill=(236, 238, 228, 90), width=max(1, int(0.5 * q)))
    thread = [(470, 392), (494, 414), (500, 440), (516, 452)]
    dl.line([((x + 1.6) * q, (y + 1.9) * q) for x, y in thread],
            fill=(6, 8, 8, 150), width=max(1, int(1.7 * q)))
    dl.line([(x * q, y * q) for x, y in thread],
            fill=(232, 234, 224, 245), width=max(1, int(1.2 * q)))
    dl.line([(516 * q, 452 * q), (524 * q, 458 * q)], fill=(228, 230, 220, 180), width=max(1, int(0.9 * q)))

    # 膜边 / 高光 / 褶皱
    dl.line([(82 * q, 44 * q), (552 * q, 36 * q)], fill=(222, 238, 242, 150), width=max(1, int(1.2 * q)))
    dl.line([(552 * q, 36 * q), (580 * q, 414 * q)], fill=(214, 230, 234, 120), width=max(1, int(1.0 * q)))
    dl.line([(82 * q, 44 * q), (74 * q, 300 * q)], fill=(210, 226, 230, 110), width=max(1, int(1.0 * q)))
    for pts, wd, al in [
        ([(120, 40), (108, 230), (128, 430)], 8, 95),
        ([(500, 44), (520, 230), (500, 430)], 10, 80),
        ([(190, 36), (180, 240), (198, 432)], 4, 55),
        ([(400, 40), (420, 230), (400, 434)], 4, 45),
        ([(250, 34), (270, 210), (248, 432)], 3, 35),
    ]:
        dl.line([(x * q, y * q) for x, y in pts], fill=(238, 248, 250, al), width=max(1, int(wd * q * 0.5)))
    # 顶部折光
    dl.arc((96 * q, 30 * q, 560 * q, 84 * q), 200, 340, fill=(240, 248, 250, 110), width=max(1, int(1.0 * q)))
    # 凝露
    for dx, dy in [(150, 130), (206, 330), (470, 120), (530, 330), (300, 400), (430, 70)]:
        dl.ellipse(((dx - 2) * q, (dy - 3) * q, (dx + 2) * q, (dy + 1) * q),
                   fill=(240, 248, 250, 120))
    arr = np.asarray(lay.resize((w, h), Image.LANCZOS), np.float32) / 255.0
    ma = arr[..., 3]
    a = a * (1 - ma[..., None]) + arr[..., :3] * ma[..., None]

    # 冷光 / 浅景深 / 颗粒
    a = screen(a, np.array([0.05, 0.09, 0.10])[None, None, :] *
               np.clip((260 - yy) / 600.0, 0, 1)[..., None] * 0.34)
    dof = gauss(a, 2.2)
    dm = np.clip((np.abs(xx - 330) - 190) / 100.0, 0, 1) * 0.55
    a = a * (1 - dm[..., None]) + dof * dm[..., None]
    a = grain(a, 0.024, 975)
    a = vignette(a, 0.28, 308, 228, 370, 300)
    a = soft_highlight_cap(a, 0.878)
    return _ev_border(IM(a))

# ----------------------------------------------------------------------------
# 入口
# ----------------------------------------------------------------------------
def verify(path: Path, expect):
    im = Image.open(path)
    im.load()
    size = path.stat().st_size
    print(f"[OK] {path.relative_to(ROOT)}  {im.size[0]}x{im.size[1]} {im.mode}  "
          f"{size/1024:.1f} KB  q={expect.get('q')}")
    assert im.size == (expect["w"], expect["h"]), (path, im.size)
    return size


def main(argv):
    jobs = [s for s in argv if s in ("s01", "s05", "ev")] or ["s01", "s05", "ev"]
    OUT.mkdir(parents=True, exist_ok=True)
    if "s01" in jobs:
        im = s01()
        n = save_webp(im, OUT / "s01.webp", P["s01"]["q"])
        verify(OUT / "s01.webp", {"q": P["s01"]["q"], "w": W, "h": H})
    if "s05" in jobs:
        im = s05()
        n = save_webp(im, OUT / "s05.webp", P["s05"]["q"])
        verify(OUT / "s05.webp", {"q": P["s05"]["q"], "w": W, "h": H})
    if "ev" in jobs:
        for name, fn in [("ev_s01_seam.webp", ev_s01_seam), ("ev_s05_btag.webp", ev_s05_btag)]:
            im = fn()
            save_webp(im, OUT / name, P["ev"]["q"])
            verify(OUT / name, {"q": P["ev"]["q"], "w": 640, "h": 480})
    print("done.")


if __name__ == "__main__":
    main(sys.argv[1:])
