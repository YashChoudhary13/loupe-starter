#!/usr/bin/env python3
"""A drawn ruler and drawn pieces of known size, photographed by a pretend camera. python3 test_ruler.py [cases]"""
import math
import sys
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

import ruler
import ruler_bust
import ruler_measure as rm

P = 14  # pixels to the millimetre of the drawing
W, H = 250, 340  # the table, mm; the ruler's outer corner lies at (20, 320)
X0, Y0 = 20, 320
CROSS = (30.0, 21.0)  # height, width
CHAIN_R = 48.0


def drawing(rng, table="white", inch=False, unit=10.0):
    """`inch`: the ruler's other side. `unit`: its millimetres to the centimetre; not 10 is a ruler that lies."""
    base = {"white": (226, 230, 232), "velvet": (74, 72, 72), "grey": (150, 152, 150)}[table]
    im = np.full((H * P, W * P, 3), base, np.uint8)
    rough = {"white": 1.2, "velvet": 5, "grey": 2}[table]
    n = cv2.resize(rng.normal(0, rough, (H * 4, W * 4)).astype(np.float32), (W * P, H * P))
    im = np.clip(im + n[..., None], 0, 255).astype(np.uint8)
    pt = lambda x, y: (int((X0 + x) * P), int((Y0 - y) * P))
    box = lambda x0, y0, x1, y1, col: cv2.rectangle(im, pt(x0, y1), pt(x1, y0), col, -1)
    long_, short = 300, 150
    for col, a, b in (((236, 240, 240), 0, 35.3), ((38, 30, 205), 15.4, 25.35)):
        box(a, a, b, long_, col), box(a, a, short, b, col)
    for k in np.arange(1, 95):
        for arm, end in ((0, long_), (1, short)):
            at, tip = (k * 25.4 / 8, 13.4 if k % 8 == 0 else 11.4 if k % 4 == 0 else 8.7) if inch else (k * unit / 2, 12.8 if k % 2 == 0 else 10.2)
            if at < 13 or at > end - 2:
                continue
            q = ((1.5, at), (tip, at)) if arm == 0 else ((at, 1.5), (at, tip))
            cv2.line(im, pt(*q[0]), pt(*q[1]), (30, 25, 25), int(0.5 * P))
    for k in range(2, 30, 2):
        cv2.putText(im, str(k), pt(17, k * 10 - 3), 0, P / 5, (240, 240, 240), P // 3)
        if k * 10 < short:
            cv2.putText(im, str(k), pt(k * 10 - 3, 17), 0, P / 5, (240, 240, 240), P // 3)
    # A gold cross 30 x 21 mm at (100, 75) and a ring of gold links, radius 48 mm, at (100, 180).
    gold, dark = (70, 165, 205), (30, 80, 110)
    for col, g in ((dark, 0), (gold, 0.35)):
        box(100 - 2.5 + g, 75 - 15 + g, 100 + 2.5 - g, 75 + 15 - g, col), box(100 - 10.5 + g, 78 - 2.5 + g, 100 + 10.5 - g, 78 + 2.5 - g, col)
    n = 150
    for i in range(n):
        a = 2 * math.pi * i / n
        c = pt(100 + CHAIN_R * math.cos(a), 180 + CHAIN_R * math.sin(a))
        cv2.ellipse(im, c, (int(1.25 * P), int((0.75 if i % 2 else 0.35) * P)), 90 - math.degrees(a), 0, 360, gold if i % 3 else dark, int(0.38 * P))
    return im


def photograph(im, rng, tilt, turn, size=(1800, 2400), corner=0):
    """A pinhole camera about 40 cm up, tilted and turned; `corner` turns the whole desk by quarter turns."""
    w, h = size
    f = 1.35 * h * rng.uniform(0.75, 1.1)
    ax, ay = np.radians(rng.uniform(-tilt, tilt, 2))
    az = math.radians(rng.uniform(-turn, turn) + 90 * corner)
    rx = np.array([[1, 0, 0], [0, math.cos(ax), -math.sin(ax)], [0, math.sin(ax), math.cos(ax)]])
    ry = np.array([[math.cos(ay), 0, math.sin(ay)], [0, 1, 0], [-math.sin(ay), 0, math.cos(ay)]])
    rz = np.array([[math.cos(az), -math.sin(az), 0], [math.sin(az), math.cos(az), 0], [0, 0, 1]])
    r = rx @ ry @ rz
    far = f * (290 if corner % 2 == 0 else 380) / h
    t = np.array([rng.uniform(-12, 12), rng.uniform(-12, 12), far])
    k = np.array([[f, 0, w / 2], [0, f, h / 2], [0, 0, 1]])
    m = k @ np.c_[r[:, 0], r[:, 1], t] @ np.array([[1 / P, 0, -W / 2 + 10], [0, 1 / P, -H / 2 - 10], [0, 0, 1]])
    out = cv2.warpPerspective(im, m, (w, h), flags=cv2.INTER_AREA, borderValue=(40, 38, 36))
    light = cv2.resize(rng.uniform(0.75, 1.1, (3, 3)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
    out = out * light[..., None]
    for _ in range(rng.integers(0, 3)):  # the flash on the plastic
        g = np.zeros((h, w), np.float32)
        q = m @ np.array([(X0 + rng.uniform(3, 30)) * P, (Y0 - rng.uniform(30, 250)) * P, 1])
        cv2.circle(g, (int(q[0] / q[2]), int(q[1] / q[2])), int(rng.uniform(15, 45)), 1, -1)
        out = out + (cv2.GaussianBlur(g, (0, 0), 7) * 230)[..., None]
    out = cv2.GaussianBlur(np.clip(out, 0, 255), (0, 0), rng.uniform(0.5, 1.3)) + rng.normal(0, 3, (h, w, 3))
    out = cv2.imdecode(cv2.imencode(".jpg", np.clip(out, 0, 255).astype(np.uint8), [1, 85])[1], 1)
    return out, m


def case(seed):
    rng = np.random.default_rng(seed)
    table = ("white", "velvet", "grey")[seed % 3]
    corner = seed % 4
    im, m = photograph(drawing(rng, table, inch=seed % 5 in (1, 3)), rng, tilt=14, turn=14, corner=corner, size=(1800, 2400) if corner % 2 == 0 else (3200, 2400))
    try:
        s = ruler.read(im)
    except ruler.NoScale as why:
        return seed, table, str(why), None, None, None
    # A box for the drawn cross as Claude would give it: tight, but up to 0.7 mm loose; turned by quarter turns with the desk.
    sheet = rm.Sheet(im, s)
    on = lambda x, y: (s.mm(cv2.perspectiveTransform(np.array([[[(X0 + x) * P, (Y0 - y) * P]]], float), m)[0]) - sheet.lo)[0]
    c = np.array([on(100 + dx, 75 + dy) for dx in (-10.5, 10.5) for dy in (-15, 15)])
    box = np.r_[c.min(0), c.max(0)] + rng.uniform(-0.7, 0.7, 4)
    got, why = rm.outline(sheet, box)
    size = None if got is None else tuple(sorted(got[:2], reverse=True))
    a = np.linspace(0, 2 * math.pi, 15)
    ring, why2 = rm.follow(sheet, [on(100 + CHAIN_R * math.cos(t), 180 + CHAIN_R * math.sin(t)) + rng.normal(0, 0.7, 2) for t in a])
    return seed, table, "", size, None if ring is None else ring[0], why or why2


def bust(tilt, turn=0.0, chain=False):
    """A necklace bust with the scale down its shoulder and the cross on its chest: (picture, drawing mm -> pixels). `chain`: one that runs over the marks."""
    im = np.full((160 * P, 130 * P, 3), (196, 200, 203), np.uint8)
    im = np.clip(im + np.random.default_rng(5).normal(0, 4, im.shape), 0, 255).astype(np.uint8)
    pt = lambda x, y: (int(x * P), int(y * P))
    for k in range(19):
        y = 30 + 5 * k
        if k % 2 == 0:
            cv2.line(im, pt(29.2, y), pt(30.8, y), (150, 70, 40), int(1.1 * P))
            cv2.putText(im, str(k // 2), pt(33, y + 1.5), 0, P / 9, (150, 70, 40), P // 4)
        else:
            cv2.circle(im, pt(30.3, y), int(0.7 * P), (35, 33, 33), -1)
    gold, dark = (70, 165, 205), (30, 80, 110)
    for i in range(60 if chain else 0):
        cv2.ellipse(im, pt(18 + i / 2, 72 - 1.1 * i), (int(1.4 * P), int(0.9 * P)), 45 * (i % 2), 0, 360, dark if i % 2 else gold, -1)
    for col, g in ((dark, 0), (gold, 0.35)):
        for w, h in ((2.5, 15), (10.5, 2.5)):
            cv2.rectangle(im, pt(80 - w + g, 85 - h + g), pt(80 + w - g, 85 + h - g), col, -1)
    a, b, f, far = math.radians(tilt), math.radians(turn), 1700, 190
    r = np.array([[math.cos(b), -math.sin(b), 0], [math.sin(b), math.cos(b), 0], [0, 0, 1]])
    r = np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]]) @ r
    m = np.array([[f, 0, 600], [0, f, 800], [0, 0, 1.0]]) @ np.c_[r[:, 0], r[:, 1], [0, 0, far]] @ np.array([[1, 0, -65], [0, 1, -80], [0, 0, 1.0]])
    return cv2.GaussianBlur(cv2.warpPerspective(im, m @ np.diag([1 / P, 1 / P, 1]), (1200, 1600), flags=cv2.INTER_AREA, borderValue=(60, 60, 60)), (0, 0), 0.8), m


def on_bust(m, scale, lo=(0, 0)):
    """The cross's corners in the sheet's millimetres."""
    c = scale.mm(cv2.perspectiveTransform(np.array([[[80 + dx, 85 + dy] for dx in (-10.5, 10.5) for dy in (-15, 15)]], float), m)[0]) - lo
    return np.r_[c.min(0), c.max(0)]


def main(n):
    for tilt, chain in ((-12, False), (0, False), (12, False), (0, True), (12, True)):
        im, m = bust(tilt, chain=chain)
        s = ruler_bust.read(im)
        b = on_bust(m, s)
        h, w = (b[3] - b[1]) / ruler_bust.NEARER, (b[2] - b[0]) / ruler_bust.NEARER
        print(f"on the bust, tilted {tilt}{', a chain over the marks' if chain else ''}: {h:.1f} x {w:.1f} mm")
        assert s.bust and abs(h / CROSS[0] - 1) < 0.03 and abs(w / CROSS[1] - 1) < 0.03
    im = cv2.copyMakeBorder(bust(0)[0], 0, 2200, 0, 0, cv2.BORDER_REPLICATE)  # a tall photograph: its foot is on the sheet too
    assert rm.Sheet(im, ruler_bust.read(im)).size[1] > 400
    rng = np.random.default_rng(0)
    for name, im in {"a bare table": photograph(np.full((H * P, W * P, 3), 210, np.uint8), rng, 5, 5)[0],
                     "a ruler with a wrong step": photograph(drawing(rng, unit=9.0), rng, 5, 5)[0]}.items():
        for reader in (ruler.read, ruler_bust.read):
            try:
                reader(im)
                raise AssertionError(f"{name} gave a scale")
            except ruler.NoScale as why:
                print(f"{name}: no scale ({why})")
    with ProcessPoolExecutor(6) as ex:
        rows = list(ex.map(case, range(n)))
    read = [r for r in rows if not r[2]]
    sized = [r for r in read if r[3]]
    e = np.array([max(abs(r[3][0] - CROSS[0]), abs(r[3][1] - CROSS[1])) for r in sized])
    true = 2 * math.pi * CHAIN_R
    ch = np.array([r[4] / true - 1 for r in read if r[4]])
    print("inch side:", *(f"{r[3][0]:.1f} x {r[3][1]:.1f}" for r in sized if r[0] % 5 in (1, 3)))
    assert sum(r[0] % 5 in (1, 3) for r in sized) >= 0.25 * n
    print(f"{n} photographs: ruler read on {len(read)}, cross measured on {len(sized)}, chain on {len(ch)}")
    print(f"cross {CROSS[0]:.0f} x {CROSS[1]:.0f} mm: worst side off by {e.mean():.2f} mm on average, {e.max():.2f} at most")
    print(f"chain {true:.0f} mm: off by {100 * np.abs(ch).mean():.1f}% on average, {100 * np.abs(ch).max():.1f}% at most")
    for r in rows:
        if r[2] or not r[3] or not r[4]:
            print("  left blank:", r[0], r[1], r[2] or r[5])
    assert len(read) >= 0.8 * n and e.max() < 0.8 and np.abs(ch).max() < 0.03
    print("ok")


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 24)
