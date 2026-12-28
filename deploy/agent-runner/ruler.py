#!/usr/bin/env python3
"""Read the L-shaped ruler in a stock photograph and measure the piece beside it (D241).

The ruler is the isomars LS612 that lies on the photo desk: white plastic, a red band 1 cm wide with white numbers,
and outside the band a long mark every centimetre and a short one every half centimetre. Its other side is in inches: a
long mark every half inch, a short one every eighth, and the same band, which tells the sides apart. Everything is found from the
picture itself: the band's four edges give the corner, the directions and a first scale; the long marks, numbered from
the corner outwards, give the exact one and take out the camera's tilt. A photograph whose ruler does not pass every
check in `read` has no scale, and then there is no size: nothing here guesses.
"""
import math
from typing import NamedTuple

import cv2
import numpy as np

INSIDE = 3.55           # the inner edge of the plastic, in centimetres from its outer edge: the piece lies beyond this


class Side(NamedTuple):
    """One side of the ruler, in centimetres from its outer edge (read off two photographs of each, then fitted)."""
    step: float      # from one long mark to the next
    band: tuple      # the red band's outer and inner edge
    long: tuple      # across: only the long marks reach here
    all: tuple       # across: the short ones are here too
    clear: float     # beside the short mark half way, this part of a step to either side, nothing is printed


CM = Side(1.0, (1.54, 2.535), (1.08, 1.24), (0.35, 0.95), 0.26)
INCH = Side(1.27, (1.54, 2.535), (0.98, 1.08), (0.35, 0.80), 0.125)
MAX_ERROR_MM = 0.6      # a mark further than this from where the scale puts it does not belong to this scale


class NoScale(Exception):
    """Why this photograph gives no scale; the text is shown to people. `seen`: a ruler is there, it just cannot be read."""

    seen = False


def _red(im):
    h, s, v = cv2.split(cv2.cvtColor(im, cv2.COLOR_BGR2HSV))
    m = (((h <= 9) | (h >= 168)) & (s > 110) & (v > 80)).astype(np.uint8)
    k = max(3, int(max(im.shape) / 700) | 1)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    # The white numbers and small glare are holes in the band, not edges of it.
    c = max(9, int(max(im.shape) / 110) | 1)
    return cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((c, c), np.uint8))


def _lines(pts, scale, n=4, seed=0):
    """The n longest straight edges among boundary points, as (point, unit direction, inliers)."""
    rng, out, left = np.random.default_rng(seed), [], pts
    for _ in range(n):
        if len(left) < 60:
            break
        best, tol = None, 1.6 * scale
        a = left[rng.integers(len(left), size=1500)]
        b = left[rng.integers(len(left), size=1500)]
        d = b - a
        length = np.hypot(d[:, 0], d[:, 1])
        for p, q, l in zip(a, d, length):
            if l < 60 * scale:
                continue
            u = q / l
            r = np.abs((left[:, 0] - p[0]) * u[1] - (left[:, 1] - p[1]) * u[0])
            k = int((r < tol).sum())
            if best is None or k > best[0]:
                best = (k, p, u)
        if best is None:
            break
        _, p, u = best
        for _ in range(4):  # least squares on its own points
            r = np.abs((left[:, 0] - p[0]) * u[1] - (left[:, 1] - p[1]) * u[0])
            ins = left[r < tol]
            p = ins.mean(0)
            u = np.linalg.svd(ins - p, full_matrices=False)[2][0]
        r = np.abs((left[:, 0] - p[0]) * u[1] - (left[:, 1] - p[1]) * u[0])
        out.append((p, u, left[r < tol]))
        left = left[r >= 2.5 * tol]
    return out


def _cross(l1, l2):
    (p, u, _), (q, v, _) = l1, l2
    d = u[0] * v[1] - u[1] * v[0]
    if abs(d) < 1e-6:
        return None
    w = q - p
    return p + u * (w[0] * v[1] - w[1] * v[0]) / d


