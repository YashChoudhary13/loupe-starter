#!/usr/bin/env python3
"""The size work of one Enhance job (D241). agent-runner.sh calls the first four, a Claude session the last two.

  ruler_job.py gather  <job folder>   the whole batch: which photographs have a ruler; "ask" when there may be pairs
  ruler_job.py pairs   <job folder>   send the pairs Claude found (pairs/pairs.json); Loupe takes the ruler photographs out of this pass
  ruler_job.py prepare <job folder>   this pass: straighten what has a ruler, cut the ruler out of the photograph that will be
                                      enhanced; prints how many pieces there are to measure
  ruler_job.py send    <job folder>   post the sizes, and undo the pairs that were two different pieces
  ruler_job.py look    <sizes folder> <number> <x0> <y0> <x1> <y1>   a window of a sheet, enlarged, with a millimetre grid
  ruler_job.py measure <sizes folder>                                measure what parts.json names

Nothing here can hold a photograph back: without a ruler, or on any doubt, a photograph is enhanced as always and has no size.
"""
import json
import os
import re
import sys
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
from PIL import Image

import ruler
import ruler_draw as draw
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
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{path}: HTTP {e.code} {e.read().decode(errors='replace')[:300]}") from None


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


def inside(im, scale):
    """The photograph of the table inside the L, without the ruler, as sharp as it was taken."""
    s = Sheet(im, scale)
    return s.crop(0.5 if s.lo[0] > 0 else 0, 0.5 if s.lo[1] > 0 else 0, s.size[0] - (0.5 if s.lo[0] < 0 else 0), s.size[1] - (0.5 if s.lo[1] < 0 else 0), scale.px_per_mm)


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
            im, has = inside(im, ruler.read(im)), True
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
    write_json(os.path.join(d, "index.json"), {str(i + 1): {k: f[k] for k in ("id", "filename", "ruler")} for i, f in enumerate(found)})
    tiles = [(i + 1, f["tile"], f["ruler"]) for i, f in enumerate(found)]
    for i in range(0, len(tiles), 12):
        draw.contact(tiles[i:i + 12]).save(os.path.join(d, f"sheet-{i // 12 + 1}.jpg"), quality=88)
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
    os.makedirs(os.path.join(d, "from"), exist_ok=True)
    todo, problems = {}, {}
    for name in names:
        path, kept, p = os.path.join(folder, name), os.path.join(d, "from", name), told.get(name, {})
        try:
            twin = p.get("ruler")
            if twin:
                fetch(twin["url"], kept)
            im = load(kept if os.path.exists(kept) else path)  # kept already: an earlier pass cut the ruler out
            try:
                scale = ruler.read(im)
            except ruler.NoScale as e:
                if (twin or e.seen) and not p.get("sized"):
                    problems[name] = f"The ruler could not be read: {e}."
                continue
            if not twin and not os.path.exists(kept):
                kind = os.path.splitext(name)[1].lower()
                ok, data = cv2.imencode(kind, inside(im, scale), [cv2.IMWRITE_JPEG_QUALITY, 96] if kind in (".jpg", ".jpeg") else [])
                if ok:
                    os.replace(path, kept)
                    data.tofile(path)
            if p.get("sized"):
                continue
            n = str(len(todo) + 1)
            sheet = Sheet(im, scale)
            px = 1500 / max(sheet.size)
            draw.grid(sheet.crop(0, 0, *sheet.size, px), 0, 0, px, 10, 20).save(os.path.join(d, f"{n}-sheet.jpg"), quality=90)
            if twin:
                draw.side_by_side(load(path), inside(im, scale)).save(os.path.join(d, f"{n}-pair.jpg"), quality=88)
            todo[n] = {"photo": name, "from": os.path.join("from", name), "twin": bool(twin), "sheet_mm": [round(float(v)) for v in sheet.size]}
        except Exception as e:  # one odd picture must not cost the others their size
            print(f"{name}: {e!r}", file=sys.stderr)
    write_json(os.path.join(d, "list.json"), todo)
    write_json(os.path.join(d, "problems.json"), problems)
    for stale in ("parts.json", "sizes.json"):
        if os.path.exists(os.path.join(d, stale)):
            os.remove(os.path.join(d, stale))
    print(len(todo))


