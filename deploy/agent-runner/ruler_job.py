#!/usr/bin/env python3
"""The size work of one Enhance job (D241). agent-runner.sh calls the first five, Claude sessions the others.

  ruler_job.py gather  <job folder>   the whole batch: which photographs have a ruler; "ask" when there may be pairs
  ruler_job.py pairs   <job folder>   send the pairs Claude found (pairs/pairs.json); Loupe takes the ruler photographs out of this pass
  ruler_job.py prepare <job folder>   this pass: straighten what has a ruler, cut the ruler out of the photograph that will be
                                      enhanced; prints how many pieces there are to measure
  ruler_job.py send    <job folder>   post the sizes, and undo the pairs that were two different pieces
  ruler_job.py look    <sizes folder> <number> <x0> <y0> <x1> <y1>   a window of a sheet, enlarged, with a millimetre grid
  ruler_job.py measure <sizes folder>                                measure what parts.json names
  ruler_job.py approve <sizes folder>                                every picture was looked at: these sizes may go to Loupe
  ruler_job.py draw    <job folder>                                  the approved pieces: each drawn alone on white by the image
                                                                     model, then set on the scale; prints how many to look at
  ruler_job.py redraw  <sizes folder> <number> "<what is wrong>"     correct one drawing, twice at most
  ruler_job.py keep    <sizes folder> <number> ...                   these were looked at and are right

Nothing here can hold a photograph back: without a ruler, or on any doubt, a photograph is enhanced as always and has no size.
A size counts only once the session approved it, and a pair only once the session said `"same": true`.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
from PIL import Image

import ruler
import ruler_bust
import ruler_chart
import ruler_draw as sheets
import ruler_graph as paper
from ruler_measure import Sheet, follow, outline

PICTURES = (".jpg", ".jpeg", ".png", ".webp")
RUNNER = os.environ.get("RUNNER_NAME", "canada-1")
NAME = re.compile(r"[a-z][a-z -]{0,23}")


def load(path):
    im = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR)  # turned upright by its EXIF
    if im is None:
        raise ValueError(f"{os.path.basename(path)} cannot be read")
    return im


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, data):
    with open(path + ".tmp", "w") as f:
        json.dump(data, f, indent=1)
    os.replace(path + ".tmp", path)


def call(path, body=None, form=None):
    if form is None:
        data, kind = json.dumps(body).encode(), "application/json"
    else:
        mark = uuid.uuid4().hex
        data, kind = b"", f"multipart/form-data; boundary={mark}"
        for k, v in form.items():
            name = f'form-data; name="{k}"' + ('; filename="size.jpg"\r\nContent-Type: image/jpeg' if isinstance(v, bytes) else "")
            data += f"--{mark}\r\nContent-Disposition: {name}\r\n\r\n".encode() + (v if isinstance(v, bytes) else v.encode()) + b"\r\n"
        data += f"--{mark}--\r\n".encode()
    req = urllib.request.Request(os.environ["LOUPE_BASE_URL"] + path, data=data, headers={
        "Authorization": f"Bearer {os.environ['AGENT_SECRET']}", "Content-Type": kind, "User-Agent": "qimati-agent-runner"})
    for wait in (3, 15, None):  # Loupe restarts for a few seconds when it is released; every call here may be repeated
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code < 500 or wait is None:
                raise RuntimeError(f"{path}: HTTP {e.code} {e.read().decode(errors='replace')[:300]}") from None
        except (OSError, ValueError):
            if wait is None:
                raise
        time.sleep(wait)


def fetch(url, dest):
    if not (os.path.exists(dest) and os.path.getsize(dest) > 0):
        req = urllib.request.Request(url, headers={"User-Agent": "qimati-agent-runner"})
        with urllib.request.urlopen(req, timeout=120) as r, open(dest + ".part", "wb") as f:
            f.write(r.read())
        os.replace(dest + ".part", dest)


def taken_at(path):
    """When the camera took it; WhatsApp strips that."""
    try:
        with Image.open(path) as im:
            return im.getexif().get_ifd(0x8769).get(36867) or ""
    except Exception:
        return ""


def natural(name):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name)]


def read_scale(im):
    """The scale of a photograph: the L-shaped ruler on the table, or the marks on the necklace bust."""
    try:
        return ruler.read(im)
    except ruler.NoScale as e:
        if not e.seen:
            try:
                return ruler_bust.read(im)
            except ruler.NoScale:
                pass
        raise


def inside(im, scale):
    """The photograph of the table inside the L, without the ruler, as sharp as it was taken and as far as it goes."""
    if scale.bust:
        return im
    s = Sheet(im, scale, reach=700)
    return s.crop(0.5 if s.lo[0] > 0 else 0, 0.5 if s.lo[1] > 0 else 0, s.size[0] - (0.5 if s.lo[0] < 0 else 0), s.size[1] - (0.5 if s.lo[1] < 0 else 0),
                  min(scale.px_per_mm, 1.25 * max(im.shape) / max(s.size)))


def cut(path, kept, im, scale):
    """Replace the photograph that will be enhanced by the table inside the L; the original stays at `kept`."""
    if not os.path.exists(kept):
        shutil.copyfile(path, kept + ".part")
        os.replace(kept + ".part", kept)
    with Image.open(kept) as o:
        kind, colours = "JPEG" if o.format == "MPO" else o.format, o.info.get("icc_profile")
    sheets._pil(inside(im, scale)).save(path + ".part", kind, quality=96, icc_profile=colours)
    os.replace(path + ".part", path)


# ------------------------------------------------------------------------------------------------ pairs

def gather(folder):
    job = read_json(os.path.join(folder, "job.json"))
    photos = call("/api/agent/rulers", {"action": "photos", "runner": RUNNER, "job_id": job["id"]})["photos"]
    with ThreadPoolExecutor(4) as ex:
        list(ex.map(lambda p: fetch(p["url"], os.path.join(folder, p["filename"])), photos))

    def one(p):
        kept = os.path.join(folder, "sizes", "from", p["filename"])  # an earlier pass cut its ruler out already
        path = kept if os.path.exists(kept) else os.path.join(folder, p["filename"])
        try:
            im = load(path)
        except ValueError:
            return None
        try:
            im, has = inside(im, read_scale(im)), True
        except ruler.NoScale as e:
            has = e.seen
        f = 460 / max(im.shape[:2])
        return {**p, "ruler": has, "tile": cv2.resize(im, None, fx=f, fy=f, interpolation=cv2.INTER_AREA) if f < 1 else im, "at": taken_at(path)}

    with ThreadPoolExecutor(3) as ex:
        found = [f for f in ex.map(one, photos) if f]
    found.sort(key=(lambda f: (f["at"], natural(f["filename"]))) if all(f["at"] for f in found) else (lambda f: natural(f["filename"])))
    if not any(f["ruler"] for f in found) or all(f["ruler"] for f in found):
        return post_pairs(folder, job, [])
    d = os.path.join(folder, "pairs")
    os.makedirs(d, exist_ok=True)
    for old in os.listdir(d):  # the numbers are given anew: an earlier try's answer must not be read with them
        if old == "pairs.json" or old.startswith("sheet-"):
            os.remove(os.path.join(d, old))
    write_json(os.path.join(d, "index.json"), {str(i + 1): {k: f[k] for k in ("id", "filename", "ruler")} for i, f in enumerate(found)})
    tiles = [(i + 1, f["tile"], f["ruler"]) for i, f in enumerate(found)]
    for i in range(0, len(tiles), 12):
        sheets.contact(tiles[i:i + 12]).save(os.path.join(d, f"sheet-{i // 12 + 1}.jpg"), quality=88)
    print("ask")


def pairs(folder):
    index = read_json(os.path.join(folder, "pairs", "index.json"), {})
    answer = read_json(os.path.join(folder, "pairs", "pairs.json"))
    if not isinstance(answer, dict) or not isinstance(answer.get("pairs"), list):
        sys.exit("pairs.json is missing or has no pairs list")
    good, used = [], set()
    for pair in answer["pairs"]:
        r, p = (str(x) for x in pair) if isinstance(pair, list) and len(pair) == 2 else ("", "")
        if r not in index or p not in index or not index[r]["ruler"] or index[p]["ruler"] or {r, p} & used:
            print(f"left out: {pair}", file=sys.stderr)
            continue
        used |= {r, p}
        good.append({"ruler": index[r]["id"], "photo": index[p]["id"]})
    post_pairs(folder, read_json(os.path.join(folder, "job.json")), good)


def post_pairs(folder, job, good):
    answer = call("/api/agent/rulers", {"action": "pairs", "runner": RUNNER, "job_id": job["id"], "pairs": good})
    job["photos"], job["rulers_checked"] = answer["photos"], True
    write_json(os.path.join(folder, "job.json"), job)
    with open(os.path.join(folder, ".pass-photos"), "w") as f:
        f.writelines(p["filename"] + "\n" for p in job["photos"])
    print(f"paired {answer['paired']}")


# ------------------------------------------------------------------------------------------------ this pass

def prepare(folder):
    job = read_json(os.path.join(folder, "job.json"), {})
    told = {p["filename"]: p for p in job.get("photos", [])}
    try:
        with open(os.path.join(folder, ".pass-photos")) as f:
            names = [n for n in f.read().splitlines() if n]
    except OSError:
        names = sorted(n for n in os.listdir(folder) if n.lower().endswith(PICTURES))
    d = os.path.join(folder, "sizes")
    for sub in ("from", "twin"):  # originals whose ruler was cut out; ruler photographs of a pair
        os.makedirs(os.path.join(d, sub), exist_ok=True)
    for old in os.listdir(d):  # the numbers start at 1 again: an earlier pass's picture 1 is another piece
        if re.match(r"k?\d+-", old) or old in ("parts.json", "sizes.json", "approved", "keep.json"):
            os.remove(os.path.join(d, old))
    todo, problems = {}, {}
    for name in names:
        path, p = os.path.join(folder, name), told.get(name, {})
        twin, sized = p.get("ruler"), p.get("sized")
        source = os.path.join("twin", os.path.basename(twin["filename"])) if twin else os.path.join("from", name)
        kept = os.path.join(d, source)
        try:
            if twin and sized:
                continue
            if twin:
                fetch(twin["url"], kept)
            im = load(kept if os.path.exists(kept) else path)  # there already: an earlier pass cut the ruler out
            scale, why = None, None
            try:
                scale = read_scale(im)
            except ruler.NoScale as e:
                why = f"The ruler could not be read: {e}."
                if not twin:
                    if e.seen and not sized:
                        problems[name] = why
                    continue
            if not twin and not scale.bust:
                cut(path, kept, im, scale)
            if sized:
                continue
            if not os.path.exists(kept):  # on the bust nothing is cut
                source = os.path.join("..", name)
            n = str(len(todo) + 1)
            todo[n] = {"photo": name, "from": source, "twin": bool(twin), "unreadable": why, "bust": bool(scale and scale.bust)}
            if scale:
                sheet = Sheet(im, scale)
                px = 1500 / max(sheet.size)
                sheets.grid(sheet.crop(0, 0, *sheet.size, px), 0, 0, px, 10, 20).save(os.path.join(d, f"{n}-sheet.jpg"), quality=90)
                todo[n]["sheet_mm"] = [round(float(v)) for v in sheet.size]
            if twin:
                sheets.side_by_side(load(path), inside(im, scale) if scale else im).save(os.path.join(d, f"{n}-pair.jpg"), quality=88)
        except Exception as e:  # one odd picture must not cost the others their size
            print(f"{name}: {e!r}", file=sys.stderr)
    write_json(os.path.join(d, "list.json"), todo)
    write_json(os.path.join(d, "problems.json"), problems)
    print(len(todo))


def opened(d, n):
    item = read_json(os.path.join(d, "list.json"), {})[n]
    im = load(os.path.join(d, item["from"]))
    return item, Sheet(im, read_scale(im))


def look(d, n, *window):
    _, sheet = opened(d, n)
    x0, y0, x1, y1 = map(float, window)
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(sheet.size[0], x1), min(sheet.size[1], y1)
    if x1 - x0 < 2 or y1 - y0 < 2:
        sys.exit("that window is not on the sheet")
    span = max(x1 - x0, y1 - y0)
    px, step = 1400 / span, 1 if span <= 45 else 5 if span <= 150 else 10
    out = os.path.join(d, f"{n}-look-{x0:.0f}-{y0:.0f}-{x1:.0f}-{y1:.0f}.jpg")
    sheets.grid(sheet.crop(x0, y0, x1, y1, px), x0, y0, px, step, 5 * step if step == 1 else 2 * step).save(out, quality=90)
    print(out)


def measure(d):
    if os.path.exists(os.path.join(d, "approved")):
        os.remove(os.path.join(d, "approved"))
    parts = read_json(os.path.join(d, "parts.json"))
    if not isinstance(parts, dict):
        sys.exit("parts.json is missing or not valid JSON")
    out = {}
    for n, item in read_json(os.path.join(d, "list.json"), {}).items():
        want = parts.get(n)
        if not isinstance(want, dict):
            print(f"{n}: nothing in parts.json")
            continue
        if item["twin"] and want.get("same") is not True:
            print(f"{n}: two different pieces; the pair will be undone" if want.get("same") is False else f'{n}: say "same": true or false first')
            continue
        try:
            out[n] = {"problem": item["unreadable"]} if item["unreadable"] else measure_one(d, n, want)
        except (KeyError, TypeError, ValueError, IndexError) as e:
            print(f"{n}: this entry cannot be used ({e!r})")
    write_json(os.path.join(d, "sizes.json"), out)


def approve(d):
    if read_json(os.path.join(d, "sizes.json")) is None:
        sys.exit("measure first")
    open(os.path.join(d, "approved"), "w").close()
    print("approved")


def measure_one(d, n, want):
    if want.get("skip"):
        print(f"{n}: not measured ({want['skip']})")
        return {"skip": True}
    _, sheet = opened(d, n)
    got, turns, why, length, path = [], [], [], None, None
    for part in want.get("parts") or []:
        if not NAME.fullmatch(part["name"]):
            raise ValueError(f"{part['name']!r}: a part's name is one or two short lowercase words")
        r, reason = outline(sheet, part["box"], tuple(part.get("cut") or ()), part.get("without") or (), float(part.get("turn") or 0))
        if r:
            got.append((r, part["name"])), turns.append(float(part.get("turn") or 0))
            print(f"{n}: {part['name']} {r[0]:.1f} high x {r[1]:.1f} wide")
        else:
            why.append(f"{part['name']}: {reason}")
    chain = want.get("length")
    if chain:
        if chain["name"] not in ("chain", "bracelet", "anklet"):
            raise ValueError("length.name is chain, bracelet or anklet")
        r, reason = follow(sheet, chain["points"])
        if r:
            path, length = r[1], {"name": chain["name"], "mm": round(r[0], 1), "extender_mm": None}
            print(f"{n}: {chain['name']} {r[0] / 10:.1f} cm")
            if chain.get("extender"):
                e, reason = follow(sheet, chain["extender"])
                if e:
                    length["extender_mm"] = round(e[0], 1)
                    path = np.vstack([path, e[1]]) if np.hypot(*(path[-1] - e[1][0])) < 15 else path
                    print(f"{n}: extender {e[0] / 10:.1f} cm")
                else:
                    why.append(f"extender: {reason}")
        else:
            why.append(f"{chain['name']}: {reason}")
    for w in why:
        print(f"{n}: REFUSED {w}")
    sheets.check(sheet, got, path).save(os.path.join(d, f"{n}-check.jpg"), quality=88)
    if not got and not length:
        return {"problem": (want.get("problem") or "; ".join(why) or "Nothing on it could be measured.")[:300]}
    if length:  # what goes out when there is no part to draw, or its drawing fails
        paper.size_picture(sheet, path, paper.long_line(length)).save(os.path.join(d, f"{n}-size.jpg"), quality=90)
    if got:
        (gh, gw, _, at), m = got[0][0], max(2.5, 0.22 * max(got[0][0][:2]))
        r = np.array([gw / 2 + m, gh / 2 + m])
        cv2.imwrite(os.path.join(d, f"{n}-close.jpg"), sheet.crop(*(at - r), *(at + r), 700 / max(r), turns[0]), [cv2.IMWRITE_JPEG_QUALITY, 95])
    return {"picture": f"{n}-size.jpg" if length else None, "what": str((want.get("parts") or [{}])[0].get("what") or "")[:300], "size": {
        "v": 1, "parts": [{"name": name, "h": round(r[0], 1), "w": round(r[1], 1)} for r, name in got], "length": length,
        "error_mm": round(sheet.scale.error_mm, 2), "marks": sum(len(m) for m in sheet.scale.marks.values())}}


# ------------------------------------------------------------------------------------------------ the size picture

def drawn(d, n, wrong=""):
    """Draw number n, or correct its last drawing. True when it stands on the scale now, else what is wrong with it."""
    item = read_json(os.path.join(d, "sizes.json"))[n]
    part, close, out = item["size"]["parts"][0], os.path.join(d, f"{n}-close.jpg"), os.path.join(d, f"{n}-chart.jpg")
    tries = [os.path.join(d, f"{n}-white-{i}.png") for i in (1, 2, 3)]
    new = next((t for t in tries if not os.path.exists(t)), None)
    if not new:
        return "it was corrected twice already; leave it out"
    last = tries[tries.index(new) - 1] if wrong and new != tries[0] else None
    for old in (out, os.path.join(d, f"{n}-both.jpg")):
        if os.path.exists(old):
            os.remove(old)
    prompt = ruler_chart.SHOW.format(what=item["what"] or f"the {part['name']}", ratio=part["h"] / part["w"]) + (ruler_chart.AGAIN.format(wrong=wrong) if last else "")
    ruler_chart.imagine(d, n, prompt, [close, last] if last else [close], new)
    with Image.open(new) as im:
        p = ruler_chart.piece(im)
        sheets.side_by_side(load(close), load(new)).save(os.path.join(d, f"{n}-both.jpg"), quality=90)
    off = ruler_chart.fits(p, part["h"], part["w"])
    if off:
        return off
    ruler_chart.chart(p, part["h"], part["w"], paper.long_line(item["size"]["length"])).save(out, quality=92)
    return True


def draw(folder):
    d = os.path.join(folder, "sizes")
    sizes = read_json(os.path.join(d, "sizes.json"), {}) if os.path.exists(os.path.join(d, "approved")) else {}

    def one(n):
        try:
            done = drawn(d, n)
            if done is not True:  # out of proportion: said back to the model once
                done = drawn(d, n, done)
        except Exception as e:  # one piece without a picture must not cost the others theirs
            done = repr(e)
        if done is not True:
            print(f"{n}: no size picture yet: {done}", file=sys.stderr)
        return done is True

    with ThreadPoolExecutor(4) as ex:
        print(sum(ex.map(one, [n for n, s in sizes.items() if (s.get("size") or {}).get("parts")])))


def redraw(d, n, wrong):
    write_json(os.path.join(d, "keep.json"), [k for k in read_json(os.path.join(d, "keep.json"), []) if k != n])
    try:
        done = drawn(d, n, wrong)
    except (KeyError, ValueError, OSError, subprocess.TimeoutExpired) as e:
        done = str(e)
    print(f"{n}: drawn, read {n}-both.jpg and {n}-chart.jpg" if done is True else f"{n}: REFUSED {done}")


def keep(d, *numbers):
    good = [n for n in numbers if os.path.exists(os.path.join(d, f"{n}-chart.jpg"))]
    write_json(os.path.join(d, "keep.json"), good)
    print("kept " + (", ".join(good) or "none"))


def pushes(folder):
    """What the enhancing sessions delivered: every record of every part's push."""
    logs = [os.path.join(folder, p, "loupe-push.json") for p in ["", *sorted(os.listdir(folder))] if not p or p.startswith("part-")]
    return [r for p in logs for r in read_json(p, []) if (r.get("result") or {}).get("ok")]


