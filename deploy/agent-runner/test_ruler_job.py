#!/usr/bin/env python3
"""What ruler_job.py tells Loupe when things go wrong: a pretend Loupe, drawn photographs, no session. python3 test_ruler_job.py"""
import http.server
import json
import os
import shutil
import tempfile
import threading

import cv2
import numpy as np

import ruler_job as job
import test_ruler as drawn

rng = np.random.default_rng(3)
RULED, SEEN_AT = drawn.photograph(drawn.drawing(rng), rng, 4, 4)
PLAIN = np.full((900, 700, 3), 190, np.uint8)
BLURRED = cv2.GaussianBlur(RULED, (0, 0), 16)  # a ruler is there, nobody can read it
BUST, BUST_AT = drawn.bust(6)
FINISHED = np.full((1000, 1000, 3), (150, 170, 190), np.uint8)  # an enhanced picture: the cross again, 15 pixels to the millimetre
for x0, y0, x1, y1 in ((463, 275, 537, 725), (343, 418, 657, 492)):
    cv2.rectangle(FINISHED, (x0, y0), (x1, y1), (40, 150, 215), -1)
CROSS_BOX = [343, 275, 657, 725]
sent = []


class Batch:
    """A job folder with its photographs: {name: picture}; twins: {plain: (ruler name, picture)}."""

    def __init__(self, photos, twins=None, sized=None):
        self.dir = tempfile.mkdtemp(prefix="ruler-job-")
        self.shop = {}
        for name, im in photos.items():
            cv2.imwrite(os.path.join(self.dir, name), im)
        self.told(photos, twins or {}, sized or {})

    def told(self, photos, twins, sized={}):
        self.shop.update({n: im for n, im in twins.values()})
        job.write_json(os.path.join(self.dir, "job.json"), {"id": "j", "label": "Desk", "photos": [
            {"id": n, "filename": n, "sized": n in sized, "size": sized.get(n), "ruler": {"filename": twins[n][0], "url": twins[n][0]} if n in twins else None} for n in photos]})
        with open(os.path.join(self.dir, ".pass-photos"), "w") as f:
            f.writelines(n + "\n" for n in photos)

    def prepare(self):
        job.fetch = lambda url, dest: cv2.imwrite(dest, self.shop[url])
        job.prepare(self.dir)
        return {i["photo"]: (n, i) for n, i in job.read_json(self.path("list.json")).items()}

    def path(self, *p):
        return os.path.join(self.dir, "sizes", *p)

    def say(self, **parts):
        job.write_json(self.path("parts.json"), {k[1:]: v for k, v in parts.items()})
        job.measure(self.path())

    def delivered(self, *names):
        os.makedirs(os.path.join(self.dir, "part-1"), exist_ok=True)
        picture = os.path.join(self.dir, "part-1", "finished.png")
        cv2.imwrite(picture, FINISHED)
        job.write_json(os.path.join(self.dir, "part-1", "loupe-push.json"), [{"photo": n, "file": picture, "tag": "ready", "result": {"ok": True}} for n in names])

    def on_paper(self, n, box):
        """The third session: is number n's graph picture drawn?"""
        job.enhanced(self.dir)
        job.write_json(self.path("boxes.json"), {n: {"box": box}})
        job.graph(self.path())
        job.keep(self.path(), n)
        return job.read_json(self.path("keep.json")) == [n]

    def send(self, refuse=()):
        sent.clear()

        def call(path, body=None, form=None):
            what = "unpair" if form is None else "size" if "size" in form else "problem"
            if what in refuse:
                raise RuntimeError("refused")
            sent.append((what, (body or {}).get("filename") or form["source_filename"], (form or {}).get("problem"), (form or {}).get("file")))
        job.call, real = call, job.call
        try:
            job.send(self.dir)
        finally:
            job.call = real
        return [s[:2] for s in sent]


