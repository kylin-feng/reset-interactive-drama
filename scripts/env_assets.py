"""RESET · 环境场景底片与质感贴图（纯 PIL + numpy，幂等）。

用法：
    python -I scripts/env_assets.py            # 重新生成全部输出
    python -I scripts/env_assets.py --report   # 只读取输出并打印尺寸/体积复核表

输入：untrusted/ref-v44/assets/*.png —— 只读解码像素，绝不执行其中任何 .py/.js。
输出：
    src/assets/env/print_room.webp        s06_print_room.png   （出口牌文字重绘为纯图形）
    src/assets/env/loop_corridor.webp     s03_loop_corridor.png
    src/assets/env/office_corridor.webp   bg_corridor.png      （左侧隔间人影压暗）
    src/assets/env/street_door_crop.webp  shot_reset_door.png  （左缘门禁读卡器，人物出画）
    src/assets/env/street.webp            s04_street.png
    src/assets/env/grain_512.png          程序化 512×512 可平铺颗粒（LA）
    src/assets/env/leak_1600.webp         程序化 1920×1080 暖色漏光
    src/assets/env/ledger_paper.webp      程序化 1600×900 深色纸纤维
兼容别名（通用规范里的旧命名，字节级复制，不重复编码）：
    src/assets/env/print-room.webp  corridor.webp  night-office.webp
    src/assets/tex/grain.png  src/assets/tex/lightleak.webp

所有参数写死在函数里，随机源一律带固定 seed；重复运行输出一致。
"""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent          # reset-game/scripts
PROJ = HERE.parent                              # reset-game
ROOT = PROJ.parent                              # workspace
SRC = ROOT / "untrusted" / "ref-v44" / "assets"
ENV = PROJ / "src" / "assets" / "env"
TEX = PROJ / "src" / "assets" / "tex"

W, H = 1600, 900
Q = 82
LIMIT_KB = 260


# ---------------------------------------------------------------- 基础工具
def load_src(name: str) -> Image.Image:
    p = SRC / name
    if not p.exists():
        raise SystemExit(f"缺少源图：{p}")
    with Image.open(p) as im:
        return im.convert("RGB")


def np_rgb(im: Image.Image) -> np.ndarray:
    return np.asarray(im, dtype=np.float32) / 255.0


def to_img(a: np.ndarray) -> Image.Image:
    return Image.fromarray((np.clip(a, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8), "RGB")


def luma(a: np.ndarray) -> np.ndarray:
    return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114


def resize(im: Image.Image, w: int = W, h: int = H) -> Image.Image:
    return im.resize((w, h), Image.Resampling.LANCZOS)


def split_tone(a, shadow=(0.000, 0.014, 0.030), high=(0.034, 0.012, -0.020), amount=1.0):
    """阴影冷青 / 高光琥珀的分离色调。"""
    l = luma(a)[..., None]
    sw = np.clip(1.0 - l / 0.50, 0.0, 1.0) ** 1.30
    hw = np.clip((l - 0.42) / 0.58, 0.0, 1.0) ** 1.50
    return a + (np.array(shadow, np.float32) * sw + np.array(high, np.float32) * hw) * amount


def s_curve(a, k=0.10):
    """中间调 S 曲线，端点不动，避免死黑/死白。"""
    l = luma(a)
    l2 = np.clip(l + k * (l - 0.5) * (1.0 - np.abs(2.0 * l - 1.0)), 1e-4, 1.0)
    return a * (l2 / np.maximum(l, 1e-4))[..., None]


def desaturate(a, amt):
    l = luma(a)[..., None]
    return a * (1.0 - amt) + l * amt


def radial_screen(a, cx, cy, rx, ry, color, strength, power=2.0):
    """从光源位置叠径向渐变（screen）。"""
    h, w = a.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx / (w - 1) - cx) / rx
    ny = (yy / (h - 1) - cy) / ry
    d = np.sqrt(nx * nx + ny * ny)
    m = np.clip(1.0 - d, 0.0, 1.0) ** power * strength
    return 1.0 - (1.0 - a) * (1.0 - np.array(color, np.float32)[None, None, :] * m[..., None])


def radial_multiply(a, cx, cy, rx, ry, strength, power=2.0):
    h, w = a.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx / (w - 1) - cx) / rx
    ny = (yy / (h - 1) - cy) / ry
    d = np.sqrt(nx * nx + ny * ny)
    m = np.clip(1.0 - d, 0.0, 1.0) ** power
    return a * (1.0 - strength * m)[..., None]


