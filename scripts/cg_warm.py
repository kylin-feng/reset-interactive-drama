"""暖调 CG 合成（S02 版房下午 / S11 复盘会议室夜）。

纯 Python + numpy + PIL 的可控光线追踪合成：解析几何求交、面积光软阴影、
短程 AO、按深度分层景深、程序化材质、分离调色 + 颗粒 + 暗角。
不含任何可读文字：纸样只用粉笔线/色块，印章只做形状，证据只用材质。

用法：
    python -I scripts/cg_warm.py --preview      # 640x360 快速构图检查
    python -I scripts/cg_warm.py                # 1600x900 正式输出
    python -I scripts/cg_warm.py --scene s02    # 只出一张

输出（幂等覆盖）：
    src/assets/cg/s02.webp  1600x900 WebP q82  <=240KB
    src/assets/cg/s11.webp  1600x900 WebP q82  <=240KB
"""
from __future__ import annotations

import argparse
import math
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "src" / "assets" / "cg"
PREVIEW_DIR = ROOT.parent / "_preview" / "cg"

# ---------------------------------------------------------------- 基础工具


def srgb_to_linear(x):
    x = np.asarray(x, dtype=np.float32)
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4).astype(np.float32)


def linear_to_srgb(x):
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055).astype(np.float32)


def rgb(hex_str):
    h = hex_str.lstrip("#")
    return np.array([int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)], dtype=np.float32)


def normalize(v):
    v = np.asarray(v, dtype=np.float32)
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return (v / np.maximum(n, 1e-9)).astype(np.float32)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def gauss_blur(arr, sigma):
    """float RGB 数组高斯模糊（PIL 实现，float32）。"""
    if sigma <= 0.05:
        return arr
    a = np.clip(arr, 0.0, 1.0)
    im = Image.fromarray((a * 255.0 + 0.5).astype(np.uint8))
    im = im.filter(ImageFilter.GaussianBlur(sigma))
    return np.asarray(im, dtype=np.float32) / 255.0


def gauss_blur_f(arr, sigma):
    """高动态范围浮点模糊：按亮度归一后模糊，避免 8bit 截断（用于 bloom）。"""
    lum = arr.max(axis=2, keepdims=True)
    scale = np.maximum(lum, 1.0)
    a = arr / scale
    b = gauss_blur(np.clip(a, 0, 1), sigma)
    return b * np.maximum(scale, 1.0)


# ---------------------------------------------------------------- 噪声
# 值噪声 + fbm，纯 numpy，固定种子可复现。

_RNG = np.random.default_rng(20240517)
_PERM = _RNG.permutation(512).astype(np.int32)


def _hash2(ix, iy):
    h = (_PERM[(ix & 255)] + (iy & 255) * 57) & 511
    return _PERM[h] / 255.0


def value_noise(x, y):
    xi = np.floor(x).astype(np.int32)
    yi = np.floor(y).astype(np.int32)
    xf = (x - xi).astype(np.float32)
    yf = (y - yi).astype(np.float32)
    u = xf * xf * (3 - 2 * xf)
    v = yf * yf * (3 - 2 * yf)
    a = _hash2(xi, yi)
    b = _hash2(xi + 1, yi)
    c = _hash2(xi, yi + 1)
    d = _hash2(xi + 1, yi + 1)
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v


def fbm(x, y, octaves=4, lac=2.0, gain=0.5):
    s = np.zeros_like(x, dtype=np.float32)
    amp = 0.5
    fx, fy = x, y
    for _ in range(octaves):
        s += amp * value_noise(fx, fy)
        fx *= lac
        fy *= lac
        amp *= gain
    return s


# ---------------------------------------------------------------- 几何体
# 每个体：dict(kind, ...) + mat 索引；world 空间。求交向量化，返回 t/n/uv。


def ellipsoid(center, radii, mat=0, rot_y=0.0):
    return dict(kind="ell", c=np.asarray(center, np.float32),
                r=np.asarray(radii, np.float32), mat=mat, ry=rot_y)


def box(center, half, mat=0, rot_y=0.0, rot_x=0.0, rot_z=0.0):
    return dict(kind="box", c=np.asarray(center, np.float32),
                h=np.asarray(half, np.float32), mat=mat,
                rot=np.array([rot_x, rot_y, rot_z], np.float32))


def quad(p, u, v, mat=0):
    p = np.asarray(p, np.float32)
    u = np.asarray(u, np.float32)
    v = np.asarray(v, np.float32)
    n = normalize(np.cross(u, v))
    return dict(kind="quad", p=p, u=u, v=v, n=n, mat=mat)


def plane(p, n, mat, uax=(1, 0, 0), vax=(0, 0, 1), bound=None):
    return dict(kind="quad", p=np.asarray(p, np.float32),
                u=np.asarray(uax, np.float32) * (bound[0] if bound else 1e3),
                v=np.asarray(vax, np.float32) * (bound[1] if bound else 1e3),
                n=normalize(np.asarray(n, np.float32)), mat=mat)


def cylinder(p0, p1, r0, r1, mat=0, caps=True):
    p0 = np.asarray(p0, np.float32)
    p1 = np.asarray(p1, np.float32)
    ax = p1 - p0
    h = float(np.linalg.norm(ax))
    return dict(kind="cyl", p0=p0, ax=ax / h, h=h, r0=float(r0), r1=float(r1),
                mat=mat, caps=caps)


def capsule(a, b, r, mat=0):
    a = np.asarray(a, np.float32)
    b = np.asarray(b, np.float32)
    ab = b - a
    h = float(np.linalg.norm(ab))
    return dict(kind="cap", a=a, ax=ab / h, h=h, r=float(r), mat=mat)


def revolve(cx, cz, profile, mat=0, y_base=0.0, ratio=1.0):
    """绕竖直轴的旋转体（人台/外套）。profile: [(高度, x 半径), ...] 升序；ratio = z 半径比。"""
    pts = np.asarray(profile, np.float32)
    return dict(kind="rev", cx=float(cx), cz=float(cz), prof=pts, mat=mat,
                yb=float(y_base), ratio=float(ratio))


def _hit_rev(o, d, g, t_only=False):
    prof = g["prof"]
    n = len(prof)
    r_ = g.get("ratio", 1.0)
    ox, oz = o[:, 0] - g["cx"], (o[:, 2] - g["cz"]) / r_
    dx, dz = d[:, 0], d[:, 2] / r_
    oy = o[:, 1] - g["yb"]
    dy = d[:, 1]
    A2 = dx * dx + dz * dz
    B2 = 2 * (ox * dx + oz * dz)
    C2 = ox * ox + oz * oz
    tbest = np.full(len(o), 1e30, np.float32)
    nbest = _ZERO_N if t_only else np.zeros_like(d)
    for i in range(n - 1):
        y0, r0 = prof[i]
        y1, r1 = prof[i + 1]
        if abs(y1 - y0) < 1e-6:
            continue
        k = (r1 - r0) / (y1 - y0)
        a = r0 - k * y0
        A = A2 - k * k * dy * dy
        B = B2 - 2.0 * (a + k * oy) * k * dy
        C = C2 - (a + k * oy) ** 2
        disc = B * B - 4 * A * C
        ok = (disc > 0) & (np.abs(A) > 1e-9)
        sq = np.sqrt(np.maximum(disc, 0))
        for tt in ((-B - sq) / (2 * np.where(np.abs(A) > 1e-9, A, 1.0)),
                   (-B + sq) / (2 * np.where(np.abs(A) > 1e-9, A, 1.0))):
            yy = oy + tt * dy
            good = ok & (tt > 1e-4) & (yy >= y0) & (yy <= y1)
            nearer = good & (tt < tbest)
            tbest = np.where(nearer, tt, tbest)
            rr = a + k * yy
            px = ox + tt * dx
            pz = oz + tt * dz
            if not t_only:
                nl = np.stack([px, -rr * k, pz / r_], 1)
                nbest = np.where(nearer[:, None], normalize(nl), nbest)
    return tbest, nbest, np.zeros((len(o), 2), np.float32)


def _rot_matrix(rot):
    rx, ry, rz = (float(v) for v in rot)
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], np.float32)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], np.float32)
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], np.float32)
    return (Ry @ Rx @ Rz).astype(np.float32)


def _hit_quad(o, d, g, t_only=False):
    denom = d @ g["n"]
    ok = np.abs(denom) > 1e-8
    t = np.where(ok, ((g["p"] - o) @ g["n"]) / np.where(ok, denom, 1.0), 1e30)
    valid = ok & (t > 1e-4)
    p = o + d * np.where(valid, t, 0.0)[:, None]
    rel = p - g["p"]
    u = (rel @ g["u"]) / max(float(g["u"] @ g["u"]), 1e-9)
    v = (rel @ g["v"]) / max(float(g["v"] @ g["v"]), 1e-9)
    valid &= (u >= 0) & (u <= 1) & (v >= 0) & (v <= 1)
    t = np.where(valid, t, 1e30)
    if t_only:
        return t, _ZERO_N, _ZERO_UV
    n = np.broadcast_to(g["n"], d.shape).copy()
    return t, n, np.stack([u, v], 1)


def _hit_box(o, d, g, t_only=False):
    R = _rot_matrix(g["rot"])
    ol = (o - g["c"]) @ R
    dl = d @ R
    with np.errstate(divide="ignore", invalid="ignore"):
        inv = 1.0 / np.where(np.abs(dl) < 1e-9, 1e-9, dl)
        t1 = (-g["h"] - ol) * inv
        t2 = (g["h"] - ol) * inv
    tlo = np.minimum(t1, t2)
    thi = np.maximum(t1, t2)
    tmin = tlo.max(axis=1)
    tmax = thi.min(axis=1)
    axis = tlo.argmax(axis=1)
    hit = (tmax > np.maximum(tmin, 1e-4))
    tin = np.where(tmin > 1e-4, tmin, tmax)
    t = np.where(hit, tin, 1e30)
    if t_only:
        return t, _ZERO_N, _ZERO_UV
    n_loc = np.zeros_like(ol)
    idx = np.arange(len(axis))
    # 法线取进入面的轴向（局部空间），朝向射线反方向
    n_loc[idx, axis] = -np.sign(dl[idx, axis])
    n = n_loc @ R.T
    return t, normalize(n), np.zeros((len(t), 2), np.float32)


