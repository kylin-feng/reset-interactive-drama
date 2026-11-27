"""Build the five ending / title CGs for RESET (1600x900 WebP q82, <=260 KB each).

Run with an isolated interpreter, from anywhere:

    python -I scripts/cg_end.py
    python -I scripts/cg_end.py --only title end_d      # development helper

Outputs (src/assets/cg/):
    title_keyart.webp     E_A / title key art: rainy backstage, Chen Mo from behind,
                          cold-green terminal mid-ground, right half kept dark for type.
    end_a_morning.webp    09:00 design dept, cold white morning + a 3000 K lamp left on,
                          black monitor with a horned reflection, empty chair, blank sheet,
                          brown bag.  Re-photographed from untrusted/ref-v44/assets/end_a.png:
                          the cardboard box is rebuilt out of the cubicle, the red beacon is
                          killed, a blank mood board is pinned up; the lamp sits at the right
                          frame edge with its warm spill.
    end_b_gate.webp       00:12 glass access door, Chen Mo from behind, badge hanging from
                          the hand, wet street reflection, red reader dot, cold white
                          light strips inside.
    end_c_review.webp     top-down review table, four columns of blank paper, evidence lamp,
                          paper clips + red seal shapes.  Built from scratch.
    end_d_receipt.webp    printer output close-up, blank receipt curling out, 2700 K stair
                          light at right rear.  Re-photographed / regraded from
                          untrusted/ref-v44/assets/s06_print_room.png.

Sources and honesty notes
    * Chen Mo is never redrawn.  The back-facing body is the BACK panel of the same
      three-view sheet the stand job cropped (untrusted/reset-chars/01_陈默_羊_三视图.png),
      matted with the same near-white flood-fill technique.  The horned head used for the
      monitor reflection in E_A is cut from src/assets/stand/chenmo.webp (the stand job).
    * Night scenes use the reference live-action plates (shot_reset_door + s04_street for
      E_B, s06_print_room for E_D), uniformly graded cyan/desaturated + grain.  E_A uses the
      end_a.png night plate that the work order explicitly lists as its base, lifted into a
      cold 09:00 morning (this is the one deliberate tension with the general "ref plates
      only for night" rule).  E_C is built from scratch with PIL.
    * The title uses the project's own scene-backstage.webp (3D plate), not a ref photo.
    * No readable glyphs are baked: the "23:59" terminal is a green screen glow with a
      scanline + cursor block, the seal is a shape, the receipt/confirmation sheet are blank.
      Every text region of the backstage plate (monitor, A/B tags, R banners, LED wall,
      trunk, clipboard, sticker, wall board, tape) is painted out before defocus.
    * Compatibility names: title.webp / end_a.webp / end_b.webp / end_c.webp / end_d.webp
      are byte-identical aliases of the five descriptive names above.

    Output protocol: 1600x900 full-bleed (no baked 2.39 bars; the UI supplies any matte),
    WebP quality 82, method 6, <= 260 KB.  The 2.39:1 safe band (y 115-785) is respected for
    the title and the character/terminal; foreground desk objects deliberately sit lower.

All parameters live in the blocks below.  Deterministic (fixed seeds), overwrites in place.
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent            # reset-game/
ASSETS = ROOT / "src" / "assets"
OUT_DIR = ASSETS / "cg"
STAND_DIR = ASSETS / "stand"
REF = ROOT.parent / "untrusted" / "ref-v44" / "assets"
CHARS = ROOT.parent / "untrusted" / "reset-chars"

W, H = 1600, 900
QUALITY = 82
BUDGET_KB = 260

# palette (02 / grading table)
CYAN_DEEP = (6, 11, 14)
CYAN_INK = (5, 10, 13)
WARM_LAMP = (226, 185, 138)
COLD_WHITE = (214, 234, 238)
TERM_GREEN = (118, 226, 179)
SEAL_RED = (168, 52, 44)

# 2.39:1 safe band inside the 16:9 frame (no baked bars; the UI supplies the matte)
SAFE_TOP, SAFE_BOT = 115, 785


# --------------------------------------------------------------------------------------
# small numeric / image helpers
# --------------------------------------------------------------------------------------

def _f(im: Image.Image) -> np.ndarray:
    return np.asarray(im.convert("RGB"), dtype=np.float32) / 255.0


def _im(a: np.ndarray) -> Image.Image:
    return Image.fromarray((np.clip(a, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8), "RGB")


def _rgba(a: np.ndarray) -> Image.Image:
    return Image.fromarray((np.clip(a, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8), "RGBA")


def _arr(im: Image.Image) -> np.ndarray:
    return np.asarray(im, dtype=np.float32) / 255.0


def fit_cover(im: Image.Image, w: int = W, h: int = H) -> Image.Image:
    """Resize + center-crop so the image covers w x h without distortion."""
    r = max(w / im.width, h / im.height)
    nw, nh = max(w, int(round(im.width * r))), max(h, int(round(im.height * r)))
    out = im.resize((nw, nh), Image.LANCZOS)
    x0, y0 = (nw - w) // 2, (nh - h) // 2
    return out.crop((x0, y0, x0 + w, y0 + h))


def gauss(im: Image.Image, r: float) -> Image.Image:
    return im.filter(ImageFilter.GaussianBlur(r))


def screen(base: np.ndarray, layer: np.ndarray, mask) -> np.ndarray:
    m = np.asarray(mask, dtype=np.float32)
    if m.ndim == 2:
        m = m[..., None]
    s = 1.0 - (1.0 - np.clip(base, 0, 1)) * (1.0 - np.clip(layer, 0, 1))
    return base * (1.0 - m) + s * m


def multiply(base: np.ndarray, layer: np.ndarray, mask) -> np.ndarray:
    m = np.asarray(mask, dtype=np.float32)
    if m.ndim == 2:
        m = m[..., None]
    return base * (1.0 - m) + base * np.clip(layer, 0, 1) * m


def add(base: np.ndarray, layer: np.ndarray, mask) -> np.ndarray:
    m = np.asarray(mask, dtype=np.float32)
    if m.ndim == 2:
        m = m[..., None]
    return np.clip(base + layer * m, 0, 1)


def radial(w: int, h: int, cx: float, cy: float, rx: float, ry: float,
           power: float = 2.0, invert: bool = False) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.sqrt(((xx - cx) / max(rx, 1e-3)) ** 2 + ((yy - cy) / max(ry, 1e-3)) ** 2)
    m = np.clip(1.0 - d, 0.0, 1.0) ** power
    return 1.0 - m if invert else m


def vgrad(h: int, w: int, stops) -> np.ndarray:
    """stops = [(pos 0..1, (r,g,b)), ...] -> HxWx3 float."""
    stops = sorted(stops, key=lambda s: s[0])
    ys = np.linspace(0.0, 1.0, h, dtype=np.float32)
    out = np.zeros((h, 3), dtype=np.float32)
    for i in range(len(stops) - 1):
        p0, c0 = stops[i]
        p1, c1 = stops[i + 1]
        m = (ys >= p0) & (ys <= p1) if i < len(stops) - 2 else (ys >= p0)
        t = np.clip((ys - p0) / max(p1 - p0, 1e-6), 0, 1)
        for ch in range(3):
            out[m, ch] = c0[ch] / 255.0 * (1 - t[m]) + c1[ch] / 255.0 * t[m]
    return np.repeat(out[:, None, :], w, axis=1)


def hgrad(h: int, w: int, stops) -> np.ndarray:
    a = vgrad(w, h, stops).transpose(1, 0, 2)     # reuse: sample along x
    return a


def hue_matrix(deg: float) -> np.ndarray:
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return np.array([
        [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
        [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283],
        [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072],
    ], dtype=np.float32)


def grade(im: Image.Image, sat: float = 1.0, bright: float = 1.0, contrast: float = 1.0,
          hue: float = 0.0, s_curve: float = 0.0) -> Image.Image:
    a = _f(im)
    if hue:
        a = a @ hue_matrix(hue).T
    lum = a @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    a = lum[..., None] + (a - lum[..., None]) * sat
    if s_curve:
        s = a * a * (3.0 - 2.0 * a)
        a = a * (1.0 - s_curve) + s * s_curve
    a = (a - 0.5) * contrast + 0.5
    a = a * bright
    return _im(a)


def split_tone(im: Image.Image, shadow=(0.00, 0.035, 0.055), high=(0.045, 0.020, -0.010),
               strength: float = 0.5) -> Image.Image:
    a = _f(im)
    lum = a @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    sw = np.clip(1.0 - lum * 1.6, 0, 1)[..., None] ** 1.5
    hw = np.clip(lum * 1.4 - 0.2, 0, 1)[..., None] ** 1.4
    a = a + np.array(shadow, dtype=np.float32) * sw * strength
    a = a + np.array(high, dtype=np.float32) * hw * strength
    return _im(a)


def cool_desat(im: Image.Image, amount: float = 0.45, tint: float = 0.03) -> Image.Image:
    """Pull saturation out of blue-dominant shadows only (keeps the 2700 K stairs warm)."""
    a = _f(im)
    lum = a @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    blue = a[..., 2] - a[..., 0]
    m = np.clip(blue * 5.0, 0, 1) * np.clip((0.55 - lum) * 3.5, 0, 1)
    m = m[..., None]
    a = lum[..., None] + (a - lum[..., None]) * (1.0 - amount * m)
    a[..., 1] += tint * m[..., 0]
    a[..., 2] += tint * 0.6 * m[..., 0]
    return _im(a)


def vignette(im: Image.Image, strength: float = 0.24, power: float = 2.0) -> Image.Image:
    a = _f(im)
    m = radial(W, H, W / 2, H / 2, W * 0.56, H * 0.56, power=power)
    v = 1.0 - strength * (1.0 - m)
    return _im(a * v[..., None])


def grain(im: Image.Image, amount: float = 0.04, seed: int = 7, chroma: float = 0.0) -> Image.Image:
    a = _f(im)
    rng = np.random.default_rng(seed)
    n = rng.normal(0.0, 1.0, (H, W)).astype(np.float32)
    n = np.clip(n * 0.5 + 0.5, 0, 1)
    # overlay blend of a 50% grey noise plate
    ov = np.where(a < 0.5, 2 * a * n[..., None], 1 - 2 * (1 - a) * (1 - n[..., None]))
    a = a * (1.0 - amount) + ov * amount
    if chroma:
        rng2 = np.random.default_rng(seed + 11)
        nc = rng2.normal(0.0, 1.0, (H, W, 3)).astype(np.float32) * chroma
        a = a + nc
    return _im(a)


def chroma_shift(im: Image.Image, px: int = 1) -> Image.Image:
    if px <= 0:
        return im
    a = np.asarray(im.convert("RGB"), dtype=np.uint8).copy()
    r = np.roll(a[..., 0], px, axis=1)
    b = np.roll(a[..., 2], -px, axis=1)
    a[..., 0], a[..., 2] = r, b
    return Image.fromarray(a, "RGB")


def light_pool(im: Image.Image, cx: float, cy: float, rx: float, ry: float,
               color, opacity: float, power: float = 2.0) -> Image.Image:
    a = _f(im)
    lay = np.ones((H, W, 3), dtype=np.float32) * (np.array(color, dtype=np.float32) / 255.0)
    m = radial(W, H, cx, cy, rx, ry, power=power) * opacity
    return _im(screen(a, lay, m))


def dark_pool(im: Image.Image, cx: float, cy: float, rx: float, ry: float,
              opacity: float, power: float = 2.0) -> Image.Image:
    a = _f(im)
    m = radial(W, H, cx, cy, rx, ry, power=power) * opacity
    return _im(multiply(a, np.zeros_like(a), m))


def soft_rolloff(im: Image.Image, knee: float = 0.90) -> Image.Image:
    """Compress highlights above knee so practicals never clip."""
    a = _f(im)
    over = np.clip(a - knee, 0, 1)
    a = np.where(a > knee, knee + (1.0 - knee) * (over / (1.0 - knee + 1e-6)) ** 0.7, a)
    return _im(a)


def paper_fiber(w: int, h: int, seed: int, base=(239, 230, 214)) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = rng.normal(0, 1, (h, w)).astype(np.float32)
    fine = rng.normal(0, 1, (h * 2, w * 2)).astype(np.float32)
    fine = np.asarray(Image.fromarray(((fine * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8))
                      .resize((w, h), Image.BILINEAR), dtype=np.float32) / 255.0 - 0.5
    tex = n * 0.012 + fine * 0.02
    a = np.ones((h, w, 3), dtype=np.float32) * (np.array(base, dtype=np.float32) / 255.0)
    a = a + tex[..., None]
    # warm/cool broad mottling
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    m = (np.sin(xx / w * 7.0 + 0.9) * np.cos(yy / h * 5.0) * 0.006)
    return np.clip(a + m[..., None], 0, 1)


def rounded_mask(w: int, h: int, box, radius: int, feather: float = 0.0) -> np.ndarray:
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=radius, fill=255)
    if feather:
        m = m.filter(ImageFilter.GaussianBlur(feather))
    return np.asarray(m, dtype=np.float32) / 255.0


def supersample_layer(w: int, h: int, fn, scale: int = 2) -> Image.Image:
    """Draw at scale x then downsample; fn(draw, S) gets a scaled canvas + factor."""
    big = Image.new("RGBA", (w * scale, h * scale), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    fn(d, scale)
    return big.resize((w, h), Image.LANCZOS)


def paste_rgba(base: Image.Image, layer: Image.Image, x: int, y: int) -> Image.Image:
    """Alpha-composite a layer at (x, y), cropping at the canvas edges (negative ok)."""
    out = base.convert("RGBA")
    if layer.mode != "RGBA":
        layer = layer.convert("RGBA")
    w, h = out.size
    lw, lh = layer.size
    sx0, sy0 = max(0, -x), max(0, -y)
    sx1, sy1 = min(lw, w - x), min(lh, h - y)
    if sx0 >= sx1 or sy0 >= sy1:
        return out.convert("RGB")
    if (sx0, sy0, sx1, sy1) != (0, 0, lw, lh):
        layer = layer.crop((sx0, sy0, sx1, sy1))
    out.alpha_composite(layer, (max(0, x), max(0, y)))
    return out.convert("RGB")


def local_blur(im: Image.Image, box, radius: float, feather: float = 8.0,
               darken: float = 0.0) -> Image.Image:
    """Blur (and optionally darken) a feathered rectangle -- used to kill tiny ref labels."""
    x0, y0, x1, y1 = box
    patch = im.crop(box).filter(ImageFilter.GaussianBlur(radius))
    if darken:
        patch = _im(_f(patch) * (1.0 - darken))
    full = im.copy()
    full.paste(patch, (x0, y0))
    m = np.zeros((H, W), dtype=np.float32)
    m[y0:y1, x0:x1] = 1.0
    m = np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(feather)),
                   dtype=np.float32) / 255.0
    out = _f(im) * (1 - m[..., None]) + _f(full) * m[..., None]
    return _im(out)


def shadow_from_alpha(layer: Image.Image, dx: int = 0, dy: int = 0, blur: float = 8.0,
                      opacity: float = 0.55) -> Image.Image:
    a = layer.split()[-1].point(lambda v: int(v * opacity))
    sh = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    sh.putalpha(a)
    sh = sh.filter(ImageFilter.GaussianBlur(blur))
    return sh


# --------------------------------------------------------------------------------------
# Chen Mo: back panel of the same three-view sheet + the stand job's head
# --------------------------------------------------------------------------------------

def _matte_white_sheet(im: Image.Image) -> Image.Image:
    """Near-white background -> true alpha, with white-fringe decontamination.

    The sheet is a 254-white studio sweep with a soft floor shadow.  A plain threshold
    leaves the enclosed white gap between the legs and a grey halo, so we combine:
      * neutral-white test (chroma < 10, luma > 232) for the sweep,
      * flood fill from the border for the soft shadow,
      * a second neutral test down to luma 205 to catch the enclosed leg gap.
    Then erode 1 px, feather 0.9 px and unpremultiply the 1-px rim against the white.
    """
    from collections import deque

    a = np.asarray(im.convert("RGB"), dtype=np.int16)
    lum = a.mean(axis=2)
    chroma = a.max(axis=2) - a.min(axis=2)
    w, h = im.size
    cand = ((chroma < 10) & (lum > 205))
    bg = np.zeros((h, w), dtype=bool)
    dq = deque()
    for x in range(w):
        for y in (0, h - 1):
            if cand[y, x] and not bg[y, x]:
                bg[y, x] = True
                dq.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            if cand[y, x] and not bg[y, x]:
                bg[y, x] = True
                dq.append((x, y))
    while dq:
        x, y = dq.popleft()
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < w and 0 <= ny < h and cand[ny, nx] and not bg[ny, nx]:
                bg[ny, nx] = True
                dq.append((nx, ny))
    # the enclosed white sliver between the calves is unreachable from the border
    enclosed = (chroma < 6) & (lum > 240)
    bg |= enclosed
    alpha = np.where(bg, 0.0, 1.0).astype(np.float32)
    # keep the boots' own shadow out of the matte (feet sit on the frame edge)
    # erode 1 px, then a 0.7 px feather: no white studio rim survives on a dark plate
    alpha = np.asarray(Image.fromarray((alpha * 255).astype(np.uint8))
                       .filter(ImageFilter.MinFilter(3))
                       .filter(ImageFilter.GaussianBlur(0.7)), dtype=np.float32) / 255.0
    # decontaminate the rim: undo the 252-white blend on 1-px edge pixels
    rgb = np.asarray(im.convert("RGB"), dtype=np.float32) / 255.0
    aa = alpha[..., None]
    edge = (aa > 0.05) & (aa < 0.95)
    rgb = np.where(edge, (rgb - (252 / 255.0) * (1 - aa)) / np.clip(aa, 0.08, 1), rgb)
    rgba = np.concatenate([np.clip(rgb, 0, 1), aa], axis=2)
    out = Image.fromarray((rgba * 255 + 0.5).astype(np.uint8), "RGBA")
    return out.crop(out.getbbox())


def chenmo_back() -> Image.Image:
    """Back view from the row-1 three-view sheet (same art as stand/chenmo.webp)."""
    sheet = Image.open(CHARS / "01_陈默_羊_三视图.png").convert("RGB")
    panel = sheet.crop((1100, 0, 1470, 887))
    return _matte_white_sheet(panel)


def chenmo_head_from_stand() -> Image.Image:
    """Horned head cut from the stand job (used for the E_A monitor reflection)."""
    st = Image.open(STAND_DIR / "chenmo.webp").convert("RGBA")
    # head occupies the top ~23% of the 1500 px canvas; bbox x 230-767
    head = st.crop((210, 30, 790, 430))
    a = np.asarray(head, dtype=np.float32) / 255.0
    # keep the alpha, darken to a silhouette
    rgb = a[..., :3] * 0.10
    out = np.concatenate([rgb, a[..., 3:4]], axis=2)
    return Image.fromarray((out * 255).astype(np.uint8), "RGBA")


def tint_character(rgba: Image.Image, brightness: float = 0.72, sat: float = 0.70,
                   warm_rim=(255, 205, 140), cool_rim=(120, 210, 205),
                   rim_strength: float = 0.55, bottom_falloff: float = 0.80) -> Image.Image:
    """Night integration: darken, desaturate, add a right-hand warm rim + left cold fill."""
    a = np.asarray(rgba, dtype=np.float32) / 255.0
    rgb, al = a[..., :3], a[..., 3]
    lum = rgb @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    rgb = lum[..., None] + (rgb - lum[..., None]) * sat
    rgb = (rgb - 0.5) * 0.92 + 0.5
    rgb = np.clip(rgb * brightness, 0, 1)
    # practical light falls off toward the floor
    vf = np.linspace(1.0, bottom_falloff, rgb.shape[0], dtype=np.float32)[:, None, None]
    rgb = rgb * vf
    # split tone: warm highlight, cool shadow (keeps the oatmeal knit from going grey)
    lum2 = rgb @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    warm_t = np.array([1.0, 0.82, 0.60], dtype=np.float32)
    cool_t = np.array([0.45, 0.72, 0.80], dtype=np.float32)
    rgb = rgb + warm_t * (np.clip(lum2, 0, 1) ** 1.6)[..., None] * 0.10
    rgb = rgb + cool_t * (np.clip(1 - lum2, 0, 1) ** 2.0)[..., None] * 0.055
    rgb = np.clip(rgb, 0, 1)
    alpha_img = Image.fromarray((al * 255).astype(np.uint8))
    # right rim: alpha minus a 3 px left-shifted alpha
    shifted = Image.fromarray((al * 255).astype(np.uint8)).transform(
        rgba.size, Image.AFFINE, (1, 0, 3, 0, 1, 1))
    edge = np.asarray(alpha_img, dtype=np.float32) / 255.0 - \
        np.asarray(shifted, dtype=np.float32) / 255.0
    edge = np.clip(edge, 0, 1)
    edge = np.asarray(Image.fromarray((edge * 255).astype(np.uint8))
                      .filter(ImageFilter.GaussianBlur(1.2)), dtype=np.float32) / 255.0
    warm = np.array(warm_rim, dtype=np.float32) / 255.0
    cool = np.array(cool_rim, dtype=np.float32) / 255.0
    # kill the studio-white contour (2-3 px band inside the silhouette) before the rim
    soft = np.asarray(alpha_img.filter(ImageFilter.GaussianBlur(2.2)), dtype=np.float32) / 255.0
    contour = np.clip(al - soft, 0, 1)
    contour = np.asarray(Image.fromarray((contour * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.4)),
                         dtype=np.float32) / 255.0
    rgb = rgb * (1.0 - 0.55 * contour[..., None])
    rgb = screen(rgb, np.ones_like(rgb) * warm, edge * rim_strength)
    # left cold fill edge
    shifted2 = Image.fromarray((al * 255).astype(np.uint8)).transform(
        rgba.size, Image.AFFINE, (1, 0, -3, 0, 1, -1))
    edge2 = np.asarray(alpha_img, dtype=np.float32) / 255.0 - \
        np.asarray(shifted2, dtype=np.float32) / 255.0
    edge2 = np.asarray(Image.fromarray((np.clip(edge2, 0, 1) * 255).astype(np.uint8))
                       .filter(ImageFilter.GaussianBlur(1.5)), dtype=np.float32) / 255.0
    rgb = screen(rgb, np.ones_like(rgb) * cool, edge2 * 0.08)
    out = np.concatenate([np.clip(rgb, 0, 1), al[..., None]], axis=2)
    return Image.fromarray((out * 255 + 0.5).astype(np.uint8), "RGBA")


def add_ground_reflection(canvas: Image.Image, rgba: Image.Image, x: int, y: int,
                          height: int, opacity: float = 0.22, blur: float = 3.5,
                          tint=(80, 150, 150), squash: float = 0.45) -> Image.Image:
    """Mirror a cut-out under its feet, squash, blur, fade, tint."""
    w = max(1, int(round(rgba.width * height / rgba.height)))
    ch = rgba.resize((w, height), Image.LANCZOS)
    ch = ch.transpose(Image.FLIP_TOP_BOTTOM)
    refl_h = max(1, int(round(height * squash)))
    ch = ch.resize((w, refl_h), Image.LANCZOS)
    a = np.asarray(ch, dtype=np.float32) / 255.0
    alpha = a[..., 3:4] * opacity
    # vertical fade
    fade = np.linspace(1.0, 0.0, refl_h, dtype=np.float32)[:, None, None]
    alpha = alpha * fade
    tint_a = np.array(tint, dtype=np.float32) / 255.0
    rgb = a[..., :3] * 0.55 + tint_a * 0.45
    layer = np.concatenate([np.clip(rgb, 0, 1), np.clip(alpha, 0, 1)], axis=2)
    refl = Image.fromarray((layer * 255).astype(np.uint8), "RGBA").filter(ImageFilter.GaussianBlur(blur))
    out = canvas.convert("RGBA")
    out.alpha_composite(refl, (x, y))
    return out.convert("RGB")


# --------------------------------------------------------------------------------------
# E_D · receipt in the print room (reuse s06_print_room, re-photographed)
# --------------------------------------------------------------------------------------

def draw_receipt(w: int, h: int, seed: int = 5, curl: float = 1.0) -> Image.Image:
    """Blank receipt with a curled leading edge + soft paper fibre, RGBA.

    No rules / no glyphs: the only marks are a fibre grain, a single soft fold crease,
    the lit front edge and the darker paper underside peeking below the curl.
    """
    def fn(d: ImageDraw.ImageDraw, S: int) -> None:
        ww, hh = w * S, h * S
        top_y = int(hh * 0.05)
        bot_y = int(hh * 0.80)
        left = int(ww * 0.05)
        right = int(ww * 0.95)

        def edge_y(t: float) -> float:
            # leading edge lifts toward the viewer; the right corner rolls up most
            sag = math.sin(math.pi * min(1.0, t * 1.04)) ** 1.35
            roll = t ** 2.3
            return bot_y - hh * (0.035 * curl * sag + 0.135 * curl * roll)

        # underside band (paper thickness / back side) peeking below the front edge
        under_top = []
        under_bot = []
        n = 36
        for i in range(n + 1):
            t = i / n
            x = left + (right - left) * t
            y = edge_y(t)
            under_top.append((x, y))
            under_bot.append((x, y + hh * 0.045 * (0.5 + 0.5 * math.sin(math.pi * t))))
        d.polygon(under_top + list(reversed(under_bot)), fill=(196, 184, 165, 255))

        pts = []
        for i in range(n + 1):
            t = i / n
            x = left + (right - left) * t
            pts.append((x, edge_y(t)))
        # right side bows in slightly (the hanging sheet is not a card)
        for i in range(1, 8):
            u = i / 8
            x = right - math.sin(math.pi * u) * ww * 0.006
            y = edge_y(1.0) * (1 - u) + top_y * u
            pts.append((x, y))
        for i in range(n + 1):
            t = 1 - i / n
            x = left + (right - left) * t
            y = top_y + int(math.sin(t * math.pi) * hh * 0.012)
            pts.append((x, y))
        for i in range(1, 8):
            u = i / 8
            x = left + math.sin(math.pi * u) * ww * 0.005
            y = top_y * (1 - u) + edge_y(0.0) * u
            pts.append((x, y))
        d.polygon(pts, fill=(247, 243, 233, 255))
        # shadow under the output lip (top of the visible sheet)
        d.rectangle((left, top_y, right, top_y + hh * 0.10), fill=(196, 188, 172, 26))

        # front-edge highlight (the curl catches the room / stair light)
        edge_pts = [(left + (right - left) * i / n, edge_y(i / n)) for i in range(n + 1)]
        for i in range(n):
            d.line([edge_pts[i], edge_pts[i + 1]], fill=(255, 253, 246, 235), width=2 * S)
        # underside shade, deepest at the lifted right corner
        for k in range(5):
            t0 = k / 5
            t1 = (k + 1) / 5
            shade = int(120 * (0.3 + 0.7 * t0))
            d.line([(left + (right - left) * t0, edge_y(t0) + hh * 0.006),
                    (left + (right - left) * t1, edge_y(t1) + hh * 0.006)],
                   fill=(176, 164, 146, shade), width=2 * S)
        # no ruling / no fold line: a receipt is blank here (HTML carries the data)
    raw = supersample_layer(w, h, fn, scale=2)
    # paper fibre noise inside the alpha
    a = np.asarray(raw, dtype=np.float32) / 255.0
    fib = paper_fiber(w, h, seed, base=(247, 243, 233))
    # multiply the fibre into the RGB, keep alpha
    a[..., :3] = a[..., :3] * 0.55 + fib * 0.45
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "RGBA")


def make_end_d() -> Image.Image:
    src = Image.open(REF / "s06_print_room.png").convert("RGB")
    # close crop: printer head + stair door, EXIT sign excluded (it sits above y=500)
    base = fit_cover(src.crop((420, 500, 1320, 1000)), W, H)
    base = grade(base, sat=0.72, bright=0.74, contrast=1.18)
    base = split_tone(base, shadow=(0.00, 0.03, 0.06), high=(0.05, 0.018, -0.005), strength=0.55)
    # room falls off to #050a0d at the left; the stair light stays warm
    a = _f(base)
    xx = np.mgrid[0:H, 0:W][1].astype(np.float32)
    leftmask = np.clip((560 - xx) / 560, 0, 1) ** 1.15
    a = a * (1 - 0.22 * leftmask[..., None])
    base = _im(a)
    base = cool_desat(base, amount=0.45, tint=0.02)
    # the copier's control strip has tiny reference glyphs -- soften them away
    base = local_blur(base, (455, 160, 690, 285), radius=4.2, feather=12, darken=0.08)
    # warm stair spill (2700 K), 26% screen but rolled off
    base = light_pool(base, 1240, 360, 560, 620, (224, 138, 60), 0.20, power=1.7)
    base = light_pool(base, 1120, 700, 420, 260, (224, 138, 60), 0.12, power=2.2)
    # cold ambient bounce from the left wall
    base = light_pool(base, 240, 300, 420, 500, (120, 170, 190), 0.08, power=2.2)
    # a warm spill plane from the open stair door across the floor
    shaft = Image.new("L", (W, H), 0)
    shd = ImageDraw.Draw(shaft)
    shd.polygon([(860, 610), (1600, 560), (1600, 900), (560, 900)], fill=54)
    shaft = shaft.filter(ImageFilter.GaussianBlur(46))
    sha = np.asarray(shaft, dtype=np.float32)[..., None] / 255.0
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([1.0, 0.68, 0.36]),
                      sha * 0.55))
    base = soft_rolloff(base, 0.90)

    # ---- printer output: narrow slit, metal lip, thin roller, curling receipt ----
    slot = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(slot)
    sd.rounded_rectangle((246, 534, 632, 594), radius=8, fill=(8, 11, 13, 255))
    sd.rounded_rectangle((254, 542, 624, 586), radius=6, fill=(2, 3, 4, 255))
    sd.rectangle((254, 542, 624, 553), fill=(0, 0, 0, 255))
    slot = slot.filter(ImageFilter.GaussianBlur(1.6))
    base = paste_rgba(base, slot, 0, 0)

    # portrait receipt (260 x 330): a till roll, not a page
    receipt = draw_receipt(260, 330, seed=21, curl=1.0)
    receipt = receipt.rotate(-1.6, resample=Image.BICUBIC, expand=True)
    ra = np.asarray(receipt, dtype=np.float32) / 255.0
    warm = np.clip(np.linspace(0, 1, receipt.width)[None, :, None], 0, 1) ** 2.2
    ra[..., :3] = np.clip(ra[..., :3] + warm * np.array([0.18, 0.070, -0.015]), 0, 1)
    cold = np.clip(np.linspace(1, 0, receipt.width)[None, :, None], 0, 1) ** 2.2
    ra[..., :3] = np.clip(ra[..., :3] + cold * np.array([-0.05, 0.0, 0.035]), 0, 1)
    grad = np.linspace(1.06, 0.95, receipt.height, dtype=np.float32)[:, None, None]
    ra[..., :3] = np.clip(ra[..., :3] * grad, 0, 1)
    # a little tooth so the sheet is not a vector card
    rngp = np.random.default_rng(121)
    tooth = rngp.normal(0, 1, (receipt.height, receipt.width)).astype(np.float32)
    tooth = np.asarray(Image.fromarray(((tooth * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8))
                       .filter(ImageFilter.GaussianBlur(0.5)), dtype=np.float32) / 255.0 - 0.5
    ra[..., :3] = np.clip(ra[..., :3] + tooth[..., None] * 0.012, 0, 1)
    # the sheet is the key: hold it at ~95% white in the final grade
    ra[..., :3] = np.clip(ra[..., :3] * 1.14, 0, 1)
    receipt = Image.fromarray((ra * 255).astype(np.uint8), "RGBA")
    rx = 300 + (260 - receipt.width) // 2
    # cast shadow onto the copier front
    sh = shadow_from_alpha(receipt, dx=15, dy=20, blur=17, opacity=0.85)
    base = paste_rgba(base, sh, rx, 548)
    base = paste_rgba(base, receipt, rx, 548)
    # metal lip, in front of the paper's hidden top edge
    lip = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lip)
    ld.rounded_rectangle((238, 526, 640, 550), radius=9, fill=(19, 22, 23, 255))
    ld.rounded_rectangle((244, 529, 634, 541), radius=6, fill=(55, 60, 60, 255))
    ld.line([(250, 530), (628, 530)], fill=(150, 165, 165, 200), width=2)
    ld.line([(250, 547), (628, 547)], fill=(2, 4, 5, 255), width=3)
    lip = lip.filter(ImageFilter.GaussianBlur(0.4))
    base = paste_rgba(base, lip, 0, 0)
    # thin output roller peeking through the slit
    roller = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    rd = ImageDraw.Draw(roller)
    rd.rounded_rectangle((292, 546, 574, 578), radius=14, fill=(12, 14, 15, 255))
    rd.rounded_rectangle((300, 551, 566, 561), radius=5, fill=(46, 52, 53, 255))
    rd.line([(304, 552), (562, 552)], fill=(188, 208, 208, 170), width=2)
    rd.ellipse((286, 546, 300, 578), fill=(34, 38, 39, 255))
    rd.ellipse((566, 546, 580, 578), fill=(34, 38, 39, 255))
    roller = roller.filter(ImageFilter.GaussianBlur(0.45))
    base = paste_rgba(base, roller, 0, 0)
    # soft occlusion where the paper leaves the roller
    occ = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(occ)
    od.rectangle((300, 566, 566, 588), fill=(0, 0, 0, 72))
    occ = occ.filter(ImageFilter.GaussianBlur(8))
    base = paste_rgba(base, occ, 0, 0)

    # a single crisp sheet is the subject; a discarded one would only clutter the floor

    # stair handrail specular + doorway haze + warm dust
    base = light_pool(base, 1520, 170, 90, 260, (255, 196, 130), 0.18, power=2.0)
    base = light_pool(base, 1340, 110, 200, 150, (255, 205, 145), 0.12, power=2.0)
    base = light_pool(base, 990, 620, 230, 260, (255, 176, 100), 0.10, power=1.9)
    # step-edge warm catches (reads as 2700 K bouncing off each tread)
    steps = Image.new("L", (W, H), 0)
    st = ImageDraw.Draw(steps)
    for k in range(9):
        y = 60 + k * 78
        st.polygon([(930, y), (1460, y - 20), (1460, y - 12), (930, y + 10)], fill=42)
    steps = steps.filter(ImageFilter.GaussianBlur(6))
    sta2 = np.asarray(steps, dtype=np.float32)[..., None] / 255.0
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([1.0, 0.62, 0.30]),
                      sta2 * 0.55))
    # the light comes from the landing: the upper flight is dimmer
    a2 = _f(base)
    yy = np.mgrid[0:H, 0:W][0].astype(np.float32)
    xx2 = np.mgrid[0:H, 0:W][1].astype(np.float32)
    stairmask = np.clip(1.0 - yy / 520.0, 0, 1) * np.clip((xx2 - 860) / 260.0, 0, 1)
    a2 = a2 * (1.0 - 0.30 * stairmask[..., None])
    base = _im(a2)
    # a faint warm beam in the air
    beam = Image.new("L", (W, H), 0)
    bd = ImageDraw.Draw(beam)
    bd.polygon([(900, 560), (1560, 520), (1600, 760), (760, 900)], fill=40)
    beam = beam.filter(ImageFilter.GaussianBlur(38))
    bea = np.asarray(beam, dtype=np.float32)[..., None] / 255.0
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([1.0, 0.66, 0.38]),
                      bea * 0.65))
    # air / dust in the stair beam
    rng = np.random.default_rng(9)
    dust = Image.new("L", (W, H), 0)
    dd = ImageDraw.Draw(dust)
    for _ in range(220):
        x = int(rng.normal(1280, 150)); y = int(rng.normal(380, 220))
        if 0 <= x < W and 0 <= y < H:
            r = int(rng.integers(0, 2))
            dd.ellipse((x, y, x + r, y + r), fill=int(rng.integers(20, 90)))
    dust = dust.filter(ImageFilter.GaussianBlur(1.2))
    da = np.asarray(dust, dtype=np.float32)[..., None] / 255.0
    base = _im(add(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([1.0, 0.82, 0.58]),
                   da * 0.20))

    base = split_tone(base, strength=0.35)
    base = vignette(base, 0.24)
    # hold the blank receipt at ~95% white after the vignette (it is the subject)
    pm = np.zeros((H, W), dtype=np.float32)
    ra2 = np.asarray(receipt, dtype=np.float32) / 255.0
    hh2, ww2 = ra2.shape[:2]
    y0p, x0p = 548, rx
    y1p, x1p = min(H, y0p + hh2), min(W, x0p + ww2)
    pm[y0p:y1p, x0p:x1p] = ra2[:y1p - y0p, :x1p - x0p, 3]
    pm = np.asarray(Image.fromarray((pm * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2.0)),
                    dtype=np.float32) / 255.0
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * 0.96, pm * 0.30))
    arrp = _f(base) * (1.0 + 0.09 * pm)[..., None]
    base = _im(np.clip(arrp, 0, 1))
    base = grain(base, 0.05, seed=41)
    base = chroma_shift(base, 1)
    return base


# --------------------------------------------------------------------------------------
# title · rainy backstage, Chen Mo from behind, green terminal, right half dark
# --------------------------------------------------------------------------------------

def _patch_flat(im: Image.Image, box, color, texture: float = 0.0, seed: int = 3) -> Image.Image:
    """Fill a rectangle with a gently varying colour (kills reference glyphs)."""
    x0, y0, x1, y1 = box
    a = _f(im)
    rng = np.random.default_rng(seed)
    h, w = y1 - y0, x1 - x0
    n = rng.normal(0, 1, (h, w)).astype(np.float32)
    n = np.asarray(Image.fromarray(((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8))
                   .filter(ImageFilter.GaussianBlur(1.4)), dtype=np.float32) / 255.0 - 0.5
    fill = np.ones((h, w, 3), dtype=np.float32) * (np.array(color, dtype=np.float32) / 255.0)
    fill = fill + n[..., None] * texture
    a[y0:y1, x0:x1] = np.clip(fill, 0, 1)
    return _im(a)


def _blank_tag(im: Image.Image, box, seed: int = 4) -> Image.Image:
    """Replace a printed rack sign with a blank paper tag (shape only, no glyphs)."""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    tag = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(tag)
    d.rounded_rectangle((3, 4, w - 4, h - 4), radius=5, fill=(226, 219, 202, 255))
    d.rounded_rectangle((6, 7, w - 7, h - 7), radius=4, fill=(239, 233, 217, 255))
    # a soft top-down shading
    a = np.asarray(tag, dtype=np.float32) / 255.0
    shade = np.linspace(1.0, 0.86, h, dtype=np.float32)[:, None, None]
    a[..., :3] *= shade
    tag = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "RGBA")
    tag = tag.filter(ImageFilter.GaussianBlur(0.4))
    out = im.convert("RGBA")
    out.alpha_composite(tag, (x0, y0))
    return out.convert("RGB")


def _off_monitor(im: Image.Image, box) -> Image.Image:
    """Turn the bright schedule monitor into a switched-off black panel (no text)."""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    lay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    d.rounded_rectangle((0, 0, w, h), radius=6, fill=(18, 20, 19, 255))
    d.rounded_rectangle((5, 5, w - 5, h - 5), radius=4, fill=(7, 9, 10, 255))
    # a faint cold reflection sweeping the glass
    d.polygon([(10, h * 0.62), (w * 0.55, 0), (w * 0.75, 0), (18, h * 0.86)],
              fill=(70, 92, 98, 34))
    d.line([(5, h - 6), (w - 5, h - 6)], fill=(58, 64, 63, 180), width=2)
    lay = lay.filter(ImageFilter.GaussianBlur(0.3))
    out = im.convert("RGBA")
    out.alpha_composite(lay, (x0, y0))
    return out.convert("RGB")


def draw_terminal(w: int = 118, h: int = 150) -> Image.Image:
    """Small mid-ground terminal: cold green screen, no glyphs (status bars only)."""
    lay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    d.rounded_rectangle((0, 0, w - 1, h - 1), radius=8, fill=(14, 18, 18, 255))
    d.rounded_rectangle((7, 7, w - 8, h - 8), radius=4, fill=(6, 16, 14, 255))
    # screen gradient
    a = np.asarray(lay, dtype=np.float32) / 255.0
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    glow = np.clip(1.0 - np.sqrt(((xx - w * 0.5) / (w * 0.55)) ** 2 + ((yy - h * 0.45) / (h * 0.55)) ** 2), 0, 1)
    screen_mask = np.zeros((h, w), dtype=np.float32)
    screen_mask[9:h - 9, 9:w - 9] = 1.0
    green = np.array(TERM_GREEN, dtype=np.float32) / 255.0
    a[..., :3] += green * (glow * screen_mask)[..., None] * 0.55
    lay = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "RGBA")
    # a cold-green status glow: one scanline + a cursor block (no glyphs, no digits)
    d = ImageDraw.Draw(lay)
    x0 = int(w * 0.18)
    d.line([(x0, int(h * 0.54)), (int(w * 0.80), int(h * 0.54))], fill=(196, 255, 226, 170), width=2)
    d.rectangle((x0, int(h * 0.68), x0 + 9, int(h * 0.68) + 11), fill=(205, 255, 230, 220))
    d.line([(int(w * 0.80), int(h * 0.30)), (int(w * 0.80), int(h * 0.66))], fill=(150, 240, 200, 90), width=2)
    # bloom baked into a larger transparent canvas
    pad = 60
    bloom = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    b = lay.filter(ImageFilter.GaussianBlur(16))
    ba = np.asarray(b, dtype=np.float32) / 255.0
    ba[..., 3] *= 0.38
    bloom.alpha_composite(Image.fromarray((ba * 255).astype(np.uint8), "RGBA"), (pad, pad))
    bloom.alpha_composite(lay, (pad, pad))
    return bloom


def make_title() -> Image.Image:
    src = Image.open(ASSETS / "scene-backstage.webp").convert("RGB")
    # closer backstage crop: racks, mannequins, steamer, practicals (the stage/chest on
    # the right will be buried by the title-side falloff)
    base = fit_cover(src.crop((300, 100, 1500, 775)), W, H)
    # --- kill every reference glyph region BEFORE defocus (no readable text survives) ---
    base = _off_monitor(base, (-12, -6, 168, 262))
    base = _blank_tag(base, (486, 276, 624, 398))
    base = _patch_flat(base, (818, 8, 966, 160), (96, 44, 38), 0.05, 3)      # R banner
    base = _patch_flat(base, (1230, 95, 1590, 405), (10, 16, 18), 0.02, 5)   # LED wall
    base = _patch_flat(base, (1150, 455, 1470, 580), (24, 24, 22), 0.03, 6)  # trunk plate
    base = _patch_flat(base, (1420, 585, 1600, 900), (20, 19, 17), 0.03, 7)  # clipboard
    base = _patch_flat(base, (1225, 760, 1415, 870), (22, 18, 16), 0.03, 8)  # red sticker
    base = _patch_flat(base, (155, 0, 405, 400), (40, 38, 34), 0.04, 9)      # wall board
    # the pinboard becomes blank paper shapes (no drawings / no glyphs)
    pin = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    pn = ImageDraw.Draw(pin)
    for k in range(7):
        x = 180 + (k % 3) * 66
        y = 40 + (k // 3) * 92
        pn.rectangle((x, y, x + 42, y + 62), fill=(150, 146, 132, 46))
    pin = pin.filter(ImageFilter.GaussianBlur(1.2))
    base = paste_rgba(base, pin, 0, 0)
    base = local_blur(base, (0, 780, 430, 900), radius=2.4, feather=18, darken=0.25)
    # cold rainy night base: crush the room, keep only the practicals
    base = grade(base, sat=0.50, bright=0.78, contrast=1.10, hue=-8, s_curve=0.12)
    base = split_tone(base, shadow=(0.0, 0.045, 0.065), high=(0.05, 0.025, 0.005), strength=0.8)
    a = _f(base)
    # strong cold night cast: the backstage goes blue-grey, practicals will re-warm it
    a = a * np.array([0.70, 0.86, 1.00], dtype=np.float32)
    a = a * 0.62
    a = np.clip(a, 0, 1) ** 1.04
    # light falloff: bright back wall, deep floor and ceiling
    fall = vgrad(H, W, [(0.0, (150, 150, 150)), (0.30, (238, 238, 238)),
                        (0.62, (205, 205, 205)), (1.0, (118, 118, 118))])
    a = a * fall
    # right half goes near-black for the title type
    xgrad = np.clip((np.mgrid[0:H, 0:W][1].astype(np.float32) - 870) / 380.0, 0, 1)[..., None]
    a = a * (1 - xgrad * 0.88)
    rg2 = np.clip((np.mgrid[0:H, 0:W][1].astype(np.float32) - 1020) / 260.0, 0, 1)[..., None]
    a = a * (1 - 0.30 * rg2)
    base = _im(a)
    # defocus: the backstage becomes depth (patched areas blend away)
    base = base.filter(ImageFilter.GaussianBlur(6.2))
    # practicals / bokeh: cold stage wash from the rear, tungsten work light at left
    base = light_pool(base, 560, 150, 340, 280, (130, 200, 220), 0.22, power=2.0)
    base = light_pool(base, 760, 90, 240, 190, (110, 175, 195), 0.15, power=2.0)
    base = light_pool(base, 90, 300, 190, 260, (235, 172, 100), 0.13, power=2.2)
    base = light_pool(base, 1210, 140, 320, 240, (80, 150, 165), 0.05, power=2.0)
    # tungsten clamp light at the left edge (motivates the warm rim on Chen Mo)
    clamp = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    cl = ImageDraw.Draw(clamp)
    cl.polygon([(-30, 190), (60, 170), (96, 250), (6, 280)], fill=(10, 12, 11, 255))
    cl.ellipse((36, 244, 100, 286), fill=(255, 232, 186, 255))
    cl.ellipse((48, 252, 88, 278), fill=(255, 247, 222, 255))
    cl.line([(20, 280), (14, 420)], fill=(8, 10, 9, 255), width=5)
    clamp = clamp.filter(ImageFilter.GaussianBlur(2.2))
    base = paste_rgba(base, clamp, 0, 0)
    base = light_pool(base, 70, 300, 150, 220, (255, 194, 120), 0.10, power=2.0)
    # the clamp's dark shade sits in front of the bulb, so it reads as a practical
    shade = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    shd2 = ImageDraw.Draw(shade)
    shd2.polygon([(-40, 170), (84, 150), (124, 236), (6, 286)], fill=(7, 9, 8, 240))
    shd2.line([(84, 150), (124, 236)], fill=(120, 92, 58, 190), width=3)
    shd2.line([(6, 286), (124, 236)], fill=(44, 36, 26, 220), width=4)
    shd2.ellipse((62, 258, 104, 288), fill=(40, 28, 16, 255))
    shade = shade.filter(ImageFilter.GaussianBlur(1.6))
    base = paste_rgba(base, shade, 0, 0)
    # a few out-of-focus stage bulbs
    for bx, by, br, op in ((455, 55, 26, 0.20), (980, 95, 22, 0.14), (720, 40, 18, 0.12)):
        base = light_pool(base, bx, by, br * 5, br * 5, (255, 226, 180), op, power=2.4)

    # let the terminal pool own the centre: pull the mannequins / left rack back
    xx3 = np.mgrid[0:H, 0:W][1].astype(np.float32)
    yy3 = np.mgrid[0:H, 0:W][0].astype(np.float32)
    centre = np.exp(-(((xx3 - 850) / 280.0) ** 2 + ((yy3 - 420) / 330.0) ** 2))
    leftkill = np.clip((300 - xx3) / 300.0, 0, 1)
    a = _f(base)
    a = a * (1 - 0.34 * centre[..., None]) * (1 - 0.18 * leftkill[..., None])
    base = _im(a)
    # a soft rear haze separates the racks / dress forms from the black
    base = light_pool(base, 600, 210, 420, 320, (110, 170, 190), 0.12, power=1.8)
    base = light_pool(base, 420, 120, 260, 220, (90, 140, 160), 0.08, power=2.0)
    # --- foreground silhouettes (backstage depth, drawn after the blur) ---
    fg = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    fd = ImageDraw.Draw(fg)
    # a flight case bottom-left (foreground frame)
    fd.rounded_rectangle((-40, 690, 300, 940), radius=10, fill=(6, 9, 10, 255))
    fd.line([(-40, 720), (300, 720)], fill=(72, 92, 94, 210), width=3)
    fd.line([(0, 690), (0, 940)], fill=(42, 56, 57, 190), width=3)
    fd.rounded_rectangle((28, 748, 92, 786), radius=4, outline=(96, 118, 118, 150), width=2)
    fd.rectangle((54, 760, 66, 774), fill=(126, 146, 146, 140))
    fd.line([(150, 700), (286, 700)], fill=(38, 52, 54, 160), width=2)
    # a cable sweep across the top
    fd.line([(240, 20), (560, 70), (900, 30), (1240, 90)], fill=(4, 7, 8, 220), width=5)
    fd.line([(300, 0), (470, 96), (610, 8)], fill=(4, 7, 8, 200), width=3)
    fg = fg.filter(ImageFilter.GaussianBlur(1.8))
    # cold rim on the foreground shapes (light from the rear)
    fa = np.asarray(fg, dtype=np.float32) / 255.0
    alpha = fa[..., 3:4]
    # right/top edge of the alpha as a rim
    al_img = Image.fromarray((alpha[..., 0] * 255).astype(np.uint8))
    shifted = al_img.transform(al_img.size, Image.AFFINE, (1, 0, 3, 0, 1, 3))
    rim = np.clip(np.asarray(al_img, dtype=np.float32) - np.asarray(shifted, dtype=np.float32), 0, 255) / 255.0
    rim = np.asarray(Image.fromarray((rim * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0)),
                     dtype=np.float32) / 255.0
    fa[..., :3] = np.clip(fa[..., :3] + rim[..., None] * np.array([0.30, 0.46, 0.48]), 0, 1)
    fg = Image.fromarray((np.clip(fa, 0, 1) * 255).astype(np.uint8), "RGBA")
    base = paste_rgba(base, fg, 0, 0)

    # --- floor: wet sheen + reflections ---
    fm = np.clip((np.mgrid[0:H, 0:W][0].astype(np.float32) - 690) / 80.0, 0, 1)[..., None]
    a = _f(base)
    a = a * (1 - fm * 0.16)
    a = a + fm * np.array([0.016, 0.040, 0.044], dtype=np.float32)
    # vertical wet streaks under the practicals
    wet = Image.new("L", (W, H), 0)
    wd = ImageDraw.Draw(wet)
    rngw = np.random.default_rng(44)
    for _ in range(54):
        x = int(rngw.normal(760, 320)); y0 = int(rngw.integers(700, 760))
        ln = int(rngw.integers(30, 150))
        wd.line([(x, y0), (x + int(rngw.integers(-4, 5)), y0 + ln)], fill=int(rngw.integers(10, 42)), width=1)
    wet = wet.filter(ImageFilter.GaussianBlur(1.0))
    wa = np.asarray(wet, dtype=np.float32)[..., None] / 255.0
    a = add(a, np.ones((H, W, 3), dtype=np.float32) * np.array([0.35, 0.58, 0.56]), wa)
    base = _im(a)
    base = light_pool(base, 470, 872, 260, 90, (120, 190, 185), 0.09, power=1.9)
    base = light_pool(base, 700, 890, 520, 180, (70, 150, 150), 0.10, power=2.0)
    base = light_pool(base, 745, 850, 190, 80, TERM_GREEN, 0.12, power=1.8)

    # --- terminal (sharp-ish midground) on a rolling cart ---
    term = draw_terminal(118, 150)
    top_left = (700 - 60, 360 - 60)
    cart = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    cd = ImageDraw.Draw(cart)
    # cart body + top + casters
    cd.rounded_rectangle((654, 636, 862, 716), radius=8, fill=(8, 11, 12, 255))
    cd.rounded_rectangle((648, 628, 868, 644), radius=5, fill=(24, 28, 28, 255))
    cd.line([(654, 632), (862, 632)], fill=(92, 112, 112, 190), width=2)
    cd.line([(758, 510), (758, 636)], fill=(7, 10, 11, 255), width=8)
    for wx in (676, 840):
        cd.ellipse((wx - 12, 716, wx + 12, 740), fill=(5, 8, 9, 255))
    cart = cart.filter(ImageFilter.GaussianBlur(0.8))
    base = paste_rgba(base, cart, 0, 0)
    sh = shadow_from_alpha(term, 0, 0, 18, 0.55)
    base = paste_rgba(base, sh, top_left[0] - 10, top_left[1] - 6)
    base = paste_rgba(base, term, top_left[0], top_left[1])
    # green spill around the terminal + on the cart / floor
    base = light_pool(base, 758, 435, 230, 250, TERM_GREEN, 0.15, power=2.1)
    base = light_pool(base, 740, 700, 200, 110, TERM_GREEN, 0.10, power=2.0)
    base = light_pool(base, 740, 820, 290, 120, TERM_GREEN, 0.09, power=2.0)

    # --- Chen Mo back view (right rim = terminal green, left rim = tungsten work light) ---
    ch = chenmo_back()
    ch = tint_character(ch, brightness=0.70, sat=0.95,
                        warm_rim=(92, 196, 160), cool_rim=(222, 152, 92),
                        rim_strength=0.42, bottom_falloff=0.44)
    # cold top rim from the rear stage wash
    al = np.asarray(ch, dtype=np.float32)[..., 3] / 255.0
    al_img = Image.fromarray((al * 255).astype(np.uint8))
    shf = al_img.transform(al_img.size, Image.AFFINE, (1, 0, 0, 0, 1, 3))
    topedge = np.clip(np.asarray(al_img, dtype=np.float32) - np.asarray(shf, dtype=np.float32), 0, 255) / 255.0
    topedge = np.asarray(Image.fromarray((topedge * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0)),
                         dtype=np.float32) / 255.0
    # only the head / shoulders catch the rear wash (avoids a sticker-like outline)
    tym = np.clip((0.30 * ch.height - np.mgrid[0:ch.height, 0:ch.width][0].astype(np.float32))
                  / (0.30 * ch.height), 0, 1)
    topedge = topedge * tym
    carr = np.asarray(ch, dtype=np.float32) / 255.0
    carr[..., :3] = screen(carr[..., :3], np.ones_like(carr[..., :3]) * np.array([0.42, 0.66, 0.70]),
                           topedge[..., None] * 0.34)
    ch = Image.fromarray((np.clip(carr, 0, 1) * 255).astype(np.uint8), "RGBA")
    ch_h = 650
    ch_w = int(round(ch.width * ch_h / ch.height))
    ch = ch.resize((ch_w, ch_h), Image.LANCZOS)
    # right-hand-at-cuff: nudge/rotate the hand region inward (no redraw)
    cx, cy = int(ch_w * 0.86), int(ch_h * 0.66)
    hand_box = (cx - 26, cy - 34, cx + 30, cy + 50)
    hand = ch.crop(hand_box).rotate(-16, resample=Image.BICUBIC, expand=False)
    ch.paste(hand, (hand_box[0] - 1, hand_box[1] - 3), hand)
    feet_y = 780
    ch_x = 352
    # contact shadow
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.ellipse((ch_x + 6, feet_y - 12, ch_x + ch_w - 2, feet_y + 26), fill=(0, 0, 0, 235))
    sh = sh.filter(ImageFilter.GaussianBlur(9))
    base = paste_rgba(base, sh, 0, 0)
    # ground reflection first, then the body
    base = add_ground_reflection(base, ch, ch_x, feet_y, ch_h, opacity=0.55, blur=5.0,
                                 tint=(80, 175, 158), squash=0.55)
    base = paste_rgba(base, ch, ch_x, feet_y - ch_h)
    # rim accents: terminal green on her right, tungsten kiss on her left
    base = light_pool(base, 610, 480, 150, 320, (120, 230, 195), 0.13, power=2.0)
    base = light_pool(base, 330, 430, 140, 300, (240, 182, 112), 0.10, power=2.0)

    # --- rain streaks (night rain through the backstage windows + wet floor) ---
    rain = Image.new("L", (W, H), 0)
    rd = ImageDraw.Draw(rain)
    rng = np.random.default_rng(15)
    for _ in range(430):
        x = int(rng.normal(380, 380)); y = int(rng.normal(320, 340))
        ln = int(rng.integers(26, 130))
        al = int(rng.integers(12, 62))
        rd.line([(x, y), (x - 11, y + ln)], fill=al, width=1)
    rain = rain.filter(ImageFilter.GaussianBlur(0.5))
    ra = np.asarray(rain, dtype=np.float32)[..., None] / 255.0
    # rain across the stage side; the right half stays clean for the title
    xxr = np.mgrid[0:H, 0:W][1].astype(np.float32)
    keep = np.clip((1080 - xxr) / 360.0, 0, 1) * 0.75 + 0.12
    base = _im(add(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([0.55, 0.75, 0.80]),
                   ra * keep[..., None] * 0.50))
    # a few out-of-focus raindrops on the lens (top corners)
    drops = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dd2 = ImageDraw.Draw(drops)
    for dx, dy, rr in ((240, 92, 9), (1180, 62, 7), (96, 410, 6), (1420, 300, 8)):
        dd2.ellipse((dx - rr, dy - rr, dx + rr, dy + rr), outline=(190, 220, 225, 34), width=2)
        dd2.ellipse((dx - rr + 2, dy - rr + 2, dx + rr - 2, dy + rr - 2), fill=(200, 228, 232, 12))
    drops = drops.filter(ImageFilter.GaussianBlur(2.0))
    base = paste_rgba(base, drops, 0, 0)
    # mist / air
    mist = gauss(base, 26)
    base = _im(screen(_f(base), _f(mist), 0.04))

    base = split_tone(base, shadow=(0, 0.02, 0.03), high=(0.03, 0.02, 0.01), strength=0.35)
    base = vignette(base, 0.28, power=1.9)
    base = grain(base, 0.07, seed=61)
    base = chroma_shift(base, 1)
    return base


# --------------------------------------------------------------------------------------
# E_B · 00:12 glass access gate
# --------------------------------------------------------------------------------------

def make_end_b() -> Image.Image:
    door = Image.open(REF / "shot_reset_door.png").convert("RGB")
    # tight clean door panel: excludes the reference woman (left) and the blue UI overlay
    door = fit_cover(door.crop((850, 260, 1745, 806)), W, H)
    door = grade(door, sat=0.50, bright=0.52, contrast=1.24, hue=-8)
    door = split_tone(door, shadow=(0.0, 0.04, 0.055), high=(0.02, 0.035, 0.045), strength=0.65)
    # interior cold white strips: keep the bands, lift them a touch
    a = _f(door)
    lum = a.mean(axis=2)
    strips = np.clip((lum - 0.50) * 3.0, 0, 1)
    door = _im(add(a, np.ones((H, W, 3), dtype=np.float32) * np.array([0.65, 0.88, 0.94]),
                   strips * 0.30))
    # interior ceiling light pool + a cold wash from behind the glass
    door = light_pool(door, 300, 120, 360, 220, (190, 230, 240), 0.18, power=2.0)
    for sy in (95, 215, 330):
        door = light_pool(door, 320, sy, 300, 34, (205, 238, 244), 0.14, power=1.6)
    door = light_pool(door, 640, 300, 50, 220, (170, 220, 230), 0.10, power=1.8)
    # the far-right ref UI strip must not survive: bury the edge in the dark mullion
    door = local_blur(door, (1400, 0, 1600, 900), radius=7, feather=26, darken=0.55)
    # wet street base (exterior, foreground)
    street = Image.open(REF / "s04_street.png").convert("RGB")
    street = fit_cover(street, W, H)
    street = grade(street, sat=0.60, bright=0.58, contrast=1.20, hue=-8)
    street = gauss(street, 2.4)
    # compose door / wet street; feather the join
    d = _f(door)
    st = _f(street)
    join = 690
    m = np.clip((np.mgrid[0:H, 0:W][0].astype(np.float32) - join) / 42.0, 0, 1)[..., None]
    base = _im(d * (1 - m) + st * m)
    # stone threshold with perspective + a wet highlight
    sill = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sill)
    sd.polygon([(0, 676), (1600, 676), (1600, 706), (0, 724)], fill=(9, 13, 15, 255))
    sd.line([(0, 677), (1600, 677)], fill=(92, 122, 128, 190), width=3)
    sd.line([(0, 700), (1600, 690)], fill=(36, 52, 56, 160), width=2)
    sd.line([(0, 722), (1600, 706)], fill=(1, 3, 4, 255), width=4)
    sill = sill.filter(ImageFilter.GaussianBlur(0.8))
    base = paste_rgba(base, sill, 0, 0)
    # wet floor: reflected door bands + red + a blue sheen
    base = light_pool(base, 300, 820, 360, 150, (140, 200, 220), 0.20, power=1.7)
    base = light_pool(base, 760, 860, 520, 110, (100, 165, 190), 0.14, power=2.0)
    base = light_pool(base, 1180, 850, 380, 100, (100, 155, 175), 0.10, power=2.0)
    # vertical smears of the interior light bands on the wet stone
    for sx in (210, 330, 460, 600):
        base = light_pool(base, sx, 820, 24, 130, (185, 232, 240), 0.17, power=1.8)
    base = light_pool(base, 1400, 810, 44, 140, (240, 76, 62), 0.18, power=1.8)
    base = light_pool(base, 800, 850, 700, 90, (90, 160, 180), 0.08, power=2.0)
    # reader: small wall reader, red LED on the right mullion
    reader = Image.new("RGBA", (90, 130), (0, 0, 0, 0))
    rd = ImageDraw.Draw(reader)
    rd.rounded_rectangle((8, 4, 78, 112), radius=6, fill=(13, 16, 17, 255))
    rd.rounded_rectangle((14, 12, 72, 40), radius=3, fill=(5, 8, 9, 255))
    rd.rectangle((38, 78, 50, 100), fill=(18, 22, 23, 255))
    rd.ellipse((40, 54, 49, 63), fill=(236, 58, 46, 255))
    reader = reader.filter(ImageFilter.GaussianBlur(0.4))
    base = paste_rgba(base, reader, 1362, 360)
    base = light_pool(base, 1405, 420, 70, 70, (245, 66, 54), 0.26, power=2.1)
    a = _f(base)
    rg = np.clip((np.mgrid[0:H, 0:W][1].astype(np.float32) - 1440) / 130.0, 0, 1)[..., None]
    a = a * (1 - 0.78 * rg)
    base = _im(a)
    base = local_blur(base, (1460, 0, 1600, 900), radius=5, feather=24, darken=0.35)
    # a cold blue-white reflection wipe on the glass
    a = _f(base)
    wipe = np.clip(1 - np.abs(np.mgrid[0:H, 0:W][1] - 520) / 80, 0, 1)[..., None] * 0.05
    a = screen(a, np.ones((H, W, 3), dtype=np.float32) * np.array([0.6, 0.8, 0.85]), wipe)
    base = _im(a)

    # --- Chen Mo back view, badge hanging from the right hand ---
    ch = chenmo_back()
    ch = tint_character(ch, brightness=0.68, sat=0.64,
                        warm_rim=(214, 82, 64), cool_rim=(170, 236, 246),
                        rim_strength=0.62, bottom_falloff=0.50)
    ch_h = 650
    ch_w = int(round(ch.width * ch_h / ch.height))
    ch = ch.resize((ch_w, ch_h), Image.LANCZOS)
    feet_y = 800
    ch_x = 330
    ch_y = feet_y - ch_h
    # contact shadow + ground reflection first, then the body
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.ellipse((ch_x + 8, feet_y - 12, ch_x + ch_w - 4, feet_y + 24), fill=(0, 0, 0, 230))
    sh = sh.filter(ImageFilter.GaussianBlur(9))
    base = paste_rgba(base, sh, 0, 0)
    base = add_ground_reflection(base, ch, ch_x, feet_y, ch_h, opacity=0.55, blur=4.0,
                                 tint=(90, 175, 190), squash=0.55)
    # badge: lanyard from the right hand, blank card with a clip, slight swing
    hand_x = ch_x + int(ch_w * 0.86)
    hand_y = ch_y + int(ch_h * 0.70)
    badge = Image.new("RGBA", (110, 160), (0, 0, 0, 0))
    bd = ImageDraw.Draw(badge)
    bd.line([(48, 0), (56, 48)], fill=(30, 50, 56, 255), width=3)
    bd.line([(56, 48), (52, 56)], fill=(22, 36, 40, 255), width=3)
    bd.line([(49, 4), (55, 46)], fill=(92, 126, 132, 120), width=1)
    bd.rounded_rectangle((18, 52, 86, 132), radius=5, fill=(12, 16, 18, 255))
    bd.rounded_rectangle((22, 56, 82, 128), radius=4, fill=(210, 216, 214, 255))
    bd.rectangle((30, 66, 74, 96), fill=(178, 188, 187, 255))
    bd.rectangle((34, 58, 44, 67), fill=(64, 76, 78, 255))
    bd.line([(22, 57), (82, 57)], fill=(244, 250, 248, 215), width=2)
    bd.line([(22, 127), (82, 127)], fill=(160, 170, 168, 160), width=1)
    badge = badge.filter(ImageFilter.GaussianBlur(0.35)).rotate(3.5, resample=Image.BICUBIC, expand=True)
    shb = shadow_from_alpha(badge, 2, 6, 8, 0.7)
    base = paste_rgba(base, shb, hand_x - 26, hand_y + 6)
    base = paste_rgba(base, badge, hand_x - 26, hand_y + 6)
    base = paste_rgba(base, ch, ch_x, ch_y)
    # red spill from the reader on the right sleeve
    base = light_pool(base, 560, 600, 120, 260, (210, 70, 60), 0.10, power=2.2)
    # cold rim from the door on the left
    base = light_pool(base, 300, 470, 110, 320, (150, 220, 230), 0.08, power=2.0)

    # rain outside
    rain = Image.new("L", (W, H), 0)
    rd = ImageDraw.Draw(rain)
    rng = np.random.default_rng(23)
    for _ in range(330):
        x = int(rng.normal(800, 560)); y = int(rng.normal(360, 360))
        ln = int(rng.integers(18, 80))
        rd.line([(x, y), (x - 11, y + ln)], fill=int(rng.integers(10, 48)), width=1)
    rain = rain.filter(ImageFilter.GaussianBlur(0.7))
    ra = np.asarray(rain, dtype=np.float32)[..., None] / 255.0
    base = _im(add(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([0.55, 0.75, 0.82]),
                   ra * 0.24))
    base = vignette(base, 0.28, power=1.9)
    base = grain(base, 0.07, seed=71)
    base = chroma_shift(base, 1)
    return base


# --------------------------------------------------------------------------------------
# E_C · top-down review table (built from scratch: four blank columns, evidence lamp)
# --------------------------------------------------------------------------------------

def _review_table() -> Image.Image:
    """Dark walnut evidence table, top-down; organic grain, no baked marks."""
    rng = np.random.default_rng(101)
    base = np.ones((H, W, 3), dtype=np.float32) * np.array([0.098, 0.080, 0.064])
    for sh, sw, amp in ((24, 260, 0.030), (9, 90, 0.018), (4, 34, 0.010)):
        n = rng.normal(0, 1, (sh, sw)).astype(np.float32)
        n = np.asarray(Image.fromarray(((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8))
                       .resize((W, H), Image.BICUBIC), dtype=np.float32) / 255.0 - 0.5
        base = base + n[..., None] * amp
    gl = Image.new("L", (W, H), 0)
    gd = ImageDraw.Draw(gl)
    for _ in range(190):
        y = int(rng.normal(450, 300))
        x0 = int(rng.integers(-200, 1200))
        ln = int(rng.integers(200, 1200))
        pts = [(x0 + int(ln * t / 20), y + int(math.sin(t * 0.7 + rng.uniform(0, 3)) * 3))
               for t in range(21)]
        gd.line(pts, fill=int(rng.integers(8, 34)), width=1)
    gl = gl.filter(ImageFilter.GaussianBlur(0.8))
    ga = np.asarray(gl, dtype=np.float32)[..., None] / 255.0
    base = _im(base + ga * 0.11)
    lay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lay)
    for y in (210, 610):
        ld.line([(0, y), (W, y + 10)], fill=(8, 6, 5, 120), width=2)
        ld.line([(0, y + 2), (W, y + 12)], fill=(120, 98, 76, 26), width=1)
    for kx, ky, krx, kry in ((240, 180, 46, 18), (1180, 720, 60, 22), (90, 760, 40, 14)):
        for i in range(4):
            ld.ellipse((kx - krx + i * 6, ky - kry + i * 4, kx + krx - i * 6, ky + kry - i * 4),
                       outline=(40, 30, 22, 60), width=2)
    lay = lay.filter(ImageFilter.GaussianBlur(1.2))
    base = paste_rgba(base, lay, 0, 0)
    return base


def _review_folder(w: int, h: int, seed: int) -> Image.Image:
    """Manila folder with a tab and a blank label (no glyphs)."""
    lay = Image.new("RGBA", (w, h + 24), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    tab_w = int(w * 0.34)
    d.polygon([(12, 26), (12 + tab_w, 26), (12 + tab_w + 14, 44), (12, 44)],
              fill=(150, 122, 84, 255))
    d.rounded_rectangle((4, 18, w - 4, h + 18), radius=5, fill=(168, 139, 100, 255))
    d.rounded_rectangle((8, 24, w - 8, h + 12), radius=4, fill=(186, 157, 117, 255))
    d.rounded_rectangle((24, 30, 24 + tab_w - 10, 46), radius=2, fill=(214, 198, 168, 255))
    a = np.asarray(lay, dtype=np.float32) / 255.0
    yy = np.mgrid[0:lay.height, 0:w][0].astype(np.float32)
    a[..., :3] *= (0.94 + 0.06 * np.clip(yy / lay.height, 0, 1))[..., None]
    out = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "RGBA")
    return out.filter(ImageFilter.GaussianBlur(0.3))


def _review_sheet(w: int, h: int, seed: int, token: int = 0) -> Image.Image:
    """Warm paper #efe6d6, fibre, a faint corner curl; blank."""
    base = paper_fiber(w, h, seed, base=(239, 230, 214))
    base = base * (0.985 + 0.01 * (token % 3))
    lay = Image.fromarray((np.clip(base, 0, 1) * 255).astype(np.uint8), "RGB").convert("RGBA")
    # lamp from above: a 3-4% top-to-bottom falloff inside each sheet
    aa = np.asarray(lay, dtype=np.float32) / 255.0
    aa[..., :3] *= np.linspace(1.02, 0.975, h, dtype=np.float32)[:, None, None]
    lay = Image.fromarray((np.clip(aa, 0, 1) * 255).astype(np.uint8), "RGBA")
    d = ImageDraw.Draw(lay)
    cx, cy = w - 1, 0
    d.polygon([(cx - 54, cy + 2), (cx - 2, cy + 2), (cx - 2, cy + 44)],
              fill=(247, 241, 229, 255))
    d.line([(cx - 54, cy + 2), (cx - 2, cy + 44)], fill=(198, 188, 170, 140), width=1)
    d.line([(cx - 54, cy + 3), (cx - 4, cy + 3)], fill=(255, 252, 244, 200), width=1)
    return lay.filter(ImageFilter.GaussianBlur(0.25))


