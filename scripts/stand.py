"""Build transparent character stands + face portraits from the delivered three-view sheets.

Usage (from anywhere, interpreter must be isolated):
    python -I scripts/stand.py
    python -I scripts/stand.py --only chenmo lihang
    python -I scripts/stand.py --src <dir>

Source art: ../../untrusted/reset-chars/0N_*_三视图.png (front view only). The same art is
also mirrored, downscaled, under src/assets/gallery/char-*.webp; the PNG is used because it
carries ~1.5x more linear resolution. Nothing in untrusted/ is executed.

Pipeline per character
  1. crop the front view (fixed measured box; the three views never touch)
  2. matte: near-white threshold -> flood fill background from the crop border ->
     large enclosed white gaps (between legs) and neutral floor shadows -> background ->
     drop dust specks -> erode 1 px -> 1 px feather (true alpha, no white fringe)
  3. bleed edge colour outward so filtering on dark scenes cannot pull white
  4. premultiplied-safe LANCZOS resize to the stand canvas (1000x1500, feet on the bottom edge)
  5. accent rim light (screen blend, 8-14 %) on the top-left silhouette edge
  6. mild S-curve, unsharp after upscale
  7. lossy WebP with full-quality alpha, quality stepped down until the byte budget holds

Outputs
    src/assets/stand/<id>.webp            1000x1500 RGBA, <= 220 KB
    src/assets/stand/<id>_face.webp       256x256  RGBA, <= 40 KB   (general spec path)
    src/assets/portrait/<id>.webp         byte-identical copy of <id>_face.webp (work-order path)
    src/assets/stand/ai_online.webp       512x512  face-screen state, lit
    src/assets/stand/ai_dark.webp         512x512  face-screen state, off
    src/assets/stand/lihang_{trust,cautious,distant}.webp   1000x1500 pose/micro-expression states

Framing note: the work order also asks for "eyeline at 38 % height" with "feet on the bottom
edge". For a full-length figure those two are geometrically exclusive (38 % would need ~33 %
empty head-room above the hair), so the stands use the natural full-length eyeline
(11.4-15.4 %; the AI's screen sits at 29.9 %). The 38 % rule is applied to the 256 face crops
where the silhouette allows it (chenmo / wang / lihang / zhouning); the three tall-eared
characters keep the ears complete instead of forcing the number.

Idempotent: outputs are deterministic and overwritten in place.
"""

from __future__ import annotations

import argparse
import io
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent          # reset-game/
DEFAULT_SRC = ROOT.parent / "untrusted" / "reset-chars"
STAND_DIR = ROOT / "src" / "assets" / "stand"
PORTRAIT_DIR = ROOT / "src" / "assets" / "portrait"

STAND_W, STAND_H = 1000, 1500
RIM_WARM = (226, 185, 138)      # 3200K rim light, ties the painted figure into the cold plate
RIM_AI = (201, 80, 63)          # the AI has one warm accent: its own screen
TOP_MARGIN = 48              # head-room in px (3.2 %)
FACE_PX = 256
FACE_LIMIT_KB = 40
STAND_LIMIT_KB = 220

# Front-view boxes measured on the 1774x887 sheets (x0, y0, x1, y1) incl. ~20 px margin.
# eye = iris centre, used to place the 256 face crop (eyeline ~38 % where the silhouette allows).
CHARS = {
    "chenmo": dict(
        file="01_陈默_羊_三视图.png", box=(293, 0, 643, 875),
        eye=(469, 93), head_top=13, head_w=201, name="陈默",
    ),
    "wang": dict(
        file="02_王经理_狼_三视图.png", box=(228, 0, 594, 875),
        eye=(411, 80), head_top=6, head_w=148, name="王经理",
    ),
    "lihang": dict(
        file="03_李航_灰猫_三视图.png", box=(275, 0, 594, 875),
        eye=(434, 84), head_top=12, head_w=134, name="李航",
    ),
    "xulan": dict(
        file="04_许岚_兔_三视图.png", box=(316, 0, 579, 875),
        eye=(444, 118), head_top=11, head_w=156, name="许岚",
    ),
    "ai": dict(
        file="07_归档助手_机械兔_三视图.png", box=(305, 0, 599, 875),
        eye=(451, 250), head_top=15, head_w=253, name="归档助手",
    ),
    "zhouye": dict(
        file="05_周野_橘猫_三视图.png", box=(256, 0, 590, 875),
        eye=(419, 95), head_top=9, head_w=162, name="周野",
    ),
    "zhouning": dict(
        file="06_周宁_熊_三视图.png", box=(161, 0, 625, 886),
        eye=(392, 95), head_top=15, head_w=171, name="周宁",
    ),
}

