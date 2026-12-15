"""
Reads team numbers off a match video so AI Trace can fill in the teams for you.

  * Score overlay (EasyOCR): the match name ("Qualification 18 of 100") and
    the three team numbers per alliance, from a few frames across the match.
  * Bumpers (PARSeq from docTR, EasyOCR as fallback; both come with
    Roboflow's `inference`): for every tracked robot, every detection in its
    first seconds is cropped from the sharpest copy of the video available
    (a 1080p "read video" when the app could fetch one), the lettering is
    located as light marks inside the coloured bumper band, straightened
    (both ways up) and read. The caller only uses reads that match one of the
    known team numbers almost exactly, so noise cannot vote.

Input  (--job job.json):
  { "video": path (the one detection ran on), "read_video": path | null, "frame_width": detection width,
    "overlay_frames": [frame_id, ...], "thumbs_dir": path | null, "colour_frames": int,
    "tracks": [{ "id", "start": [fid, x0, y0, x1, y1], "early": [[fid, x0, y0, x1, y1], ...] }] }
  Boxes are in the detection video's pixels; frame ids are 1-based and shared by both videos.
Output (--output out.json):
  { "overlay": [{ "frame", "tokens": [{ "text", "conf", "x", "y", "w", "h", "bg" }] }],
    "reads": { track_id: [[digits, conf, frame_id], ...] },
    "colours": { track_id: [red_fraction, blue_fraction] },   # bumper colour in the first frames
    "colour_series": { track_id: [[frame_id, red_fraction, blue_fraction], ...] },  # every read frame
    "thumbs": { track_id: path }, "reader": "parseq" | "easyocr" }

Prints `PROGRESS done total` and `DONE seconds`. Weights live in --models
(the app's model cache), so after the first download it works offline.
"""
import argparse
import json
import os
import sys
import time

parser = argparse.ArgumentParser()
parser.add_argument("--job", required=True)
parser.add_argument("--output", required=True)
parser.add_argument("--models", default=None, help="folder for the OCR weights")
parser.add_argument("--warmup", action="store_true", help="only download the OCR weights")
args = parser.parse_args()

start = time.time()
if args.models:
    os.makedirs(args.models, exist_ok=True)
    os.environ.setdefault("DOCTR_CACHE_DIR", os.path.join(args.models, "doctr"))

_stdout = sys.stdout
sys.stdout = open(os.devnull, "w")
try:
    import cv2
    import numpy as np
    import easyocr
finally:
    sys.stdout.close()
    sys.stdout = _stdout


def fail(message, code=2):
    print("ERROR: " + message, flush=True)
    sys.exit(code)


try:
    kwargs = {"gpu": False, "verbose": False}
    if args.models:
        kwargs["model_storage_directory"] = os.path.join(args.models, "easyocr")
        os.makedirs(kwargs["model_storage_directory"], exist_ok=True)
    reader = easyocr.Reader(["en"], **kwargs)
except Exception as e:  # noqa: BLE001
    fail("could not load the text reader (the first run needs internet to download it): %s" % str(e).splitlines()[0])

# PARSeq reads small, blurry bumper digits several times more often than EasyOCR.
parseq = None
try:
    _stdout = sys.stdout
    sys.stdout = open(os.devnull, "w")
    try:
        from doctr.models import recognition_predictor

        parseq = recognition_predictor("parseq", pretrained=True)
    finally:
        sys.stdout.close()
        sys.stdout = _stdout
except Exception:  # noqa: BLE001 - fall back to EasyOCR's recogniser
    parseq = None

if args.warmup:
    print("DONE %.1f" % (time.time() - start), flush=True)
    sys.exit(0)

with open(args.job, "r", encoding="utf-8") as fh:
    job = json.load(fh)

read_path = job.get("read_video") or job["video"]
cap = cv2.VideoCapture(read_path)
if not cap.isOpened():
    read_path = job["video"]
    cap = cv2.VideoCapture(read_path)
if not cap.isOpened():
    fail("could not open video: " + job["video"])
# boxes are in the detection video's pixels; the reading copy may be larger
det_w = float(job.get("frame_width") or 0)
scale = (cap.get(cv2.CAP_PROP_FRAME_WIDTH) / det_w) if det_w and read_path != job["video"] else 1.0

thumbs_dir = job.get("thumbs_dir")
colour_frames = int(job.get("colour_frames") or 180)

# ------------------------------------------------------------- helpers ---


def overlay_tokens(frame):
    h, w = frame.shape[:2]
    band = frame[0 : int(h * 0.2)]
    out = []
    for box, text, conf in reader.readtext(band):
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        x0, x1, y0, y1 = int(min(xs)), int(max(xs)), int(min(ys)), int(max(ys))
        pad = band[max(0, y0 - 3) : min(band.shape[0], y1 + 3), max(0, x0 - 6) : min(w, x1 + 6)]
        bg = [int(v) for v in np.median(pad.reshape(-1, 3), axis=0)] if pad.size else [0, 0, 0]
        out.append({"text": text, "conf": round(float(conf), 3), "x": int(x0 / scale), "y": int(y0 / scale), "w": int((x1 - x0) / scale), "h": int((y1 - y0) / scale), "bg": bg})
    return out


