#!/usr/bin/env python3
"""The size picture of a chain or bracelet that has no part to measure (D241): the photograph itself, straightened, a line along
the chain, its length, and a plain disc as big as a ₹10 coin. Everything else gets ruler_chart.py's picture.
"""
import math
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from ruler_draw import _pil

COIN_MM = 27.0  # the ₹10 coin
SIDE = 1200     # pixels of the size picture
BOLD = ("/usr/share/fonts/truetype/noto/NotoSans-SemiBold.ttf", "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/System/Library/Fonts/SFNS.ttf")
PLAIN = ("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/System/Library/Fonts/SFNS.ttf")
INK = (92, 28, 38)


def _mm(v):
    """As Loupe writes it (src/lib/sizes/text.ts), from the tenth of a millimetre it is sent."""
    v = round(float(v), 1)
    return f"{np.floor(v * 2 + 0.5) / 2:g}" if v < 10 else f"{np.floor(v + 0.5):.0f}"


def _font(size, names=BOLD):
    path = next((f for f in names if os.path.exists(f)), None)
    font = ImageFont.truetype(path, round(size)) if path else ImageFont.load_default(round(size))
    if path and "SFNS" in path and names is BOLD:  # the Mac, for trying things out
        font.set_variation_by_name("Semibold")
    return font


def long_line(length):
    """What the picture says about a chain or bracelet: "Bracelet 16 cm + 3 cm extender"."""
    if not length:
        return ""
    more = f" + {length['extender_mm'] / 10:.0f} cm extender" if length.get("extender_mm") else ""
    return f"{length['name'].capitalize()} {length['mm'] / 10:.0f} cm{more}"


def _disc(n):
    """A plain silver disc with a milled rim, n pixels across, no coin's face on it."""
    y, x = np.mgrid[0:n, 0:n] / n - 0.5
    r = np.hypot(x, y) * 2
    q = np.ones((n, n, 3), np.float32) * [221, 221, 220] * (1.0 - 0.10 * (x + y) / 2)[..., None]
    lit = -(x + y) / np.maximum(r, 0.01)
    q[r > 0.93] = (np.array([200, 200, 199]) * (1 + 0.10 * lit[r > 0.93])[:, None])
    q[r > 0.955] *= (1 + 0.09 * np.sin(np.arctan2(y, x) * 140))[r > 0.955][:, None]
    q *= (1 - 0.22 * np.exp(-((r - 0.93) / 0.006) ** 2) * (1 - 0.5 * lit))[..., None]
    return Image.fromarray(np.dstack([q.clip(0, 255), np.clip((1 - r) * n / 2, 0, 1) * 255]).astype(np.uint8), "RGBA")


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


def size_picture(sheet, path, long):
    """`path` runs along the middle of the chain, in sheet millimetres; `long` is long_line()'s answer."""
    lo, hi = path.min(0), path.max(0)
    win, mid, _, coin, _, _ = _layout(sheet, *(hi - lo), (lo + hi) / 2, 0.0, False)
    (x0, y0), (x1, y1) = mid - win / 2, mid + win / 2
    k = 2 * SIDE / win  # drawn at twice the size, for smooth lines
    im = cv2.resize(sheet.crop(x0, y0, x1, y1, min(k, max(sheet.scale.px_per_mm, SIDE / win))), (2 * SIDE, 2 * SIDE), interpolation=cv2.INTER_CUBIC)
    p = _pil(im)
    ink, halo = ((58, 42, 32), (255, 255, 255)) if cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).mean() > 115 else ((255, 255, 255), (30, 22, 16))
    over = Image.new("RGBA", p.size)
    shade = Image.new("L", p.size)
    d, s = ImageDraw.Draw(over), ImageDraw.Draw(shade)

    def line(pts):
        pts = [tuple(np.array(q) * k) for q in pts]
        s.line(pts, fill=150, width=16)
        d.line(pts, fill=ink, width=6)

    def text(x, y, t, size=76):
        s.text((x * k, y * k), t, font=_font(size), fill=150, anchor="mm", stroke_width=12)
        d.text((x * k, y * k), t, font=_font(size), fill=ink, anchor="mm")

    u = win / 60  # the drawing keeps its size on every window
    line([tuple(q - [x0, y0]) for q in path])
    text(win / 2, win - 5.2 * u, long)
    text(win / 2, win - 2.1 * u, "Sizes are approximate", 44)
    shade = shade.resize((SIDE // 2, SIDE // 2)).resize(p.size, Image.BICUBIC)
    p.paste(Image.new("RGB", p.size, halo), mask=shade)
    p.paste(over, mask=over)
    size = round(COIN_MM * k)
    disc, at = _disc(size), (round(coin[0] * k - size / 2), round(coin[1] * k - size / 2))
    p.paste(disc, at, disc)
    d = ImageDraw.Draw(p)
    d.text((coin[0] * k, (coin[1] - 1.6 * min(u, 2)) * k), "₹10 coin", font=_font(2.4 * min(u, 2) * k), fill=INK, anchor="mm")
    d.text((coin[0] * k, (coin[1] + 1.8 * min(u, 2)) * k), "27 mm", font=_font(1.9 * min(u, 2) * k, PLAIN), fill=INK, anchor="mm")
    return p.resize((SIDE, SIDE), Image.LANCZOS)