def _stamp_shape(w: int, h: int, kind: str, seed: int) -> Image.Image:
    """Worn red seal shape only (no glyphs); ink breaks + speckle."""
    lay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    red = (SEAL_RED[0], SEAL_RED[1], SEAL_RED[2], 228)
    if kind == "round":
        d.ellipse((9, 9, w - 9, h - 9), outline=red, width=5)
        d.ellipse((20, 20, w - 20, h - 20), outline=(SEAL_RED[0], SEAL_RED[1], SEAL_RED[2], 135), width=2)
        d.arc((15, 15, w - 15, h - 15), 12, 128, fill=red, width=6)
    else:
        d.rectangle((8, 12, w - 8, h - 12), fill=(168, 52, 44, 34), outline=red, width=4)
        d.line([(8, 28), (w - 8, 28)], fill=(150, 42, 36, 130), width=2)
        d.line([(8, h - 24), (w - 8, h - 24)], fill=(150, 42, 36, 100), width=2)
    a = np.asarray(lay, dtype=np.float32) / 255.0
    rng = np.random.default_rng(seed)
    n = rng.normal(0, 1, (h // 3, w // 3)).astype(np.float32)
    n = np.asarray(Image.fromarray(((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8))
                   .resize((w, h), Image.BICUBIC), dtype=np.float32) / 255.0
    a[..., 3] *= np.clip((n - 0.28) * 2.4, 0, 1) ** 0.6
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "RGBA")


def _paper_clip(w: int = 50, h: int = 24) -> Image.Image:
    lay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    d.arc((3, 3, w - 5, h - 3), 198, 342, fill=(208, 212, 210, 255), width=3)
    d.arc((10, 7, w - 12, h - 7), 198, 342, fill=(150, 158, 156, 255), width=2)
    d.line([(5, h // 2), (5, h - 5)], fill=(224, 228, 226, 255), width=3)
    d.line([(7, h // 2), (7, h - 6)], fill=(110, 118, 116, 180), width=1)
    return lay.filter(ImageFilter.GaussianBlur(0.35))


def _review_lamp() -> Image.Image:
    """Overhead evidence lamp head entering the top of frame: cone + warm bulb."""
    lay = Image.new("RGBA", (460, 260), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    d.rectangle((220, -20, 240, 40), fill=(18, 19, 18, 255))
    d.ellipse((204, 28, 256, 56), fill=(30, 31, 28, 255))
    d.polygon([(80, 10), (380, 10), (330, 150), (130, 150)], fill=(12, 13, 12, 255))
    d.polygon([(96, 18), (364, 18), (322, 142), (138, 142)], fill=(26, 27, 24, 255))
    d.polygon([(100, 20), (170, 20), (176, 140), (142, 140)], fill=(44, 46, 41, 255))
    d.polygon([(300, 20), (360, 20), (318, 140), (286, 140)], fill=(18, 19, 17, 255))
    d.line([(96, 18), (138, 142)], fill=(110, 116, 110, 190), width=3)
    d.line([(364, 18), (322, 142)], fill=(70, 76, 72, 150), width=3)
    d.line([(138, 142), (322, 142)], fill=(196, 164, 112, 190), width=3)
    d.ellipse((128, 126, 332, 186), fill=(10, 10, 9, 255))
    d.ellipse((142, 136, 318, 178), fill=(255, 231, 186, 255))
    d.ellipse((176, 146, 284, 170), fill=(255, 247, 224, 255))
    lay = lay.filter(ImageFilter.GaussianBlur(0.8))
    return lay


def make_end_c() -> Image.Image:
    base = _review_table()
    base = light_pool(base, 800, 360, 1000, 620, (232, 238, 238), 0.26, power=1.5)
    base = light_pool(base, 800, 430, 640, 460, (255, 246, 228), 0.13, power=1.8)
    lamp = _review_lamp()
    base = paste_rgba(base, lamp, 570, -26)
    beam = Image.new("L", (W, H), 0)
    bd = ImageDraw.Draw(beam)
    bd.polygon([(640, 130), (960, 130), (1140, 760), (460, 760)], fill=38)
    beam = beam.filter(ImageFilter.GaussianBlur(46))
    ba = np.asarray(beam, dtype=np.float32)[..., None] / 255.0
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([1.0, 0.93, 0.80]),
                      ba * 0.62))
    base = light_pool(base, 800, 470, 360, 290, (255, 234, 200), 0.30, power=2.0)

    cols = [220, 560, 900, 1240]
    top_boxes = []
    rng = np.random.default_rng(77)
    for ci, cx in enumerate(cols):
        top_w, top_h = 238, 238
        sx0 = cx - top_w // 2
        sy0 = 348 + (ci % 2) * 3
        # soft shadow cast by the whole stack
        bsh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        bd2 = ImageDraw.Draw(bsh)
        bd2.rounded_rectangle((sx0 - 4, sy0 + 8, sx0 + top_w + 14, sy0 + top_h + 16), radius=6,
                              fill=(0, 0, 0, 105))
        bsh = bsh.filter(ImageFilter.GaussianBlur(10))
        base = paste_rgba(base, bsh, 0, 0)
        # visible paper stack thickness on the right/bottom
        side = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        sd = ImageDraw.Draw(side)
        sd.rectangle((sx0 + top_w - 2, sy0 + 10, sx0 + top_w + 10, sy0 + top_h + 10), fill=(214, 206, 190, 255))
        sd.rectangle((sx0 + 10, sy0 + top_h - 2, sx0 + top_w + 10, sy0 + top_h + 10), fill=(206, 198, 182, 255))
        for k in range(8):
            yy = sy0 + 12 + k * 2
            sd.line([(sx0 + top_w - 2, yy), (sx0 + top_w + 10, yy)], fill=(172, 162, 144, 210), width=1)
        for k in range(7):
            xx = sx0 + 12 + k * 2
            sd.line([(xx, sy0 + top_h - 2), (xx, sy0 + top_h + 10)], fill=(172, 162, 144, 210), width=1)
        side = side.filter(ImageFilter.GaussianBlur(0.45))
        base = paste_rgba(base, side, 0, 0)
        for si in range(14):
            sheet = _review_sheet(top_w - 2, top_h - 2, 700 + ci * 20 + si, si)
            ox = int(rng.normal(0, 0.8)) + (14 - si) // 3
            oy = int(rng.normal(0, 0.8)) + (14 - si) // 3
            esh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            ed = ImageDraw.Draw(esh)
            ed.rectangle((sx0 + ox + 2, sy0 + oy + 2, sx0 + ox + top_w + 2, sy0 + oy + top_h + 2),
                         fill=(0, 0, 0, 26))
            esh = esh.filter(ImageFilter.GaussianBlur(1.2))
            base = paste_rgba(base, esh, 0, 0)
            base = paste_rgba(base, sheet, sx0 + ox, sy0 + oy)
        top = _review_sheet(top_w, top_h, 900 + ci, 0)
        top = top.rotate(rng.normal(0, 0.25), resample=Image.BICUBIC, expand=False)
        tx, ty = sx0 + 2, sy0 - 2
        tsh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        td = ImageDraw.Draw(tsh)
        td.rectangle((tx + 2, ty + 3, tx + top_w + 2, ty + top_h + 3), fill=(0, 0, 0, 60))
        tsh = tsh.filter(ImageFilter.GaussianBlur(2.4))
        base = paste_rgba(base, tsh, 0, 0)
        base = paste_rgba(base, top, tx, ty)
        top_boxes.append((tx, ty, tx + top_w, ty + top_h))
        clip = _paper_clip()
        clip = clip.rotate(-6 + ci * 3, resample=Image.BICUBIC, expand=True)
        csh = shadow_from_alpha(clip, 2, 3, 3, 0.5)
        base = paste_rgba(base, csh, tx + 156, ty + 8)
        base = paste_rgba(base, clip, tx + 156, ty + 8)
        if ci == 1:
            seal = _stamp_shape(102, 102, "round", 900 + ci).rotate(-11, resample=Image.BICUBIC, expand=True)
            base = paste_rgba(base, seal, tx + 66, ty + 104)
        elif ci == 3:
            seal = _stamp_shape(126, 56, "rect", 950 + ci).rotate(-4, resample=Image.BICUBIC, expand=True)
            base = paste_rgba(base, seal, tx + 58, ty + 142)
        elif ci == 0:
            seal = _stamp_shape(88, 88, "round", 980).rotate(18, resample=Image.BICUBIC, expand=True)
            seal = seal.crop((0, 0, 58, 88))
            base = paste_rgba(base, seal, tx + 178, ty + 68)

    pen = Image.new("RGBA", (300, 26), (0, 0, 0, 0))
    pd = ImageDraw.Draw(pen)
    pd.rectangle((0, 8, 250, 18), fill=(34, 30, 26, 255))
    pd.line([(0, 9), (250, 9)], fill=(96, 88, 76, 160), width=1)
    pd.polygon([(250, 8), (282, 13), (250, 18)], fill=(206, 178, 128, 255))
    pd.polygon([(274, 11), (282, 13), (274, 15)], fill=(30, 28, 24, 255))
    pd.rectangle((40, 6, 92, 8), fill=(120, 104, 84, 255))
    pen = pen.rotate(14, resample=Image.BICUBIC, expand=True)
    psh = shadow_from_alpha(pen, 6, 9, 7, 0.6)
    base = paste_rgba(base, psh, 390, 700)
    base = paste_rgba(base, pen, 390, 700)

    # warm evidence-lamp pool on the table only (paper keeps its own even exposure)
    pmask = np.zeros((H, W), dtype=np.float32)
    for (x0, y0, x1, y1) in top_boxes:
        pmask[y0 - 12:y1 + 14, x0 - 12:x1 + 14] = 1.0
    pmask = np.asarray(Image.fromarray((pmask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(18)),
                       dtype=np.float32) / 255.0
    pool = radial(W, H, 800, 470, 420, 330, power=1.7) * (1.0 - pmask * 0.92)
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([1.0, 0.82, 0.58]),
                      pool[..., None] * 0.34))
    a = _f(base)
    lum = a.mean(axis=2)
    paper_w = (np.clip((lum - 0.62) * 3.5, 0, 1))[..., None]
    base = _im(screen(a, np.ones((H, W, 3), dtype=np.float32) * (np.array([255, 244, 226], dtype=np.float32) / 255.0),
                      paper_w * 0.30))
    base = soft_rolloff(base, 0.95)
    base = grade(base, sat=0.75, bright=0.92, contrast=1.10)
    arr = _f(base)
    p90 = []
    for (x0, y0, x1, y1) in top_boxes:
        patch = arr[y0 + 24:y1 - 24, x0 + 24:x1 - 24].mean(axis=2)
        p90.append(float(np.percentile(patch, 90)))
    target = float(np.mean(p90))
    for box, val in zip(top_boxes, p90):
        gain = float(np.clip(target / max(val, 1e-3), 0.92, 1.10))
        x0, y0, x1, y1 = box
        m = np.zeros((H, W), dtype=np.float32)
        m[y0:y1, x0:x1] = 1.0
        m = np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(12)),
                       dtype=np.float32) / 255.0
        arr = arr * (1 - m[..., None]) + np.clip(arr * gain, 0, 1) * m[..., None]
    base = _im(arr)
    base = grain(base, 0.025, seed=81)
    base = chroma_shift(base, 1)
    return base


def draw_bag(w: int = 200, h: int = 170) -> Image.Image:
    """Brown leather satchel on a desk: gusset, flap, stitching, brass buckle, strap loop."""
    def fn(d: ImageDraw.ImageDraw, S: int) -> None:
        ww, hh = w * S, h * S
        # strap loop behind the body
        d.arc((int(ww * 0.02), -int(hh * 0.28), int(ww * 0.98), int(hh * 0.52)),
              200, 340, fill=(58, 36, 22, 255), width=int(10 * S))
        d.arc((int(ww * 0.02), -int(hh * 0.28), int(ww * 0.98), int(hh * 0.52)),
              200, 340, fill=(104, 66, 40, 180), width=int(3 * S))
        body = (int(ww * 0.08), int(hh * 0.36), int(ww * 0.92), int(hh * 0.98))
        d.rounded_rectangle(body, radius=int(13 * S), fill=(92, 56, 34, 255))
        # side gusset
        d.polygon([(body[0], body[1] + 8 * S), (body[0] + 14 * S, body[1] + 2 * S),
                   (body[0] + 14 * S, body[3] - 4 * S), (body[0], body[3])],
                  fill=(72, 43, 25, 255))
        # flap
        flap = (int(ww * 0.10), int(hh * 0.34), int(ww * 0.90), int(hh * 0.70))
        d.rounded_rectangle(flap, radius=int(11 * S), fill=(132, 84, 50, 255))
        d.arc((flap[0], flap[3] - 26 * S, flap[2], flap[3] + 10 * S), 0, 180,
              fill=(148, 96, 58, 255), width=int(4 * S))
        # stitching
        for k in range(18):
            x = flap[0] + int(6 * S + k * (flap[2] - flap[0] - 12 * S) / 17)
            d.line([(x, flap[1] + 5 * S), (x, flap[1] + 10 * S)], fill=(204, 172, 126, 210), width=S)
        # brass buckle
        bx = int(ww * 0.48)
        by = int(hh * 0.62)
        d.rounded_rectangle((bx, by, bx + int(22 * S), by + int(26 * S)), radius=int(3 * S),
                            outline=(198, 162, 102, 255), width=int(3 * S))
        d.rectangle((bx + int(9 * S), by, bx + int(13 * S), by + int(26 * S)),
                    fill=(198, 162, 102, 255))
        # strap tail on the right
        d.line([(int(ww * 0.88), int(hh * 0.42)), (int(ww * 0.99), int(hh * 0.60))],
               fill=(70, 44, 28, 255), width=int(6 * S))
    raw = supersample_layer(w, h, fn, scale=3)
    a = np.asarray(raw, dtype=np.float32) / 255.0
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # leather light: top-left cool, bottom darker, warm rim on the right
    shade = 1.06 - 0.22 * np.clip(yy / h, 0, 1)
    a[..., :3] *= shade[..., None]
    rng = np.random.default_rng(17)
    n = rng.normal(0, 1, (h, w)).astype(np.float32)
    n = np.asarray(Image.fromarray(((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8))
                   .filter(ImageFilter.GaussianBlur(0.5)), dtype=np.float32) / 255.0 - 0.5
    a[..., :3] = np.clip(a[..., :3] + n[..., None] * 0.035, 0, 1)
    warm = np.clip((xx - w * 0.55) / (w * 0.45), 0, 1)[..., None] ** 2
    a[..., :3] = np.clip(a[..., :3] + warm * np.array([0.10, 0.045, 0.0]), 0, 1)
    cool = np.clip((w * 0.35 - xx) / (w * 0.35), 0, 1)[..., None] ** 2
    a[..., :3] = np.clip(a[..., :3] + cool * np.array([-0.02, 0.0, 0.03]), 0, 1)
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "RGBA").filter(
        ImageFilter.GaussianBlur(0.35))


def draw_lamp_shade(w: int = 300, h: int = 420) -> Image.Image:
    """Clamp/desk lamp at the frame's right edge, lit 3000 K; base sits on the desk."""
    lay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    # base + lower arm
    d.ellipse((int(w * 0.30), int(h * 0.91), int(w * 0.72), int(h * 0.99)), fill=(8, 9, 8, 255))
    d.ellipse((int(w * 0.34), int(h * 0.915), int(w * 0.68), int(h * 0.96)), fill=(24, 25, 22, 255))
    d.line([(int(w * 0.51), int(h * 0.93)), (int(w * 0.53), int(h * 0.48))],
           fill=(16, 18, 17, 255), width=int(w * 0.035))
    d.line([(int(w * 0.505), int(h * 0.93)), (int(w * 0.525), int(h * 0.48))],
           fill=(76, 82, 78, 150), width=2)
    d.ellipse((int(w * 0.47), int(h * 0.455), int(w * 0.59), int(h * 0.505)), fill=(30, 32, 28, 255))
    # second arm segment to the shade
    d.line([(int(w * 0.53), int(h * 0.47)), (int(w * 0.66), int(h * 0.30))],
           fill=(16, 18, 17, 255), width=int(w * 0.030))
    d.line([(int(w * 0.535), int(h * 0.465)), (int(w * 0.655), int(h * 0.305))],
           fill=(88, 94, 88, 150), width=2)
    # shade (cone, tilted toward the desk)
    d.polygon([(int(w * 0.30), int(h * 0.18)), (int(w * 0.72), int(h * 0.10)),
               (int(w * 0.89), int(h * 0.34)), (int(w * 0.46), int(h * 0.44))],
              fill=(9, 10, 9, 255))
    d.polygon([(int(w * 0.33), int(h * 0.20)), (int(w * 0.69), int(h * 0.13)),
               (int(w * 0.85), int(h * 0.33)), (int(w * 0.49), int(h * 0.42))],
              fill=(28, 29, 25, 255))
    d.polygon([(int(w * 0.35), int(h * 0.21)), (int(w * 0.46), int(h * 0.19)),
               (int(w * 0.56), int(h * 0.40)), (int(w * 0.47), int(h * 0.41))],
              fill=(52, 54, 47, 255))
    d.line([(int(w * 0.30), int(h * 0.18)), (int(w * 0.46), int(h * 0.44))],
           fill=(108, 114, 106, 190), width=3)
    # opening: warm reflector + bulb
    d.ellipse((int(w * 0.44), int(h * 0.36), int(w * 0.88), int(h * 0.50)),
              fill=(255, 231, 185, 255))
    d.ellipse((int(w * 0.48), int(h * 0.385), int(w * 0.83), int(h * 0.475)),
              fill=(255, 246, 220, 255))
    d.ellipse((int(w * 0.58), int(h * 0.405), int(w * 0.73), int(h * 0.465)),
              fill=(255, 252, 238, 255))
    lay = lay.filter(ImageFilter.GaussianBlur(0.45))
    # warm lip light on the shade's lower rim
    d = ImageDraw.Draw(lay)
    d.arc((int(w * 0.42), int(h * 0.35), int(w * 0.90), int(h * 0.51)), 10, 170,
          fill=(255, 208, 150, 90), width=3)
    return lay


def make_end_a() -> Image.Image:
    """09:00, design dept.  Re-photographed end_a plate: box removed, cubicle becomes a
    mood-board wall, red beacon killed, cold morning lift, warm desk lamp, black monitor
    with a horned reflection, empty chair, blank confirmation sheet, brown bag."""
    src = Image.open(REF / "end_a.png").convert("RGB")
    base = fit_cover(src, W, H)
    a = _f(base)

    # --- remove the cardboard box: rebuild the cubicle panel + desk strip from clean
    #     neighbouring strips, then hide the seam with a blank mood board ---
    part = base.crop((300, 405, 395, 675)).resize((485, 270), Image.LANCZOS)
    a[405:675, 400:885] = _f(part)
    desk = base.crop((885, 690, 1000, 722)).resize((485, 32), Image.LANCZOS)
    a[678:710, 400:885] = _f(desk)
    rng = np.random.default_rng(5)
    n = rng.normal(0, 1, (270, 485)).astype(np.float32)
    n = np.asarray(Image.fromarray(((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8))
                   .filter(ImageFilter.GaussianBlur(0.6)), dtype=np.float32) / 255.0 - 0.5
    a[405:675, 400:885] = np.clip(a[405:675, 400:885] + n[..., None] * 0.035, 0, 1)
    # panel seam
    a[405:678, 698:700] *= 0.62
    a[405:678, 700:702] += 0.05
    # feather the patch into the plate
    pm = np.zeros((H, W), dtype=np.float32)
    pm[405:710, 400:885] = 1.0
    pm = np.asarray(Image.fromarray((pm * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(10)),
                    dtype=np.float32) / 255.0
    a = _f(base) * (1 - pm[..., None]) + a * pm[..., None]
    base = _im(a)

    # --- blank mood board on the rebuilt panel (paper shapes / fabric swatches, no text) ---
    board = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    bd = ImageDraw.Draw(board)
    brng = np.random.default_rng(66)
    for k in range(6):
        bx = 430 + (k % 3) * 74 + int(brng.integers(-4, 5))
        by = 430 + (k // 3) * 92 + int(brng.integers(-5, 5))
        bw, bh = 58 + int(brng.integers(-4, 7)), 76 + int(brng.integers(-6, 9))
        bd.rectangle((bx, by, bx + bw, by + bh), fill=(213, 210, 199, 245))
        bd.rectangle((bx + 2, by + 2, bx + bw - 2, by + bh - 2), fill=(228, 224, 212, 245))
        bd.ellipse((bx + bw // 2 - 2, by + 4, bx + bw // 2 + 2, by + 8), fill=(120, 120, 116, 220))
    for k, col in enumerate(((48, 60, 72), (108, 94, 78), (146, 136, 118))):
        bx = 520 + k * 64
        by = 590 + (k % 2) * 8
        bd.rectangle((bx, by, bx + 52, by + 58), fill=col + (235,))
        bd.rectangle((bx + 3, by + 3, bx + 49, by + 55), outline=(220, 214, 200, 80), width=1)
    board = board.filter(ImageFilter.GaussianBlur(1.0))
    base = paste_rgba(base, board, 0, 0)
    rail = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rail)
    rd.line([(400, 676), (885, 676)], fill=(8, 10, 11, 210), width=3)
    rd.line([(400, 679), (885, 679)], fill=(90, 104, 108, 80), width=1)
    rd.rectangle((400, 681, 885, 700), fill=(0, 0, 0, 44))
    rail = rail.filter(ImageFilter.GaussianBlur(1.4))
    base = paste_rgba(base, rail, 0, 0)

    # --- kill the red beacon: desaturate / darken red pixels only (the housing stays) ---
    a = _f(base)
    reg = a[210:395, 880:1030]
    red = (reg[..., 0] - np.maximum(reg[..., 1], reg[..., 2])) > 0.055
    lum = reg @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    reg[..., 0] = np.where(red, lum * 0.38, reg[..., 0])
    reg[..., 1] = np.where(red, lum * 0.40, reg[..., 1])
    reg[..., 2] = np.where(red, lum * 0.42, reg[..., 2])
    a[210:395, 880:1030] = reg
    # kill the tiny red exit sign at the far-left edge as well
    reg3 = a[350:450, 0:36]
    red3 = (reg3[..., 0] - np.maximum(reg3[..., 1], reg3[..., 2])) > 0.045
    lum3 = reg3 @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    for ch in range(3):
        reg3[..., ch] = np.where(red3, lum3 * (0.36 + ch * 0.02), reg3[..., ch])
    a[350:450, 0:36] = reg3
    base = _im(a)

    # --- cold morning lift: flat, tired, cyan-white; only the desk lamp will be warm ---
    a = _f(base)
    a = np.clip(a * 1.45, 0, 1) ** 0.80
    lum = a @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    a = lum[..., None] + (a - lum[..., None]) * 0.72
    a = a * np.array([0.98, 1.01, 1.03], dtype=np.float32)
    a = np.clip(a, 0, 1)
    base = _im(a)
    # a cold off-frame window wash from the left + a soft beam
    base = light_pool(base, 60, 270, 460, 640, (205, 234, 240), 0.18, power=2.0)
    beam = Image.new("L", (W, H), 0)
    bd2 = ImageDraw.Draw(beam)
    bd2.polygon([(0, 80), (260, 0), (760, 700), (150, 900)], fill=26)
    beam = beam.filter(ImageFilter.GaussianBlur(50))
    ba = np.asarray(beam, dtype=np.float32)[..., None] / 255.0
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([0.82, 0.94, 0.98]),
                      ba * 0.55))
    # air / dust in the morning light
    haze = gauss(base, 30)
    base = _im(screen(_f(base), _f(haze), 0.05))

    # --- empty chair: cold rim so it reads against the cubicle ---
    base = light_pool(base, 210, 590, 230, 90, (150, 195, 205), 0.14, power=1.8)
    rim = Image.new("L", (W, H), 0)
    rd = ImageDraw.Draw(rim)
    rd.arc((44, 552, 386, 780), 196, 322, fill=120, width=3)
    rim = rim.filter(ImageFilter.GaussianBlur(1.4))
    ra = np.asarray(rim, dtype=np.float32)[..., None] / 255.0
    base = _im(screen(_f(base), np.ones((H, W, 3), dtype=np.float32) * np.array([0.55, 0.70, 0.74]),
                      ra * 0.55))

    # --- black monitor: a faint horned reflection (the stand job's head) ---
    head = chenmo_head_from_stand()
    hh = 168
    head = head.resize((int(head.width * hh / head.height), hh), Image.LANCZOS)
    hal = np.asarray(head, dtype=np.float32) / 255.0
    al = hal[..., 3]
    al_img = Image.fromarray((al * 255).astype(np.uint8))
    er = np.asarray(al_img.filter(ImageFilter.MinFilter(3)), dtype=np.float32) / 255.0
    edge = np.clip(al - er, 0, 1)
    edge = np.asarray(Image.fromarray((edge * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0)),
                      dtype=np.float32) / 255.0
    scr_mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(scr_mask).rectangle((895, 345, 1240, 640), fill=255)
    scr_mask = scr_mask.filter(ImageFilter.GaussianBlur(2))
    sm = np.asarray(scr_mask, dtype=np.float32) / 255.0
    # dark body + pale cyan edge: a reflection outline, not a pasted sticker
    hlayer = np.zeros((H, W, 4), dtype=np.float32)
    x0, y0 = 1000, 392
    hh2, ww2 = hal.shape[:2]
    hlayer[y0:y0 + hh2, x0:x0 + ww2, :3] = 0.012
    hlayer[y0:y0 + hh2, x0:x0 + ww2, 3] = al * 0.40
    hlayer[y0:y0 + hh2, x0:x0 + ww2, :3] += (np.array([0.62, 0.82, 0.80], dtype=np.float32)
                                            * edge[..., None] * 0.85)
    hlayer[..., 3] *= sm[..., None] if False else sm
    hlayer = Image.fromarray((np.clip(hlayer, 0, 1) * 255).astype(np.uint8), "RGBA").filter(
        ImageFilter.GaussianBlur(1.2))
    base = paste_rgba(base, hlayer, 0, 0)
    # a faint cold reflection band on the glass
    base = light_pool(base, 940, 470, 40, 190, (140, 190, 205), 0.07, power=2.0)

    # --- 3000 K desk lamp just off-frame right: keep only its warm spill ---
    #     (a photographic off-frame practical; no pasted lamp rectangle)
    base = light_pool(base, 1530, 690, 380, 200, (255, 202, 148), 0.26, power=1.7)
    base = light_pool(base, 1500, 500, 230, 280, (255, 210, 160), 0.12, power=2.0)
    base = light_pool(base, 1260, 540, 60, 190, (255, 200, 145), 0.12, power=2.2)
    base = light_pool(base, 1600, 620, 170, 320, (255, 186, 126), 0.16, power=2.0)
    # the desk lamp itself, mostly out of frame at the right edge: dark shade + warm bulb
    edge_shade = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    es = ImageDraw.Draw(edge_shade)
    es.polygon([(1516, 322), (1600, 302), (1600, 470), (1528, 486)], fill=(13, 14, 12, 245))
    es.polygon([(1524, 328), (1600, 310), (1600, 462), (1536, 478)], fill=(28, 29, 25, 245))
    es.line([(1524, 328), (1536, 478)], fill=(150, 118, 78, 190), width=3)
    es.ellipse((1530, 430, 1600, 484), fill=(255, 222, 172, 255))
    es.ellipse((1546, 440, 1600, 474), fill=(255, 238, 200, 255))
    # arm + base on the desk
    es.line([(1564, 478), (1564, 686)], fill=(10, 11, 10, 245), width=7)
    es.line([(1567, 478), (1567, 686)], fill=(98, 88, 70, 140), width=2)
    es.ellipse((1538, 676, 1598, 700), fill=(8, 9, 8, 255))
    es.ellipse((1544, 679, 1592, 694), fill=(30, 31, 27, 255))
    edge_shade = edge_shade.filter(ImageFilter.GaussianBlur(0.7))
    base = paste_rgba(base, edge_shade, 0, 0)
    base = light_pool(base, 1560, 455, 120, 100, (255, 202, 148), 0.22, power=2.0)

    # --- blank confirmation sheet + brown bag on the empty desk ---
    paper = _review_sheet(190, 150, 55)
    paper = paper.rotate(3.5, resample=Image.BICUBIC, expand=True)
    px, py = 815, 715
    psh = shadow_from_alpha(paper, 6, 10, 11, 0.62)
    base = paste_rgba(base, psh, px, py)
    base = paste_rgba(base, paper, px, py)
    clip = _paper_clip()
    clip = clip.rotate(-8, resample=Image.BICUBIC, expand=True)
    csh = shadow_from_alpha(clip, 2, 3, 3, 0.5)
    base = paste_rgba(base, csh, px + 132, py + 6)
    base = paste_rgba(base, clip, px + 132, py + 6)
    bag = draw_bag(185, 155)
    bx, by = 620, 710
    bsh = shadow_from_alpha(bag, 8, 12, 16, 0.62)
    base = paste_rgba(base, bsh, bx, by)
    base = paste_rgba(base, bag, bx, by)
    # a visible leather strap loop lying on the desk above the bag
    strap = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd3 = ImageDraw.Draw(strap)
    sd3.arc((bx + 12, by - 34, bx + 176, by + 42), 185, 355, fill=(74, 46, 28, 255), width=9)
    sd3.arc((bx + 14, by - 32, bx + 174, by + 40), 185, 355, fill=(132, 88, 54, 170), width=3)
    strap = strap.filter(ImageFilter.GaussianBlur(0.6))
    ssh = shadow_from_alpha(strap, 3, 5, 6, 0.5)
    base = paste_rgba(base, ssh, 0, 0)
    base = paste_rgba(base, strap, 0, 0)
    # cold fill on the bag's left, warm kiss on the right
    base = light_pool(base, 620, 790, 120, 110, (150, 190, 200), 0.07, power=2.0)
    base = light_pool(base, 800, 780, 150, 120, (255, 205, 150), 0.07, power=2.0)
    # the off-edge lamp reaches the sheet / monitor edge
    base = light_pool(base, 1120, 790, 300, 150, (255, 202, 148), 0.10, power=1.9)
    base = light_pool(base, 1245, 540, 55, 190, (255, 200, 145), 0.10, power=2.2)

    # --- final grade: tired morning, soft highlights, gentle vignette ---
    base = grade(base, sat=0.82, bright=0.95, contrast=0.92, hue=-3)
    base = light_pool(base, 1280, 690, 320, 160, (226, 185, 138), 0.10, power=2.0)
    base = soft_rolloff(base, 0.94)
    base = vignette(base, 0.10, power=1.8)
    base = grain(base, 0.03, seed=91)
    base = chroma_shift(base, 1)
    return base


# --------------------------------------------------------------------------------------
# output
# --------------------------------------------------------------------------------------

BUILDERS = {
    "title": ("title_keyart.webp", "title.webp", make_title),
    "end_a": ("end_a_morning.webp", "end_a.webp", make_end_a),
    "end_b": ("end_b_gate.webp", "end_b.webp", make_end_b),
    "end_c": ("end_c_review.webp", "end_c.webp", make_end_c),
    "end_d": ("end_d_receipt.webp", "end_d.webp", make_end_d),
}


def save_webp(im: Image.Image, path: Path) -> int:
    im.convert("RGB").save(path, "WEBP", quality=QUALITY, method=6)
    return path.stat().st_size


def verify(path: Path) -> tuple[int, int, str, int]:
    im = Image.open(path)
    byte = path.stat().st_size
    return im.width, im.height, im.mode, byte


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*", choices=list(BUILDERS), default=None)
    args = ap.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    names = args.only or list(BUILDERS)
    failures = []
    for key in names:
        primary, alias, fn = BUILDERS[key]
        im = fn()
        im = im.convert("RGB")
        if im.size != (W, H):
            im = fit_cover(im, W, H)
        p = OUT_DIR / primary
        size = save_webp(im, p)
        # byte-identical compatibility name (the work order used both naming schemes)
        a = OUT_DIR / alias
        a.write_bytes(p.read_bytes())
        w, h, mode, byt = verify(p)
        print(f"{p.name}: {w}x{h} {mode} {byt/1024:.1f} KB  (alias {alias})")
        if byt > BUDGET_KB * 1024:
            failures.append(f"{p.name} {byt/1024:.1f} KB > {BUDGET_KB} KB")
        if (w, h) != (W, H):
            failures.append(f"{p.name} wrong size {w}x{h}")
    if failures:
        print("FAIL:\n  " + "\n  ".join(failures), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
