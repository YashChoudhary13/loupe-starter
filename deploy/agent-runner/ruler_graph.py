#!/usr/bin/env python3
"""The size picture (D241): the piece on millimetre paper at its true size, its measurements, and a plain disc as big as a
₹10 coin beside it. The piece is cut out of the enhanced picture, or of the photograph itself when that one stands true.
"""
import math
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from ruler_draw import _pil

COIN_MM = 27.0  # the ₹10 coin
SIDE = 1200     # pixels of the size picture
BOLD = ("/usr/share/fonts/truetype/noto/NotoSans-SemiBold.ttf", "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/System/Library/Fonts/SFNS.ttf")
PLAIN = ("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/System/Library/Fonts/SFNS.ttf")
INK, FAINT, PAPER = (92, 28, 38), (150, 128, 112), (250, 247, 240)
STRETCH = 1.08  # the drawn piece may differ this much from the measured proportions; then the photograph is used
SLIM = 1.15     # the same for a long thin drop, over four times as long as wide: there one millimetre of width is a tenth already


def _mm(v):
    """As Loupe writes it (src/lib/sizes/text.ts), from the tenth of a millimetre it is sent."""
    v = round(float(v), 1)
    return f"{np.floor(v * 2 + 0.5) / 2:g}" if v < 10 else f"{np.floor(v + 0.5):.0f}"


def _behind(im, box):
    """The scene without the piece: smooth, so it is taken from everything that is not the piece."""
    s = max(1, round(max(im.shape) / 320))
    small = cv2.resize(im, None, fx=1 / s, fy=1 / s, interpolation=cv2.INTER_AREA)
    med = cv2.medianBlur(small.clip(0, 255).astype(np.uint8), 31).astype(np.float32)
    free = (np.abs(small - med).max(2) < 14).astype(np.float32)
    x0, y0, x1, y1 = (int(v / s) for v in box)
    free[max(0, y0 - 2):y1 + 3, max(0, x0 - 2):x1 + 3] = 0
    num = den = 0
    for sig, trust in ((3, 1), (9, 1e-2), (27, 1e-4), (81, 1e-6)):  # the nearest ground counts, the farther only where there is none
        g = cv2.GaussianBlur(free, (0, 0), sig)
        w = np.minimum(1, g * 8) * trust
        num = num + cv2.GaussianBlur(small * free[..., None], (0, 0), sig) / np.maximum(g, 1e-4)[..., None] * w[..., None]
        den = den + w
    return cv2.resize(num / np.maximum(den, 1e-12)[..., None], (im.shape[1], im.shape[0]), interpolation=cv2.INTER_CUBIC).clip(1, 255)


def _fill(mask, most):
    """Close the holes up to `most` pixels: reflections in solid metal, a black stone in its setting."""
    n, lab, st, _ = cv2.connectedComponentsWithStats((~mask).astype(np.uint8), connectivity=4)
    small = np.where(st[:, 4] <= most)[0]
    return mask | np.isin(lab, small[small > 0])