def crop_box(frame, xyxy, margin=0.2):
    H, W = frame.shape[:2]
    x0, y0, x1, y1 = [int(v * scale) for v in xyxy]
    m = int(max(x1 - x0, y1 - y0) * margin)
    return frame[max(0, y0 - m) : min(H, y1 + m), max(0, x0 - m) : min(W, x1 + m)]


def bumper_colour(frame, xyxy):
    """Share of vivid red / vivid blue pixels in the lower half of the box (the bumpers)."""
    H, W = frame.shape[:2]
    x0, y0, x1, y1 = [int(v * scale) for v in xyxy]
    y0 = y0 + (y1 - y0) // 2
    c = frame[max(0, y0) : min(H, y1), max(0, x0) : min(W, x1)]
    if c.size == 0:
        return None
    hsv = cv2.cvtColor(c, cv2.COLOR_BGR2HSV).reshape(-1, 3)
    h, s, v = hsv[:, 0], hsv[:, 1], hsv[:, 2]
    vivid = (s > 110) & (v > 70)
    return float((vivid & ((h <= 10) | (h >= 170))).mean()), float((vivid & (h >= 100) & (h <= 130)).mean())


def word_groups(letter):
    """Connected marks linked into words (the digits of one number), largest first, as point arrays."""
    n, lab, st, cen = cv2.connectedComponentsWithStats(letter)
    comps = [i for i in range(1, n) if 3 <= st[i, cv2.CC_STAT_AREA] <= 400 and st[i, cv2.CC_STAT_HEIGHT] >= 3]
    groups, used = [], set()
    for a in comps:
        if a in used:
            continue
        grp, stack = [a], [a]
        used.add(a)
        while stack:
            b = stack.pop()
            for c in comps:
                if c in used:
                    continue
                hb, hc = st[b, cv2.CC_STAT_HEIGHT], st[c, cv2.CC_STAT_HEIGHT]
                dx, dy = cen[b] - cen[c]
                dist = np.hypot(dx, dy)
                similar = 0.5 <= hb / max(1, hc) <= 2.0
                # digits of one number: close, or further apart but the same size and on one line
                if dist < 1.6 * max(hb, hc) + 2 or (similar and dist < 3.0 * max(hb, hc) + 2 and (abs(dy) < 0.6 * max(hb, hc) or abs(dx) < 0.6 * max(hb, hc))):
                    used.add(c)
                    grp.append(c)
                    stack.append(c)
        if len(grp) >= 2 or st[grp[0], cv2.CC_STAT_WIDTH] > 2 * st[grp[0], cv2.CC_STAT_HEIGHT]:
            groups.append(grp)
    groups.sort(key=lambda gr: -sum(st[i, cv2.CC_STAT_AREA] for i in gr))
    return [np.vstack([np.column_stack(np.nonzero(lab == i))[:, ::-1] for i in gr]).astype(np.float32) for gr in groups]