def _hit_ell(o, d, g, t_only=False):
    R = _rot_matrix(np.array([0.0, g["ry"], 0.0]))
    oc = ((o - g["c"]) @ R) / g["r"]
    dc = (d @ R) / g["r"]
    a = (dc * dc).sum(1)
    b = 2 * (oc * dc).sum(1)
    c = (oc * oc).sum(1) - 1.0
    disc = b * b - 4 * a * c
    ok = disc > 0
    sq = np.sqrt(np.maximum(disc, 0))
    t = (-b - sq) / (2 * np.maximum(a, 1e-9))
    t = np.where(ok & (t > 1e-4), t, 1e30)
    if t_only:
        return t, _ZERO_N, _ZERO_UV
    p = o + d * np.where(t < 1e29, t, 0.0)[:, None]
    n = normalize((((p - g["c"]) @ R) / (g["r"] ** 2)) @ R.T)
    n = np.where((t < 1e29)[:, None], n, np.array([0, 1, 0], np.float32))
    return t, n, np.zeros((len(t), 2), np.float32)


def _hit_cyl(o, d, g, t_only=False):
    ax = g["ax"]
    # 局部基
    tmp = np.array([0, 1, 0], np.float32) if abs(ax[1]) < 0.9 else np.array([1, 0, 0], np.float32)
    e1 = normalize(np.cross(ax, tmp))
    e2 = np.cross(ax, e1)
    oc = o - g["p0"]
    ol = np.stack([oc @ e1, oc @ e2, oc @ ax], 1)
    dl = np.stack([d @ e1, d @ e2, d @ ax], 1)
    h = g["h"]
    r0, r1 = g["r0"], g["r1"]
    # 侧面锥面：x^2+y^2 = (r0 + k z)^2
    k = (r1 - r0) / max(h, 1e-9)
    A = dl[:, 0] ** 2 + dl[:, 1] ** 2 - (k * dl[:, 2]) ** 2
    B = 2 * (ol[:, 0] * dl[:, 0] + ol[:, 1] * dl[:, 1] - (r0 + k * ol[:, 2]) * k * dl[:, 2])
    C = ol[:, 0] ** 2 + ol[:, 1] ** 2 - (r0 + k * ol[:, 2]) ** 2
    disc = B * B - 4 * A * C
    ok = (disc > 0) & (np.abs(A) > 1e-9)
    sq = np.sqrt(np.maximum(disc, 0))
    ta = (-B - sq) / (2 * np.where(np.abs(A) > 1e-9, A, 1.0))
    tb = (-B + sq) / (2 * np.where(np.abs(A) > 1e-9, A, 1.0))
    t = np.full(len(o), 1e30, np.float32)
    n = np.zeros_like(d)
    for tt in (ta, tb):
        pz = ol[:, 2] + tt * dl[:, 2]
        rr = r0 + k * pz
        good = ok & (tt > 1e-4) & (pz >= 0) & (pz <= h) & (rr > 1e-6)
        nearer = good & (tt < t)
        t = np.where(nearer, tt, t)
        p = ol + dl * np.where(good, tt, 0.0)[:, None]
        nl = np.stack([p[:, 0], p[:, 1], -k * rr], 1)
        nl = nl @ np.stack([e1, e2, ax])
        n = np.where(nearer[:, None], normalize(nl), n)
    if g["caps"]:
        for tc, sgn in ((0.0, -1.0), (h, 1.0)):
            good = np.abs(dl[:, 2]) > 1e-8
            tt = (tc - ol[:, 2]) / np.where(good, dl[:, 2], 1.0)
            px = ol[:, 0] + tt * dl[:, 0]
            py = ol[:, 1] + tt * dl[:, 1]
            rr = r0 + k * tc
            good = good & (tt > 1e-4) & (px * px + py * py <= rr * rr)
            nearer = good & (tt < t)
            t = np.where(nearer, tt, t)
            n = np.where(nearer[:, None], np.broadcast_to(ax * sgn, d.shape), n)
    if t_only:
        return t, _ZERO_N, _ZERO_UV
    return t, n, np.zeros((len(t), 2), np.float32)


def _hit_cap(o, d, g, t_only=False):
    a, b = g["a"], g["a"] + g["ax"] * g["h"]
    ab = b - a
    ao = o - a
    ab_d = d @ ab
    ab_ao = ao @ ab
    abab = float(ab @ ab)
    aabb = (ao * ao).sum(1)
    A = ab_d * ab_d - abab * (d * d).sum(1)
    B = 2 * (ab_d * ab_ao - abab * (d * ao).sum(1))
    C = ab_ao * ab_ao - abab * (aabb - g["r"] ** 2)
    disc = B * B - 4 * A * C
    ok = disc > 0
    sq = np.sqrt(np.maximum(disc, 0))
    t = (-B - sq) / (2 * np.where(np.abs(A) > 1e-9, A, 1.0))
    t = np.where(ok & (np.abs(A) > 1e-9) & (t > 1e-4), t, 1e30)
    p = o + d * np.where(t < 1e29, t, 0.0)[:, None]
    y_raw = (p - a) @ ab / abab
    inside = (y_raw >= 0.0) & (y_raw <= 1.0)
    t = np.where(inside, t, 1e30)
    if t_only:
        return t, _ZERO_N, _ZERO_UV
    closest = a + np.clip(y_raw, 0, 1)[:, None] * ab
    n = normalize(p - closest)
    n = np.where((t < 1e29)[:, None], n, np.array([0, 1, 0], np.float32))
    return t, n, np.zeros((len(t), 2), np.float32)


_HIT = {"quad": _hit_quad, "box": _hit_box, "ell": _hit_ell,
        "cyl": _hit_cyl, "cap": _hit_cap, "rev": _hit_rev}


_ZERO_N = None
_ZERO_UV = None


def intersect(scn, o, d, blockers=False):
    global _ZERO_N, _ZERO_UV
    if _ZERO_N is None or len(_ZERO_N) != len(o):
        _ZERO_N = np.zeros_like(d)
        _ZERO_UV = np.zeros((len(o), 2), np.float32)
    t = np.full(len(o), 1e30, np.float32)
    n = np.zeros_like(d)
    mat = np.full(len(o), -1, np.int32)
    uv = np.zeros((len(o), 2), np.float32)
    for g in (scn["blockers"] if blockers else scn["geo"]):
        gt, gn, guv = _HIT[g["kind"]](o, d, g, t_only=blockers)
        nearer = gt < t
        t = np.where(nearer, gt, t)
        n = np.where(nearer[:, None], gn, n)
        mat = np.where(nearer, g["mat"], mat)
        uv = np.where(nearer[:, None], guv, uv)
    if blockers:
        return t, np.zeros_like(d), mat, np.zeros((len(o), 2), np.float32)
    return t, n, mat, uv


# ---------------------------------------------------------------- 材质

MATS = {}


def mat(name, albedo, rough=0.7, spec=0.04, tex="plain", emis=None, tint=None):
    MATS[name] = dict(alb=srgb_to_linear(rgb(albedo)), rough=rough, spec=spec,
                      tex=tex, emis=emis, tint=tint)
    return name


# S02 暖金版房
mat("wood_warm", "#8a5c39", 0.42, 0.09, "wood")
mat("wood_dark", "#5c3a24", 0.6, 0.05, "wood")
mat("floor_plank", "#7b5a3c", 0.62, 0.05, "plank")
mat("plaster_warm", "#b09a80", 0.9, 0.02, "plaster")
mat("ceiling_warm", "#b8a693", 0.95, 0.01, "plaster")
mat("paper_cream", "#d9cbb0", 0.85, 0.04, "paper")
mat("paper_white", "#e0d6c2", 0.8, 0.05, "paper")
mat("wool_white", "#d4cec2", 0.92, 0.06, "wool")
mat("wool_coat", "#eeede8", 0.92, 0.07, "coat")
mat("wool_trim", "#cbc3b6", 0.9, 0.04, "wool")
mat("linen", "#c9b391", 0.9, 0.03, "weave")
mat("wool_navy", "#2b3444", 0.95, 0.03, "weave")
mat("wool_grey", "#7d7a74", 0.95, 0.03, "weave")
mat("terracotta", "#8d4a33", 0.9, 0.03, "weave")
mat("metal_steel", "#9a9a9c", 0.35, 0.55, "metal")
mat("metal_dark", "#3a3c40", 0.42, 0.45, "metal")
mat("iron_black", "#2a2a2c", 0.5, 0.35, "metal")
mat("lamp_shade", "#caa176", 0.55, 0.25, "plain")
mat("lamp_bulb", "#ffd9a0", 0.3, 0.0, "plain", emis=(1.0, 0.72, 0.40))
mat("lamp_rim", "#ffcf96", 0.4, 0.0, "plain", emis=(1.0, 0.66, 0.34))
mat("chalk_blue", "#cfd8dc", 0.9, 0.02, "plain")
mat("sky_window", "#ffd9a2", 0.9, 0.0, "plain", emis=(1.0, 0.68, 0.36))
mat("roof_sil", "#2e2620", 0.95, 0.0, "plain")
mat("cork", "#a98a63", 0.95, 0.02, "weave")
mat("cabinet", "#6a6152", 0.62, 0.06, "wood")
mat("panel_acoustic", "#4b5257", 0.95, 0.02, "weave")
mat("manila", "#c2ad84", 0.9, 0.03, "paper")
mat("corridor_strip", "#cfe2ea", 0.5, 0.0, "plain", emis=(0.62, 0.78, 0.86))
mat("sun_disc", "#ffd2a0", 0.5, 0.0, "plain", emis=(1.0, 0.62, 0.28))
mat("pin_red", "#a8382f", 0.45, 0.3, "plain")
mat("pin_blue", "#3f6f8c", 0.4, 0.35, "plain")
# S11 复盘会议室
mat("wall_cool", "#8e9aa0", 0.92, 0.02, "plaster")
mat("ceiling_cool", "#a6b0b4", 0.95, 0.01, "plaster")
mat("carpet", "#3c4348", 0.95, 0.01, "carpet")
mat("table_walnut", "#35261d", 0.30, 0.15, "wood")
mat("chair_fabric", "#4a4f52", 0.92, 0.02, "weave")
mat("alum", "#a8adb2", 0.3, 0.6, "metal")
mat("black_metal", "#25282b", 0.45, 0.35, "metal")
mat("lightbox_panel", "#39424a", 0.5, 0.15, "plain")
mat("glass_dark", "#1b2a31", 0.15, 0.3, "plain")
mat("paper_cool", "#cfcbc1", 0.36, 0.06, "paper")
mat("paper_shadow", "#b9b3a7", 0.45, 0.05, "paper")
mat("panel_light", "#ffffff", 0.3, 0.0, "plain", emis=(0.82, 0.90, 1.0))
mat("evidence_bulb", "#ffd9b0", 0.3, 0.0, "plain", emis=(1.0, 0.78, 0.52))
mat("corridor_floor", "#2a3033", 0.35, 0.1, "plain")
mat("corridor_wall", "#3a4247", 0.9, 0.02, "plaster")
mat("night_glow", "#f0b070", 0.3, 0.0, "plain", emis=(1.0, 0.62, 0.32))
mat("bag_plastic", "#c8d2d4", 0.28, 0.18, "plain")