def cutout(im, box):
    """The piece whose measured part fills `box` (pixels), with the chain it hangs on: (colours, alpha 0 to 1, shadow it throws
    on its ground 0 to 1), all as large as `im`."""
    x0, y0, x1, y1 = map(float, box)
    h, w = im.shape[:2]
    low = min(h, int(y1 + max(3, 0.015 * (y1 - y0))))  # nothing of the piece hangs lower; its reflection may
    c = im.astype(np.float32)
    bg = _behind(c, box)
    size = max(x1 - x0, y1 - y0)
    inside = np.zeros((h, w), bool)
    inside[max(0, int(y0)):low, max(0, int(x0)):int(x1) + 1] = True
    dark = np.log((c + 3) / (bg + 3))
    tint = np.ones(3, np.float32)
    for _ in range(3):  # a shadow is the scene made darker, in this scene's own shade; the piece is anything else
        t = (dark @ tint) / (tint @ tint)
        lum, off = np.exp(t), np.abs(c - ((bg + 3) * np.exp(t[..., None] * tint) - 3)).max(2)
        rough = float(np.percentile(np.abs(cv2.GaussianBlur(c, (0, 0), 1) - bg).max(2)[off < np.median(off) * 2], 90))  # the ground's own texture
        up = 1 + max(0.0, rough - 8) / 25
        soft = cv2.GaussianBlur(off, (0, 0), 0.8)
        sure = ((soft > 24 * up) | (lum > 1 + 0.22 * up)).astype(np.uint8)
        sure[low:] = 0
        n, lab, st, _ = cv2.connectedComponentsWithStats(cv2.dilate(sure, np.ones((3, 3), np.uint8)))
        own = np.bincount(lab[inside], minlength=n)
        sure = (sure > 0) & np.isin(lab, [i for i in range(1, n) if own[i] > 0 and st[i, 4] > 12])
        if not sure[inside].any():
            raise ValueError("the piece does not stand out from its ground")
        far = cv2.distanceTransform((~sure).astype(np.uint8), cv2.DIST_L2, 5)
        ring = (far > 2) & (far < 0.12 * size) & (lum > 0.3) & (lum < 0.85) & (soft < 24 * up)
        if ring.sum() > 200:
            tint = np.clip(np.median(dark[ring] / dark[ring].mean(1, keepdims=True), 0), 0.5, 1.7).astype(np.float32)
    maybe = (soft > 12 * up) | (lum > 1 + 0.1 * up) | (lum < 0.3)
    ground = cv2.morphologyEx(((soft < 9 * up) & (lum > 0.62) & (lum < 1 + 0.08 * up)).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
    # What the piece encloses is a loop when the scene shows through it, and otherwise a dark stone or a dark reflection.
    n, lab, st, _ = cv2.connectedComponentsWithStats((~sure).astype(np.uint8), connectivity=4)
    seen = np.bincount(lab.ravel(), ground.ravel(), n) / np.maximum(st[:, 4], 1)
    black = np.bincount(lab.ravel(), (lum < 0.5).ravel(), n) / np.maximum(st[:, 4], 1)
    solid = np.isin(lab, [i for i in range(1, n) if lab[0, 0] != i and st[i, 4] < 0.8 * size * size and ((black[i] > 0.6) or (seen[i] < 0.25 and st[i, 4] < 0.03 * size * size))])
    r = max(3, int(0.03 * size))
    near = cv2.dilate(sure.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))) > 0
    gc = np.full((h, w), cv2.GC_BGD, np.uint8)
    gc[near] = cv2.GC_PR_BGD
    gc[near & maybe] = cv2.GC_PR_FGD
    gc[ground] = cv2.GC_BGD
    gc[sure | solid] = cv2.GC_FGD
    gc[low:] = cv2.GC_BGD
    ys, xs = np.where(near)
    a, b, p, q = max(0, xs.min() - 8), max(0, ys.min() - 8), xs.max() + 9, ys.max() + 9
    part = gc[b:q, a:p].copy()
    cv2.setRNGSeed(1)
    cv2.grabCut(im[b:q, a:p].astype(np.uint8), part, None, np.zeros((1, 65)), np.zeros((1, 65)), 4, cv2.GC_INIT_WITH_MASK)
    mask = np.zeros((h, w), bool)
    mask[b:q, a:p] = (part == cv2.GC_FGD) | (part == cv2.GC_PR_FGD)
    n, lab, st, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8))  # the piece hangs together; the rest is scenery
    own = np.bincount(lab[inside], minlength=n)
    own[0] = 0
    mask = np.isin(lab, np.where(own > 0.02 * own.max())[0])
    mask = (mask | (_fill(mask, 0.0006 * size * size) & ~ground)) | solid
    mask &= sure | solid | (cv2.medianBlur(mask.astype(np.uint8), 9) > 0)  # single hairs of a rough ground
    # A soft rim one or two pixels wide, following the picture's own edge.
    m, g = mask.astype(np.float32), cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255
    k = (5, 5)
    mg, mm = cv2.blur(g, k), cv2.blur(m, k)
    s = (cv2.blur(g * m, k) - mg * mm) / (cv2.blur(g * g, k) - mg * mg + 4e-4)
    alpha = np.clip(cv2.blur(s, k) * g + cv2.blur(mm - s * mg, k), 0, 1)
    alpha = np.clip((alpha - 0.12) / 0.76, 0, 1) * cv2.dilate(m, np.ones((3, 3), np.uint8))
    alpha[cv2.erode(m, np.ones((5, 5), np.uint8)) > 0] = 1
    colours = np.where(alpha[..., None] > 0.03, (c - (1 - alpha[..., None]) * bg) / np.maximum(alpha[..., None], 0.03), c).clip(0, 255)
    shade = np.where(mask | (off > 30), 1, lum).clip(0.25, 1).astype(np.float32)
    shade = 1 - (1 - cv2.GaussianBlur(shade, (0, 0), max(1, 0.008 * size))) * np.exp(-(cv2.distanceTransform((~mask).astype(np.uint8), cv2.DIST_L2, 5) / (0.09 * size)) ** 2)
    shade[low + int(0.1 * size):] = 1
    return colours, alpha, np.where(shade > 0.93, 1, (shade + 0.07).clip(0, 1)).astype(np.float32)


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