def send(folder):
    d = os.path.join(folder, "sizes")
    job, items, parts = read_json(os.path.join(folder, "job.json"), {}), *(read_json(os.path.join(d, f), {}) for f in ("list.json", "parts.json"))
    sizes = read_json(os.path.join(d, "sizes.json"), {}) if os.path.exists(os.path.join(d, "approved")) else {}
    delivered = {r.get("photo") for r in pushes(folder)}
    kept = {n for n in read_json(os.path.join(d, "keep.json"), []) if os.path.exists(os.path.join(d, f"{n}-chart.jpg"))}
    base, sent, undone, blank = {"batch": job["label"]}, 0, 0, 0

    def post(what, *a, **k):
        try:
            call(*a, **k)
            return 1
        except Exception as e:
            print(f"{what}: {e}", file=sys.stderr)
            return 0

    def problem(name, why):
        return post(name, "/api/agent/sizes", form={**base, "source_filename": name, "problem": why[:300]})

    def size(name, n, value, picture):
        form = {**base, "source_filename": name, "size": json.dumps(value)}
        if n in kept or picture:
            with open(os.path.join(d, f"{n}-chart.jpg" if n in kept else picture), "rb") as f:
                form["file"] = f.read()
        return post(name, "/api/agent/sizes", form=form)

    for name, why in read_json(os.path.join(d, "problems.json"), {}).items():
        blank += problem(name, why)
    for n, item in items.items():
        name, want = item["photo"], parts.get(n) if isinstance(parts, dict) else None
        same = want.get("same") if isinstance(want, dict) else None
        if item["twin"] and same is not True:
            # Two products in Pending are seen and joined; a product that vanished behind a wrong pair is not. A photograph
            # that was not delivered comes again with its ruler photograph, and the next pass looks at the two.
            if same is False or name in delivered:
                undone += post(name, "/api/agent/rulers", {**base, "action": "unpair", "runner": RUNNER, "filename": name})
            continue
        r = sizes.get(n) or {"problem": "The measuring run ended before this piece. Re-enhance measures it again."}
        if r.get("size"):
            ok = size(name, n, r["size"], r["picture"])
            sent += ok
            if not ok:
                blank += problem(name, "Loupe did not take the measured size: it is not a likely one for a piece of jewellery.")
        elif r.get("problem"):
            blank += problem(name, r["problem"])
    if sent or blank or undone:
        print(f"{sent} sizes read, {blank} not readable" + (f", {undone} pairs undone" if undone else ""))


if __name__ == "__main__":
    todo = {f.__name__: f for f in (gather, pairs, prepare, look, measure, approve, draw, redraw, keep, send)}
    if len(sys.argv) < 3 or sys.argv[1] not in todo:
        sys.exit(__doc__)
    todo[sys.argv[1]](*sys.argv[2:])