def cross_box(b, n):
    """The drawn cross as a session would box it: where the drawing put it."""
    _, sheet = job.opened(b.path(), n)
    corners = np.array([[[(drawn.X0 + 100 + dx) * drawn.P, (drawn.Y0 - 75 - dy) * drawn.P] for dx in (-10.5, 10.5) for dy in (-15, 15)]], float)
    c = sheet.scale.mm(cv2.perspectiveTransform(corners, SEEN_AT)[0]) - sheet.lo
    return [float(v) for v in np.r_[c.min(0), c.max(0)]]


def main():
    # A wrong pair is undone in one pass; in the next one the plain photograph must not inherit the other's ruler.
    b = Batch({"a.jpg": PLAIN}, {"a.jpg": ("b.jpg", RULED)})
    n = b.prepare()["a.jpg"][0]
    b.say(**{f"_{n}": {"same": False}})
    assert b.send() == [("unpair", "a.jpg")]
    b.told({"a.jpg": PLAIN}, {})
    assert b.prepare() == {}, "the undone pair's ruler photograph was measured for the plain one"

    # The session died. Delivered: the pair is undone. Not delivered: it is asked again. Never a size.
    b = Batch({"a.jpg": PLAIN, "c.jpg": PLAIN}, {"a.jpg": ("b.jpg", RULED), "c.jpg": ("d.jpg", RULED)})
    b.prepare()
    b.delivered("a.jpg")
    assert b.send() == [("unpair", "a.jpg")]

    # Its ruler cannot be read: the pair is still looked at, and the draft says why there is no size.
    b = Batch({"a.jpg": PLAIN}, {"a.jpg": ("b.jpg", BLURRED)})
    n, item = b.prepare()["a.jpg"]
    assert item["unreadable"] and os.path.exists(b.path(f"{n}-pair.jpg"))
    b.say(**{f"_{n}": {"same": True}})
    job.approve(b.path())
    assert b.send() == [("problem", "a.jpg")]

    # A ruler photograph alone: the ruler is cut out once and for all passes, a size goes out only when approved.
    b = Batch({"r.jpg": RULED, "p.jpg": PLAIN})
    n = b.prepare()["r.jpg"][0]
    crop = cv2.imread(os.path.join(b.dir, "r.jpg"))
    assert crop.shape != RULED.shape and os.path.exists(b.path("from", "r.jpg")), "the ruler is still in the photograph"
    assert list(b.prepare()) == ["r.jpg"] and cv2.imread(os.path.join(b.dir, "r.jpg")).shape == crop.shape
    box = cross_box(b, n)
    b.say(**{f"_{n}": {"parts": [{"name": "pendant", "box": box}]}})
    size = job.read_json(b.path("sizes.json"))[n]["size"]["parts"][0]
    assert abs(size["h"] - 30) < 0.8 and abs(size["w"] - 21) < 0.8, size
    assert b.send() == [("problem", "r.jpg")], "an unapproved size went out"
    job.approve(b.path())
    assert b.send() == [("size", "r.jpg")]
    assert b.send(refuse=("size",)) == [("problem", "r.jpg")], "a refused size was not told"
    job.measure(b.path())
    assert b.send() == [("problem", "r.jpg")], "measuring again must need a new approval"

    # On the bust nothing is cut out; the size picture is the finished picture's piece on millimetre paper, or the photograph.
    b = Batch({"n.jpg": BUST})
    before = open(os.path.join(b.dir, "n.jpg"), "rb").read()
    n, item = b.prepare()["n.jpg"]
    assert item["bust"] and open(os.path.join(b.dir, "n.jpg"), "rb").read() == before, "the bust photograph was changed"
    sheet = job.opened(b.path(), n)[1]
    b.say(**{f"_{n}": {"parts": [{"name": "pendant", "box": [float(v) for v in drawn.on_bust(BUST_AT, sheet.scale, sheet.lo)]}]}})
    size = job.read_json(b.path("sizes.json"))[n]["size"]["parts"][0]
    assert abs(size["h"] / 28.8 - 1) < 0.04 and abs(size["w"] / 20.2 - 1) < 0.04, size
    b.delivered("n.jpg")
    job.enhanced(b.dir)
    assert job.read_json(b.path("enhanced.json")) == {}, "an unapproved size reached the third session"
    job.approve(b.path())
    assert b.send() == [("size", "n.jpg")] and sent[0][3] == open(b.path(f"{n}-size.jpg"), "rb").read()
    assert b.on_paper(n, CROSS_BOX)
    assert b.send() == [("size", "n.jpg")] and sent[0][3] == open(b.path(f"{n}-graph.jpg"), "rb").read()
    job.graph(b.path())
    assert b.send() == [("size", "n.jpg")] and sent[0][3] == open(b.path(f"{n}-size.jpg"), "rb").read(), "drawn again, but not looked at again"
    job.keep(b.path(), n)
    os.remove(b.path(f"{n}-graph.jpg"))
    assert b.send() == [("size", "n.jpg")], "a missing picture stopped everything that was still to be sent"
    assert not b.on_paper(n, [343, 275, 657, 500]), "half a piece was stretched to the measured size"

    # The next pass counts from 1 again: the last pass's picture 1 is another piece and must be gone.
    assert b.on_paper(n, CROSS_BOX)
    b.told({"n.jpg": BUST}, {})
    b.prepare()
    assert not [f for f in os.listdir(b.path()) if f.startswith(f"{n}-") and f != f"{n}-sheet.jpg"]
    cv2.imwrite(b.path(f"{n}-graph.jpg"), FINISHED)
    job.keep(b.path(), n)
    assert job.read_json(b.path("keep.json")) == [], "a picture nobody drew in this pass was kept"

    # Drawn again on a redo: Loupe knows the size, only the picture is new. Without a good one the old one goes: it shows what was corrected.
    b = Batch({"n.jpg": BUST}, sized={"n.jpg": {"v": 1, "parts": [{"name": "pendant", "h": 30.0, "w": 21.0}], "length": {"name": "chain", "mm": 452.0, "extender_mm": 51.0}}})
    assert b.prepare() == {}, "a known size was measured again"
    assert b.send() == [], "nothing was drawn anew, so the picture in Loupe is still right"
    b.delivered("n.jpg")
    assert b.send() == [("size", "n.jpg")] and sent[0][3] is None
    assert b.on_paper("k1", CROSS_BOX) and b.send() == [("size", "n.jpg")] and sent[0][3]
    assert job.read_json(b.path("enhanced.json"))["k1"]["long"] == "Chain 45 cm + 5 cm extender"

    # New numbers never meet an old answer.
    b = Batch({"p.jpg": PLAIN, "r.jpg": RULED})
    os.makedirs(os.path.join(b.dir, "pairs"))
    job.write_json(os.path.join(b.dir, "pairs", "pairs.json"), {"pairs": [[2, 1]]})
    real, job.call = job.call, lambda *a, **k: {"photos": [{"id": n, "filename": n, "url": n} for n in ("p.jpg", "r.jpg")]}
    job.fetch = lambda url, dest: None
    job.gather(b.dir)
    job.call = real
    assert not os.path.exists(os.path.join(b.dir, "pairs", "pairs.json"))

    # Loupe restarts in the middle: asked again. A refusal is not.
    answers = [502, 200, 409]

    class Loupe(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(answers.pop(0))
            self.end_headers()
            self.wfile.write(b'{"ok": true}')

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Loupe)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    os.environ.update(LOUPE_BASE_URL=f"http://127.0.0.1:{server.server_port}", AGENT_SECRET="test")
    job.time.sleep = lambda s: None
    assert job.call("/x", {}) == {"ok": True} and answers == [409]
    try:
        job.call("/x", {})
        raise AssertionError("a refusal was taken for an answer")
    except RuntimeError as e:
        assert "409" in str(e) and not answers
    print("ok")


if __name__ == "__main__":
    made, real = [], tempfile.mkdtemp
    tempfile.mkdtemp = lambda **k: made.append(real(**k)) or made[-1]
    try:
        main()
    finally:
        for d in made:
            shutil.rmtree(d)