def _place(gw, gh, foot=7.4):
    """(millimetres of paper across, the drawing's scale, the piece's top left, the disc's middle): the smallest square both
    fit on, the piece's corner on a crossing of the centimetre lines so that it can be counted off."""
    r = COIN_MM / 2
    for win in range(60, 460, 10):
        u = max(1.0, win / 60 * 0.9)
        left, top = math.ceil(8.6 * u / 10) * 10, math.ceil((7 if gh < 40 else 5) * u / 10) * 10
        below, floor, gap = 6.8 * u, win - foot * u, 3.5 * u
        beside = left + gw + gap + 2 * r + 2 * u <= win and top + max(gh + below, 2 * r) <= floor
        under = gw > gh and left + gw + 4 * u <= win and top + gh + below + 2 * r + 1.5 * u <= floor
        if not (beside or under):
            continue
        wide, high = (gw + gap + 2 * r, max(gh + below, 2 * r)) if beside else (gw, gh + below + 1.5 * u + 2 * r)
        left += max(0, int((win - 2 * u - left - wide) / 2 / 10 + 0.4)) * 10
        top += max(0, int((floor - top - high) / 2 / 10 + 0.4)) * 10
        if not beside:
            return win, u, (left, top), (left + gw / 2, top + gh + below + 1.5 * u + r)
        spare = win - 2 * u - left - wide
        return win, u, (left, top), (left + gw + gap + r + min(spare / 2, 6 * u), min(max(top + gh * 0.55, top + r), floor - r - u))
    raise ValueError("the piece is too large for a size picture")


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


def graph(cut, box, gh, gw, long=""):
    """The size picture. `cut` is cutout()'s answer, `box` the measured part in its pixels, gh and gw its real millimetres,
    `long` the line about the length of what it hangs on."""
    colours, alpha, shade = cut
    x0, y0, x1, y1 = map(float, box)
    win, u, (px, py), (cx, cy) = _place(gw, gh, 10.6 if long else 7.4)
    n = 2 * SIDE  # drawn at twice the size, for smooth lines
    k = n / win
    noise = np.random.default_rng(1).normal(0, 1, (n, n)).astype(np.float32)
    y, x = np.mgrid[0:n, 0:n] / n
    paper = (np.array(PAPER, np.float32) + cv2.GaussianBlur(noise, (0, 0), 2)[..., None] * 5) * (1.012 - 0.025 * (x + y))[..., None]
    p = Image.fromarray(paper.clip(0, 255).astype(np.uint8))
    d = ImageDraw.Draw(p)
    for step, colour, width in ((1, (229, 220, 207), 2), (5, (212, 197, 178), 3), (10, (186, 161, 135), 6)):
        if step == 1 and win > 130:
            continue
        for i in range(0, win + 1, step):
            d.line([(i * k, 0), (i * k, n)], fill=colour, width=width)
            d.line([(0, i * k), (n, i * k)], fill=colour, width=width)

    def shadow(a, strength):
        for move, blur, dark in ((0.13, 0.13, strength), (0.42, 0.56, strength * 0.62)):
            m = np.float32([[1, 0, move * k * 0.7], [0, 1, move * k]])
            s = Image.fromarray((cv2.warpAffine(a, m, (n, n)) * dark).astype(np.uint8)).filter(ImageFilter.GaussianBlur(blur * k))
            p.paste(Image.new("RGB", p.size, (60, 40, 28)), mask=s)

    # The piece, drawn exactly as large as it was measured.
    sx, sy = gw * k / (x1 - x0), gh * k / (y1 - y0)
    m = np.float32([[sx, 0, px * k - x0 * sx], [0, sy, py * k - y0 * sy]])
    how = cv2.INTER_AREA if max(sx, sy) < 1 else cv2.INTER_CUBIC
    if max(sx, sy) < 0.6:  # warpAffine does not average when it shrinks
        f = max(sx, sy)
        colours, alpha, shade = (cv2.resize(i, None, fx=f, fy=f, interpolation=cv2.INTER_AREA) for i in (colours, alpha, shade))
        m[:, :2] /= f
    a = cv2.warpAffine(alpha, m, (n, n), flags=how).clip(0, 1)
    c = cv2.warpAffine(colours * alpha[..., None], m, (n, n), flags=how)[..., ::-1].clip(0, 255)
    s = cv2.warpAffine(shade, m, (n, n), flags=cv2.INTER_LINEAR, borderValue=1).clip(0, 1)
    shadow(a, 95)
    under = np.asarray(p).astype(np.float32) * (1 - (1 - s)[..., None] * [0.80, 0.88, 0.95])
    p = Image.fromarray((c + under * (1 - a)[..., None]).clip(0, 255).astype(np.uint8))
    # The disc.
    size = round(COIN_MM * k)
    coin, at = _disc(size), (round(cx * k - size / 2), round(cy * k - size / 2))
    flat = Image.new("L", p.size)
    flat.paste(coin.getchannel("A"), at)
    shadow(np.asarray(flat).astype(np.float32) / 255, 100)
    p.paste(coin, at, coin)

    def text(x, y, t, size, anchor, names=BOLD, colour=INK):
        f, where = _font(size * u * k, names), (x * k, y * k)
        halo = Image.new("L", p.size)
        ImageDraw.Draw(halo).text(where, t, font=f, fill=255, anchor=anchor, stroke_width=round(0.55 * u * k))
        p.paste(Image.new("RGB", p.size, PAPER), mask=halo.filter(ImageFilter.GaussianBlur(0.2 * u * k)))
        ImageDraw.Draw(p).text(where, t, font=f, fill=colour, anchor=anchor)

    def bar(a, b):
        up = a[0] == b[0]
        for width, colour in ((22, PAPER), (9, INK)):
            for q, r in ((a, b), *(((x - 0.8 * u * up, y - 0.8 * u * (not up)), (x + 0.8 * u * up, y + 0.8 * u * (not up))) for x, y in (a, b))):
                ImageDraw.Draw(p).line([(q[0] * k, q[1] * k), (r[0] * k, r[1] * k)], fill=colour, width=width)

    x = px - 1.8 * u
    text(x - 1.3 * u, py + gh / 2 - 0.3 * u, _mm(gh), 3.2, "rm")
    text(x - 1.3 * u, py + gh / 2 + 2.5 * u, "mm", 1.9, "rm", PLAIN)
    bar((x, py), (x, py + gh))
    text(px + gw / 2, py + gh + 5.1 * u, f"{_mm(gw)} mm", 2.8, "mm")
    bar((px, py + gh + 2.3 * u), (px + gw, py + gh + 2.3 * u))
    d, scale = ImageDraw.Draw(p), min(u, 1.25)
    d.text((cx * k, (cy - 1.6 * scale) * k), "₹10 coin", font=_font(2.8 * scale * k), fill=INK, anchor="mm")
    d.text((cx * k, (cy + 2.2 * scale) * k), "27 mm", font=_font(2.1 * scale * k, PLAIN), fill=INK, anchor="mm")
    if long:
        text(win / 2, win - 8.2 * u, long, 2.4, "mm")
    text(win / 2, win - 5.0 * u, "1 big square = 1 cm", 1.75, "mm", PLAIN)
    text(win / 2, win - 2.1 * u, "Sizes are approximate", 1.45, "mm", PLAIN, FAINT)
    return p.resize((SIDE, SIDE), Image.LANCZOS)