# face crop tuning: (crop_top, crop_size) in source px.  None = derive from the 38 % rule.
FACE_CROP = {
    "chenmo": (5, 232),
    "wang": (0, 210),
    "lihang": (8, 200),
    "xulan": (3, 250),
    "zhouye": (2, 215),
    "zhouning": (10, 224),
    "ai": (8, 350),
}

# Li Hang state deltas: body lean around the feet + independent head tilt around the neck.
LIHANG_STATES = {
    "trust":    dict(angle=0.50, dx=-6, dy=-2, tilt=2.2, rim=(226, 185, 138), rim_amt=0.14, brow=-0.015, bright=1.015, sat=1.03),
    "cautious": dict(angle=-0.60, dx=4, dy=3, tilt=-1.6, rim=(198, 176, 154), rim_amt=0.09, brow=0.055, bright=0.990, sat=0.97),
    "distant":  dict(angle=-1.45, dx=11, dy=3, tilt=-3.0, rim=(143, 168, 191), rim_amt=0.08, brow=0.085, bright=0.950, sat=0.88),
}


# ----------------------------------------------------------------------------- matte
def matte(rgb: np.ndarray, thresh: int = 12, erode: int = 1, feather: float = 0.9) -> tuple[np.ndarray, np.ndarray]:
    """Alpha from a white studio background. Returns float32 0..1.

    - near-white threshold, flood-filled from the crop border
    - large enclosed pure-white pockets (gaps between legs) become background too
    - neutral contact shadows on the floor are background (no baked shadow)
    - erode 1 px, suppress residual white fringe on the outer 2 px, 1 px feather
    """
    a = rgb.astype(np.int16)
    d = 255 - a.min(axis=2)
    chroma = a.max(axis=2) - a.min(axis=2)
    near_white = d <= thresh
    lab, n = ndimage.label(near_white)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    bg = np.isin(lab, list(border))
    if n:
        sizes = ndimage.sum(near_white, lab, np.arange(1, n + 1))
        med = ndimage.median(d, lab, np.arange(1, n + 1))
        for i in range(1, n + 1):
            if i not in border and sizes[i - 1] >= 120 and med[i - 1] <= 3.0:
                bg |= (lab == i)

    shadow_ok = (chroma <= 12) & (a.min(axis=2) >= 205)
    lab3, _ = ndimage.label(bg | shadow_ok, np.ones((3, 3)))
    keep = np.unique(lab3[bg])
    keep = keep[keep > 0]
    bg = np.isin(lab3, keep)

    fg = ~bg
    lab4, n4 = ndimage.label(fg)
    sizes4 = ndimage.sum(fg, lab4, np.arange(1, n4 + 1))
    fg = np.concatenate([[False], sizes4 >= 24])[lab4]
    if erode:
        fg = ndimage.binary_erosion(fg, np.ones((3, 3)), iterations=erode)

    # outer 2 px: cut what is still white and pull colour inwards (kills fringe)
    inner = ndimage.binary_erosion(fg, np.ones((3, 3)), iterations=2)
    band = fg & ~inner
    whiteish = (a.min(axis=2) >= 236) & (chroma <= 10)
    idx = ndimage.distance_transform_edt(~inner, return_distances=False, return_indices=True)
    smooth = rgb[idx[0], idx[1]]
    fix = band & whiteish
    rgb = rgb.copy()
    rgb[fix] = smooth[fix]

    alpha = fg.astype(np.float32)
    alpha[fix] *= 0.12
    if feather:
        alpha = ndimage.gaussian_filter(alpha, feather)
        alpha = np.clip((alpha - 0.28) / 0.44, 0.0, 1.0)
    return rgb, alpha


