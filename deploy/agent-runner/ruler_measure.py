#!/usr/bin/env python3
"""Measure a piece on a photograph whose ruler was read (ruler.py) (D241).

Claude names the parts, this file measures them. On the straightened sheet Claude draws a tight box round each part;
the outline is then found here, and a number counts only when the outline and the box agree. Lengths of chains are
followed link by link between the points Claude gives. Coordinates on the sheet are millimetres from its top left.
"""
import math

import cv2
import numpy as np

from ruler import INSIDE

MAX_SHEET_MM = 330  # the long arm of the ruler: nothing is measured beyond it
BUST_SHEET_MM = 700  # a photograph of the bust counts from its top edge and is used whole: a long drop hangs low in it
MIN_PX = 5          # pixels to the millimetre: below this an edge is wider than what we want to know


class Sheet:
    """The table inside the L, seen straight from above: `px` pixels to the millimetre."""

    def __init__(self, im, scale, px=None, reach=None):
        reach = reach or (BUST_SHEET_MM if scale.bust else MAX_SHEET_MM)
        self.scale, self.im = scale, im
        self.px = px or float(np.clip(scale.px_per_mm, 5, 14))
        h, w = im.shape[:2]
        gx, gy = np.meshgrid(np.linspace(2, w - 3, 90), np.linspace(2, h - 3, 90))
        table = scale.mm(np.c_[gx.ravel(), gy.ravel()])
        a, b = table @ scale.ea, table @ scale.eb  # how far along each arm, from the outer corner
        seen = (a > INSIDE * 10) & (b > INSIDE * 10) & (a < reach) & (b < reach)
        if seen.sum() < 20:
            raise ValueError("nothing of the table inside the ruler is in the picture")
        lo, hi = table[seen].min(0), table[seen].max(0)
        for axis in (scale.ea, scale.eb):  # begin exactly at the plastic, not at the nearest sample
            i = int(np.argmax(np.abs(axis)))
            if axis[i] > 0:
                lo[i] = INSIDE * 10
            else:
                hi[i] = -INSIDE * 10
        self.lo, self.size = lo, hi - lo

    def crop(self, x0, y0, x1, y1, px=None, turn=0.0):
        """The straightened picture of a window given in sheet millimetres; `turn` stands a turned piece upright, about the window's middle."""
        px = px or self.px
        c, s, mx, my = math.cos(math.radians(turn)), math.sin(math.radians(turn)), (x0 + x1) / 2, (y0 + y1) / 2
        dx, dy = x0 - mx, y0 - my
        to_sheet = np.array([[c / px, -s / px, mx + c * dx - s * dy], [s / px, c / px, my + s * dx + c * dy]])
        m = np.linalg.inv(self.scale.h) @ np.vstack([(to_sheet + [[0, 0, self.lo[0]], [0, 0, self.lo[1]]]) / 10, [0, 0, 1.0]])
        size = (max(1, round((x1 - x0) * px)), max(1, round((y1 - y0) * px)))
        shrink = px < 0.7 * self.scale.px_per_mm
        out = cv2.warpPerspective(self.im, m, size, flags=(cv2.INTER_AREA if shrink else cv2.INTER_CUBIC) | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
        return out

    def picture(self):
        return self.crop(0, 0, *self.size)


def _pieceness(im, px, ring):
    """How unlike the bare table each pixel is. Shadows are soft and grey: only colour, brightness and sharp edges count."""
    im = cv2.GaussianBlur(im, (0, 0), max(0.6, 0.06 * px))
    lab = cv2.cvtColor(im, cv2.COLOR_BGR2LAB).astype(np.float32)
    bg = np.median(lab[ring], 0)
    d = lab - bg
    gx, gy = (cv2.Sobel(lab, cv2.CV_32F, *a, ksize=3) for a in ((1, 0), (0, 1)))
    edge = np.sqrt((gx ** 2 + gy ** 2).sum(2))
    colour = np.hypot(d[..., 1], d[..., 2])
    light = np.maximum(d[..., 0], 0)
    out = np.zeros(edge.shape, np.float32)
    for f, floor in ((edge, 26), (colour, 9), (light, 22)):
        q50, q75 = np.percentile(f[ring], (50, 75))  # the quiet half says how rough the table is; a neighbour may lie in the ring
        top = max(floor, float(q50 + 6 * (q75 - q50)))
        out = np.maximum(out, f / top)
    return out


def _edges(im, px, near):
    """Thin edge lines, on the steepest point of each edge: where a piece really ends, not where its soft rim begins."""
    lab = cv2.cvtColor(cv2.GaussianBlur(im, (0, 0), max(0.7, 0.05 * px)), cv2.COLOR_BGR2LAB).astype(np.float32)
    g = [[cv2.Sobel(lab[..., c], cv2.CV_32F, *a, ksize=3) for a in ((1, 0), (0, 1))] for c in range(3)]
    strong = [float(np.percentile(np.hypot(*x)[near], 97)) for x in g]
    # One channel only. Brightness unless it hardly shows the piece: a JPEG keeps colour at half the sharpness.
    c = 0 if strong[0] > 0.5 * max(strong) else int(np.argmax(strong))
    # A third of the piece's own strong edges: the pale halo a phone draws round things stays below that.
    return cv2.Canny(g[c][0].astype(np.int16), g[c][1].astype(np.int16), 0.3 * strong[c], 0.4 * strong[c], L2gradient=True) > 0


def outline(sheet, box, cut=(), without=(), turn=0.0):
    """Height and width in mm of what is inside `box`, its tight extent and its middle: ((h, w, extent, middle), "") or (None, why).

    cut      the sides where the part goes on (a pendant's top, where the chain runs through): there the box decides
    without  boxes of neighbours that touch it or lie beside it, left out
    turn     degrees the part lies turned clockwise from upright; height and width are then taken along its own axes
    """
    x0, y0, x1, y1 = map(float, box)
    w, h = x1 - x0, y1 - y0
    if w < 1 or h < 1:
        return None, "the box is smaller than a millimetre"
    if sheet.scale.px_per_mm < MIN_PX:
        return None, "the photograph is too small or too far away to measure on"
    pad = max(2.5, 0.12 * max(w, h))
    px = float(np.clip(700 / max(w, h), 4, min(24, 2 * sheet.scale.px_per_mm)))  # enlarging more only draws rings round the edges
    X0, Y0, X1, Y1 = x0 - pad, y0 - pad, x1 + pad, y1 + pad
    if "top" in cut: Y0 = y0
    if "bottom" in cut: Y1 = y1
    if "left" in cut: X0 = x0
    if "right" in cut: X1 = x1
    im = sheet.crop(X0, Y0, X1, Y1, px)
    H, W = im.shape[:2]
    yy, xx = np.mgrid[0:H, 0:W]
    mx, my = X0 + (xx + 0.5) / px, Y0 + (yy + 0.5) / px
    out = (mx < x0 - 0.8) | (mx > x1 + 0.8) | (my < y0 - 0.8) | (my > y1 + 0.8)
    other = np.zeros_like(out)
    for a0, b0, a1, b1 in without:
        other |= (mx > a0) & (mx < a1) & (my > b0) & (my < b1)
    out &= ~other
    if out.sum() < 200:
        return None, "no bare table around the part"
    m = ((_pieceness(im, px, out) > 1) & ~other).astype(np.uint8)
    k = max(3, int(0.5 * px) | 1)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    k = max(1, int(0.18 * px))
    if k > 1:
        m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(m)
    inside = (mx > x0) & (mx < x1) & (my > y0) & (my < y1)
    area = np.bincount(lab.ravel(), minlength=n)
    own = np.bincount(lab[inside], minlength=n)
    keep = [i for i in range(1, n) if own[i] > 0.6 * area[i] and area[i] > (0.6 * px) ** 2]
    if not keep:
        return None, "no piece stands out from the table inside the box"
    m = np.isin(lab, keep)
    m &= _edges(im, px, m)
    m = cv2.dilate(m.astype(np.uint8), np.ones((3, 3), np.uint8))  # so that single specks do not count
    n, lab, st, _ = cv2.connectedComponentsWithStats(m)
    m = cv2.erode(np.isin(lab, [i for i in range(1, n) if max(st[i, 2], st[i, 3]) > 0.8 * px]).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    if sheet.scale.bust:  # its felt and the shadows on it have edges of their own: there the box decides, and the piece must reach its sides
        m &= inside
    if not m.any():
        return None, "no clear edge inside the box"
    cols, rows = np.where(m.any(0))[0], np.where(m.any(1))[0]
    got = [X0 + cols[0] / px, Y0 + rows[0] / px, X0 + (cols[-1] + 1) / px, Y0 + (rows[-1] + 1) / px]
    for side, i in (("left", 0), ("top", 1), ("right", 2), ("bottom", 3)):
        if side in cut:
            got[i] = float(box[i])
    off = [abs(got[i] - box[i]) for i in range(4)]
    allow = [max(1.0, 0.08 * s) for s in (w, h, w, h)]
    if any(o > a for o, a in zip(off, allow)):
        side = ("left", "top", "right", "bottom")[int(np.argmax([o / a for o, a in zip(off, allow)]))]
        return None, f"the outline ends {max(off):.1f} mm away from the box on the {side}"
    gh, gw, mid = got[3] - got[1], got[2] - got[0], ((got[0] + got[2]) / 2, (got[1] + got[3]) / 2)
    if turn:
        a = math.radians(turn)
        ys, xs = np.nonzero(m)
        up, across = (xs * math.sin(a) - ys * math.cos(a)) / px, (xs * math.cos(a) + ys * math.sin(a)) / px
        gh, gw = float(np.ptp(up)), float(np.ptp(across))
        u, v = (up.min() + up.max()) / 2, (across.min() + across.max()) / 2
        mid = (X0 + v * math.cos(a) + u * math.sin(a), Y0 + v * math.sin(a) - u * math.cos(a))
    return (float(gh), float(gw), tuple(float(g) for g in got), tuple(float(c) for c in mid)), ""


def follow(sheet, points):
    """Length in mm of a chain, along its middle, through the given sheet points; (None, why) when it is not there."""
    p = np.asarray(points, float)
    if len(p) < 2:
        return None, "a chain needs at least two points"
    step = 0.5
    way = [p[0]]
    for a, b in zip(p, p[1:]):
        n = max(1, int(np.hypot(*(b - a)) / step))
        way += [a + (b - a) * i / n for i in range(1, n + 1)]
    way = np.array(way)
    # Smooth the corners at Claude's points, so the search lines across the chain do not cross each other.
    k = np.ones(9) / 9
    soft = np.c_[np.convolve(np.pad(way[:, 0], 4, "edge"), k, "valid"), np.convolve(np.pad(way[:, 1], 4, "edge"), k, "valid")]
    t = np.gradient(soft, axis=0)
    t /= np.maximum(np.hypot(t[:, 0], t[:, 1])[:, None], 1e-9)
    nrm = np.c_[-t[:, 1], t[:, 0]]
    reach, d = 4.0, 0.15
    off = np.arange(-reach, reach + 1e-9, d)
    lo, hi = soft.min(0) - reach - 3, soft.max(0) + reach + 3
    px = float(np.clip(sheet.scale.px_per_mm, 6, 14))
    im = sheet.crop(*lo, *hi, px)
    g = (soft[:, None] + off[None, :, None] * nrm[:, None] - lo) * px
    far = np.ones(im.shape[:2], np.uint8)
    for q in (soft - lo) * px:
        cv2.circle(far, (int(q[0]), int(q[1])), int(reach * px), 0, -1)
    ring = far.astype(bool) if far.sum() > 500 else np.ones_like(far, bool)
    score = cv2.GaussianBlur(np.minimum(_pieceness(im, px, ring), 2.5), (0, 0), 0.35 * px)
    s = cv2.remap(score, g[..., 0].astype(np.float32), g[..., 1].astype(np.float32), cv2.INTER_LINEAR)
    # The best path across all search lines: on the chain, and never jumping sideways.
    cost = -s
    acc, back = np.zeros_like(cost), np.zeros(cost.shape, int)
    acc[0] = cost[0] + 0.02 * np.abs(off)
    jumps = np.arange(-3, 4)
    for i in range(1, len(cost)):
        c = np.stack([np.pad(acc[i - 1], 3, constant_values=1e9)[3 + j: 3 + j + len(off)] + 0.05 * abs(j) for j in jumps])
        b = c.argmin(0)
        acc[i], back[i] = cost[i] + c[b, np.arange(len(off))], np.arange(len(off)) + jumps[b]
    at = [int(acc[-1].argmin())]
    for i in range(len(cost) - 1, 0, -1):
        at.append(int(np.clip(back[i][at[-1]], 0, len(off) - 1)))
    at = np.array(at[::-1])
    on = s[np.arange(len(at)), at] > 0.45
    if on.mean() < 0.85:
        return None, f"only {on.mean():.0%} of the way lies on a chain"
    path = soft + off[at][:, None] * nrm
    r = 4  # links zigzag; the length wanted is along the middle
    k = np.ones(2 * r + 1) / (2 * r + 1)
    mid = np.c_[np.convolve(np.pad(path[:, 0], r, "edge"), k, "valid"), np.convolve(np.pad(path[:, 1], r, "edge"), k, "valid")]
    mid[0], mid[-1] = path[0], path[-1]
    return (float(np.hypot(*np.diff(mid, axis=0).T).sum()), mid), ""