def vignette(a, corner=0.20, cx=0.5, cy=0.5, power=2.4):
    h, w = a.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx / (w - 1) - cx) / 0.5
    ny = (yy / (h - 1) - cy) / 0.5
    r = np.sqrt(nx * nx + ny * ny) / np.sqrt(2.0)
    return a * (1.0 - corner * np.clip(r, 0.0, 1.0) ** power)[..., None]


def bloom(im: Image.Image, threshold=0.72, radius=14, amount=0.35) -> Image.Image:
    a = np_rgb(im)
    l = luma(a)
    m = np.clip((l - threshold) / max(1e-3, 1.0 - threshold), 0.0, 1.0)
    bright = to_img(a * m[..., None])
    soft = np_rgb(bright.filter(ImageFilter.GaussianBlur(radius)))
    out = 1.0 - (1.0 - a) * (1.0 - soft * amount)
    return to_img(out)


def grain(im: Image.Image, amount=0.022, seed=7, blur=0.6) -> Image.Image:
    """单色高斯噪点 overlay。"""
    h, w = im.size[1], im.size[0]
    rng = np.random.default_rng(seed)
    n = rng.normal(0.5, 0.17, (h, w)).astype(np.float32)
    n_img = Image.fromarray((np.clip(n, 0, 1) * 255).astype(np.uint8)).filter(
        ImageFilter.GaussianBlur(blur)
    )
    n = np.asarray(n_img, dtype=np.float32)[..., None] / 255.0
    a = np_rgb(im)
    ov = np.where(a < 0.5, 2.0 * a * n, 1.0 - 2.0 * (1.0 - a) * (1.0 - n))
    return to_img(a + (ov - a) * amount)


