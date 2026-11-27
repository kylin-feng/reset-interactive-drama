"""Prepare game assets from the delivered art zips (already extracted elsewhere).

Usage: python -I prepare_assets.py <chars_dir> <scenes_dir> <out_dir>

- Scenes: resize to <=1600px wide, save WebP q82 (keep alpha).
- Character sheets: crop the FRONT view (left third), auto-trim near-white
  margins, resize to <=860px tall, save WebP q86 as dialogue portraits.
Originals are never modified.
"""
import sys
from pathlib import Path

from PIL import Image

SCENES = {
    "公司外景.png": "scene-outside.webp",
    "办公桌.png": "scene-desk.webp",
    "办公桌2.png": "scene-desk2.webp",
    "开发间.png": "scene-dev.webp",
    "走秀后台.png": "scene-backstage.webp",
}

CHARS = {
    "01_陈默_羊_三视图.png": "char-chenmo.webp",
    "02_王经理_狼_三视图.png": "char-wang.webp",
    "03_李航_灰猫_三视图.png": "char-lihang.webp",
    "04_许岚_兔_三视图.png": "char-xulan.webp",
    "05_周野_橘猫_三视图.png": "char-zhouye.webp",
    "06_周宁_熊_三视图.png": "char-zhouning.webp",
    "07_归档助手_机械兔_三视图.png": "char-ai.webp",
}


def process_scene(src: Path, dst: Path) -> None:
    im = Image.open(src)
    im.thumbnail((1600, 1600), Image.LANCZOS)
    im.save(dst, "WEBP", quality=82, method=6)


def trim_white(im: Image.Image, thresh: int = 246, pad: int = 14) -> Image.Image:
    g = im.convert("L")
    mask = g.point(lambda v: 255 if v < thresh else 0)
    box = mask.getbbox()
    if not box:
        return im
    x0, y0, x1, y1 = box
    x0, y0 = max(0, x0 - pad), max(0, y0 - pad)
    x1, y1 = min(im.width, x1 + pad), min(im.height, y1 + pad)
    return im.crop((x0, y0, x1, y1))


def process_char(src: Path, dst: Path) -> None:
    im = Image.open(src).convert("RGB")
    # Front view sits near x~20%; keep 0..36% to avoid the side view.
    im = im.crop((0, 0, int(im.width * 0.36), im.height))
    im = trim_white(im)
    im.thumbnail((900, 900), Image.LANCZOS)
    im.save(dst, "WEBP", quality=86, method=6)


def main() -> None:
    chars_dir, scenes_dir, out_dir = (Path(p) for p in sys.argv[1:4])
    out_dir.mkdir(parents=True, exist_ok=True)
    gallery = out_dir / "gallery"
    gallery.mkdir(exist_ok=True)
    total = 0
    for src_name, dst_name in SCENES.items():
        src, dst = scenes_dir / src_name, out_dir / dst_name
        process_scene(src, dst)
        total += dst.stat().st_size
        print(f"{dst_name}: {dst.stat().st_size//1024} KB")
    for src_name, dst_name in CHARS.items():
        src, dst = chars_dir / src_name, out_dir / dst_name
        process_char(src, dst)
        total += dst.stat().st_size
        # 档案馆完整三视图（1200px）
        full = Image.open(src).convert("RGB")
        full.thumbnail((1200, 1200), Image.LANCZOS)
        full_dst = gallery / dst_name
        full.save(full_dst, "WEBP", quality=78, method=6)
        total += full_dst.stat().st_size
        print(f"{dst_name}: {dst.stat().st_size//1024} KB (+gallery {full_dst.stat().st_size//1024} KB)")
    print(f"TOTAL: {total//1024} KB -> {out_dir}")


if __name__ == "__main__":
    main()