def text_regions(crop, max_regions=3):
    """Bumper lettering: light marks inside (or at the edge of) the red/blue bumper band, straightened, both ways up."""
    if crop.size == 0 or min(crop.shape[:2]) < 12:
        return []
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    h, s = hsv[..., 0].astype(np.int16), hsv[..., 1].astype(np.int16)
    v = hsv[..., 2].astype(np.int16)
    bump = (s > 80) & (v > 50) & (((h <= 12) | (h >= 160)) | ((h >= 95) & (h <= 135)))
    k = max(5, int(min(crop.shape[:2]) * 0.09)) | 1
    closed = cv2.morphologyEx(bump.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))) > 0
    inside = cv2.erode(closed.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    near = cv2.dilate(bump.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    g = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    bump_v = np.median(g[bump]) if bump.any() else 100
    bright = (g > bump_v + 25) & (s < 130) & ~bump
    # Lettering inside the band, plus lettering at its edge where the band is too thin to
    # enclose it. Ranked separately so edge noise (tape, lights) cannot crowd out real numbers.
    groups = word_groups((inside & bright).astype(np.uint8))[:max_regions] + word_groups((near & ~inside & bright).astype(np.uint8))[:2]
    out = []
    for pts in groups:
        (cx, cy), (w, hh), ang = cv2.minAreaRect(pts)
        if w < hh:
            w, hh, ang = hh, w, ang + 90
        if w < 6 or hh < 3:
            continue
        M = cv2.getRotationMatrix2D((cx, cy), ang, 1.0)
        rot = cv2.warpAffine(g, M, (g.shape[1], g.shape[0]), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        pad = max(2, hh * 0.35)
        x0, x1 = int(max(0, cx - w / 2 - pad)), int(min(g.shape[1], cx + w / 2 + pad + 1))
        y0, y1 = int(max(0, cy - hh / 2 - pad)), int(min(g.shape[0], cy + hh / 2 + pad + 1))
        t = rot[y0:y1, x0:x1]
        if t.size and t.shape[0] >= 4 and t.shape[1] >= 8:
            out.append(t)
            out.append(cv2.rotate(t, cv2.ROTATE_180))
    return out


def read_batch(regions):
    """Digits and confidence for each region (light text on dark)."""
    if not regions:
        return []
    if parseq is not None:
        imgs = []
        for r in regions:
            g = cv2.resize(r, None, fx=32.0 / r.shape[0], fy=32.0 / r.shape[0], interpolation=cv2.INTER_CUBIC)
            imgs.append(np.dstack([g, g, g]))
        out = []
        for i in range(0, len(imgs), 256):
            out += parseq(imgs[i : i + 256])
        return [("".join(ch for ch in t if ch.isdigit()), float(c)) for t, c in out]
    res = []
    for r in regions:
        g = cv2.resize(r, None, fx=64.0 / r.shape[0], fy=64.0 / r.shape[0], interpolation=cv2.INTER_CUBIC)
        g = 255 - cv2.createCLAHE(2.0, (1, 4)).apply(g)
        got = reader.recognize(g, allowlist="0123456789", detail=1)
        best = max(got, key=lambda x: x[2]) if got else (None, "", 0.0)
        res.append((best[1].strip(), float(best[2])))
    return res


def save_thumb(frame, xyxy, track_id):
    """Photo of a robot on its starting spot, for the user to check."""
    c = crop_box(frame, xyxy, 0.35)
    if c.size == 0:
        return None
    c = cv2.resize(c, None, fx=160.0 / c.shape[1], fy=160.0 / c.shape[1], interpolation=cv2.INTER_AREA if c.shape[1] > 160 else cv2.INTER_CUBIC)
    path = os.path.join(thumbs_dir, "start-%s.jpg" % track_id)
    cv2.imwrite(path, c, [cv2.IMWRITE_JPEG_QUALITY, 88])
    return path


# ---------------------------------------------------------------- scan ---
need = {}
for fid in job.get("overlay_frames", []):
    need.setdefault(int(fid), []).append(("overlay", None))
for tr in job.get("tracks", []):
    for b in tr.get("early", []):
        need.setdefault(int(b[0]), []).append(("box", (tr["id"], b[1:])))
    if tr.get("start") and thumbs_dir:
        need.setdefault(int(tr["start"][0]), []).append(("thumb", (tr["id"], tr["start"][1:])))
total = sum(len(v) for v in need.values())
if not total:
    fail("nothing to read")

overlay, regions, owners = [], [], []
thumbs = {}
colour_sum = {tr["id"]: [0.0, 0.0, 0] for tr in job.get("tracks", [])}
colour_series = {tr["id"]: [] for tr in job.get("tracks", [])}
first_fid = {tr["id"]: (tr["early"][0][0] if tr.get("early") else None) for tr in job.get("tracks", [])}
done = 0
last_report = 0.0
index = 0
for fid in sorted(need):
    while index < fid - 1:
        if not cap.grab():
            break
        index += 1
    if index != fid - 1:
        break
    ok, frame = cap.read()
    index += 1
    if not ok:
        break
    for kind, payload in need[fid]:
        if kind == "overlay":
            overlay.append({"frame": fid, "tokens": overlay_tokens(frame)})
        elif kind == "thumb":
            thumbs[payload[0]] = save_thumb(frame, payload[1], payload[0])
        else:
            track_id, xyxy = payload
            c = bumper_colour(frame, xyxy)
            if c:
                colour_series[track_id].append([fid, round(c[0], 4), round(c[1], 4)])
            if c and first_fid[track_id] is not None and fid - first_fid[track_id] <= colour_frames:
                cs = colour_sum[track_id]
                cs[0] += c[0]
                cs[1] += c[1]
                cs[2] += 1
            for r in text_regions(crop_box(frame, xyxy)):
                regions.append(r)
                owners.append((track_id, fid))
        done += 1
    now = time.time()
    if now - last_report >= 0.5:
        last_report = now
        print("PROGRESS %d %d" % (int(done * 0.8), total), flush=True)
cap.release()

reads = {tr["id"]: [] for tr in job.get("tracks", [])}
for (track_id, fid), (digits, conf) in zip(owners, read_batch(regions)):
    if digits:
        reads[track_id].append([digits, round(conf, 3), fid])

colours = {k: [round(v[0] / v[2], 4), round(v[1] / v[2], 4)] for k, v in colour_sum.items() if v[2]}
tmp = args.output + ".tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump({"overlay": overlay, "reads": reads, "colours": colours, "colour_series": colour_series, "thumbs": thumbs, "reader": "parseq" if parseq is not None else "easyocr"}, fh)
os.replace(tmp, args.output)
print("PROGRESS %d %d" % (total, total), flush=True)
print("DONE %.1f" % (time.time() - start), flush=True)
