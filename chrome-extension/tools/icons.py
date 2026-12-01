#!/usr/bin/env python3
"""Makes the extension's icons from Pocket's own app icon (public/icon-512.png).

    python3 chrome-extension/tools/icons.py

Each size is the 512px icon scaled down with Lanczos, with its corners rounded (22% of the side) so the square dark
tile does not read as a hard block in Chrome's toolbar. The 16 and 32px sizes are cropped closer first so the prompt
mark keeps a readable stroke. Needs Pillow.
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / 'public' / 'icon-512.png'
OUT = ROOT / 'chrome-extension' / 'icons'
SCALE = 4  # draw the mask large, then shrink it, for a smooth edge


# The small sizes crop the tile's margin so the prompt mark keeps a readable stroke in the toolbar.
CROP = {16: 0.14, 32: 0.08}


def make(size: int) -> Image.Image:
    src = Image.open(SRC).convert('RGBA')
    cut = round(src.width * CROP.get(size, 0))
    art = src.crop((cut, cut, src.width - cut, src.height - cut)).resize((size, size), Image.LANCZOS)
    big = size * SCALE
    mask = Image.new('L', (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, big - 1, big - 1), radius=round(big * 0.22), fill=255)
    art.putalpha(mask.resize((size, size), Image.LANCZOS))
    return art


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        make(size).save(OUT / f'{size}.png', optimize=True)
        print(f'icons/{size}.png')


if __name__ == '__main__':
    main()
