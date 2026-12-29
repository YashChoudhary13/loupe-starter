#!/usr/bin/env python3
"""The size picture (D241, the owner's look of 29 Dec 2026): a centimetre scale on the left and below, the piece alone in its
corner at true size, a faded ₹10 coin behind it, the dimensions in words. The piece comes drawn on pure white (ruler_job.py draw).
"""
import math
import os
import re
import shutil
import subprocess
import sys
import time

import numpy as np
from PIL import Image, ImageChops, ImageDraw

from ruler_graph import PLAIN, _font, _mm

SIDE, Z = 1200, 2  # pixels of the picture; it is drawn at twice the size, for smooth lines
COIN = 2.7         # centimetres across the ₹10 coin
STEPS = (4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35)  # how long the scale may be
GROUND, INK, GUIDE, FADED = (246, 246, 246), (38, 38, 38), (90, 90, 90), (219, 219, 215)
STRETCH = 1.10  # the drawn piece may differ this much from the measured proportions, which are a few percent off themselves
SLIM = 1.15     # the same for a piece over four times as long as wide: there one millimetre of width is a tenth already


SHOW = """A technical product photograph for a size chart. Image 1 is a phone photo of the real piece. Show ONLY {what}.
It must be THIS piece, not a similar one: the same number of stones, the same cuts, the same number of claws in the same places, the same joins and gaps, the same tilt of each part as it hangs. Add nothing that the photo does not show: no extra ring, bail, loop or bead. Leave out the chain and the link where the chain joins.
Proportions are measured on the real piece: it is {ratio:.2f} times as high as it is wide. Keep the size of its parts against each other as in the photo.
Clean it up as a studio picture: polished metal in the colour it has in the photo, clear bright stones in their own colour, sharp everywhere, without the phone photo's colour cast, flare and blur. Seen straight from the front, no perspective.
Background: perfectly even pure white, #FFFFFF, everywhere, also inside loops and gaps. No shadow, no reflection, no surface, no glow, no gradient. Clear and white stones, pearls and silver-tone metal keep crisp grey facets and thin darker edges so that they stand out from the white.
The whole piece is in the frame, centred, and fills about 75% of it. No text, no lines, no ruler, no coin, no blue or black pen marks."""
AGAIN = """
Image 2 is an earlier try at this picture. Keep everything in it that is right and correct only this: {wrong}"""


def imagine(d, n, prompt, images, out):
    """One picture from the image model, on the first ChatGPT seat that takes it: the enhance skill's own seats and settings."""
    sys.path.insert(0, os.path.expanduser("~/.claude/skills/enhance"))
    import enhance
    env, why = {k: v for k, v in os.environ.items() if k != "AGENT_SECRET"}, ""
    cmd = ["codex", "exec", *enhance.CODEX_LEAN, "-s", "workspace-write", "--skip-git-repo-check", "--ephemeral", *(a for i in images for a in ("-i", i)), "-C", d]
    for _, seat in enhance.codex_order(int(n)):
        began = time.time()
        r = subprocess.run(cmd, input=enhance.CODEX_ASK.format(out=os.path.basename(out), prompt=prompt), text=True, capture_output=True, env={**env, **seat}, timeout=300)
        said = r.stdout + r.stderr
        if not os.path.exists(out):
            found = enhance.codex_pickup(said, seat.get("CODEX_HOME") or os.path.expanduser("~/.codex"), began)
            if found:
                shutil.copyfile(found, out)
        if os.path.exists(out):
            return
        why = (re.findall(r"^ERROR: (.+)$", said, re.M) or [said.strip()[-200:]])[-1]
        if not any(k in why for k in ("out of credits", "usage limit", "not supported", "model_not_found")):
            break
    raise ValueError(f"no picture came: {why}")


def cm(mm):
    """As Loupe rounds it: 9.3 mm is 0.95 cm, 20.5 mm is 2.1 cm."""
    v = float(_mm(mm))
    return f"{v / 10:.2f}" if v % 1 else f"{v / 10:.1f}"


def piece(white):
    """The drawn piece without the white round it."""
    ys, xs = np.where(np.asarray(white.convert("RGB")).min(2) < 242)
    if len(xs) < 400:
        raise ValueError("nothing is drawn on it")
    if xs.min() < 3 or ys.min() < 3 or xs.max() > white.width - 4 or ys.max() > white.height - 4:
        raise ValueError("the ground is not white, or the piece is cut off at the edge")
    return white.convert("RGB").crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))


def fits(p, gh, gw):
    """Is it drawn in the measured proportions? None, or what is wrong, in words the image model understands."""
    drawn, real = p.height / p.width, gh / gw
    most = SLIM if max(real, 1 / real) > 4 else STRETCH
    if 1 / most < drawn / real < most:
        return None
    return f"it is drawn {drawn:.2f} times as high as it is wide; it must be {real:.2f} times as high as it is wide"