def save_webp(im: Image.Image, path: Path, quality: int = Q) -> tuple[int, int]:
    """保存并保证 ≤260KB；超出时按 2 档降质量（会如实打印）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    q = quality
    for q in range(quality, quality - 9, -2):
        im.save(path, "WEBP", quality=q, method=6)
        kb = path.stat().st_size // 1024
        if path.stat().st_size <= LIMIT_KB * 1024:
            return q, kb
    return q, path.stat().st_size // 1024


# ---------------------------------------------------------------- ① 打印室
def make_exit_sign(w: int, h: int) -> Image.Image:
    """重绘出口牌：纯绿色牌面 + 门形 + 右向箭头，零文字。"""
    ss = 4
    Wp, Hp = w * ss, h * ss
    img = Image.new("RGB", (Wp, Hp), (10, 90, 52))
    d = ImageDraw.Draw(img)
    # 绿色发光面（上亮下暗）
    for y in range(Hp):
        t = y / max(1, Hp - 1)
        d.line(
            [(0, y), (Wp, y)],
            fill=(int(40 - 14 * t), int(186 - 62 * t), int(104 - 34 * t)),
        )
    # 白色内描边
    d.rounded_rectangle([0, 0, Wp - 1, Hp - 1], radius=2 * ss, outline=(214, 232, 214), width=ss)
    white = (236, 244, 232)
    # 门形（左侧）
    x0, y0, x1, y1 = int(0.10 * Wp), int(0.20 * Hp), int(0.36 * Wp), int(0.80 * Hp)
    d.rounded_rectangle([x0, y0, x1, y1], radius=1 * ss, outline=white, width=2 * ss)
    # 门把手
    d.ellipse([x1 - 6 * ss, (y0 + y1) // 2 - 2 * ss, x1 - 2 * ss, (y0 + y1) // 2 + 2 * ss], fill=white)
    # 右向箭头（右侧）
    ay0, ay1 = int(0.36 * Hp), int(0.64 * Hp)
    shaft_x1 = int(0.78 * Wp)
    d.rectangle([int(0.46 * Wp), ay0, shaft_x1, ay1], fill=white)
    d.polygon(
        [(shaft_x1, int(0.20 * Hp)), (int(0.94 * Wp), int(0.50 * Hp)), (shaft_x1, int(0.80 * Hp))],
        fill=white,
    )
    return img.resize((w, h), Image.Resampling.LANCZOS)


def plate_print_room() -> Image.Image:
    im = load_src("s06_print_room.png")
    # 出口牌（含白字）整体换成纯图形
    box = (1049, 176, 1178, 231)
    bw, bh = box[2] - box[0], box[3] - box[1]
    sign = make_exit_sign(bw, bh)
    im.paste(sign, (box[0], box[1]))
    # 边缘 1px 羽化，压掉接缝
    feather = Image.new("L", (bw, bh), 255).filter(ImageFilter.GaussianBlur(1.2))
    im.paste(sign, (box[0], box[1]), feather)

    im = resize(im)
    # 暖橙楼梯 / 门洞是画面唯一暖源
    im = bloom(im, threshold=0.60, radius=18, amount=0.30)
    a = np_rgb(im)
    a = split_tone(a, shadow=(0.000, 0.016, 0.034), high=(0.040, 0.018, -0.016), amount=1.0)
    a = radial_screen(a, 0.615, 0.52, 0.30, 0.46, (1.00, 0.62, 0.26), 0.11, power=2.2)
    a = s_curve(a, 0.07)
    a = desaturate(a, 0.10)
    a = vignette(a, 0.22, power=2.3)
    return grain(to_img(a), 0.024, seed=11)


# ---------------------------------------------------------------- ② 循环走廊
def plate_loop_corridor() -> Image.Image:
    im = load_src("s03_loop_corridor.png")
    im = resize(im)
    im = bloom(im, threshold=0.70, radius=16, amount=0.28)
    a = np_rgb(im)
    a = split_tone(a, shadow=(0.000, 0.018, 0.036), high=(0.030, 0.014, -0.018), amount=1.0)
    a = radial_screen(a, 0.50, 0.16, 0.55, 0.35, (0.72, 0.95, 1.00), 0.055, power=2.0)
    a = s_curve(a, 0.09)
    a = desaturate(a, 0.16)
    a = vignette(a, 0.20, power=2.3)
    return grain(to_img(a), 0.022, seed=23)


# ---------------------------------------------------------------- ③ 办公走廊
def plate_office_corridor() -> Image.Image:
    im = load_src("bg_corridor.png")
    im = resize(im)
    im = bloom(im, threshold=0.72, radius=16, amount=0.30)
    a = np_rgb(im)
    a = split_tone(a, shadow=(0.000, 0.018, 0.038), high=(0.028, 0.014, -0.016), amount=1.0)
    a = s_curve(a, 0.08)
    a = desaturate(a, 0.18)
    # 左侧隔间人影：人物连同所在窗格一起压到近黑，
    # 只留无轮廓的一团阴影（保留玻璃隔断结构，不做整条左缘压黑）。
    a = radial_multiply(a, 0.105, 0.80, 0.155, 0.300, 0.965, power=0.75)
    a = radial_multiply(a, 0.050, 0.950, 0.090, 0.180, 0.80, power=0.90)
    a = vignette(a, 0.23, cx=0.52, cy=0.50, power=2.1)
    return grain(to_img(a), 0.022, seed=37)


# ---------------------------------------------------------------- ④ 门禁 insert
def clean_hud(im: Image.Image) -> Image.Image:
    """去掉左侧蓝色数码线：逐条定位线段行，用上下干净玻璃行做垂直插值填补。"""
    a = np.asarray(im, dtype=np.float32).copy()
    h, w = a.shape[:2]
    xw = 96
    sub = a[:, :xw]
    mask = (sub[:, :, 2] - sub[:, :, 1] > 55) & (sub[:, :, 2] > 110) & (sub[:, :, 0] < 70)
    hot = mask.sum(axis=1) > 5
    bands: list[list[int]] = []
    y = 0
    while y < h:
        if hot[y]:
            y0 = y
            while y + 1 < h and hot[y + 1]:
                y += 1
            bands.append([max(0, y0 - 7), min(h - 1, y + 7)])
        y += 1
    merged: list[list[int]] = []
    for b0, b1 in bands:
        if merged and b0 <= merged[-1][1] + 2:
            merged[-1][1] = max(merged[-1][1], b1)
        else:
            merged.append([b0, b1])
    xs = np.arange(xw, dtype=np.float32)
    wgt = np.clip((92.0 - xs) / 12.0, 0.0, 1.0)[None, :, None]   # 左实右羽化
    for b0, b1 in merged:
        top = b0 - 1
        while top > 0 and hot[top]:
            top -= 1
        bot = b1 + 1
        while bot < h - 1 and hot[bot]:
            bot += 1
        top = max(0, top - 2)
        bot = min(h - 1, bot + 2)
        if bot <= top:
            continue
        c0, c1 = a[top, :xw], a[bot, :xw]
        span = float(bot - top)
        orig = a[b0:b1 + 1, :xw].copy()
        fill = np.empty_like(orig)
        for i, yy in enumerate(range(b0, b1 + 1)):
            t = (yy - top) / span
            fill[i] = c0 * (1.0 - t) + c1 * t
        a[b0:b1 + 1, :xw] = orig * (1.0 - wgt) + fill * wgt
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), "RGB")


def plate_street_door() -> Image.Image:
    im = load_src("shot_reset_door.png")
    # 人物亮部左缘实测 x=394（占 20.5%）；26% 裁切会带入右肩，
    # 故取 x 0..390 保证人物完全出画，门禁读卡器（x 142..190）仍在画面左下。
    crop = im.crop((0, 379, 390, 598))          # 390×219 ≈ 16:9
    crop = clean_hud(crop)
    big = resize(crop, W, H)                     # 4.1× 放大：浅景深 insertion 质感
    big = big.filter(ImageFilter.UnsharpMask(radius=2.0, percent=55, threshold=3))
    big = bloom(big, threshold=0.55, radius=20, amount=0.38)
    a = np_rgb(big)
    a = split_tone(a, shadow=(0.000, 0.020, 0.042), high=(0.026, 0.018, -0.012), amount=1.0)
    a = s_curve(a, 0.08)
    a = desaturate(a, 0.10)
    a = np.clip(a * 1.30 + 0.010, 0.0, 1.0) ** 0.93      # 提曝光：暗玻璃不是死黑
    a = radial_screen(a, 0.44, 0.55, 0.20, 0.30, (0.55, 0.85, 1.00), 0.07, power=2.2)  # 读卡器冷白 LED
    a = vignette(a, 0.24, power=2.0)
    return grain(to_img(a), 0.028, seed=53)


# ---------------------------------------------------------------- ⑤ 雨夜街景
def plate_street() -> Image.Image:
    im = load_src("s04_street.png")
    im = resize(im)
    im = bloom(im, threshold=0.70, radius=18, amount=0.34)
    a = np_rgb(im)
    a = split_tone(a, shadow=(0.000, 0.016, 0.038), high=(0.026, 0.016, -0.012), amount=1.0)
    a = radial_screen(a, 0.30, 0.22, 0.45, 0.40, (0.65, 0.92, 1.00), 0.05, power=2.0)
    a = s_curve(a, 0.10)
    a = desaturate(a, 0.18)
    a = vignette(a, 0.24, power=2.2)
    return grain(to_img(a), 0.024, seed=71)


# ---------------------------------------------------------------- ⑥ 夜间办公室（兼容别名用）
def plate_night_office() -> Image.Image:
    im = load_src("s01_night.png")
    im = resize(im)
    im = bloom(im, threshold=0.76, radius=18, amount=0.26)
    a = np_rgb(im)
    a = split_tone(a, shadow=(0.000, 0.016, 0.036), high=(0.024, 0.014, -0.014), amount=1.0)
    a = s_curve(a, 0.08)
    a = desaturate(a, 0.20)
    a = radial_screen(a, 0.50, 0.30, 0.22, 0.18, (0.62, 0.86, 0.94), 0.05, power=2.0)
    a = vignette(a, 0.24, power=2.2)
    return grain(to_img(a), 0.024, seed=89)


# ---------------------------------------------------------------- ⑦ 可平铺颗粒
def band_noise(size: int, seed: int, f0: float, sigma: float) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = rng.standard_normal((size, size)).astype(np.float32)
    f = np.fft.fftshift(np.fft.fft2(n))
    fy = np.fft.fftshift(np.fft.fftfreq(size)).astype(np.float32)[:, None]
    fx = np.fft.fftshift(np.fft.fftfreq(size)).astype(np.float32)[None, :]
    r = np.sqrt(fx * fx + fy * fy)
    h = np.exp(-((r - f0) ** 2) / (2.0 * sigma ** 2)).astype(np.float32)
    out = np.real(np.fft.ifft2(np.fft.ifftshift(f * h))).astype(np.float32)
    out -= out.mean()
    out /= max(1e-6, out.std())
    return out


def make_grain_512() -> Image.Image:
    """512×512，可平铺（频域滤波天然周期）：灰度颗粒 + alpha 8%–18%。"""
    size = 512
    g = band_noise(size, 1201, 0.22, 0.085)          # 35mm 细颗粒频段
    g2 = band_noise(size, 1202, 0.055, 0.030)        # 低频团簇，让颗粒不均匀
    v = 0.5 + 0.16 * g + 0.05 * g2
    v = np.clip(v, 0.0, 1.0)
    a_field = band_noise(size, 1203, 0.012, 0.010)
    a_norm = (a_field - a_field.min()) / max(1e-6, float(np.ptp(a_field)))
    alpha = 0.080 + 0.100 * a_norm                     # 8%–18%
    alpha = np.clip(alpha + 0.012 * g, 0.080, 0.180)
    gray = (v * 255.0 + 0.5).astype(np.uint8)
    al = np.ceil(alpha * 255.0).astype(np.uint8)
    return Image.merge("LA", [Image.fromarray(gray, "L"), Image.fromarray(al, "L")])


# ---------------------------------------------------------------- ⑧ 暖色漏光
def make_leak(w: int = 1920, h: int = 1080) -> Image.Image:
    a = np.zeros((h, w, 3), np.float32)
    # 右上主漏光
    a = radial_screen(a, 0.86, 0.10, 0.55, 0.62, (1.00, 0.52, 0.20), 0.85, power=2.4)
    a = radial_screen(a, 0.97, 0.30, 0.32, 0.55, (1.00, 0.68, 0.30), 0.55, power=2.0)
    # 横向镜头光斑
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    band = np.exp(-((yy / h - 0.13) ** 2) / (2 * 0.045 ** 2)) * np.clip(1 - np.abs(xx / w - 0.72) / 0.55, 0, 1) ** 2
    a = 1.0 - (1.0 - a) * (1.0 - np.array([1.0, 0.55, 0.24], np.float32)[None, None, :] * (band * 0.42)[..., None])
    # 左下余晖
    a = radial_screen(a, 0.05, 0.95, 0.55, 0.62, (0.85, 0.32, 0.12), 0.30, power=2.6)
    # 极淡整体雾
    a = 1.0 - (1.0 - a) * (1.0 - np.array([0.10, 0.05, 0.02], np.float32))
    # 柔化
    img = to_img(a).filter(ImageFilter.GaussianBlur(2.0))
    return img


# ---------------------------------------------------------------- ⑨ 深色纸纤维
def value_noise(w: int, h: int, rng: np.random.Generator, sw: int, sh: int) -> np.ndarray:
    small = rng.random((sh, sw)).astype(np.float32)
    im = Image.fromarray((small * 255).astype(np.uint8)).resize((w, h), Image.Resampling.BICUBIC)
    return np.asarray(im, dtype=np.float32) / 255.0


def aniso_noise(w: int, h: int, seed: int, sx: float, sy: float) -> np.ndarray:
    """频域各向异性噪声：sx<sy 时生成横向拉长的纸纤维。返回零均值单位方差。"""
    rng = np.random.default_rng(seed)
    n = rng.standard_normal((h, w)).astype(np.float32)
    f = np.fft.fftshift(np.fft.fft2(n))
    fy = np.fft.fftshift(np.fft.fftfreq(h)).astype(np.float32)[:, None]
    fx = np.fft.fftshift(np.fft.fftfreq(w)).astype(np.float32)[None, :]
    filt = np.exp(-(fx ** 2) / (2 * sx ** 2) - (fy ** 2) / (2 * sy ** 2)).astype(np.float32)
    out = np.real(np.fft.ifft2(np.fft.ifftshift(f * filt))).astype(np.float32)
    out -= out.mean()
    out /= max(1e-6, out.std())
    return out


def make_ledger_paper(w: int = 1600, h: int = 900) -> Image.Image:
    """S12 底：深色纸纤维（无字）。基色 ~#241f19，可见横向纤维 + 纸浆团 + 细小杂质。"""
    rng = np.random.default_rng(2027)
    base = np.array([0.132, 0.113, 0.092], np.float32)      # 暖深灰纸

    coarse = value_noise(w, h, rng, 22, 13) - 0.5            # 纸浆团（低频）
    fiber = aniso_noise(w, h, 3301, 0.048, 0.130)            # 纤维（横向短丝）
    fiber_fine = aniso_noise(w, h, 3302, 0.110, 0.220)       # 细纤维
    tooth = rng.normal(0.0, 1.0, (h, w)).astype(np.float32)  # 纸面齿感
    tooth = np.asarray(
        Image.fromarray((np.clip(tooth * 40 + 128, 0, 255)).astype(np.uint8)).filter(
            ImageFilter.GaussianBlur(0.45)
        ),
        dtype=np.float32,
    ) / 40.0 - 3.2

    relief = (
        0.055 * coarse
        + 0.030 * fiber
        + 0.020 * fiber_fine
        + 0.024 * tooth
    )
    tint = np.array([1.00, 0.94, 0.84], np.float32)
    a = base + relief[..., None] * tint[None, None, :]

    # 少量纸浆杂质（暗点）
    for _ in range(240):
        cx, cy = rng.integers(0, w), rng.integers(0, h)
        r = int(rng.integers(1, 4))
        a[max(0, cy - r):cy + r, max(0, cx - r):cx + r] *= 0.90

    # 两处极淡茶渍
    a = radial_multiply(a, 0.24, 0.32, 0.13, 0.20, 0.10, power=1.3)
    a = radial_multiply(a, 0.74, 0.68, 0.16, 0.12, 0.08, power=1.4)

    # 顶部柔光 + 纸边压暗
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    top = np.exp(-((yy / h) ** 2) / (2 * 0.60 ** 2))
    side = 0.94 + 0.12 * np.exp(-(((xx / w) - 0.35) ** 2) / (2 * 0.55 ** 2))
    a = a * (0.90 + 0.18 * top)[..., None] * side[..., None]
    a = vignette(a, 0.16, power=2.6)
    a[..., 0] *= 1.02
    a[..., 2] *= 0.97
    return grain(to_img(a), 0.016, seed=131, blur=0.35)


