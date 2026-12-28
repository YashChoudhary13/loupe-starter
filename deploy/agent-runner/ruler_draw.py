#!/usr/bin/env python3
"""The pictures a measuring session works on (D241): millimetre grids, contact sheets, and what was measured."""
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONTS = ("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/System/Library/Fonts/SFNS.ttf")


def _font(size):
    for f in FONTS:
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default(size)


def _pil(im):
    return Image.fromarray(cv2.cvtColor(im, cv2.COLOR_BGR2RGB))


def grid(im, x0, y0, px, step, label):
    """The picture with a line every `step` mm and the sheet's millimetres along the top and the left."""
    p = _pil(im).convert("RGBA")
    over = Image.new("RGBA", p.size)
    d, f = ImageDraw.Draw(over), _font(17)
    for axis, start, n in ((0, x0, p.width), (1, y0, p.height)):
        k = int(np.ceil(start / step))
        while (k * step - start) * px < n:
            at, strong = (k * step - start) * px, k * step % label == 0
            d.line([(at, 0), (at, p.height)] if axis == 0 else [(0, at), (p.width, at)], fill=(0, 90, 255, 150 if strong else 60), width=1)
            if strong:
                t, xy = f"{k * step:g}", (at + 3, 2) if axis == 0 else (3, at + 2)
                d.rectangle(d.textbbox(xy, t, font=f), fill=(255, 255, 255, 200))
                d.text(xy, t, font=f, fill=(0, 50, 190, 255))
            k += 1
    return Image.alpha_composite(p, over).convert("RGB")


def side_by_side(a, b, height=900):
    ims = [_pil(i) for i in (a, b)]
    ims = [i.resize((max(1, round(i.width * height / i.height)), height), Image.LANCZOS) for i in ims]
    out = Image.new("RGB", (ims[0].width + ims[1].width + 20, height), "white")
    out.paste(ims[0], (0, 0)), out.paste(ims[1], (ims[0].width + 20, 0))
    return out


def contact(tiles, cols=4, size=460):
    """tiles: [(number, picture, has a ruler)] on one sheet."""
    rows = (len(tiles) + cols - 1) // cols
    out = Image.new("RGB", (cols * size, rows * (size + 34)), "white")
    d, f = ImageDraw.Draw(out), _font(24)
    for i, (n, im, ruler) in enumerate(tiles):
        x, y = i % cols * size, i // cols * (size + 34)
        t = _pil(im)
        t.thumbnail((size - 8, size - 8), Image.LANCZOS)
        out.paste(t, (x + (size - t.width) // 2, y + 32 + (size - t.height) // 2))
        d.rectangle((x + 4, y + 2, x + size - 4, y + 30), fill=(190, 30, 30) if ruler else (40, 40, 40))
        d.text((x + 12, y + 1), f"{n}  RULER" if ruler else f"{n}", font=f, fill="white")
    return out


def check(sheet, parts, path):
    """The whole sheet with every outline and the followed chain, to see at a glance whether the right thing was measured."""
    px = 1500 / max(sheet.size)
    p = _pil(sheet.crop(0, 0, *sheet.size, px))
    d = ImageDraw.Draw(p)
    for (_, _, e, _), name in parts:
        d.rectangle([v * px for v in e], outline=(230, 0, 60), width=2)
        d.text((e[2] * px + 5, e[1] * px - 8), name, font=_font(20), fill=(230, 0, 60))
    if path is not None:
        d.line([tuple(q) for q in path * px], fill=(0, 90, 255), width=3)
    return p