def _wood_grain(p, axis=2, freq=26.0, stretch=1.6):
    if axis == 2:
        a, b = p[:, 0] * freq, p[:, 2] * stretch
    elif axis == 0:
        a, b = p[:, 2] * freq, p[:, 0] * stretch
    else:
        a, b = p[:, 0] * freq, p[:, 1] * stretch
    n = fbm(a + 3.1 * fbm(b * 0.7, a * 0.02, 2), b, 4)
    rings = 0.55 + 0.45 * np.sin((n - 0.5) * 26.0)
    return 0.82 + 0.18 * rings


def material_albedo(name, p, n, uv):
    m = MATS[name]
    alb = np.broadcast_to(m["alb"], p.shape).copy()
    tex = m["tex"]
    if tex == "wood":
        g = _wood_grain(p, axis=2, freq=18.0, stretch=1.1)
        alb *= g[:, None]
        alb *= (0.94 + 0.12 * fbm(p[:, 0] * 3, p[:, 2] * 3, 3))[:, None]
    elif tex == "plank":
        u = p[:, 0] / 0.24
        pid = np.floor(u).astype(np.int32)
        seam = np.abs((u - np.round(u)))
        seam = smoothstep(0.0, 0.028, seam)
        alb *= (0.78 + 0.22 * seam)[:, None]
        alb *= (0.94 + 0.10 * _hash2(pid, pid * 3 + 11))[:, None]
        alb *= _wood_grain(p, axis=2, freq=12.0, stretch=0.8)[:, None]
        alb *= (0.92 + 0.16 * fbm(p[:, 0] * 40, p[:, 2] * 1.2, 3))[:, None]
    elif tex == "plaster":
        alb *= (0.90 + 0.16 * fbm(p[:, 0] * 2.2 + p[:, 2] * 0.7, p[:, 1] * 2.6, 4))[:, None]
        alb *= (0.80 + 0.20 * smoothstep(0.0, 2.2, p[:, 1]))[:, None]
    elif tex == "paper":
        alb *= (0.96 + 0.06 * fbm(p[:, 0] * 55, p[:, 2] * 55, 3))[:, None]
    elif tex == "wool":
        fz = fbm(p[:, 0] * 90, p[:, 1] * 90, 3)
        alb *= (0.94 + 0.10 * fz)[:, None]
    elif tex == "coat":
        cx, cz = m.get("form", (0.0, 0.0))
        dx = p[:, 0] - cx
        dz = p[:, 2] - cz
        yy = p[:, 1]
        front = dz > 0
        placket = front & (np.abs(dx) < 0.011)
        belt = np.abs(yy - 1.185) < 0.007
        pocket = front & (np.abs(dx) > 0.052) & (np.abs(dx) < 0.132) & (np.abs(yy - 1.035) < 0.028)
        alb *= (1.0 - 0.22 * placket - 0.10 * belt - 0.16 * pocket)[:, None]
    elif tex == "weave":
        wv = 0.5 + 0.5 * np.sin(p[:, 0] * 420 + p[:, 1] * 420)
        alb *= (0.93 + 0.09 * wv)[:, None]
    elif tex == "metal":
        alb *= (0.92 + 0.12 * fbm(p[:, 0] * 30, p[:, 2] * 30, 2))[:, None]
    elif tex == "carpet":
        alb *= (0.9 + 0.2 * fbm(p[:, 0] * 120, p[:, 2] * 120, 2))[:, None]
    return alb


# ---------------------------------------------------------------- 灯光


def _basis(ax):
    ax = normalize(np.asarray(ax, np.float32))
    tmp = np.array([0, 1, 0], np.float32) if abs(ax[1]) < 0.9 else np.array([1, 0, 0], np.float32)
    e1 = normalize(np.cross(ax, tmp))
    e2 = normalize(np.cross(ax, e1))
    return e1, e2, ax


def _grid(n):
    if n <= 1:
        return [(0.0, 0.0)]
    if n == 2:
        return [(-0.5, -0.5), (0.5, 0.5)]
    if n == 3:
        return [(-0.6, -0.6), (0.0, 0.0), (0.6, 0.6)]
    if n == 4:
        return [(-0.62, -0.62), (0.62, -0.62), (-0.62, 0.62), (0.62, 0.62)]
    k = int(math.ceil(math.sqrt(n)))
    out = []
    for i in range(k):
        for j in range(k):
            out.append(((i + 0.5) / k * 2 - 1, (j + 0.5) / k * 2 - 1))
    return out[:n]


def rect_light(center, u, v, color, power, samples=4, shadows=True, name="", soft=2.5):
    c = np.asarray(center, np.float32)
    u = np.asarray(u, np.float32)
    v = np.asarray(v, np.float32)
    pts = []
    for a, b in _grid(samples):
        pts.append(c + u * (a * 0.5) + v * (b * 0.5))
    return dict(kind="rect", pts=np.stack(pts), color=np.asarray(color, np.float32),
                power=float(power), shadows=shadows, name=name, soft=float(soft))


def point_light(pos, color, power, radius=0.02, cone=None, direction=(0, -1, 0),
                samples=5, shadows=True, name=""):
    pos = np.asarray(pos, np.float32)
    e1, e2, ax = _basis(direction if cone else (0, 0, 1))
    pts = []
    for a, b in _grid(samples):
        r = math.sqrt(a * a + b * b)
        pts.append(pos + (e1 * a + e2 * b) * radius * 0.9)
    return dict(kind="spot" if cone else "point", pos=pos, pts=np.stack(pts),
                color=np.asarray(color, np.float32), power=float(power),
                cone=cone, dir=normalize(np.asarray(direction, np.float32)),
                shadows=shadows, name=name, soft=0.0)


def sun_light(travel_dir, color, power, angular_deg=1.2, samples=4, name=""):
    """travel_dir: 光在场景中的传播方向（从窗射进房间）。"""
    t = normalize(np.asarray(travel_dir, np.float32))
    to_sun = -t
    e1, e2, _ = _basis(to_sun)
    r = math.tan(math.radians(angular_deg))
    pts = []
    for a, b in _grid(samples):
        pts.append(normalize(to_sun + (e1 * a + e2 * b) * r))
    return dict(kind="sun", pts=np.stack(pts), color=np.asarray(color, np.float32),
                power=float(power), shadows=True, cone=None, soft=0.0,
                dir=to_sun, name=name)


def env_light(color):
    return dict(kind="env", color=np.asarray(color, np.float32))


# ---------------------------------------------------------------- 相机


def make_camera(pos, target, fov=42.0, roll=0.0):
    pos = np.asarray(pos, np.float32)
    fwd = normalize(np.asarray(target, np.float32) - pos)
    up0 = np.array([0, 1, 0], np.float32)
    right = normalize(np.cross(fwd, up0))
    up = np.cross(right, fwd)
    if roll:
        cr, sr = math.cos(roll), math.sin(roll)
        right, up = right * cr + up * sr, up * cr - right * sr
    return dict(pos=pos, fwd=fwd, right=right, up=up, fov=float(fov))


def camera_rays(cam, w, h, rows=None):
    tanv = math.tan(math.radians(cam["fov"]) * 0.5)
    aspect = w / h
    xs = (np.arange(w, dtype=np.float32) + 0.5) / w * 2 - 1
    y0, y1 = (0, h) if rows is None else rows
    ys = 1 - (np.arange(y0, y1, dtype=np.float32) + 0.5) / h * 2
    dx = xs * tanv * aspect
    dy = ys * tanv
    d = (cam["fwd"][None, None, :]
         + cam["right"][None, None, :] * dx[None, :, None]
         + cam["up"][None, None, :] * dy[:, None, None])
    d = normalize(d.reshape(-1, 3))
    o = np.broadcast_to(cam["pos"], d.shape).copy()
    return o, d


# ---------------------------------------------------------------- 着色

_AO_DIRS = None


def _ao_dirs():
    global _AO_DIRS
    if _AO_DIRS is None:
        rng = np.random.default_rng(77)
        v = rng.normal(size=(12, 3)).astype(np.float32)
        v /= np.linalg.norm(v, axis=1, keepdims=True)
        _AO_DIRS = v
    return _AO_DIRS


def _hemi_basis(n):
    up = np.where(np.abs(n[:, 1:2]) > 0.9, np.array([1.0, 0, 0], np.float32),
                  np.array([0, 1.0, 0], np.float32))
    t = normalize(np.cross(up, n))
    b = np.cross(n, t)
    return t, b


def occluded(scn, o, d, maxdist):
    t, _, _, _ = intersect(scn, o, d, blockers=True)
    return t < maxdist


def ambient_ao(scn, p, n, radius=0.34, samples=4):
    t, b = _hemi_basis(n)
    dirs = _ao_dirs()[:samples]
    acc = np.zeros(len(p), np.float32)
    eps = 0.0025
    for dv in dirs:
        # cosine-ish 半球方向
        d = normalize(n * (0.6 + 0.6 * dv[1]) + t * dv[0] + b * dv[2])
        acc += occluded(scn, p + n * eps, d, radius).astype(np.float32)
    return 1.0 - 0.72 * (acc / samples)