def coin(n):
    """The ₹10 coin as a faint drawing, n pixels across: its two rings, its value, plain leaves; no emblem."""
    c, r, w = Image.new("L", (n, n)), n / 2, max(2, round(n * 0.008))
    d = ImageDraw.Draw(c)
    for q, t in ((0.995, 1.6), (0.90, 1), (0.66, 1.4)):
        d.ellipse((r - q * r, r - q * r, r + q * r, r + q * r), outline=255, width=round(w * t))
    for i in range(72):
        x, y, e = r + 0.947 * r * math.cos(i * math.pi / 36), r + 0.947 * r * math.sin(i * math.pi / 36), 0.014 * r
        d.ellipse((x - e, y - e, x + e, y + e), fill=255)
    for side in (0, math.pi):  # a sprig on either side
        d.line([(r + 0.78 * r * math.cos(side + v / 100), r + 0.78 * r * math.sin(side + v / 100)) for v in range(-100, 101)], fill=255, width=w)
        for j in (*range(-6, 0), *range(1, 7)):
            t, way = side + j * 0.155, 1 if j > 0 else -1
            x, y = r + 0.78 * r * math.cos(t), r + 0.78 * r * math.sin(t)
            for turn in (0.75, -0.75):
                g, leaf = t + way * (math.pi / 2 + turn), []
                for u in (2 * math.pi * i / 24 for i in range(24)):
                    e, o = 0.052 * (1 + math.cos(u)), 0.020 * math.sin(u)
                    leaf.append((x + r * (e * math.cos(g) - o * math.sin(g)), y + r * (e * math.sin(g) + o * math.cos(g))))
                d.polygon(leaf, fill=255)
    d.text((r, r * 0.80), "₹", font=_font(n * 0.20), fill=255, anchor="mm")
    d.text((r, r * 1.20), "10", font=_font(n * 0.23), fill=255, anchor="mm")
    return c


def chart(p, gh, gw, long=""):
    """`p` is piece()'s answer, gh and gw its real millimetres, `long` the line about the length of what it hangs on."""
    h, w = gh / 10, gw / 10
    above = next((n for n in STEPS if n >= w + 0.3 and n >= h + COIN + 0.25), None)  # the coin over the piece, or beside a tall one
    beside = next((n for n in STEPS if n >= h + 0.2 and n >= w + COIN + 0.4), None)
    if not (above or beside):
        raise ValueError("the piece is too large for a size picture")
    over = bool(above) and (not beside or above <= beside + 1)
    n = above if over else beside
    k, x0, y0, lw = 770 * Z / n, 235 * Z, 930 * Z, round(2.2 * Z)
    im = Image.new("RGB", (SIDE * Z, SIDE * Z), GROUND)
    d = ImageDraw.Draw(im)
    wide = round(COIN * k)
    at = (x0 + 0.04 * k, y0 - (h + 0.12) * k - wide) if over else (x0 + (w + 0.3) * k, y0 - wide - 0.04 * k)
    im.paste(Image.new("RGB", (wide, wide), FADED), (round(at[0]), round(at[1])), coin(wide))

    # White times the ground is the ground: nothing is cut out, so nothing can be eaten away.
    size = max(1, round(w * k)), max(1, round(h * k))
    q, at = p.resize(size, Image.LANCZOS), (round(x0 + lw / 2), round(y0 - h * k - lw / 2))
    solid = Image.fromarray(((255 - np.asarray(q).min(2).astype(int)) * 12).clip(0, 255).astype(np.uint8))
    im.paste(ImageChops.multiply(q, Image.new("RGB", size, GROUND)), at, solid)

    def dots(ax, ay, bx, by):
        steps, e = max(1, int(math.hypot(bx - ax, by - ay) / (5 * Z))), 0.95 * Z
        for i in range(steps + 1):
            x, y = ax + (bx - ax) * i / steps, ay + (by - ay) * i / steps
            d.ellipse((x - e, y - e, x + e, y + e), fill=GUIDE)

    dots(x0 + w * k, y0 - h * k - 0.18 * k, x0 + w * k, y0)
    dots(x0, y0 - h * k, x0 + w * k + 0.18 * k, y0 - h * k)
    f = _font(27 * Z, PLAIN)
    d.line((x0, y0 - n * k - lw / 2, x0, y0 + lw / 2), fill=INK, width=lw)
    d.line((x0 - lw / 2, y0, x0 + n * k + lw / 2, y0), fill=INK, width=lw)
    for i in range(0, n * 10 + 1, 1 if n <= 12 else 5):
        t, v, g = (36 if i % 10 == 0 else 24 if i % 5 == 0 else 13) * Z, i * k / 10, lw if i % 10 == 0 else round(1.5 * Z)
        d.line((x0 - t, y0 - v, x0, y0 - v), fill=INK, width=g)
        d.line((x0 + v, y0, x0 + v, y0 + t), fill=INK, width=g)
        if i % (10 if n <= 12 else 50) == 0:
            d.text((x0 - 47 * Z, y0 - v), str(i // 10), font=f, fill=INK, anchor="rm")
            d.text((x0 + v, y0 + 45 * Z), str(i // 10), font=f, fill=INK, anchor="mt")
    d.text((x0 - 47 * Z, y0 + 44 * Z), "Cm", font=f, fill=INK, anchor="rt")
    y = 1062 if long else 1080
    d.text((60 * Z, y * Z), f"Dimensions : {cm(gh)} cm x {cm(gw)} cm", font=_font(42 * Z, PLAIN), fill=(20, 20, 20), anchor="lm")
    if long:
        d.text((60 * Z, 1112 * Z), long, font=_font(32 * Z, PLAIN), fill=(20, 20, 20), anchor="lm")
    d.text((60 * Z, (1160 if long else 1144) * Z), "Height x width. Sizes are approximate.", font=_font(23 * Z, PLAIN), fill=(130, 130, 130), anchor="lm")
    return im.resize((SIDE, SIDE), Image.LANCZOS)
