#!/usr/bin/env python3
"""The size work of one Enhance job (D241). agent-runner.sh calls the first five, Claude sessions the others.

  ruler_job.py gather  <job folder>   the whole batch: which photographs have a ruler; "ask" when there may be pairs
  ruler_job.py pairs   <job folder>   send the pairs Claude found (pairs/pairs.json); Loupe takes the ruler photographs out of this pass
  ruler_job.py prepare <job folder>   this pass: straighten what has a ruler, cut the ruler out of the photograph that will be
                                      enhanced; prints how many pieces there are to measure
  ruler_job.py enhanced <job folder>  after the enhancing: lay the finished pictures of the measured pieces ready; prints how many
  ruler_job.py send    <job folder>   post the sizes, and undo the pairs that were two different pieces
  ruler_job.py look    <sizes folder> <number> <x0> <y0> <x1> <y1>   a window of a sheet, enlarged, with a millimetre grid
  ruler_job.py measure <sizes folder>                                measure what parts.json names
  ruler_job.py approve <sizes folder>                                every picture was looked at: these sizes may go to Loupe
  ruler_job.py zoom    <sizes folder> <number> <x0> <y0> <x1> <y1>   a window of an enhanced picture, enlarged, with a grid
  ruler_job.py graph   <sizes folder>                                draw the size pictures from the enhanced pictures (boxes.json)
  ruler_job.py keep    <sizes folder> <number> ...                   these were looked at and are right

Nothing here can hold a photograph back: without a ruler, or on any doubt, a photograph is enhanced as always and has no size.
A size counts only once the session approved it, and a pair only once the session said `"same": true`.
"""
import json
import os
import re
import shutil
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
import ruler_draw as draw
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
    draw._pil(inside(im, scale)).save(path + ".part", kind, quality=96, icc_profile=colours)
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
    for sub in ("from", "twin"):  # originals whose ruler was cut out; ruler photographs of a pair
        os.makedirs(os.path.join(d, sub), exist_ok=True)
    for old in os.listdir(d):  # the numbers start at 1 again: an earlier pass's picture 1 is another piece
        if re.match(r"k?\d+-", old) or old in ("parts.json", "sizes.json", "approved", "enhanced.json", "boxes.json", "keep.json"):
            os.remove(os.path.join(d, old))
    todo, problems, known = {}, {}, {}
    for name in names:
        path, p = os.path.join(folder, name), told.get(name, {})
        twin, sized = p.get("ruler"), p.get("sized")
        source = os.path.join("twin", os.path.basename(twin["filename"])) if twin else os.path.join("from", name)
        kept = os.path.join(d, source)
        if (p.get("size") or {}).get("parts"):  # measured before: only its picture is drawn anew, from the new enhanced one
            known[f"k{len(known) + 1}"] = {"photo": name, "size": p["size"]}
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
                draw.grid(sheet.crop(0, 0, *sheet.size, px), 0, 0, px, 10, 20).save(os.path.join(d, f"{n}-sheet.jpg"), quality=90)
                todo[n]["sheet_mm"] = [round(float(v)) for v in sheet.size]
            if twin:
                draw.side_by_side(load(path), inside(im, scale) if scale else im).save(os.path.join(d, f"{n}-pair.jpg"), quality=88)
        except Exception as e:  # one odd picture must not cost the others their size
            print(f"{name}: {e!r}", file=sys.stderr)
    write_json(os.path.join(d, "list.json"), todo)
    write_json(os.path.join(d, "problems.json"), problems)
    write_json(os.path.join(d, "known.json"), known)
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
    draw.grid(sheet.crop(x0, y0, x1, y1, px), x0, y0, px, step, 5 * step if step == 1 else 2 * step).save(out, quality=90)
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
    draw.check(sheet, got, path).save(os.path.join(d, f"{n}-check.jpg"), quality=88)
    if not got and not length:
        return {"problem": (want.get("problem") or "; ".join(why) or "Nothing on it could be measured.")[:300]}
    picture = f"{n}-size.jpg"
    drawn = None
    if got and not sheet.scale.bust and want.get("picture") != "lines":
        try:
            drawn = paper.from_photo(sheet, got[0][0], turns[0], paper.long_line(length))
        except ValueError as e:
            print(f"{n}: lines on the photograph instead of the graph paper ({e})")
    drawn = drawn or paper.size_picture(sheet, got[0][0] if got else None, turns[0] if got else 0, path, paper.long_line(length))
    drawn.save(os.path.join(d, picture), quality=90)
    return {"picture": picture, "size": {
        "v": 1, "parts": [{"name": name, "h": round(r[0], 1), "w": round(r[1], 1)} for r, name in got], "length": length,
        "error_mm": round(sheet.scale.error_mm, 2), "marks": sum(len(m) for m in sheet.scale.marks.values())}}


# ------------------------------------------------------------------------------------------------ the enhanced picture

def pushes(folder):
    """What the enhancing sessions delivered: every record of every part's push."""
    logs = [os.path.join(folder, p, "loupe-push.json") for p in ["", *sorted(os.listdir(folder))] if not p or p.startswith("part-")]
    return [r for p in logs for r in read_json(p, []) if (r.get("result") or {}).get("ok")]