def shade(scn, O, D, t, n, matid, uv):
    N = len(O)
    hit = t < 1e29
    p = O + D * np.where(hit, t, 0.0)[:, None]
    col = np.zeros((N, 3), np.float32)
    # 环境（未命中：室外/暗场）
    envc = scn.get("env", np.zeros(3, np.float32))
    if hit.any():
        col[~hit] = envc
    ndv = np.clip(-(n * D).sum(1), 0.0, 1.0)

    # 逐材质（按出现分组）计算反照率/粗糙度
    alb = np.zeros_like(col)
    rough = np.full(N, 0.8, np.float32)
    spec0 = np.full(N, 0.04, np.float32)
    for mi in np.unique(matid[hit]):
        idx = np.nonzero(hit & (matid == mi))[0]
        name = scn["mats"][int(mi)]
        m = MATS[name]
        alb[idx] = material_albedo(name, p[idx], n[idx], uv[idx])
        rough[idx] = m["rough"]
        spec0[idx] = m["spec"]

    # 自发光
    emis = np.zeros_like(col)
    for mi in np.unique(matid[hit]):
        idx = np.nonzero(hit & (matid == mi))[0]
        name = scn["mats"][int(mi)]
        m = MATS[name]
        if m["emis"] is not None:
            e = np.asarray(m["emis"], np.float32)
            if name == "sky_window":
                # 傍晚天空：上暖下亮，地平线附近有落日辉光
                pp = p[idx]
                yy = np.clip((pp[:, 1] - scn["sky_y"][0]) / (scn["sky_y"][1] - scn["sky_y"][0]), 0, 1)
                grad = (0.20 + 1.15 * (1 - yy) ** 1.4)[:, None]
                glow = np.exp(-(((pp[:, 1] - 1.12) / 0.34) ** 2 + ((pp[:, 2] + 3.1) / 1.7) ** 2))
                e = e[None, :] * grad * (1.0 + 0.9 * glow)[:, None]
                tint = np.stack([np.ones_like(glow), 0.92 + 0.10 * glow,
                                 0.86 + 0.08 * glow], 1)
                e = e * tint
            emis[idx] = e * scn["emis_scale"].get(name, 1.0)

    # 短程 AO
    ao = np.ones(N, np.float32)
    if scn.get("ao", True):
        idx = np.nonzero(hit)[0]
        ao[idx] = ambient_ao(scn, p[idx] + n[idx] * 0.002, n[idx],
                             scn.get("ao_radius", 0.34), scn.get("ao_samples", 4))

    # 半球环境光
    sky = scn["amb_sky"]
    ground = scn["amb_ground"]
    hgt = np.clip(n[:, 1] * 0.5 + 0.5, 0, 1)[:, None]
    amb = ground[None, :] * (1 - hgt) + sky[None, :] * hgt
    amb = amb * ao[:, None]

    diff = np.zeros_like(col)
    spec = np.zeros_like(col)
    eps = 0.003
    expo = np.clip(2.0 / np.maximum(rough, 0.04) ** 4 - 2.0, 3.0, 600.0)
    F = spec0[:, None] + (1 - spec0[:, None]) * ((1 - ndv) ** 5)[:, None]

    for L in scn["lights"]:
        if L["kind"] == "env":
            continue
        pts = L["pts"]
        nS = len(pts)
        is_sun = L["kind"] == "sun"
        accd = np.zeros(N, np.float32)
        accs = np.zeros(N, np.float32)
        for sp in pts:
            if is_sun:
                Ld = np.broadcast_to(sp, p.shape).copy()
                dist = np.full(N, 40.0, np.float32)
                d2 = np.ones(N, np.float32)
            else:
                Lv = sp[None, :] - p
                d2 = np.maximum((Lv * Lv).sum(1), 0.02)
                dist = np.sqrt(d2)
                Ld = Lv / dist[:, None]
            ndl = np.clip((n * Ld).sum(1), 0, 1)
            if L.get("cone") is not None:
                cosang = np.clip(-(Ld * L["dir"]).sum(1), -1, 1)
                cone = smoothstep(math.cos(math.radians(L["cone"])),
                                  math.cos(math.radians(L["cone"] * 0.55)), cosang)
                ndl = ndl * cone
            vis = np.ones(N, np.float32)
            if L["shadows"]:
                o2 = p + n * eps + Ld * eps
                vis = (~occluded(scn, o2, Ld, dist - 0.01)).astype(np.float32)
            w = 1.0 / (d2 + L.get("soft", 0.0)) if not is_sun else np.ones(N, np.float32)
            accd += ndl * vis * w
            H = normalize(Ld - D)
            ndh = np.clip((n * H).sum(1), 0, 1)
            accs += vis * ndl * w * np.power(ndh, expo)
        k = L["power"] / nS
        diff += accd[:, None] * (L["color"] * k)[None, :]
        spec += accs[:, None] * (L["color"] * k)[None, :] * F * (expo[:, None] + 8) / (8 * math.pi) * 0.32

    # 羊毛/织物宽高光
    sheen = np.zeros_like(col)
    for mi in np.unique(matid[hit]):
        name = scn["mats"][int(mi)]
        m = MATS[name]
        if m["tex"] in ("wool", "weave"):
            idx = np.nonzero(hit & (matid == mi))[0]
            f = (1 - ndv[idx]) ** 2.6
            sheen[idx] = (m["alb"][None, :] * 0.22 + 0.02) * f[:, None] * scn["sheen_boost"]

    col = alb * (amb + diff) + spec[:] + sheen + emis

    # 空气雾
    fog_c, fog_d = scn["fog"]
    ft = (1.0 - np.exp(-np.maximum(t, 0) * fog_d))[:, None]
    col = col * (1 - ft) + np.asarray(fog_c, np.float32)[None, :] * ft
    col = np.where(hit[:, None], col, envc[None, :])
    return col, p, hit


# ---------------------------------------------------------------- 渲染


