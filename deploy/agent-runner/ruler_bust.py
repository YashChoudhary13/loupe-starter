#!/usr/bin/env python3
"""Read the centimetre scale drawn on the necklace bust (D241).

Necklaces are photographed on a bust that has a scale on its shoulder: blue marks every centimetre, black dots half way
between. One column of marks tells the size and the camera's tilt towards or away from it, not a turn to the side, so a
size from the bust is good to about 3 %, where the L-shaped ruler gives half a millimetre.
"""
import cv2
import numpy as np

from ruler import INSIDE, NoScale, Scale

SEEN_AT = 2000        # the long side of the picture the marks are looked for in
MIN_MARKS = 12        # of the 19 from 0 to 9 cm
MAX_SPOTS = 900       # more is a printed cloth, not a bust
MAX_ERROR_MM = 1.3    # they are drawn by hand, up to 0.9 mm off
# The pendant hangs in the middle of the chest, nearer to the camera than the shoulder with the scale, so it looks larger.
# From the bust's shape (four photographs of 28 Dec 2026): 3 to 8 mm of about 160, and the piece itself stands out a
# little. Set this again when a piece measured by hand differs: new value = this value x real size / Loupe's size.
NEARER = 0.96


def _dark(im):
    """How much darker than its surroundings each pixel is, and those surroundings."""
    bg = cv2.GaussianBlur(cv2.medianBlur(im, 61), (0, 0), 9).astype(np.float32)
    return (bg - im.astype(np.float32)).max(2), bg