def enhanced(folder):
    d = os.path.join(folder, "sizes")
    items, sizes = read_json(os.path.join(d, "list.json"), {}), read_json(os.path.join(d, "sizes.json"), {})
    want = {k: (v["photo"], v["size"]) for k, v in read_json(os.path.join(d, "known.json"), {}).items()}
    if os.path.exists(os.path.join(d, "approved")):
        want |= {n: (items[n]["photo"], s["size"]) for n, s in sizes.items() if (s.get("size") or {}).get("parts")}
    files = {}
    for r in pushes(folder):
        if r.get("file") and r.get("tag") in ("ready", "needs_review", "restock") and not r["file"].endswith("-worn.png"):
            files.setdefault(r["photo"], r["file"])
    out = {}
    for n, (photo, size) in want.items():
        try:
            im = load(files[photo])
        except (KeyError, ValueError, OSError):
            continue
        cv2.imwrite(os.path.join(d, f"{n}-enhanced.png"), im)
        draw.grid(im, 0, 0, 1, 50, 100).save(os.path.join(d, f"{n}-enhanced.jpg"), quality=88)
        main = size["parts"][0]
        out[n] = {"photo": photo, "part": main["name"], "high_mm": main["h"], "wide_mm": main["w"], "long": paper.long_line(size.get("length"))}
    write_json(os.path.join(d, "enhanced.json"), out)
    print(len(out))


def zoom(d, n, *window):
    im = load(os.path.join(d, f"{n}-enhanced.png"))
    h, w = im.shape[:2]
    x0, y0, x1, y1 = (int(float(v)) for v in window)
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
    if x1 - x0 < 20 or y1 - y0 < 20:
        sys.exit("that window is not on the picture")
    f = 1400 / max(x1 - x0, y1 - y0)
    out = os.path.join(d, f"{n}-zoom-{x0}-{y0}-{x1}-{y1}.jpg")
    step = 10 if max(x1 - x0, y1 - y0) <= 500 else 50
    draw.grid(cv2.resize(im[y0:y1, x0:x1], None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC), x0, y0, f, step, 5 * step if step == 10 else 100).save(out, quality=90)
    print(out)


def graph(d):
    boxes = read_json(os.path.join(d, "boxes.json"))
    if not isinstance(boxes, dict):
        sys.exit("boxes.json is missing or not valid JSON")
    write_json(os.path.join(d, "keep.json"), [])  # what is drawn now has not been looked at yet
    for n, item in read_json(os.path.join(d, "enhanced.json"), {}).items():
        want, out = boxes.get(n), os.path.join(d, f"{n}-graph.jpg")
        if os.path.exists(out):
            os.remove(out)
        if not isinstance(want, dict) or not want.get("box"):
            print(f"{n}: " + (f"left out ({want['skip']})" if isinstance(want, dict) and want.get("skip") else "nothing in boxes.json"))
            continue
        try:
            paper.from_enhanced(load(os.path.join(d, f"{n}-enhanced.png")), want["box"], item["high_mm"], item["wide_mm"], item.get("long", "")).save(out, quality=92)
            print(f"{n}: drawn")
        except (TypeError, ValueError, IndexError, cv2.error) as e:
            print(f"{n}: REFUSED {e}")


def keep(d, *numbers):
    known = read_json(os.path.join(d, "enhanced.json"), {})
    good = [n for n in numbers if n in known and os.path.exists(os.path.join(d, f"{n}-graph.jpg"))]
    write_json(os.path.join(d, "keep.json"), good)
    print("kept " + (", ".join(good) or "none"))


def send(folder):
    d = os.path.join(folder, "sizes")
    job, items, parts = read_json(os.path.join(folder, "job.json"), {}), *(read_json(os.path.join(d, f), {}) for f in ("list.json", "parts.json"))
    sizes = read_json(os.path.join(d, "sizes.json"), {}) if os.path.exists(os.path.join(d, "approved")) else {}
    delivered = {r.get("photo") for r in pushes(folder)}
    kept = {n for n in read_json(os.path.join(d, "keep.json"), []) if os.path.exists(os.path.join(d, f"{n}-graph.jpg"))}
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
            with open(os.path.join(d, f"{n}-graph.jpg" if n in kept else picture), "rb") as f:
                form["file"] = f.read()
        return post(name, "/api/agent/sizes", form=form)

    for name, why in read_json(os.path.join(d, "problems.json"), {}).items():
        blank += problem(name, why)
    for n, item in read_json(os.path.join(d, "known.json"), {}).items():
        if n in kept or item["photo"] in delivered:  # not kept: the old picture shows the piece as it was before the redo, so it goes
            sent += size(item["photo"], n, item["size"], None)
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
    todo = {f.__name__: f for f in (gather, pairs, prepare, look, measure, approve, enhanced, zoom, graph, keep, send)}
    if len(sys.argv) < 3 or sys.argv[1] not in todo:
        sys.exit(__doc__)
    todo[sys.argv[1]](*sys.argv[2:])