def _downsample(img, ss):
    if ss == 1:
        return img
    h, w, _ = img.shape
    return img.reshape(h // ss, ss, w // ss, ss, 3).mean(axis=(1, 3))


def render(scn, cam, w, h, ss=1, band=96, verbose=True):
    rw, rh = w * ss, h * ss
    img = np.zeros((rh, rw, 3), np.float32)
    depth = np.zeros((rh, rw), np.float32)
    mid = np.zeros((rh, rw), np.int32)
    nb = (rh + band - 1) // band
    t0 = time.time()
    for bi in range(nb):
        y0 = bi * band
        y1 = min(rh, y0 + band)
        o, d = camera_rays(cam, rw, rh, rows=(y0, y1))
        t, n, matid, uv = intersect(scn, o, d)
        col, _, _ = shade(scn, o, d, t, n, matid, uv)
        img[y0:y1] = col.reshape(y1 - y0, rw, 3)
        depth[y0:y1] = t.reshape(y1 - y0, rw)
        mid[y0:y1] = matid.reshape(y1 - y0, rw)
        if verbose:
            print(f"    band {bi + 1}/{nb}  {time.time() - t0:5.1f}s", flush=True)
    return _downsample(img, ss), _downsample(depth[..., None], ss)[..., 0], mid[::ss, ::ss]


# ---------------------------------------------------------------- S02 版房



# ---------------------------------------------------------------- 场景构件

def _add(geo, mats, g, mname):
    if mname not in mats:
        mats.append(mname)
    g["mat"] = mats.index(mname)
    geo.append(g)
    return g


def _garment_rack(geo, mats, x0, z0, y_top=1.95, span=2.2, n=4):
    _add(geo, mats, cylinder((x0, y_top, z0), (x0 + span, y_top, z0), 0.012, 0.012), "metal_dark")
    for px in (x0, x0 + span):
        _add(geo, mats, cylinder((px, 0, z0), (px, y_top, z0), 0.015, 0.015), "metal_dark")
        _add(geo, mats, box((px, 0.03, z0), (0.03, 0.02, 0.32)), "metal_dark")
    cols = ["paper_white", "linen", "wool_grey", "paper_white"]
    for i in range(n):
        px = x0 + 0.22 + i * (span - 0.44) / max(n - 1, 1)
        w = 0.20 + 0.04 * (i % 2)
        _add(geo, mats, box((px, y_top - 0.42, z0 + 0.01), (w, 0.40, 0.03),
                            rot_y=0.06 * (i - 1.5)), cols[i % len(cols)])
    return geo


def _stool(geo, mats, x, z, y=0.46):
    _add(geo, mats, cylinder((x, y, z), (x, y + 0.05, z), 0.19, 0.185), "wood_dark")
    for a in range(3):
        ang = a * 2.094 + 0.4
        px, pz = x + 0.13 * math.cos(ang), z + 0.13 * math.sin(ang)
        _add(geo, mats, cylinder((px, 0, pz), (px * 0.97 + x * 0.03, y, pz), 0.014, 0.012), "wood_dark")
    return geo




# ---------------------------------------------------------------- 后期

def exposure_scale(img, k):
    return img * k


def bloom(img, strength=0.5, threshold=0.85):
    b = np.clip(img - threshold, 0, None)
    if not b.any():
        return img
    b1 = gauss_blur_f(b, 22.0)
    b2 = gauss_blur_f(b, 6.0)
    return img + (b1 * 0.7 + b2 * 0.45) * strength


def aces(x):
    a, b, c, d, e = 2.51, 0.03, 2.43, 0.59, 0.14
    return np.clip((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0)


def dof(img, depth, focus=4.6, span=5.5, max_px=6.5):
    coc = np.clip(np.abs(depth - focus) / span, 0.0, 1.0) * 3.0
    coc = coc[..., None]
    b1 = gauss_blur(img, max_px * 0.18)
    b2 = gauss_blur(img, max_px * 0.45)
    b3 = gauss_blur(img, max_px)
    o1 = img * (1 - np.clip(coc, 0, 1)) + b1 * np.clip(coc, 0, 1)
    o2 = b1 * (1 - np.clip(coc - 1, 0, 1)) + b2 * np.clip(coc - 1, 0, 1)
    o3 = b2 * (1 - np.clip(coc - 2, 0, 1)) + b3 * np.clip(coc - 2, 0, 1)
    out = np.where(coc < 1, o1, np.where(coc < 2, o2, o3))
    return out


def shift_rgb(img, dx_r, dx_b):
    """亚像素横向色差：R/B 通道反向位移。"""
    import numpy as _np

    def sh(ch, dx):
        if abs(dx) < 1e-3:
            return ch
        h, w = ch.shape
        x = _np.arange(w, dtype=_np.float32)
        xi = _np.clip(x - dx, 0, w - 1.001)
        x0 = _np.floor(xi).astype(_np.int32)
        x1 = _np.minimum(x0 + 1, w - 1)
        f = (xi - x0)[None, :]
        return ch[:, x0] * (1 - f) + ch[:, x1] * f

    out = img.copy()
    out[..., 0] = sh(img[..., 0], dx_r)
    out[..., 2] = sh(img[..., 2], dx_b)
    return out


def split_tone(img, shadow, highlight, pivot=0.42, strength=1.0):
    lum = (img * np.array([0.299, 0.587, 0.114], np.float32)).sum(2, keepdims=True)
    ws = np.clip((pivot - lum) / max(pivot, 1e-3), 0, 1) ** 1.4
    wh = np.clip((lum - pivot) / max(1 - pivot, 1e-3), 0, 1) ** 1.2
    out = img * (1 - 0.55 * strength * (ws + wh))
    out = out + np.asarray(shadow, np.float32)[None, None, :] * ws * strength * 0.55
    out = out + np.asarray(highlight, np.float32)[None, None, :] * wh * strength * 0.55
    return out


def saturate(img, k, protect_white=0.0):
    lum = (img * np.array([0.299, 0.587, 0.114], np.float32)).sum(2, keepdims=True)
    out = lum + (img - lum) * k
    if protect_white > 0:
        hi = np.clip((lum - 0.82) / 0.18, 0, 1) * protect_white
        out = out * (1 - hi) + img * hi
    return out


def contrast(img, k, pivot=0.46):
    return (img - pivot) * k + pivot


def vignette(img, amount=0.24, power=2.2):
    h, w, _ = img.shape
    yy = np.linspace(-1, 1, h, dtype=np.float32)[:, None]
    xx = np.linspace(-1, 1, w, dtype=np.float32)[None, :]
    r = np.sqrt(xx * xx + yy * yy) / math.sqrt(2)
    v = 1.0 - amount * (r ** power)
    return img * v[..., None]


def unsharp(img, radius=2.2, amount=0.32):
    """轻度 USM：把木纹/纸边/布纹的层次提起来，避免"糊成一团"。"""
    b = gauss_blur(img, radius)
    return np.clip(img + (img - b) * amount, 0, 1)


def add_grain(img, amount=0.035, seed=7):
    rng = np.random.default_rng(seed)
    h, w, _ = img.shape
    half = rng.normal(0, 1, (max(2, h // 2), max(2, w // 2))).astype(np.float32)
    n = np.asarray(Image.fromarray(half).resize((w, h), Image.BILINEAR), np.float32)
    n01 = np.clip(0.5 + 0.5 * n, 0, 1)[..., None]
    ov = np.where(img < 0.5, 2 * img * n01, 1 - 2 * (1 - img) * (1 - n01))
    a = amount * 1.25
    return np.clip(img * (1 - a) + ov * a, 0, 1)


def light_beams(img, depth, cam, rect, ldir, color, strength=0.5, samples=12,
                reach=9.0):
    """屏幕空间体积光：沿视线步进，测试是否落在窗洞投下的光柱体积内。"""
    h, w, _ = img.shape
    o, d = camera_rays(cam, w, h)
    ldir = normalize(np.asarray(ldir, np.float32))
    rx, ry0, ry1, rz0, rz1 = rect
    t_hit = depth.reshape(-1)
    acc = np.zeros(len(o), np.float32)
    for i in range(samples):
        f = (i + 0.5) / samples
        s = 0.35 + f * reach
        p = o + d * s
        sb = (p[:, 0] - rx) / ldir[0]
        q = p - sb[:, None] * ldir[None, :]
        my = np.minimum(q[:, 1] - ry0, ry1 - q[:, 1])
        mz = np.minimum(q[:, 2] - rz0, rz1 - q[:, 2])
        soft = smoothstep(0.0, 0.22, my) * smoothstep(0.0, 0.25, mz)
        vis = ((sb > 0) & (s < t_hit)).astype(np.float32)
        fade = np.exp(-np.maximum(p[:, 0] - rx, 0) * 0.10)
        acc += vis * soft * fade
    acc = (acc / samples).reshape(h, w)
    dirn = d.reshape(h, w, 3)
    # 与视线夹角越大（越逆光），散射越明显
    fwd = np.asarray(cam["fwd"], np.float32)
    cosang = np.abs((dirn * fwd[None, None, :]).sum(2))
    prof = (0.45 + 0.75 * (1 - cosang)) * acc
    return img + prof[..., None] * np.asarray(color, np.float32)[None, None, :] * strength


def project_pts(cam, pts, w, h):
    pts = np.asarray(pts, np.float32)
    rel = pts - cam["pos"][None, :]
    zc = rel @ cam["fwd"]
    xc = rel @ cam["right"]
    yc = rel @ cam["up"]
    tanv = math.tan(math.radians(cam["fov"]) * 0.5)
    aspect = w / h
    sx = xc / (zc * tanv * aspect)
    sy = yc / (zc * tanv)
    px = (sx * 0.5 + 0.5) * w
    py = (0.5 - sy * 0.5) * h
    return np.stack([px, py], 1), zc


def draw_decals(base_srgb, cam, w, h, decals, depth=None, seed=3):
    """在调色后的画面上叠加粉笔线/软尺等贴花（3D 投影，带深度裁剪，无文字）。"""
    from PIL import ImageDraw
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    dr = ImageDraw.Draw(layer)
    for dc in decals:
        P = np.asarray(dc["pts"], np.float32)
        xy, zc = project_pts(cam, P, w, h)
        dist = np.linalg.norm(P - cam["pos"][None, :], axis=1)
        # 深度裁剪：贴花必须在可见表面上（容差 3%）
        vis = np.ones(len(P), bool)
        if depth is not None:
            for i in range(len(P)):
                x = int(np.clip(xy[i, 0], 0, w - 1))
                y = int(np.clip(xy[i, 1], 0, h - 1))
                if xy[i, 0] < 0 or xy[i, 0] >= w or xy[i, 1] < 0 or xy[i, 1] >= h:
                    vis[i] = False
                else:
                    vis[i] = dist[i] <= depth[y, x] * 1.03 + 0.03
        if (zc <= 0.1).any():
            continue

        def runs():
            out = []
            cur = []
            for i in range(len(P)):
                if vis[i]:
                    cur.append((float(xy[i, 0]), float(xy[i, 1])))
                else:
                    if len(cur) >= 2:
                        out.append(cur)
                    cur = []
            if len(cur) >= 2:
                out.append(cur)
            return out

        segs = runs()
        # 先画描边/宽版，再画主色（避免深色描边盖住带身）
        if dc.get("width2"):
            for seg in segs:
                dr.line(seg, fill=dc.get("color2", dc["color"]), width=dc["width2"],
                        joint="curve")
        for seg in segs:
            dr.line(seg, fill=dc["color"], width=dc.get("width", 2), joint="curve")
        if dc.get("ticks"):
            for i in range(len(P) - 1):
                if not (vis[i] and vis[i + 1]):
                    continue
                (x0, y0), (x1, y1) = xy[i], xy[i + 1]
                dx, dy = x1 - x0, y1 - y0
                L = math.hypot(dx, dy) or 1
                nx, ny = -dy / L, dx / L
                for k in range(4):
                    f = 0.18 + k * 0.22
                    cx, cy = x0 + dx * f, y0 + dy * f
                    tlen = dc.get("tick_len", 5.0)
                    dr.line([(float(cx), float(cy)), (float(cx + nx * tlen), float(cy + ny * tlen))],
                            fill=dc["tick_color"], width=dc.get("tick_w", 1))
    layer = layer.filter(ImageFilter.GaussianBlur(0.55))
    out = Image.fromarray((np.clip(base_srgb, 0, 1) * 255).astype(np.uint8)).convert("RGBA")
    out.alpha_composite(layer)
    return np.asarray(out.convert("RGB"), np.float32) / 255.0


def dust_motes(base_srgb, cam, w, h, pts, color, focus=4.6, strength=1.0, seed=11):
    """空气里的飘尘：3D 点投影 + 高斯光斑，离焦处放大变暗。"""
    rng = np.random.default_rng(seed)
    xy, zc = project_pts(cam, pts, w, h)
    hh, ww = base_srgb.shape[:2]
    acc = np.zeros((hh, ww), np.float32)
    for i in range(len(xy)):
        if zc[i] <= 0.2:
            continue
        x, y = xy[i]
        if not (-20 < x < ww + 20 and -20 < y < hh + 20):
            continue
        coc = min(abs(zc[i] - focus) / 5.0, 1.0)
        r = 1.0 + 5.5 * coc
        amp = (0.55 + 0.45 * rng.random()) * strength / (1.0 + 1.6 * coc)
        x0, x1 = int(max(0, x - 3 * r)), int(min(ww, x + 3 * r))
        y0, y1 = int(max(0, y - 3 * r)), int(min(hh, y + 3 * r))
        if x1 <= x0 or y1 <= y0:
            continue
        xs = np.arange(x0, x1, dtype=np.float32)[None, :] - x
        ys = np.arange(y0, y1, dtype=np.float32)[:, None] - y
        g = np.exp(-(xs * xs + ys * ys) / (2 * r * r))
        acc[y0:y1, x0:x1] += g * amp
    acc = np.clip(acc, 0, 1.4)
    return base_srgb + acc[..., None] * np.asarray(color, np.float32)[None, None, :]


def screen_gradient(img, color, amount, vertical="top", height=0.55):
    h, w, _ = img.shape
    yy = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    m = smoothstep(0.0, height, yy) if vertical == "top" else smoothstep(0.0, height, 1 - yy)
    m = (1 - m) * amount if vertical == "top" else (1 - m) * amount
    c = np.asarray(color, np.float32)
    return 1 - (1 - img) * (1 - m[..., None] * c[None, None, :])


def radial_screen(img, cx, cy, rx, ry, color, amount):
    h, w, _ = img.shape
    yy = (np.arange(h, dtype=np.float32)[:, None] / h - cy) / max(ry, 1e-3)
    xx = (np.arange(w, dtype=np.float32)[None, :] / w - cx) / max(rx, 1e-3)
    r = np.sqrt(xx * xx + yy * yy)
    m = np.clip(1 - r, 0, 1) ** 1.8 * amount
    c = np.asarray(color, np.float32)
    return 1 - (1 - img) * (1 - m[..., None] * c[None, None, :])


def build_s02(draft=False):
    geo, mats = [], []
    A = lambda g, m: _add(geo, mats, g, m)

    # 房间：x [-3.3,3.1]  y [0,3.05]  z [-7.6,2.4]
    A(quad((-3.3, 0, 8.0), (6.4, 0, 0), (0, 0, -15.6)), "floor_plank")
    A(quad((-3.3, 3.05, -7.6), (6.4, 0, 0), (0, 0, 15.6)), "ceiling_warm")
    A(quad((-3.3, 0, -7.6), (6.4, 0, 0), (0, 3.05, 0)), "plaster_warm")
    A(quad((3.1, 0, -7.6), (0, 0, 15.6), (0, 3.05, 0)), "plaster_warm")
    A(quad((-3.3, 0, 8.0), (0, 3.05, 0), (6.4, 0, 0)), "plaster_warm")   # 前墙（相机身后）
    # 左墙（开窗）z -6.0..-1.4, y 0.95..2.78
    A(quad((-3.3, 0, 8.0), (0, 0, -15.6), (0, 0.95, 0)), "plaster_warm")
    A(quad((-3.3, 2.78, 8.0), (0, 0, -15.6), (0, 0.27, 0)), "plaster_warm")
    A(quad((-3.3, 0, 8.0), (0, 0, -9.4), (0, 3.05, 0)), "plaster_warm")
    A(quad((-3.3, 0, -6.0), (0, 0, -1.6), (0, 3.05, 0)), "plaster_warm")

    # 窗外 18:00 暖金天空（由外到内：天幕 -3.44 / 落日 -3.43 / 屋顶剪影 -3.40）
    A(quad((-3.44, 0.95, -1.4), (0, 0, -4.6), (0, 1.83, 0)), "sky_window")["no_shadow"] = True
    A(quad((-3.43, 1.30, -3.32), (0, 0, 0.82), (0, 0.46, 0)), "sun_disc")["no_shadow"] = True
    A(quad((-3.40, 0.95, -1.4), (0, 0, -1.75), (0, 0.27, 0)), "roof_sil")
    A(quad((-3.40, 0.95, -3.35), (0, 0, -1.25), (0, 0.40, 0)), "roof_sil")
    A(quad((-3.40, 0.95, -4.85), (0, 0, -1.15), (0, 0.23, 0)), "roof_sil")
    # 窗框 / 竖梃 / 横梃
    for z in (-1.4, -2.55, -3.7, -4.85, -6.0):
        A(box((-3.24, 1.86, z), (0.045, 0.92, 0.045)), "iron_black")
    for y in (1.66, 2.32):
        A(box((-3.24, y, -3.7), (0.04, 0.028, 2.34)), "iron_black")
    A(box((-3.22, 2.8, -3.7), (0.06, 0.05, 2.38)), "wood_dark")
    A(box((-3.22, 0.93, -3.7), (0.06, 0.04, 2.38)), "wood_dark")
    A(box((-3.08, 0.88, -3.7), (0.2, 0.035, 2.42)), "wood_warm")  # 窗台

    # 踢脚线
    A(box((-3.26, 0.07, -2.6), (0.025, 0.07, 4.9)), "wood_dark")
    A(box((3.06, 0.07, -2.6), (0.025, 0.07, 4.9)), "wood_dark")
    A(box((-0.1, 0.07, -7.56), (3.18, 0.07, 0.025)), "wood_dark")
    # 后右角深色柜（压住人台白外套的背景）
    A(box((1.62, 0.98, -6.92), (0.62, 0.98, 0.30)), "cabinet")
    A(box((1.62, 1.99, -6.92), (0.64, 0.035, 0.33)), "wood_warm")

    # 长木桌：x -1.0..0.1, z -5.1..-0.4
    A(box((-0.45, 0.9, -2.75), (0.56, 0.033, 2.36)), "wood_warm")
    A(box((-0.45, 0.862, -0.42), (0.56, 0.013, 0.022)), "wood_dark")
    for z in (-4.66, -0.86):
        A(box((-0.45, 0.43, z), (0.47, 0.42, 0.05)), "wood_dark")
    A(box((-0.45, 0.3, -2.76), (0.055, 0.045, 1.85)), "wood_dark")
    A(box((-0.45, 0.822, -2.75), (0.535, 0.045, 2.31)), "wood_dark")

    # 人台（星海 07 白羊毛外套，完整无破损）
    cx, cz = 0.60, -4.02
    MATS["wool_coat"]["form"] = (cx, cz)
    A(cylinder((cx, 0.0, cz), (cx, 0.05, cz), 0.26, 0.235), "wood_dark")
    A(cylinder((cx, 0.02, cz), (cx, 0.96, cz), 0.021, 0.018), "metal_steel")
    profile = [
        (0.905, 0.194), (0.925, 0.196), (0.97, 0.191), (1.03, 0.178),
        (1.09, 0.166), (1.13, 0.157), (1.17, 0.155), (1.21, 0.161),
        (1.26, 0.172), (1.31, 0.182), (1.36, 0.187), (1.41, 0.186),
        (1.45, 0.175), (1.48, 0.152), (1.50, 0.120), (1.515, 0.098),
    ]
    A(revolve(cx, cz, profile, ratio=0.74), "wool_coat")
    A(cylinder((cx, 0.9025, cz), (cx, 0.908, cz), 0.194, 0.194), "wool_coat")  # 下摆封口
    # 袖：从肩内起，贴体下垂
    A(cylinder((cx - 0.145, 1.452, cz), (cx - 0.202, 0.972, cz + 0.03), 0.068, 0.050), "wool_coat")
    A(cylinder((cx + 0.145, 1.452, cz), (cx + 0.202, 0.972, cz + 0.03), 0.068, 0.050), "wool_coat")
    # 领与颈
    A(cylinder((cx, 1.503, cz), (cx, 1.548, cz), 0.092, 0.086), "wool_trim")
    A(cylinder((cx, 1.53, cz), (cx, 1.615, cz), 0.042, 0.040), "linen")
    A(cylinder((cx, 1.615, cz), (cx, 1.638, cz), 0.047, 0.044), "linen")

    # 台灯（3000K，桌面左前）
    A(cylinder((-0.30, 0.933, -2.25), (-0.30, 0.958, -2.25), 0.105, 0.09), "metal_dark")
    A(cylinder((-0.30, 0.95, -2.25), (-0.46, 1.47, -2.5), 0.014, 0.014), "metal_dark")
    A(cylinder((-0.46, 1.47, -2.5), (-0.58, 1.5, -2.78), 0.013, 0.013), "metal_dark")
    A(cylinder((-0.58, 1.5, -2.78), (-0.63, 1.28, -2.92), 0.03, 0.155), "lamp_shade")
    A(ellipsoid((-0.615, 1.3, -2.88), (0.05, 0.05, 0.05)), "lamp_bulb")
    A(cylinder((-0.632, 1.302, -2.911), (-0.626, 1.286, -2.90), 0.148, 0.145), "lamp_rim")

    # 纸样
    papers = [
        ((0.0, 0.937, -2.15), (0.44, 0.0022, 0.32), 0.10, "paper_cream"),
        ((-0.62, 0.937, -2.72), (0.30, 0.0022, 0.44), -0.20, "paper_white"),
        ((0.06, 0.938, -3.12), (0.38, 0.0022, 0.27), 0.46, "paper_cream"),
        ((-0.42, 0.939, -3.85), (0.34, 0.0022, 0.26), 0.92, "paper_white"),
        ((-0.86, 0.938, -1.72), (0.18, 0.0022, 0.28), -0.5, "paper_cream"),
        ((-0.2, 0.940, -4.45), (0.40, 0.0022, 0.24), 0.28, "paper_white"),
    ]
    for c, h, ry, m in papers:
        A(box(c, h, rot_y=ry), m)

    # 面料卷：桌面 + 靠右墙
    A(cylinder((0.02, 0.99, -4.62), (0.02, 0.99, -3.88), 0.055, 0.058), "linen")
    A(cylinder((0.11, 0.99, -4.35), (0.11, 0.99, -3.75), 0.042, 0.044), "terracotta")
    A(cylinder((-0.12, 0.99, -4.3), (-0.12, 0.99, -3.62), 0.05, 0.052), "wool_navy")
    A(cylinder((2.55, 0.02, -5.15), (2.32, 1.42, -5.25), 0.078, 0.072), "linen")
    A(cylinder((2.7, 0.02, -5.7), (2.54, 1.28, -5.78), 0.066, 0.06), "wool_grey")
    A(cylinder((2.45, 0.02, -6.15), (2.34, 1.08, -6.2), 0.058, 0.053), "wool_navy")
    A(box((2.55, 0.1, -2.5), (0.22, 0.1, 0.3), rot_y=0.2), "linen")
    A(box((2.52, 0.28, -2.5), (0.2, 0.08, 0.27), rot_y=-0.12), "wool_grey")

    # 后墙衣架 + 置物
    _garment_rack(geo, mats, -2.9, -7.35, y_top=2.0, span=2.4, n=4)
    # 版房情绪板：软木板 + 空白纸样卡与面料色卡（无文字）
    A(box((-0.45, 1.60, -7.54), (0.92, 0.66, 0.025)), "cork")
    cards = [(-1.12, 1.95, 0.16, 0.20, "paper_white"), (-0.78, 2.02, 0.13, 0.15, "linen"),
             (-1.18, 1.55, 0.14, 0.17, "wool_grey"), (-0.80, 1.62, 0.17, 0.13, "paper_cream"),
             (-0.42, 1.98, 0.14, 0.18, "paper_cream"), (-0.36, 1.56, 0.15, 0.20, "wool_grey"),
             (-0.05, 1.86, 0.12, 0.24, "linen"), (0.10, 1.50, 0.14, 0.14, "paper_white")]
    for x, y, w, h, m in cards:
        A(box((x, y, -7.505), (w, h, 0.006), rot_y=0.02), m)
    A(box((1.62, 1.86, -7.5), (0.58, 0.035, 0.13)), "wood_warm")
    A(box((1.62, 1.30, -7.5), (0.58, 0.035, 0.13)), "wood_warm")
    for i, (x, y, m) in enumerate(((1.30, 1.93, "linen"), (1.72, 1.93, "paper_white"),
                                   (2.02, 1.93, "wool_grey"), (1.40, 1.37, "wool_navy"),
                                   (1.82, 1.37, "paper_cream"))):
        A(box((x, y, -7.46), (0.15, 0.05, 0.10)), m)

    _stool(geo, mats, -1.55, -1.35)
    _stool(geo, mats, -1.35, -4.4)

    # 珠针
    pin_spots = [(0.16, -1.95), (-0.2, -2.2), (-0.62, -2.6), (-0.7, -2.95),
                 (0.1, -3.05), (0.22, -3.2), (-0.4, -3.7), (-0.3, -4.0),
                 (-0.85, -1.62), (0.02, -2.55)]
    for i, (px, pz) in enumerate(pin_spots):
        if i % 3 == 0:
            A(ellipsoid((px, 0.954, pz), (0.014, 0.012, 0.014)), "pin_red")
        else:
            A(cylinder((px, 0.94, pz), (px, 0.955, pz), 0.0022, 0.0022), "metal_steel")
            A(ellipsoid((px, 0.959, pz), (0.008, 0.007, 0.008)), "pin_blue")

    scn = dict(
        geo=geo, mats=mats,
        env=srgb_to_linear(rgb("#0e0c09")),
        amb_sky=np.array([0.023, 0.018, 0.014], np.float32),
        amb_ground=np.array([0.017, 0.013, 0.010], np.float32),
        fog=(srgb_to_linear(rgb("#d3a874")), 0.010),
        emis_scale={"sky_window": 0.64, "lamp_bulb": 3.0, "sun_disc": 1.9, "lamp_rim": 1.5},
        sky_y=(0.95, 2.78), sheen_boost=1.0,
        ao_radius=0.36, ao_samples=4 if not draft else 1, ao=not draft,
        lights=[
            sun_light((1.0, -0.30, 0.34), (1.0, 0.63, 0.32), 4.2, angular_deg=1.5,
                      samples=4 if not draft else 2, name="sun"),
            rect_light((-3.4, 1.86, -3.7), (0, 0, 4.6), (0, 1.83, 0),
                       (1.0, 0.80, 0.58), 6.0, samples=4 if not draft else 1,
                       name="window", soft=3.2),
            point_light((-0.615, 1.3, -2.9), (1.0, 0.66, 0.36), 1.9,
                        radius=0.035, cone=54, direction=(0.30, -0.86, -0.41),
                        samples=5, name="lamp"),
            rect_light((3.0, 1.75, -2.6), (0, 0, 4.2), (0, 1.5, 0),
                       (1.0, 0.82, 0.62), 2.4, samples=1, shadows=False,
                       name="wallfill", soft=4.0),
            rect_light((-3.3, 1.7, -3.6), (0, 0, 4.4), (0, 1.6, 0),
                       (1.0, 0.80, 0.58), 1.8, samples=1, shadows=False,
                       name="skylift", soft=5.0),
        ])
    scn["blockers"] = [g for g in geo if not g.get("no_shadow")]
    cam = make_camera((1.52, 1.52, 0.62), (-0.42, 1.04, -3.75), fov=44.0)
    return scn, cam


# ---------------------------------------------------------------- 调色

SEPIA = np.array([[0.393, 0.769, 0.189],
                  [0.349, 0.686, 0.168],
                  [0.272, 0.534, 0.131]], np.float32)


def black_mist(img, lift=0.006, bloom_amt=0.16, radius=26.0):
    hi = gauss_blur(np.clip(img - 0.60, 0, None), radius)
    return img + hi * bloom_amt + lift


def grade_s02(img):
    """暖金下午：低对比、琥珀高光、白外套不偏黄。"""
    img = black_mist(img, 0.006, 0.11, 24.0)
    sep = img @ SEPIA.T
    lum = (img * np.array([0.299, 0.587, 0.114], np.float32)).sum(2, keepdims=True)
    w_sep = 0.075 * (1.0 - 0.88 * np.clip((lum - 0.58) / 0.30, 0, 1))
    img = img * (1 - w_sep) + sep * w_sep
    img = saturate(img, 1.08, protect_white=0.45)
    img = contrast(img, 1.06, 0.44)
    img = split_tone(img, shadow=(0.008, 0.016, 0.020),
                     highlight=(0.055, 0.038, 0.010), pivot=0.44, strength=0.55)
    img = screen_gradient(img, rgb("#3a2a18"), 0.12, "top", 0.6)
    # 高光中性化：白羊毛不被 3600K 窗光拉黄（仅作用于最亮 30%）
    lum = (img * np.array([0.299, 0.587, 0.114], np.float32)).sum(2, keepdims=True)
    w = smoothstep(0.70, 0.94, lum) * 0.32
    img = img * (1 - w) + lum * w
    img = vignette(img, 0.12, 2.4)
    return np.clip(img, 0, 1)


def grade_s11(img):
    """23:35 复盘会议室：冷中性、克制、桌面暖反射；无风格化暗角。"""
    img = saturate(img, 0.70, protect_white=0.25)
    img = contrast(img, 1.15, 0.44)
    img = split_tone(img, shadow=(0.012, 0.026, 0.032),
                     highlight=(0.030, 0.028, 0.022), pivot=0.42, strength=0.8)
    img = radial_screen(img, 0.50, 0.58, 0.40, 0.34, rgb("#e2b98a"), 0.12)
    img = img * 0.965
    return np.clip(img, 0, 1)


# ---------------------------------------------------------------- S02 贴花

def _paper_local(center, ry, u, v, y=None):
    ca, sa = math.cos(ry), math.sin(ry)
    x = center[0] + u * ca + v * sa
    z = center[2] - u * sa + v * ca
    return (x, (center[1] + 0.0015) if y is None else y, z)


def s02_decals():
    P1 = (0.0, 0.937, -2.15)
    P3 = (0.06, 0.938, -3.12)
    out = []
    # 纸 1：袖窿弧线 + 两条定位线（粉笔蓝，虚线感由分段实现）
    arc = [_paper_local(P1, 0.10, -0.30 + 0.037 * i,
                        -0.14 + 0.20 * math.sin(math.pi * i / 8)) for i in range(9)]
    out.append(dict(pts=arc, color=(214, 230, 238, 190), width=3))
    out.append(dict(pts=[_paper_local(P1, 0.10, -0.34, 0.10, P1[1] + 0.0015),
                         _paper_local(P1, 0.10, 0.05, 0.22, P1[1] + 0.0015)],
                    color=(208, 224, 232, 120), width=2))
    out.append(dict(pts=[_paper_local(P1, 0.10, 0.12, -0.24, P1[1] + 0.0015),
                         _paper_local(P1, 0.10, 0.30, 0.02, P1[1] + 0.0015)],
                    color=(208, 224, 232, 110), width=2))
    # 纸 3：刀口 + 中线
    out.append(dict(pts=[_paper_local(P3, 0.46, -0.30, -0.10, P3[1] + 0.0015),
                         _paper_local(P3, 0.46, 0.26, 0.02, P3[1] + 0.0015)],
                    color=(214, 230, 238, 160), width=3))
    for i in range(3):
        u = -0.18 + i * 0.14
        out.append(dict(pts=[_paper_local(P3, 0.46, u, 0.10, P3[1] + 0.0015),
                             _paper_local(P3, 0.46, u + 0.02, 0.17, P3[1] + 0.0015)],
                        color=(214, 230, 238, 150), width=2))
    # 软尺：桌面上一段带刻度的卷尺
    ctrl = [(-0.62, -0.98), (-0.46, -1.10), (-0.28, -1.24), (-0.14, -1.42),
            (-0.08, -1.62), (-0.14, -1.80), (-0.26, -1.92)]
    ts = np.linspace(0.0, 1.0, 22)
    cx = np.interp(ts, np.linspace(0, 1, len(ctrl)), [c[0] for c in ctrl])
    cz = np.interp(ts, np.linspace(0, 1, len(ctrl)), [c[1] for c in ctrl])
    pts = [(float(x), 0.9415, float(z)) for x, z in zip(cx, cz)]
    out.append(dict(pts=pts, color=(203, 158, 72, 250), width=10,
                    color2=(112, 80, 30, 235), width2=12, ticks=True,
                    tick_color=(246, 236, 212, 210), tick_len=4.0, tick_w=1))
    return out


# ---------------------------------------------------------------- 输出

def save_webp(rgb, path, quality=82, max_kb=240):
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.fromarray((np.clip(rgb, 0, 1) * 255 + 0.5).astype(np.uint8))
    q = quality
    while q >= 62:
        im.save(path, "WEBP", quality=q, method=6)
        kb = path.stat().st_size / 1024
        if kb <= max_kb:
            return q, kb
        q -= 2
    return q, path.stat().st_size / 1024


def s02_dust_pts(n=90, seed=21):
    rng = np.random.default_rng(seed)
    x = -3.1 + 3.7 * rng.random(n) ** 1.4
    y = 0.75 + 1.7 * rng.random(n) - 0.10 * (x + 3.1)
    z = -5.8 + 4.4 * rng.random(n)
    return np.stack([x, y, z], 1).astype(np.float32)


def make_s02(w=1600, h=900, ss=1, draft=False, out=None, verbose=True, fx=True):
    scn, cam = build_s02(draft)
    img, depth, mid = render(scn, cam, w, h, ss=ss, band=max(64, h // 4),
                             verbose=verbose)
    img = img * 1.18
    img = dof(img, depth, focus=4.1, span=11.0, max_px=4.0)
    img = bloom(img, 0.34, 0.85)
    if fx:
        img = light_beams(img, depth, cam, (-3.36, 0.95, 2.78, -6.0, -1.4),
                          (1.0, -0.30, 0.34), (1.0, 0.72, 0.42), strength=0.13)
    srgb = linear_to_srgb(aces(img))
    srgb = grade_s02(srgb)
    if fx:
        srgb = dust_motes(srgb, cam, w, h, s02_dust_pts(95), (1.0, 0.84, 0.58),
                          focus=4.6, strength=0.16)
    srgb = draw_decals(srgb, cam, w, h, s02_decals(), depth=depth)
    srgb = unsharp(srgb, 2.0, 0.30)
    srgb = shift_rgb(srgb, 0.7, -0.7)
    srgb = add_grain(srgb, 0.035, seed=7)
    srgb = np.clip(srgb, 0, 1)
    if out:
        q, kb = save_webp(srgb, Path(out))
        print(f"  -> {out} q{q} {kb:.1f}KB")
    return srgb


# ---------------------------------------------------------------- S11 复盘会议室

def _chair(geo, mats, x, z, face=1.0, ry=0.0):
    """四把椅子之一：座面 + 靠背 + 四腿 + 滚轮。face=+1 朝 -x 方向。"""
    A = lambda g, m: _add(geo, mats, g, m)
    A(box((x, 0.45, z), (0.25, 0.06, 0.245), rot_y=ry), "chair_fabric")
    A(box((x - 0.205 * face, 0.75, z), (0.055, 0.30, 0.24), rot_y=ry, rot_z=0.10 * face), "chair_fabric")
    A(box((x - 0.205 * face, 1.02, z), (0.05, 0.055, 0.22), rot_y=ry, rot_z=0.10 * face), "chair_fabric")
    for dx, dz in ((-0.17, -0.17), (-0.17, 0.17), (0.17, -0.17), (0.17, 0.17)):
        A(cylinder((x + dx, 0.06, z + dz), (x + dx, 0.42, z + dz), 0.014, 0.014), "black_metal")
        A(ellipsoid((x + dx, 0.045, z + dz), (0.028, 0.028, 0.028)), "black_metal")


def build_s11(draft=False):
    geo, mats = [], []
    A = lambda g, m: _add(geo, mats, g, m)

    # 房间：x [-3.4,3.4] y [0,2.9] z [-8.0,2.0]
    A(quad((-3.4, 0, 2.0), (6.8, 0, 0), (0, 0, -10.0)), "carpet")
    A(quad((-3.4, 2.9, -8.0), (6.8, 0, 0), (0, 0, 10.0)), "ceiling_cool")
    A(quad((-3.4, 0, -8.0), (6.8, 0, 0), (0, 2.9, 0)), "wall_cool")
    A(quad((3.4, 0, -8.0), (0, 0, 10.0), (0, 2.9, 0)), "wall_cool")
    A(quad((-3.4, 0, 2.0), (0, 2.9, 0), (6.8, 0, 0)), "wall_cool")

    # 玻璃隔断（左墙）：竖梃 + 上下横档，玻璃本身走后期薄雾
    for i in range(8):
        z = 1.0 - i * 1.15
        A(box((-3.38, 1.33, z), (0.035, 1.28, 0.035)), "black_metal")
    A(box((-3.38, 2.62, -3.3), (0.035, 0.045, 3.55)), "black_metal")
    A(box((-3.38, 0.055, -3.3), (0.045, 0.055, 3.55)), "black_metal")

    # 走廊（玻璃外，夜）：地面 / 远墙 / 顶 / 远端暖窗
    A(quad((-5.4, 0, 1.0), (2.0, 0, 0), (0, 0, -9.0)), "corridor_floor")
    A(quad((-5.4, 0, -8.0), (2.0, 0, 0), (0, 2.7, 0)), "corridor_wall")
    A(quad((-5.4, 2.7, -8.0), (2.0, 0, 0), (0, 0, 9.0)), "corridor_wall")
    A(quad((-5.4, 0, 1.0), (0, 0, -9.0), (0, 2.7, 0)), "corridor_wall")
    A(quad((-5.36, 0.95, -7.9), (0, 0, -1.25), (0, 1.35, 0)), "night_glow")
    A(box((-3.9, 2.68, -3.4), (0.5, 0.03, 3.4)), "corridor_wall")
    A(quad((-4.15, 2.655, -6.6), (0, 0, 3.4), (0.16, 0, 0)), "corridor_strip")

    # 后墙四条空灯箱轨道
    for i, x in enumerate((-2.30, -0.77, 0.77, 2.30)):
        A(box((x, 2.40, -7.93), (0.60, 0.045, 0.09)), "alum")     # 上轨
        A(box((x, 1.50, -7.93), (0.60, 0.045, 0.09)), "alum")     # 下轨
        A(box((x - 0.585, 1.95, -7.93), (0.03, 0.47, 0.075)), "alum")
        A(box((x + 0.585, 1.95, -7.93), (0.03, 0.47, 0.075)), "alum")
        A(box((x, 1.95, -7.965), (0.555, 0.425, 0.012)), "lightbox_panel")  # 空面板
        for sx in (-0.40, 0.0, 0.40):
            A(box((x + sx, 2.345, -7.90), (0.05, 0.03, 0.05)), "black_metal")  # 空夹
    # 后墙踢脚
    A(box((-0.0, 0.06, -7.97), (3.35, 0.06, 0.02)), "black_metal")

    # 长桌（深胡桃，桌面有反光）
    A(box((0.0, 0.745, -3.95), (0.95, 0.035, 2.05)), "table_walnut")
    A(box((0.0, 0.70, -3.95), (0.90, 0.035, 1.98)), "black_metal")
    for z in (-2.45, -5.35):
        A(box((0.0, 0.35, z), (0.82, 0.34, 0.05)), "black_metal")

    # 四把椅子
    for x, z, ry in ((-1.42, -2.95, 0.0), (-1.42, -4.85, 0.0),
                     (1.42, -2.95, 0.0), (1.42, -4.85, 0.0)):
        _chair(geo, mats, x, z, face=-1.0 if x > 0 else 1.0, ry=ry)

    # 顶部冷白灯盘（5000K）
    for z in (-2.4, -5.2):
        A(box((0.0, 2.87, z), (0.72, 0.028, 0.20)), "alum")
        A(quad((-0.68, 2.842, z - 0.17), (1.36, 0, 0), (0, 0, 0.34)), "panel_light")
    # 桌心证物灯（3200K）
    A(cylinder((0.0, 2.9, -3.95), (0.0, 2.28, -3.95), 0.008, 0.008), "black_metal")
    A(cylinder((0.0, 2.10, -3.95), (0.0, 2.27, -3.95), 0.155, 0.02), "black_metal")
    A(ellipsoid((0.0, 2.075, -3.95), (0.075, 0.05, 0.075)), "evidence_bulb")

    # 桌面纸张 / 文件夹 / 证物袋（无字）
    papers = [
        ((-0.28, 0.783, -3.15), (0.30, 0.002, 0.21), 0.12, "paper_cool"),
        ((0.20, 0.783, -3.30), (0.28, 0.002, 0.20), -0.30, "paper_cool"),
        ((-0.05, 0.784, -3.62), (0.32, 0.002, 0.22), 0.05, "paper_shadow"),
        ((0.42, 0.783, -4.05), (0.24, 0.002, 0.19), 0.55, "paper_cool"),
        ((-0.40, 0.784, -4.30), (0.26, 0.002, 0.20), -0.15, "paper_cool"),
        ((0.05, 0.785, -4.75), (0.30, 0.002, 0.21), 0.32, "paper_shadow"),
        ((-0.15, 0.786, -5.25), (0.31, 0.002, 0.22), -0.08, "paper_cool"),
    ]
    for c, h, ry, m in papers:
        A(box(c, h, rot_y=ry), m)
    # 文件夹
    A(box((-0.55, 0.79, -5.55), (0.23, 0.006, 0.16), rot_y=0.2), "manila")
    A(box((-0.55, 0.797, -5.55), (0.21, 0.002, 0.14), rot_y=0.2), "paper_cool")
    # 证物袋（半透明感用浅色薄盒 + 高光）
    A(box((0.58, 0.795, -3.62), (0.17, 0.004, 0.22), rot_y=-0.15), "bag_plastic")
    A(box((0.60, 0.801, -3.60), (0.15, 0.002, 0.19), rot_y=-0.15), "paper_shadow")
    # 笔
    A(cylinder((0.30, 0.792, -4.45), (0.52, 0.792, -4.32), 0.005, 0.005), "black_metal")

    # 右墙吸音板 + 边柜
    for i in range(3):
        z = -2.4 - i * 1.25
        A(box((3.36, 1.55, z), (0.045, 0.62, 0.56)), "panel_acoustic")
    A(box((3.15, 0.42, -5.9), (0.18, 0.40, 0.85)), "black_metal")
    A(box((3.15, 0.83, -5.9), (0.20, 0.02, 0.88)), "alum")

    scn = dict(
        geo=geo, mats=mats,
        env=srgb_to_linear(rgb("#04070a")),
        amb_sky=np.array([0.082, 0.094, 0.106], np.float32),
        amb_ground=np.array([0.042, 0.050, 0.058], np.float32),
        fog=(srgb_to_linear(rgb("#243a44")), 0.008),
        emis_scale={"panel_light": 1.35, "evidence_bulb": 5.0, "night_glow": 1.35, "corridor_strip": 1.1},
        sky_y=(0.0, 1.0), sheen_boost=0.5,
        ao_radius=0.34, ao_samples=4 if not draft else 1, ao=not draft,
        lights=[
            # 顶部冷白（5000K）
            rect_light((-0.0, 2.80, -2.4), (1.3, 0, 0), (0, 0, 0.34),
                       (0.74, 0.84, 1.0), 3.2, samples=4 if not draft else 2,
                       name="ceil1", soft=1.6),
            rect_light((-0.0, 2.80, -5.2), (1.3, 0, 0), (0, 0, 0.34),
                       (0.74, 0.84, 1.0), 3.2, samples=4 if not draft else 2,
                       name="ceil2", soft=1.6),
            # 桌心证物灯（3200K，锥形下打）
            point_light((0.0, 2.02, -3.95), (1.0, 0.72, 0.44), 4.2, radius=0.04,
                        cone=31, direction=(0.0, -1.0, 0.0),
                        samples=5 if not draft else 2, name="evidence"),
            # 走廊远端 3200K 窗光
            point_light((-5.1, 1.5, -7.4), (1.0, 0.62, 0.34), 2.2, radius=0.2,
                        samples=1, shadows=False, name="corridor_glow"),
            # 后墙洗墙（冷白，弱）
            rect_light((0.0, 2.55, -7.0), (4.6, 0, 0), (0, 0, 1.0),
                       (0.52, 0.64, 0.78), 2.4, samples=1, shadows=False,
                       name="wallwash", soft=2.0),
            # 走廊底光（冷）
            rect_light((-4.4, 0.02, -4.0), (0, 0, 6.0), (1.4, 0, 0),
                       (0.42, 0.56, 0.66), 3.2, samples=1, shadows=False,
                       name="corridor_bounce", soft=2.0),
            rect_light((-4.15, 2.55, -4.9), (0, 0, 3.4), (0.3, 0, 0),
                       (0.60, 0.76, 0.86), 2.2, samples=1, shadows=False,
                       name="corridor_strip_l", soft=2.0),
        ])
    scn["blockers"] = [g for g in geo if not g.get("no_shadow")]
    cam = make_camera((1.42, 1.56, 0.5), (-0.20, 0.96, -4.6), fov=51.0)
    return scn, cam


def make_s11(w=1600, h=900, ss=1, draft=False, out=None, verbose=True):
    scn, cam = build_s11(draft)
    img, depth, mid = render(scn, cam, w, h, ss=ss, band=max(64, h // 4),
                             verbose=verbose)
    img = img * 1.38
    img = dof(img, depth, focus=5.3, span=12.0, max_px=3.4)
    img = bloom(img, 0.42, 0.90)
    srgb = linear_to_srgb(aces(img))
    srgb = grade_s11(srgb)
    srgb = unsharp(srgb, 1.8, 0.28)
    srgb = shift_rgb(srgb, 0.5, -0.5)
    srgb = add_grain(srgb, 0.040, seed=11)
    srgb = np.clip(srgb, 0, 1)
    if out:
        q, kb = save_webp(srgb, Path(out))
        print(f"  -> {out} q{q} {kb:.1f}KB")
    return srgb


ALIAS = {"s02": "s02_atelier_warm", "s11": "s11_review_room"}


def main(argv=None):
    ap = argparse.ArgumentParser(description="暖调 CG 合成：S02 版房 / S11 复盘会议室")
    ap.add_argument("--scene", default="all", choices=["s02", "s11", "all"])
    ap.add_argument("--preview", action="store_true", help="640x360 快速预览")
    ap.add_argument("--out-dir", default=None)
    ap.add_argument("--quality", type=int, default=82)
    ap.add_argument("--no-alias", action="store_true", help="不写语义别名副本")
    args = ap.parse_args(argv)

    if args.out_dir:
        out_dir = Path(args.out_dir)
    else:
        out_dir = PREVIEW_DIR if args.preview else OUT_DIR
    out_dir.mkdir(parents=True, exist_ok=True)

    w, h = (640, 360) if args.preview else (1600, 900)
    draft = args.preview
    jobs = []
    if args.scene in ("s02", "all"):
        jobs.append(("s02", make_s02))
    if args.scene in ("s11", "all"):
        jobs.append(("s11", make_s11))

    for name, fn in jobs:
        t0 = time.time()
        print(f"[{name}] {w}x{h} draft={draft}", flush=True)
        out = out_dir / f"{name}.webp"
        fn(w, h, ss=1, draft=draft, out=out, verbose=not args.preview)
        if args.quality != 82 and out.exists():
            # 需要时按指定质量重编码
            im = Image.open(out).convert("RGB")
            q, kb = save_webp(np.asarray(im, np.float32) / 255.0, out,
                              quality=args.quality)
            print(f"  re-encoded q{q} {kb:.1f}KB")
        alias = out_dir / f"{ALIAS[name]}.webp"
        if out.exists() and not args.no_alias:
            alias.write_bytes(out.read_bytes())
        im = Image.open(out)
        print(f"[{name}] done in {time.time() - t0:.0f}s  "
              f"{im.size[0]}x{im.size[1]} {out.stat().st_size / 1024:.1f}KB"
              f"  -> {out.name}" + ("" if args.no_alias else f" + {alias.name}"),
              flush=True)


if __name__ == "__main__":
    main()
