#!/usr/bin/env python3
"""The pictures around a measurement (D241): millimetre grids to work on, and the size picture people see."""
import math
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONTS = ("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/System/Library/Fonts/SFNS.ttf")
COIN_MM = 27.0  # the ₹10 coin
SIDE = 1200     # pixels of the size picture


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


def _mm(v):
    """As Loupe writes it (src/lib/sizes/text.ts)."""
    return f"{np.floor(v * 2 + 0.5) / 2:g}" if v < 10 else f"{np.floor(v + 0.5):.0f}"


def _layout(sheet, gw, gh, centre, turn, labelled):
    """Where the piece and the coin go: (window in mm, its middle on the sheet, piece, coin, height label right, width label
    below), the last four in window millimetres. The smallest of a few fixed windows, so that pictures compare; inside it
    the coin on the emptiest stretch of table and as little as possible that was never photographed."""
    res, m = 2, 120.0  # a small map of the sheet and what lies around it
    w, h = sheet.size + 2 * m
    gray = cv2.cvtColor(sheet.crop(-m, -m, w - m, h - m, res), cv2.COLOR_BGR2GRAY)
    busy = np.abs(cv2.Laplacian(cv2.GaussianBlur(gray, (0, 0), 0.8), cv2.CV_32F))
    H, W = gray.shape
    gx, gy = np.meshgrid((np.arange(W) + 0.5) / res - m, (np.arange(H) + 0.5) / res - m)
    q = sheet.scale.px(np.c_[gx.ravel(), gy.ravel()] + sheet.lo)
    ih, iw = sheet.im.shape[:2]
    gone = ((q[:, 0] < 0) | (q[:, 1] < 0) | (q[:, 0] > iw) | (q[:, 1] > ih)).reshape(H, W).astype(np.float32)
    ruler = ((gx < 0) | (gy < 0) | (gx > sheet.size[0]) | (gy > sheet.size[1])).astype(np.float32)
    cost = 6 * gone + 1.5 * ruler
    a, r = math.radians(turn), COIN_MM / 2
    rot = np.array([[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]])
    best = None
    for win in (60, 90, 120, 180, 240, 330, 450):
        u = win / 60
        for sx, sy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            right, below = sx <= 0, sy <= 0  # the labels keep away from the coin
            l, t = -gw / 2 - (4 if right or not labelled else 14 * u), -gh / 2 - (4 if below or not labelled else 7 * u)
            e, f = gw / 2 + (14 * u if right and labelled else 4), gh / 2 + (7 * u if below and labelled else 4)
            for slide in (-0.3, 0, 0.3):
                c = np.array([sx * (gw / 2 + 4 + r) or slide * win, sy * (gh / 2 + 4 + r) or slide * win])
                x0, y0, x1, y1 = min(l, c[0] - r - 2), min(t, c[1] - r - 2), max(e, c[0] + r + 2), max(f, c[1] + r + 2)
                if x1 - x0 > win or y1 - y0 > win:
                    continue
                for i in (0, 0.5, 1):
                    for j in (0, 0.5, 1):
                        p = np.array([-x0 + i * (win - x1 + x0), -y0 + j * (win - y1 + y0)])
                        mid = np.array(centre) - rot @ (p - win / 2)
                        X, Y = ((mid - win / 2 + m) * res).astype(int)
                        n = int(win * res)
                        if X < 0 or Y < 0 or X + n > W or Y + n > H:
                            continue
                        cx, cy = ((np.array(centre) + rot @ c + m) * res).astype(int)
                        k = int(r * res)
                        table = busy[max(0, cy - k):cy + k, max(0, cx - k):cx + k]
                        score = float(cost[Y:Y + n, X:X + n].mean()) + 0.02 * float(table.mean())
                        if best is None or score < best[0]:
                            best = (score, win, mid, p, p + c, right, below)
        if best:
            return best[1:]
    raise ValueError("the piece is too large for a size picture")


def size_picture(sheet, part, turn=0.0, path=None, length_mm=None):
    """The real piece, straightened, with its measurements and a ₹10 coin's outline for comparison. `part` is outline()'s
    answer; without one the chain's length is drawn along `path`."""
    if part:
        gh, gw, _, centre = part
    else:
        lo, hi = path.min(0), path.max(0)
        (gw, gh), centre, turn = hi - lo, (lo + hi) / 2, 0.0
    win, mid, piece, coin, right, below = _layout(sheet, gw, gh, centre, turn, bool(part))
    (x0, y0), (x1, y1) = mid - win / 2, mid + win / 2
    k = 2 * SIDE / win  # drawn at twice the size, for smooth lines
    im = cv2.resize(sheet.crop(x0, y0, x1, y1, min(k, max(sheet.scale.px_per_mm, SIDE / win)), turn), (2 * SIDE, 2 * SIDE), interpolation=cv2.INTER_CUBIC)
    p = _pil(im)
    ink, halo = ((58, 42, 32), (255, 255, 255)) if cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).mean() > 115 else ((255, 255, 255), (30, 22, 16))
    over = Image.new("RGBA", p.size)
    shade = Image.new("L", p.size)
    d, s = ImageDraw.Draw(over), ImageDraw.Draw(shade)

    def line(pts):
        pts = [tuple(np.array(q) * k) for q in pts]
        s.line(pts, fill=150, width=16)
        d.line(pts, fill=ink, width=6)

    def text(x, y, t, size=76, anchor="mm"):
        s.text((x * k, y * k), t, font=_font(size), fill=150, anchor=anchor, stroke_width=12)
        d.text((x * k, y * k), t, font=_font(size), fill=ink, anchor=anchor)

    u = win / 60  # the drawing keeps its size on every window
    px_, py_ = piece
    if part:
        x = px_ + (gw / 2 + 2.5 * u) * (1 if right else -1)
        line([(x, py_ - gh / 2), (x, py_ + gh / 2)])
        for y in (py_ - gh / 2, py_ + gh / 2):
            line([(x - 0.8 * u, y), (x + 0.8 * u, y)])
        text(x + (1.6 * u if right else -1.6 * u), py_, f"{_mm(gh)} mm", anchor="lm" if right else "rm")
        y = py_ + (gh / 2 + 2.5 * u) * (1 if below else -1)
        line([(px_ - gw / 2, y), (px_ + gw / 2, y)])
        for x in (px_ - gw / 2, px_ + gw / 2):
            line([(x, y - 0.8 * u), (x, y + 0.8 * u)])
        text(px_, y + (2.6 * u if below else -2.6 * u), f"{_mm(gw)} mm")
    else:
        line([tuple(q - [x0, y0]) for q in path])
        a = path[len(path) // 2] - [x0, y0]
        text(float(np.clip(a[0], 8 * u, win - 8 * u)), float(np.clip(a[1] + 3.5 * u, 3 * u, win - 3 * u)), f"{length_mm / 10:.0f} cm")
    for i in range(0, 72, 2):  # dashes
        a = np.linspace(i, i + 1.1, 8) * np.pi / 36
        line([(coin[0] + COIN_MM / 2 * np.cos(q), coin[1] + COIN_MM / 2 * np.sin(q)) for q in a])
    text(coin[0], coin[1] - 1.6 * u, "₹10 coin", 60)
    text(coin[0], coin[1] + 1.8 * u, "27 mm", 52)
    shade = shade.resize((SIDE // 2, SIDE // 2)).resize(p.size, Image.BICUBIC)
    p.paste(Image.new("RGB", p.size, halo), mask=shade)
    p.paste(over, mask=over)
    return p.resize((SIDE, SIDE), Image.LANCZOS)