def _corner(im):
    """The L: outer and inner edge line of both arms, and the direction each arm runs from the corner."""
    m = _red(im)
    scale = max(im.shape) / 2000
    pts = [c[:, 0] for c in cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)[0] if len(c) > 80 * scale]
    if not pts:
        raise NoScale("no red band")
    pts = np.concatenate(pts).astype(float)
    h, w = m.shape  # the picture's own border is not an edge of the ruler
    pts = pts[(pts[:, 0] > 3) & (pts[:, 1] > 3) & (pts[:, 0] < w - 4) & (pts[:, 1] < h - 4)]
    if len(pts) > 12000:
        pts = pts[:: len(pts) // 12000 + 1]
    ls = [l for l in _lines(pts, scale, 7) if len(l[2]) > 40]
    best = None
    for i in range(len(ls)):
        for j in range(i + 1, len(ls)):
            if abs(ls[i][1] @ ls[j][1]) < 0.985:
                continue
            for k in range(len(ls)):
                for n in range(k + 1, len(ls)):
                    if {i, j} & {k, n} or abs(ls[k][1] @ ls[n][1]) < 0.985 or abs(ls[i][1] @ ls[k][1]) > 0.35 or i > k:
                        continue
                    got = _as_corner(ls[i], ls[j], ls[k], ls[n])
                    if got and (best is None or got[0] > best[0]):
                        best = got
    if best is None:
        raise NoScale("the two arms of the ruler were not found")
    return best[1]


def _as_corner(a1, a2, b1, b2):
    """Order two pairs of parallel edges into an L, or None when they do not make one."""
    c = np.array([[_cross(a, b) for b in (b1, b2)] for a in (a1, a2)])
    mid = c.reshape(4, 2).mean(0)
    size = np.median([np.linalg.norm(c[0, 0] - c[1, 0]), np.linalg.norm(c[0, 1] - c[1, 1]), np.linalg.norm(c[0, 0] - c[0, 1]), np.linalg.norm(c[1, 0] - c[1, 1])])
    arms = []
    for l in (a1, a2, b1, b2):
        s = (l[2] - mid) @ l[1]
        far = s[np.argmax(np.abs(s))]
        if min(abs(s.min()), abs(s.max())) > 2.5 * size and s.min() < 0 < s.max():
            return None  # runs on past the corner on both sides
        arms.append(l[1] * np.sign(far))
    ua, ub = arms[0] + arms[1], arms[2] + arms[3]
    if np.linalg.norm(ua) < 1.5 or np.linalg.norm(ub) < 1.5:
        return None
    ua, ub = ua / np.linalg.norm(ua), ub / np.linalg.norm(ub)
    # Arm A's inner edge is the one further along arm B, and the other way round.
    ao, ai = sorted((a1, a2), key=lambda l: (_cross(l, b1) - mid) @ ub)
    bo, bi = sorted((b1, b2), key=lambda l: (_cross(l, a1) - mid) @ ua)
    outer, inner = _cross(ao, bo), _cross(ai, bi)
    wa, wb = np.linalg.norm(_cross(ao, bi) - inner), np.linalg.norm(_cross(ai, bo) - inner)
    if not 0.6 < wa / max(wb, 1e-6) < 1.7:
        return None
    support = sum(len(l[2]) for l in (a1, a2, b1, b2))
    return support, {"ua": ua, "ub": ub, "ao": ao, "ai": ai, "bo": bo, "bi": bi, "outer": outer, "inner": inner}


def _at(line_o, line_i, p, v, cm, band):
    """The picture point `cm` from the ruler's outer edge, on the line through p across the arm."""
    o, i = _cross(line_o, (p, v, None)), _cross(line_i, (p, v, None))
    return o + (i - o) * (cm - band[0]) / (band[1] - band[0])


def _dark(gray, pts):
    """How dark the picture is at each point against its surroundings, 0 to 1. pts: positions x samples x 2."""
    m = pts.astype(np.float32)
    v = cv2.remap(gray, m[..., 0], m[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0).mean(1)
    inside = ((m[..., 0] > 1) & (m[..., 1] > 1) & (m[..., 0] < gray.shape[1] - 2) & (m[..., 1] < gray.shape[0] - 2)).all(1)
    return v, inside


def _marks(gray, c, arm, side):
    """Number the long marks of one arm from the corner outwards: {k: picture point}."""
    o, i, u, v = (c["ao"], c["ai"], c["ua"], c["ub"]) if arm == "a" else (c["bo"], c["bi"], c["ub"], c["ua"])
    start, step = c["outer"], 0.5
    at_cm = lambda t, cm: _at(o, i, start + u * t, v, cm, side.band)
    n = int(1.2 * max(gray.shape) / step)
    ts = np.arange(-int(150 / step), n) * step
    # Both lines are straight, so two points of each `cm` line are enough to have all of them.
    base = {cm: np.array([at_cm(t, cm) for t in (0.0, 1000.0)]) for cm in np.linspace(*side.long, 5)}
    pts = np.stack([b[0] + np.outer(ts / 1000.0, b[1] - b[0]) for b in base.values()], 1)
    val, ok = _dark(gray, pts)
    cm = np.linalg.norm(at_cm(0.0, 1.0) - at_cm(0.0, 0.0))  # one centimetre across, at the corner
    pitch = side.step * cm
    win = int(1.1 * pitch / step) | 1
    bg = cv2.blur(cv2.dilate(val.astype(np.float32)[None], np.ones((1, win // 2 | 1))), (win, 1))[0]
    dark = np.where(ok, np.clip(1 - val / np.maximum(bg, 30), 0, 1), 0)
    line = np.array([at_cm(t, np.mean(side.long)) for t in (0.0, 1000.0)])
    found, k, t, misses = {}, 2, (2 * side.step - side.band[0]) * cm, 0
    while misses < 6 and t < ts[-1]:
        lo, hi = np.searchsorted(ts, [t - 0.22 * pitch, t + 0.22 * pitch])
        if hi - lo < 5:
            break
        w = dark[lo:hi]  # zero outside the picture: the first marks may be cut off
        j = int(w.argmax())
        if w[j] > 0.16:
            r = max(2, int(0.05 * pitch / step))
            s = slice(max(0, j - r), j + r + 1)
            at = float((ts[lo:hi][s] * w[s]).sum() / w[s].sum())
            found[k] = at
            misses = 0
        else:
            at = t
            misses += 1
        ks = sorted(found)[-4:]  # the next step: from the last marks, so the camera's tilt is followed
        if len(ks) >= 2:
            steps = [(found[b] - found[a]) / (b - a) for a, b in zip(ks, ks[1:])]
            pitch = float(np.median(steps)) if len(ks) < 4 else steps[-1] * 0.5 + float(np.median(steps)) * 0.5
        k, t = k + 1, at + pitch
    return {k: line[0] + (line[1] - line[0]) * at / 1000.0 for k, at in found.items()}


def _apply(h, p):
    q = np.c_[p, np.ones(len(p))] @ h.T
    return q[:, :2] / q[:, 2:]


def _solve(img, world, axis, weight):
    """Homography picture -> centimetres by damped least squares. axis 0/1: only that coordinate is known; 2: both."""
    c, s = img.mean(0), np.abs(img - img.mean(0)).max()
    n = (img - c) / s
    both = axis == 2
    h = cv2.findHomography(n[both].astype(np.float64), world[both].astype(np.float64), cv2.RANSAC, 0.15)[0]
    if h is None:
        raise NoScale("the marks do not lie on one flat ruler")
    p = (h / h[2, 2]).ravel()[:8]

    def res(p):
        e = _apply(np.append(p, 1).reshape(3, 3), n) - world
        e[axis == 0, 1] = 0
        e[axis == 1, 0] = 0
        return e

    lam = 1e-3
    for _ in range(60):
        e = res(p)
        r = np.linalg.norm(e, axis=1)
        w = weight * np.where(r < 0.02, 1.0, 0.02 / np.maximum(r, 1e-9))  # a stray mark must not pull the scale
        sw = np.repeat(np.sqrt(w), 2)
        j = np.stack([((res(p + d) - e).ravel() / 1e-6) for d in np.eye(8) * 1e-6], 1) * sw[:, None]
        g = e.ravel() * sw
        a = j.T @ j
        q = p - np.linalg.solve(a + lam * np.diag(np.diag(a) + 1e-12), j.T @ g)
        if (np.linalg.norm(res(q), axis=1) ** 2 * w).sum() < (r ** 2 * w).sum():
            done = np.abs(q - p).max() < 1e-9
            p, lam = q, lam / 3
            if done:
                break
        else:
            lam *= 5
            if lam > 1e8:
                break
    t = np.array([[1 / s, 0, -c[0] / s], [0, 1 / s, -c[1] / s], [0, 0, 1.0]])
    m = np.append(p, 1).reshape(3, 3) @ t
    return m / m[2, 2], np.linalg.norm(res(p), axis=1)


class Scale:
    """A photograph whose ruler was read. `h` turns picture points into centimetres on the table."""

    bust = False  # read from the scale on the necklace bust (ruler_bust.py)

    def __init__(self, h, ea, eb, marks, error_mm, px_per_mm):
        self.h, self.ea, self.eb, self.marks, self.error_mm, self.px_per_mm = h, ea, eb, marks, error_mm, px_per_mm

    def mm(self, pts):
        return _apply(self.h, np.asarray(pts, float).reshape(-1, 2)) * 10

    def px(self, pts_mm):
        return _apply(np.linalg.inv(self.h), np.asarray(pts_mm, float).reshape(-1, 2) / 10)


def read(im):
    """Find the ruler in a BGR picture and return its Scale, or raise NoScale with the reason."""
    c = _corner(im)
    gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
    marks = {arm: _marks(gray, c, arm, CM) for arm in "ab"}
    try:
        return _read(gray, c, marks, CM)
    except NoScale as e:
        try:
            return _read(gray, c, {arm: _marks(gray, c, arm, INCH) for arm in "ab"}, INCH)
        except NoScale:
            e.seen = max(map(len, marks.values())) >= 10  # fewer are found on a red bag or a pattern too
            raise e from None


def _read(gray, c, marks, side):
    near = lambda u: np.eye(2)[int(abs(u[1]) > abs(u[0]))] * (1 if u[int(abs(u[1]) > abs(u[0]))] > 0 else -1)
    ea, eb = near(c["ua"]), near(c["ub"])  # the straightened picture stands the way the photograph does
    if abs(ea @ eb) > 0.5:
        raise NoScale("the ruler lies at too steep an angle")
    img, world, axis, weight = [], [], [], []
    for arm, (u, v, o, i) in {"a": (ea, eb, c["ao"], c["ai"]), "b": (eb, ea, c["bo"], c["bi"])}.items():
        m = marks[arm]
        if len(m) < 4:
            raise NoScale(f"only {len(m)} long marks could be read on one side of the ruler")
        for k, p in m.items():
            img.append(p), world.append(k * side.step * u + np.mean(side.long) * v), axis.append(2), weight.append(1.0)
        for (_, _, ins), cm in zip((o, i), side.band):
            some = ins[np.linspace(0, len(ins) - 1, 40).astype(int)]
            for p in some:
                img.append(p), world.append(cm * v), axis.append(int(np.argmax(np.abs(v)))), weight.append(0.25)
    img, world, axis, weight = np.array(img), np.array(world), np.array(axis), np.array(weight)
    h, err = _solve(img, world, axis, weight)
    good = (err * 10 < MAX_ERROR_MM) | (axis != 2)
    n_bad = int((~good).sum())
    if n_bad > max(1, 0.15 * (axis == 2).sum()):
        raise NoScale("the marks do not agree with each other")
    if n_bad:
        h, err = _solve(img[good], world[good], axis[good], weight[good])
        axis = axis[good]
    e = err[axis == 2] * 10
    if e.max() > MAX_ERROR_MM or np.sqrt((e ** 2).mean()) > 0.3:
        raise NoScale("the marks do not agree with each other")
    band = err[axis != 2] * 10
    if np.percentile(band, 80) > 0.6:
        raise NoScale("the red band does not measure 1 cm")
    s = Scale(h, ea, eb, marks, float(e.max()), 0.0)
    at = (ea + eb) * 80.0  # a point on the table inside the L, in mm
    s.px_per_mm = float(np.sqrt(abs(np.linalg.det(np.diff(s.px([at, at + [1, 0], at, at + [0, 1]]), axis=0)[[0, 2]]))))
    _half_marks(gray, s, side)
    return s


def _half_marks(gray, s, side):
    """The short marks must stand exactly half way, and must stop short of the band: that is what makes a step the right one."""
    seen = short = total = 0
    for arm, (u, v) in {"a": (s.ea, s.eb), "b": (s.eb, s.ea)}.items():
        ks = sorted(s.marks[arm])
        for k in range(ks[0], ks[-1]):
            row = lambda at, zone: s.px([(at * side.step * u + x * v) * 10 for x in np.linspace(*zone, 9)])
            val, ok = _dark(gray, np.stack([row(k + d, z) for z in (side.all, side.long) for d in (0.5 - side.clear, 0.47, 0.5, 0.53, 0.5 + side.clear)]))
            if not ok.all():
                continue
            total += 1
            a, l = val[:5], val[5:]
            seen += a[1:4].min() < 0.88 * min(a[0], a[4])
            short += l[1:4].min() > 0.80 * min(l[0], l[4])
    if total < 6 or seen < 0.6 * total or short < 0.6 * total:
        raise NoScale("the short marks are not where they should be")