# ---------------------------------------------------------------- 复核
def report(paths: list[Path]) -> None:
    print(f"{'file':34s} {'mode':5s} {'size':>10s} {'KB':>6s}  limit")
    for p in paths:
        with Image.open(p) as im:
            kb = p.stat().st_size / 1024
            ok = "OK" if kb <= LIMIT_KB or p.suffix == ".png" else "OVER"
            print(f"{str(p.relative_to(PROJ)):34s} {im.mode:5s} {im.size[0]}x{im.size[1]:<5d} {kb:6.1f}  {ok}")
    print(f"total {sum(p.stat().st_size for p in paths)/1024:.1f} KB")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--report", action="store_true", help="只复核已有输出")
    args = ap.parse_args()

    ENV.mkdir(parents=True, exist_ok=True)
    TEX.mkdir(parents=True, exist_ok=True)
    out: list[Path] = []

    if not args.report:
        jobs = [
            ("print_room.webp", plate_print_room),
            ("loop_corridor.webp", plate_loop_corridor),
            ("office_corridor.webp", plate_office_corridor),
            ("street_door_crop.webp", plate_street_door),
            ("street.webp", plate_street),
        ]
        for name, fn in jobs:
            im = fn()
            p = ENV / name
            q, kb = save_webp(im, p)
            out.append(p)
            print(f"[写] {name:24s} {im.size[0]}x{im.size[1]} q{q} {kb}KB")

        g = make_grain_512()
        gp = ENV / "grain_512.png"
        g.save(gp, "PNG", optimize=True)
        out.append(gp)
        print(f"[写] grain_512.png           {g.size[0]}x{g.size[1]} {gp.stat().st_size//1024}KB")

        lk = make_leak()
        lp = ENV / "leak_1600.webp"
        q, kb = save_webp(lk, lp)
        out.append(lp)
        print(f"[写] leak_1600.webp          {lk.size[0]}x{lk.size[1]} q{q} {kb}KB")

        pp = ENV / "ledger_paper.webp"
        paper = make_ledger_paper()
        q, kb = save_webp(paper, pp)
        out.append(pp)
        print(f"[写] ledger_paper.webp       {paper.size[0]}x{paper.size[1]} q{q} {kb}KB")

        no = ENV / "night-office.webp"
        q, kb = save_webp(plate_night_office(), no)
        out.append(no)
        print(f"[写] night-office.webp       {W}x{H} q{q} {kb}KB")

        # 兼容别名：字节级复制
        aliases = {
            ENV / "print-room.webp": ENV / "print_room.webp",
            ENV / "corridor.webp": ENV / "office_corridor.webp",
            TEX / "grain.png": ENV / "grain_512.png",
            TEX / "lightleak.webp": ENV / "leak_1600.webp",
        }
        for dst, src in aliases.items():
            shutil.copyfile(src, dst)
            out.append(dst)
            print(f"[别] {dst.relative_to(PROJ)}  ←  {src.name}")

    paths = sorted(
        [p for p in ENV.glob("*") if p.suffix in (".webp", ".png")]
        + [p for p in TEX.glob("*") if p.suffix in (".webp", ".png")]
    )
    print()
    report(paths)
    return 0


if __name__ == "__main__":
    sys.exit(main())