def bleed(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """Extend silhouette colour into transparent pixels (kills white/black fringes when filtered)."""
    clear = alpha < 0.02
    if not clear.any():
        return rgb
    idx = ndimage.distance_transform_edt(clear, return_distances=False, return_indices=True)
    return rgb[idx[0], idx[1]]


def bleed_image(im: Image.Image) -> Image.Image:
    arr = np.asarray(im).copy()
    rgb = arr[..., :3].astype(np.float32)
    alpha = arr[..., 3].astype(np.float32) / 255.0
    arr[..., :3] = bleed(rgb, alpha).astype(np.uint8)
    return Image.fromarray(arr, "RGBA")


def to_rgba(rgb: np.ndarray, alpha: np.ndarray) -> Image.Image:
    arr = np.dstack([np.clip(rgb, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    return Image.fromarray(arr, "RGBA")


def resize_rgba(im: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Resize premultiplied so edge alpha stays clean, then unpremultiply."""
    f = np.asarray(im).astype(np.float32) / 255.0
    a = f[..., 3:4]
    pm = np.concatenate([f[..., :3] * a, a], axis=2)
    pim = Image.fromarray(np.clip(pm * 255, 0, 255).astype(np.uint8), "RGBA")
    out = np.asarray(pim.resize(size, Image.LANCZOS)).astype(np.float32) / 255.0
    a2 = out[..., 3:4]
    rgb = np.where(a2 > 1e-4, out[..., :3] / np.maximum(a2, 1e-4), 0.0)
    res = np.concatenate([np.clip(rgb, 0, 1) * 255, a2 * 255], axis=2)
    return Image.fromarray(np.clip(res, 0, 255).astype(np.uint8), "RGBA")


# ----------------------------------------------------------------------------- look
def unsharp(im: Image.Image, radius: float = 1.1, percent: int = 52, threshold: int = 3) -> Image.Image:
    rgb = im.convert("RGB").filter(ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=threshold))
    out = Image.merge("RGBA", (*rgb.split(), im.getchannel("A")))
    return out


def s_curve(im: Image.Image, strength: float = 0.02) -> Image.Image:
    """Very mild contrast S; keeps the painted render intact."""
    x = np.arange(256, dtype=np.float32) / 255.0
    y = x - strength * np.sin(2.0 * np.pi * x)
    lut = np.clip(y * 255, 0, 255).astype(np.uint8)
    r, g, b, a = im.split()
    return Image.merge("RGBA", (r.point(lut.tolist()), g.point(lut.tolist()), b.point(lut.tolist()), a))


def rim_light(im: Image.Image, colour: tuple[int, int, int], amount: float = 0.11,
              dx: int = 6, dy: int = 9, blur: float = 3.6) -> Image.Image:
    """Screen-blend an accent band along the top-left silhouette (8-14 %)."""
    arr = np.asarray(im).astype(np.float32)
    alpha = arr[..., 3] / 255.0
    shifted = np.zeros_like(alpha)
    shifted[dy:, dx:] = alpha[: alpha.shape[0] - dy, : alpha.shape[1] - dx]
    band = np.clip(alpha - shifted, 0.0, 1.0)
    band = ndimage.gaussian_filter(band, blur)
    band = np.clip(band * 2.4, 0.0, 1.0) * alpha

    col = np.array(colour, dtype=np.float32) / 255.0
    rgb = arr[..., :3] / 255.0
    screen = 1.0 - (1.0 - rgb) * (1.0 - col)
    m = (band * amount)[..., None]
    out = rgb * (1.0 - m) + screen * m
    arr[..., :3] = np.clip(out * 255, 0, 255)
    return Image.fromarray(arr.astype(np.uint8), "RGBA")


def grade(im: Image.Image, brightness: float = 1.0, saturation: float = 1.0) -> Image.Image:
    arr = np.asarray(im).astype(np.float32)
    rgb = arr[..., :3] / 255.0
    if saturation != 1.0:
        grey = rgb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        rgb = grey[..., None] + (rgb - grey[..., None]) * saturation
    rgb = np.clip(rgb * brightness, 0, 1)
    arr[..., :3] = rgb * 255
    return Image.fromarray(arr.astype(np.uint8), "RGBA")


def cool_shell(im: Image.Image, strength: float = 0.7) -> Image.Image:
    """AI only: pull the low-saturation ivory shell toward a cool steel white.

    Same value structure and materials, only the light temperature changes, so the
    delivered "冷色外壳" reads without touching the design.
    """
    a = np.asarray(im).astype(np.float32)
    rgb = a[..., :3] / 255.0
    mx = rgb.max(axis=2)
    mn = rgb.min(axis=2)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    shell = ((sat < 0.24) & (mx > 0.50)).astype(np.float32)
    shell = ndimage.gaussian_filter(shell, 1.2)[..., None]
    grey = (rgb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32))[..., None]
    cool = grey * np.array([0.93, 0.985, 1.045], dtype=np.float32)
    out = rgb * (1 - shell * strength) + cool * shell * strength
    a[..., :3] = np.clip(out, 0, 1) * 255
    return Image.fromarray(a.astype(np.uint8), "RGBA")


# ----------------------------------------------------------------------------- save
def save_webp(im: Image.Image, path: Path, limit_kb: int, start_q: int = 90) -> tuple[int, int]:
    path.parent.mkdir(parents=True, exist_ok=True)
    q = start_q
    best = None
    while q >= 62:
        buf = io.BytesIO()
        im.save(buf, "WEBP", quality=q, method=6, alpha_quality=100)
        data = buf.getvalue()
        if len(data) <= limit_kb * 1024:
            path.write_bytes(data)
            return q, len(data)
        best = (q, data)
        q -= 3
    path.write_bytes(best[1])
    return best[0], len(best[1])


def check(path: Path, expect: tuple[int, int], limit_kb: int | None = None) -> dict:
    im = Image.open(path)
    im.load()
    arr = np.asarray(im.convert("RGBA"))
    alpha = arr[..., 3]
    return dict(
        path=str(path.relative_to(ROOT)), size=im.size, mode=im.mode,
        kb=round(path.stat().st_size / 1024, 1),
        ok_size=im.size == expect,
        ok_kb=limit_kb is None or path.stat().st_size <= limit_kb * 1024,
        top_alpha=[int(alpha[0, 0]), int(alpha[0, -1])],
        bottom_alpha=[int(alpha[-1, 0]), int(alpha[-1, -1])],
        opaque_pct=round(float((alpha > 250).mean() * 100), 1),
        zero_pct=round(float((alpha == 0).mean() * 100), 1),
        bbox=Image.fromarray(alpha).getbbox(),
    )


# ----------------------------------------------------------------------------- build
def build_stand(cid: str, rgb: np.ndarray, alpha: np.ndarray) -> Image.Image:
    """Place the figure so the feet touch the bottom edge, head-room fixed."""
    ys, xs = np.where(alpha > 0.35)
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    target_h = STAND_H - TOP_MARGIN
    scale = target_h / (y1 - y0 + 1)
    if (x1 - x0 + 1) * scale > STAND_W * 0.94:
        scale = STAND_W * 0.94 / (x1 - x0 + 1)
    # centre on the neck/head axis, not the asymmetric bbox (tails / bags)
    bx = CHARS[cid]["box"][0]
    cx = CHARS[cid]["eye"][0]
    new_w = int(round(rgb.shape[1] * scale))
    new_h = int(round(rgb.shape[0] * scale))
    im = resize_rgba(to_rgba(rgb, alpha), (new_w, new_h))

    canvas = Image.new("RGBA", (STAND_W, STAND_H), (0, 0, 0, 0))
    px = int(round(STAND_W / 2 - (cx - bx) * scale))
    py = STAND_H - int(round((y1 + 1) * scale))
    canvas.alpha_composite(im, (px, py))

    canvas = unsharp(canvas, radius=1.05, percent=46, threshold=3)
    canvas = s_curve(canvas, 0.05)
    return bleed_image(canvas)


def build_face(cid: str, rgb: np.ndarray, alpha: np.ndarray) -> Image.Image:
    cfg = CHARS[cid]
    bx, by = cfg["box"][0], cfg["box"][1]
    eye_x, eye_y = cfg["eye"]
    top, size = FACE_CROP[cid]
    left = int(round(eye_x - size / 2))
    src = np.dstack([rgb, np.clip(alpha * 255, 0, 255)])
    pie = Image.fromarray(src.astype(np.uint8), "RGBA")
    crop = pie.crop((left - bx, top - by, left - bx + size, top - by + size))
    out = resize_rgba(crop, (FACE_PX, FACE_PX))
    out = unsharp(out, radius=0.7, percent=40, threshold=2)
    return bleed_image(out)


def build_ai_states(rgb: np.ndarray, alpha: np.ndarray) -> tuple[Image.Image, Image.Image]:
    """Face-screen close-up: online (red glow) and dark (screen off)."""
    left, top, size = 276, 8, 350
    bx, by = CHARS["ai"]["box"][0], CHARS["ai"]["box"][1]
    src = np.dstack([rgb, np.clip(alpha * 255, 0, 255)])
    pie = Image.fromarray(src.astype(np.uint8), "RGBA")
    face = pie.crop((left - bx, top - by, left - bx + size, top - by + size))

    # screen superellipse in sheet coords -> crop coords
    cx, cy, rx, ry = 451 - left, 250 - top, 87, 58
    yy, xx = np.mgrid[0:size, 0:size]
    n = 2.6
    inside = ((np.abs(xx - cx) / rx) ** n + (np.abs(yy - cy) / ry) ** n) <= 1.0
    mask = ndimage.gaussian_filter(inside.astype(np.float32), 2.0)
    mask = np.clip(mask * 1.06, 0, 1)

    arr = np.asarray(face).astype(np.float32)

    # ---- online: keep the painted bars, push the red bloom a little
    on = arr.copy()
    scr_rgb = on[..., :3]
    red = np.clip((scr_rgb[..., 0] - scr_rgb[..., 1] - 14) / 90.0, 0, 1) * mask
    bloom = ndimage.gaussian_filter(red, 7.0)
    glow = np.array([201, 80, 63], dtype=np.float32)
    for c in range(3):
        add = bloom * glow[c] * 0.55
        on[..., c] = 255 - (255 - on[..., c]) * (1 - add / 255.0)
    on[..., :3] = np.clip(on[..., :3] * 1.02, 0, 255)

    # ---- dark: repaint the glass with a cold near-black gradient + one soft reflection
    h, w = size, size
    gy = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    top_col = np.array([26, 12, 14], dtype=np.float32)
    bot_col = np.array([5, 5, 7], dtype=np.float32)
    fill = top_col * (1 - gy) + bot_col * gy
    fill = np.broadcast_to(fill, (h, w, 3))
    # glass sheen: soft reflection near the top-left + a cool kick bottom-right
    sheen = np.exp(-(((xx - (cx - 24)) / 44.0) ** 2 + ((yy - (cy - 31)) / 15.0) ** 2))
    sheen = ndimage.gaussian_filter(sheen, 2.4) * 0.30
    fill = fill + sheen[..., None] * np.array([210, 224, 232], dtype=np.float32)
    kick = np.exp(-(((xx - (cx + 30)) / 52.0) ** 2 + ((yy - (cy + 26)) / 18.0) ** 2))
    kick = ndimage.gaussian_filter(kick, 3.0) * 0.10
    fill = fill + kick[..., None] * np.array([120, 170, 190], dtype=np.float32)

    dark = arr.copy()
    m3 = mask[..., None]
    dark[..., :3] = dark[..., :3] * (1 - m3) + fill * m3
    # a faint residual red at the very bottom of the panel (screen not fully dead)
    dark[..., :3] += (mask * np.clip((gy[..., 0] - 0.62) / 0.38, 0, 1) * 0.10)[..., None] * np.array([90, 8, 6])

    on_im = Image.fromarray(np.clip(on, 0, 255).astype(np.uint8), "RGBA")
    dark_im = Image.fromarray(np.clip(dark, 0, 255).astype(np.uint8), "RGBA")
    on_im = cool_shell(resize_rgba(on_im, (512, 512)), 0.7)
    dark_im = cool_shell(resize_rgba(dark_im, (512, 512)), 0.7)
    on_im = rim_light(unsharp(on_im, 0.7, 35, 2), RIM_AI, 0.10, 3, 4, 2.4)
    dark_im = rim_light(unsharp(dark_im, 0.7, 30, 2), (159, 216, 224), 0.08, 3, 4, 2.4)
    return bleed_image(on_im), bleed_image(dark_im)


def build_lihang_states(base: Image.Image, scale: float,
                        offset: tuple[int, int]) -> dict[str, Image.Image]:
    """Same stand, micro pose + brow shading + rim temperature. No costume edits."""
    out = {}
    eye_x, eye_y = CHARS["lihang"]["eye"]
    ex = offset[0] + (eye_x - CHARS["lihang"]["box"][0]) * scale
    ey = offset[1] + (eye_y - CHARS["lihang"]["box"][1]) * scale
    for name, d in LIHANG_STATES.items():
        im = base.rotate(d["angle"], resample=Image.BICUBIC, center=(STAND_W / 2, STAND_H))
        shifted = Image.new("RGBA", im.size, (0, 0, 0, 0))
        shifted.alpha_composite(im, (d["dx"], d["dy"]))
        im = shifted
        # head tilt around the neck base, feathered so the collar hides the seam
        hx, hy = ex + d["dx"], ey + d["dy"]
        mask = Image.new("L", im.size, 0)
        ImageDraw.Draw(mask).ellipse([hx - 150, hy - 175, hx + 150, hy + 112], fill=255)
        mask = mask.filter(ImageFilter.GaussianBlur(18))
        turned = im.rotate(d["tilt"], resample=Image.BICUBIC, center=(hx, hy + 95))
        im = Image.composite(turned, im, mask)
        im = grade(im, d["bright"], d["sat"])

        # brow / eyelid micro-shading, soft and local
        shade = Image.new("L", im.size, 0)
        dr = ImageDraw.Draw(shade)
        for side in (-1, 1):
            exx = ex + side * 30 * scale
            dr.ellipse([exx - 26 * scale, ey - 30 * scale, exx + 26 * scale, ey - 8 * scale], fill=255)
        shade = shade.filter(ImageFilter.GaussianBlur(6.0))
        if d["brow"] > 0:
            dark = Image.new("RGBA", im.size, (34, 24, 20, 255))
            im = Image.composite(dark, im, shade.point(lambda v: int(v * d["brow"])))
        elif d["brow"] < 0:
            light = Image.new("RGBA", im.size, (235, 214, 190, 255))
            im = Image.composite(light, im, shade.point(lambda v: int(v * -d["brow"])))
        im = rim_light(im, d["rim"], d["rim_amt"], 5, 8, 3.2)
        bb = im.getchannel("A").getbbox()
        if bb and bb[3] != STAND_H:
            fixed = Image.new("RGBA", im.size, (0, 0, 0, 0))
            fixed.alpha_composite(im, (0, STAND_H - bb[3]))
            im = fixed
        out[name] = im
    return out


def load_front(cfg: dict, src_dir: Path) -> tuple[np.ndarray, np.ndarray]:
    im = Image.open(src_dir / cfg["file"]).convert("RGB")
    x0, y0, x1, y1 = cfg["box"]
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(im.width, x1), min(im.height, y1)
    rgb = np.asarray(im.crop((x0, y0, x1, y1))).astype(np.float32)
    rgb, alpha = matte(rgb)
    rgb = bleed(rgb, alpha)
    return rgb, alpha


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--src", type=Path, default=DEFAULT_SRC)
    ap.add_argument("--only", nargs="*", default=None, choices=sorted(CHARS))
    ap.add_argument("--no-portrait-copy", action="store_true")
    args = ap.parse_args(argv)

    ids = args.only or list(CHARS)
    report = []

    for cid in ids:
        cfg = CHARS[cid]
        rgb, alpha = load_front(cfg, args.src)
        base = build_stand(cid, rgb, alpha)
        if cid == "ai":
            base = cool_shell(base, 0.75)
        stand = rim_light(base, RIM_AI if cid == "ai" else RIM_WARM, 0.13 if cid == "ai" else 0.12, 6, 9, 3.8)
        q, size = save_webp(stand, STAND_DIR / f"{cid}.webp", STAND_LIMIT_KB)
        report.append(("stand", cid, check(STAND_DIR / f"{cid}.webp", (STAND_W, STAND_H), STAND_LIMIT_KB), q, size))

        face = build_face(cid, rgb, alpha)
        if cid == "ai":
            face = cool_shell(face, 0.75)
        face = rim_light(face, RIM_AI if cid == "ai" else RIM_WARM, 0.09, 2, 3, 1.8)
        q, size = save_webp(face, STAND_DIR / f"{cid}_face.webp", FACE_LIMIT_KB, start_q=90)
        report.append(("face", cid, check(STAND_DIR / f"{cid}_face.webp", (FACE_PX, FACE_PX), FACE_LIMIT_KB), q, size))
        if not args.no_portrait_copy:
            (PORTRAIT_DIR).mkdir(parents=True, exist_ok=True)
            (PORTRAIT_DIR / f"{cid}.webp").write_bytes((STAND_DIR / f"{cid}_face.webp").read_bytes())

        if cid == "ai":
            on, dark = build_ai_states(rgb, alpha)
            for nm, img in (("ai_online", on), ("ai_dark", dark)):
                q, size = save_webp(img, STAND_DIR / f"{nm}.webp", 150, start_q=92)
                report.append(("state", nm, check(STAND_DIR / f"{nm}.webp", (512, 512), 150), q, size))

        if cid == "lihang":
            # recover placement used by build_stand to map the eye onto the canvas
            ys, xs = np.where(alpha > 0.35)
            y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
            scale = (STAND_H - TOP_MARGIN) / (y1 - y0 + 1)
            if (x1 - x0 + 1) * scale > STAND_W * 0.94:
                scale = STAND_W * 0.94 / (x1 - x0 + 1)
            offset = (int(round(STAND_W / 2 - (cfg["eye"][0] - cfg["box"][0]) * scale)), STAND_H - int(round((y1 + 1) * scale)))
            states = build_lihang_states(base, scale, offset)
            for nm, img in states.items():
                q, size = save_webp(img, STAND_DIR / f"lihang_{nm}.webp", STAND_LIMIT_KB)
                report.append(("state", f"lihang_{nm}", check(STAND_DIR / f"lihang_{nm}.webp", (STAND_W, STAND_H), STAND_LIMIT_KB), q, size))

    print(f"{'kind':6} {'id':14} {'size':11} {'mode':5} {'KB':>7} {'q':>3}  {'alpha0%':>7} {'opaque%':>7}  top-alpha    bbox")
    for kind, cid, c, q, size in report:
        print(f"{kind:6} {cid:14} {str(c['size']):11} {c['mode']:5} {c['kb']:7.1f} {q:3d}  {c['zero_pct']:7.1f} {c['opaque_pct']:7.1f}  {c['top_alpha']}  {c['bbox']}")
    bad = [r for r in report if not r[2]["ok_size"] or not r[2]["ok_kb"]
           or r[2]["top_alpha"] != [0, 0]
           or (r[0] != "face" and r[1] != "ai_online" and r[1] != "ai_dark" and r[2]["bbox"][3] != STAND_H)]
    print(f"\n{len(report)} files, {sum(r[2]['kb'] for r in report)/1024:.2f} MB total; geometry/alpha failures: {len(bad)}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