def from_enhanced(im, box, gh, gw, long=""):
    """The size picture with the piece as it stands in the enhanced picture."""
    cut, (x0, y0, x1, y1) = cutout(im, box), map(float, box)
    # The box was drawn by eye: its left, right and lower side go to where the piece really ends. The top is where the part begins.
    dx, dy = 0.04 * (x1 - x0), 0.04 * (y1 - y0)
    m = cut[1][round(y0):round(y1 + dy) + 1, max(0, round(x0 - dx)):round(x1 + dx) + 1] > 0.5
    cols, rows = np.where(m[:round(y1 - y0)].any(0))[0], np.where(m.any(1))[0]
    if len(cols) and len(rows):
        ends = max(0, round(x0 - dx)) + cols[0], max(0, round(x0 - dx)) + cols[-1] + 1, round(y0) + rows[-1] + 1
        x0, x1 = (e if abs(e - o) <= dx else o for e, o in zip(ends, (x0, x1)))
        y1 = ends[2] if abs(ends[2] - y1) <= dy else y1
    stretch = (gh / gw) / ((y1 - y0) / (x1 - x0))
    most = SLIM if max(gh / gw, gw / gh) > 4 else STRETCH
    if not 1 / most < stretch < most:
        raise ValueError(f"in the enhanced picture it is {(y1 - y0) / (x1 - x0):.2f} times as high as wide, measured {gh / gw:.2f} times")
    return graph(cut, (x0, y0, x1, y1), gh, gw, long)


def from_photo(sheet, part, turn=0.0, long=""):
    """The size picture with the piece as it lies in the photograph; `part` is outline()'s answer."""
    gh, gw, _, (mx, my) = part
    px, m = float(np.clip(1.3 * sheet.scale.px_per_mm, 8, 26)), max(12.0, 0.3 * max(gh, gw))
    up = m + 0.4 * gh  # as much of what it hangs on as the paper will show
    r = np.array([gw / 2 + m, gh / 2 + up])
    a = sheet.crop(mx - r[0], my - r[1], mx + r[0], my + r[1], px, turn)[:round((2 * r[1] - up + m) * px)]
    box = (m * px, up * px, (m + gw) * px, (up + gh) * px)
    return graph(cutout(a, box), box, gh, gw, long)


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


def size_picture(sheet, part, turn=0.0, path=None, long=""):
    """The photograph itself, straightened, with the measurements and the disc on it: for a length, which is drawn along `path`,
    and for a part that cannot be cut out cleanly. `part` is outline()'s answer."""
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
    if long:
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