def opened(d, n):
    item = read_json(os.path.join(d, "list.json"), {})[n]
    im = load(os.path.join(d, item["from"]))
    return item, Sheet(im, ruler.read(im))


def look(d, n, *window):
    _, sheet = opened(d, n)
    x0, y0, x1, y1 = map(float, window)
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(sheet.size[0], x1), min(sheet.size[1], y1)
    if x1 - x0 < 2 or y1 - y0 < 2:
        sys.exit("that window is not on the sheet")
    span = max(x1 - x0, y1 - y0)
    px, step = 1400 / span, 1 if span <= 45 else 5 if span <= 150 else 10
    out = os.path.join(d, f"{n}-look-{x0:.0f}-{y0:.0f}-{x1:.0f}-{y1:.0f}.jpg")
    draw.grid(sheet.crop(x0, y0, x1, y1, px), x0, y0, px, step, 5 * step if step == 1 else 2 * step).save(out, quality=90)
    print(out)


def measure(d):
    parts = read_json(os.path.join(d, "parts.json"))
    if not isinstance(parts, dict):
        sys.exit("parts.json is missing or not valid JSON")
    out = {}
    for n in read_json(os.path.join(d, "list.json"), {}):
        want = parts.get(n)
        if not isinstance(want, dict):
            print(f"{n}: nothing in parts.json")
            continue
        try:
            out[n] = measure_one(d, n, want)
        except (KeyError, TypeError, ValueError, IndexError) as e:
            print(f"{n}: this entry cannot be used ({e!r})")
    write_json(os.path.join(d, "sizes.json"), out)


def measure_one(d, n, want):
    if want.get("same") is False:
        print(f"{n}: two different pieces; the pair will be undone")
        return {"unpair": True}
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
    draw.check(sheet, got, path).save(os.path.join(d, f"{n}-check.jpg"), quality=88)
    if not got and not length:
        return {"problem": (want.get("problem") or "; ".join(why) or "Nothing on it could be measured.")[:300]}
    picture = f"{n}-size.jpg"
    draw.size_picture(sheet, got[0][0] if got else None, turns[0] if got else 0, path, length and length["mm"]).save(os.path.join(d, picture), quality=90)
    return {"picture": picture, "size": {
        "v": 1, "parts": [{"name": name, "h": round(r[0], 1), "w": round(r[1], 1)} for r, name in got], "length": length,
        "error_mm": round(sheet.scale.error_mm, 2), "marks": sum(len(m) for m in sheet.scale.marks.values())}}


def send(folder):
    d = os.path.join(folder, "sizes")
    job, items = read_json(os.path.join(folder, "job.json"), {}), read_json(os.path.join(d, "list.json"), {})
    sizes = read_json(os.path.join(d, "sizes.json"), {})
    base = {"batch": job["label"]}
    sent = undone = blank = 0

    def post(what, *a, **k):
        try:
            call(*a, **k)
            return 1
        except Exception as e:
            print(f"{what}: {e}", file=sys.stderr)
            return 0

    for name, why in read_json(os.path.join(d, "problems.json"), {}).items():
        blank += post(name, "/api/agent/sizes", form={**base, "source_filename": name, "problem": why})
    for n, item in items.items():
        r, name = sizes.get(n) or {"problem": "The measuring run ended before this piece. Re-enhance measures it again."}, item["photo"]
        if r.get("unpair") and item["twin"]:
            undone += post(name, "/api/agent/rulers", {**base, "action": "unpair", "runner": RUNNER, "filename": name})
        elif r.get("size"):
            with open(os.path.join(d, r["picture"]), "rb") as f:
                sent += post(name, "/api/agent/sizes", form={**base, "source_filename": name, "size": json.dumps(r["size"]), "file": f.read()})
        elif r.get("problem"):
            blank += post(name, "/api/agent/sizes", form={**base, "source_filename": name, "problem": r["problem"]})
    if sent or blank or undone:
        print(f"{sent} sizes read, {blank} not readable" + (f", {undone} pairs undone" if undone else ""))


if __name__ == "__main__":
    todo = {f.__name__: f for f in (gather, pairs, prepare, look, measure, send)}
    if len(sys.argv) < 3 or sys.argv[1] not in todo:
        sys.exit(__doc__)
    todo[sys.argv[1]](*sys.argv[2:])