def _blobs(im, dark, bg):
    """Small dark spots on a light ground: [(x, y, is blue)]."""
    f = im.astype(np.float32)
    m = cv2.morphologyEx(((dark > 38) & (bg.min(2) > 90)).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(m)
    out = []
    for i in range(1, n):
        x, y, w, h, area = st[i]
        if not 30 <= area <= 1200 or max(w, h) > 70:
            continue
        own = lab[y:y + h, x:x + w] == i
        wt = dark[y:y + h, x:x + w] * own
        ys, xs = np.mgrid[y:y + h, x:x + w]
        b, _, r = f[y:y + h, x:x + w][own].mean(0)
        out.append((float((xs * wt).sum() / wt.sum()), float((ys * wt).sum() / wt.sum()), bool(b - r > 18)))
    return out


def _column(blobs):
    """The longest run of spots, blue and black in turn, at even steps down the picture: [(half centimetres, x, y)]."""
    if not MIN_MARKS <= len(blobs) <= MAX_SPOTS:
        return []
    p, blue, best = np.array([b[:2] for b in blobs]), np.array([b[2] for b in blobs]), []
    for i in range(len(p)):
        d = p - p[i]
        # Begun with the next mark of its own colour: the other colour stands a little to the side, and a step to it leads astray.
        for j in np.where((blue == blue[i]) & (d[:, 1] > 24) & (d[:, 1] < 220) & (np.abs(d[:, 0]) < 0.5 * d[:, 1]))[0]:
            step = d[j] / 2
            off = np.hypot(*(d - step).T) + 1e6 * (blue == blue[i])
            if off.min() > 0.5 * np.hypot(*step):
                continue
            run, last, miss = [(0, i), (1, int(off.argmin())), (2, j)], 2, 0
            while miss < 2:
                k = last + miss + 1
                same = [q for q in run if (q[0] - k) % 2 == 0][-1]  # the marks of one colour stand under each other
                at = p[same[1]] + step * (k - same[0])
                off = np.hypot(*(p - at).T) + 1e6 * (blue != blue[i] if k % 2 == 0 else blue == blue[i])
                n = int(off.argmin())
                if off[n] > 0.35 * np.hypot(*step):
                    miss += 1
                    continue
                run.append((k, n))
                last, miss = k, 0
                old = [q for q in run if (q[0] - k) % 2 == 0][-3:]
                if len(old) > 1:  # follow the camera's tilt
                    step = 0.5 * step + 0.5 * (p[old[-1][1]] - p[old[0][1]]) / (old[-1][0] - old[0][0])
            if len(run) > len(best):
                best = run
    return [(k, *p[n]) for k, n in best]


def _bare(dark, x, y, cm):
    """The felt beside and between the marks carries nothing else (the numbers stand on their right): a printed cloth does.
    Along most of the scale, not all of it: a necklace's chain may run past the marks on its way to the neck."""
    h, w = dark.shape
    yy, xx = np.mgrid[max(0, int(y.min())):min(h, int(y.max())), max(0, int(x.min() - cm)):min(w, int(x.max() + 0.15 * cm))]
    side = xx - np.interp(yy, y, x)
    strip = (side > -0.8 * cm) & (side < 0.12 * cm) & (np.abs(yy[..., None] - y).min(2) > 0.12 * cm)
    part = ((yy - y.min()) * 9 / (y.max() - y.min())).astype(int)[strip]
    dirt = [(dark[yy, xx][strip][part == i] > 38).mean() for i in range(9) if (part == i).any()]
    return strip.sum() > 100 and np.median(dirt) < 0.02


def read(im):
    """The Scale of a picture of the bust, or NoScale. `h` stands upright the way the photograph does, like the ruler's."""
    f = min(1.5, SEEN_AT / max(im.shape[:2]))  # a small photograph is enlarged: its marks are under the size `_blobs` looks for
    small = cv2.resize(im, None, fx=f, fy=f, interpolation=cv2.INTER_AREA if f < 1 else cv2.INTER_CUBIC) if f != 1 else im
    dark, bg = _dark(small)
    run = _column(_blobs(small, dark, bg))
    if len(run) < MIN_MARKS:
        raise NoScale("no scale is in the picture")
    k, x, y = np.array(run, float).T
    cm = np.median(np.diff(y) / np.diff(k)) * 2
    straight = lambda e: e.sum() > 3 and np.abs(np.polyval(np.polyfit(y[e], x[e], 2), y[e]) - x[e]).max() < 0.2 * cm  # each colour's own column
    if not straight(k % 2 == 0) or not straight(k % 2 == 1) or not _bare(dark, x, y, cm):
        raise NoScale("no scale is in the picture")
    x, y = x / f, y / f
    lean = np.polyfit(y, x, 1)[0]
    cm = k / 2 / np.hypot(1, lean)  # down the picture; the column itself leans a little
    keep = np.ones(len(k), bool)
    for _ in range(3):  # cm = (a y + b) / (c y + 1)
        t = y / y.max()
        a, b, c = np.linalg.lstsq(np.c_[t, np.ones_like(t), -cm * t][keep], cm[keep], rcond=None)[0]
        err = np.abs((a * t + b) / (c * t + 1) - cm) * 10
        keep = err < MAX_ERROR_MM
        if keep.sum() < MIN_MARKS:
            raise NoScale("the marks on the bust do not agree with each other")
    a, c = a / y.max(), c / y.max()
    mid = y[keep].mean()
    across = (a - b * c) / (c * mid + 1)  # as many centimetres to the pixel across as down, at the middle of the scale
    H, W = im.shape[:2]
    # Lines that hang straight run together towards the middle of the picture, where the camera points, not to its left edge.
    h = np.array([[across, 0, -across * W / 2], [0, a, b], [0, c, 1.0]]) * [[NEARER], [NEARER], [1]]
    edge = np.array([[0, 0, 1], [W, 0, 1], [0, H, 1], [W, H, 1.0]]) @ h.T
    if edge[:, 2].min() < 0.3 or edge[:, 2].max() > 3:
        raise NoScale("the bust stands at too steep an angle")
    low = (edge[:, :2] / edge[:, 2:]).min(0)
    h = np.array([[1, 0, INSIDE - low[0]], [0, 1, INSIDE - low[1]], [0, 0, 1.0]]) @ h  # the whole picture lies "inside the ruler"
    s = Scale(h / h[2, 2], np.array([1.0, 0]), np.array([0, 1.0]), {"bust": {int(q): (u, v) for q, u, v in zip(k, x, y)}}, float(err[keep].max()), 0.0)
    s.bust = True
    s.px_per_mm = (c * mid + 1) ** 2 / (a - b * c) / 10 / NEARER
    return s
