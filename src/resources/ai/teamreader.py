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

# Each stage runs in a separate process. Only load the models it will use.
job = {}
if not args.warmup:
    with open(args.job, "r", encoding="utf-8") as fh:
        job = json.load(fh)
MODE = job.get("mode", "read")
need_detector = MODE != "score"
need_parseq = args.warmup or MODE == "score" or (MODE == "read" and bool(job.get("tracks")))

_stdout = sys.stdout
sys.stdout = open(os.devnull, "w")
try:
    import cv2
    import numpy as np
    if need_detector:
        import easyocr
finally:
    sys.stdout.close()
    sys.stdout = _stdout


def fail(message, code=2):
    print("ERROR: " + message, flush=True)
    sys.exit(code)


# The text detector is ~7x faster on a GPU (Apple MPS, NVIDIA CUDA); on CPU fewer frames are read.
try:
    import torch

    GPU = "mps" if torch.backends.mps.is_available() else (True if torch.cuda.is_available() else False)
except Exception:  # noqa: BLE001
    GPU = False

if need_detector:
    try:
        kwargs = {"verbose": False, "recognizer": MODE != "prepare"}
        if args.models:
            kwargs["model_storage_directory"] = os.path.join(args.models, "easyocr")
            os.makedirs(kwargs["model_storage_directory"], exist_ok=True)
        try:
            reader = easyocr.Reader(["en"], gpu=GPU, **kwargs)
            if GPU == "mps" and os.environ.get("TEAMREADER_FP16", "1") == "1":
                # half precision on Apple GPUs: the text detector runs ~1.3x faster, same boxes
                import torch

                class _Half(torch.nn.Module):
                    def __init__(self, m):
                        super().__init__()
                        self.m = m.half()

                    def forward(self, x):
                        y, f = self.m(x.half())
                        return y.float(), f.float()

                reader.detector = _Half(reader.detector)
        except Exception:  # noqa: BLE001 - a GPU that won't start: use the CPU
            GPU = False
            reader = easyocr.Reader(["en"], gpu=False, **kwargs)
    except Exception as e:  # noqa: BLE001
        fail("could not load the text reader (the first run needs internet to download it): %s" % str(e).splitlines()[0])

# PARSeq reads small, blurry bumper digits several times more often than EasyOCR.
parseq = None
if need_parseq:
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

cap = None
scale = 1.0
if MODE != "score":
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
    for box, text, conf in reader.readtext(band, batch_size=16 if GPU else 1):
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


# Keep the original magnification but trim padding around the bumper.
# The darkest channel suppresses both red and blue behind white lettering.
TILE = 288
TILE_HEIGHT = 112


def _warp_quad(img, quad, pad=0.15):
    """A detected text box (4 corners) cut out and straightened, a little padded."""
    q = np.array(quad, np.float32)
    w = max(np.linalg.norm(q[1] - q[0]), np.linalg.norm(q[2] - q[3]))
    h = max(np.linalg.norm(q[3] - q[0]), np.linalg.norm(q[2] - q[1]))
    if w < 6 or h < 4:
        return None
    c = q.mean(0)
    q = c + (q - c) * np.array([1 + pad * h / w, 1 + 2 * pad])
    if h > w:  # vertical text box: start from the next corner so the long side runs left to right
        q = np.roll(q, -1, axis=0)
        w, h = h, w
    M = cv2.getPerspectiveTransform(q.astype(np.float32), np.float32([[0, 0], [w, 0], [w, h], [0, h]]))
    return cv2.warpPerspective(img, M, (int(w), int(h)), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def detect_text_regions(crops, on_progress=None):
    """Bumper numbers in robot crops, found by EasyOCR's scene-text detector (CRAFT).

    Crops are enlarged and packed 16 to a mosaic so one detector pass covers 16
    robots. Each detected box is straightened and kept both ways up, in the
    darkest colour channel (white digits stand out on red and on blue alike).
    Returns one list of regions per crop.
    """
    out = [[] for _ in crops]
    per = 16
    for s in range(0, len(crops), per):
        if on_progress:
            on_progress(s / max(1, len(crops)))
        group = crops[s : s + per]
        mos = np.zeros((TILE_HEIGHT * 4, TILE * 4), np.uint8)
        tiles = []
        for i, c in enumerate(group):
            y, x = (i // 4) * TILE_HEIGHT, (i % 4) * TILE
            tile = mos[y : y + TILE_HEIGHT, x : x + TILE]
            if c.size:
                enlarged = cv2.resize(c, (384, 384), interpolation=cv2.INTER_CUBIC)
                tile[:] = enlarged[224:336, 48:336].min(axis=2)
            tiles.append(tile)
        hl, fl = reader.detect(cv2.cvtColor(mos, cv2.COLOR_GRAY2BGR), canvas_size=TILE * 4, mag_ratio=1.0, text_threshold=0.35, low_text=0.2, link_threshold=0.3, min_size=8)
        quads = [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]] for x0, x1, y0, y1 in hl[0]] + [list(map(list, q)) for q in fl[0]]
        for q in quads:
            q = np.array(q, np.float32)
            cx, cy = q.mean(0)
            i = int(cy // TILE_HEIGHT) * 4 + int(cx // TILE)
            if i >= len(group) or i < 0:
                continue
            q -= [(i % 4) * TILE, (i // 4) * TILE_HEIGHT]
            r = _warp_quad(tiles[i], q)
            if r is not None and r.shape[0] >= 4:
                out[s + i].append(r)
                out[s + i].append(cv2.rotate(r, cv2.ROTATE_180))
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


def score_candidates(regions, candidates):
    """How well each known team number explains each region, by PARSeq itself.

    Reading free text and then matching it to a team throws away everything the
    model half-saw: a blurry "2522" read as "2S22" or "252" counts for nothing.
    Here the model is asked directly: given this crop, how likely is "2522",
    how likely "955", ... (teacher-forced log-likelihood of each candidate, EOS
    included), and how likely its own best free reading. Returns, per region,
    (free text digits, free confidence, candidate log-likelihoods, free-reading
    log-likelihood): one pass gives both the plain read and the scores.
    """
    # Keep numeric postprocessing on CPU. If the installed Torch backend lacks
    # an operator, restart the batch on CPU without changing region ownership.
    if GPU:
        try:
            return _score_on_device(regions, candidates, "mps" if GPU == "mps" else "cuda")
        except RuntimeError as e:
            print("WARN retrying bumper scoring on CPU: %s" % str(e).splitlines()[0], flush=True)
    return _score_on_device(regions, candidates, "cpu")


def _score_on_device(regions, candidates, device):
    model = parseq.model.to(device)
    vocab = model.vocab
    cands = [c for c in candidates if c and all(ch in vocab for ch in c)]
    if not cands or not regions:
        return []
    gt_np, _ = model.build_target(cands)
    gt = torch.from_numpy(gt_np).long()[:, : max(len(c) for c in cands) + 2]
    gt_in, gt_out = gt[:, :-1], gt[:, 1:]
    L = gt_in.shape[1]
    pad = len(vocab) + 2
    eos = len(vocab)
    pad_mask = ~(((gt_in == pad) | (gt_in == eos)).int().cumsum(-1) > 0)  # (C, L)
    causal = torch.tril(torch.ones(L, L, dtype=torch.bool))
    C = len(cands)
    allowed = torch.tensor([i for i, ch in enumerate(vocab) if ch.isdigit()] + [eos])
    imgs = []
    for r in regions:
        g = cv2.resize(r, None, fx=32.0 / r.shape[0], fy=32.0 / r.shape[0], interpolation=cv2.INTER_CUBIC)
        imgs.append(np.dstack([g, g, g]))
    out = []
    with torch.inference_mode():
        for batch in parseq.pre_processor(imgs):
            batch = batch.to(device=device, dtype=next(model.parameters()).dtype)
            feats = model.feat_extractor(batch)["features"][:, 1:, :]
            raw = model.decode_autoregressive(feats).float().cpu()
            texts = model.postprocessor(raw)
            free = raw.log_softmax(-1)  # (B, T, V)

            # the same, allowing only digits (and the end): bumpers carry numbers, and a
            # stylised 8 read as "B" must not make every number look unlikely
            dig = free[..., allowed].max(-1)
            d_eos = (allowed[dig.indices] == eos).int().cumsum(-1)
            d_keep = (d_eos == 0) | ((d_eos == 1) & (allowed[dig.indices] == eos))
            digit_ll = (dig.values * d_keep).sum(-1)
            B = feats.shape[0]
            mem = feats.repeat_interleave(C, dim=0)
            tin = gt_in.repeat(B, 1)
            tout = gt_out.repeat(B, 1)
            mask = (causal.unsqueeze(0) & pad_mask.repeat(B, 1).unsqueeze(1)).unsqueeze(1).int()
            logits = model.head(model.decode(tin.to(device), mem, mask.to(device))).float().cpu().log_softmax(-1)
            tok = logits.gather(-1, tout.clamp(max=logits.shape[-1] - 1).unsqueeze(-1)).squeeze(-1)
            ll = (tok * (tout != pad)).sum(-1).view(B, C)
            for i in range(B):
                t, c = texts[i]
                out.append(("".join(ch for ch in t if ch.isdigit()), float(c), [round(float(v), 2) for v in ll[i]], round(float(digit_ll[i]), 2)))
    return out


def save_thumb(frame, xyxy, track_id):
    """Photo of a robot on its starting spot, for the user to check."""
    c = crop_box(frame, xyxy, 0.35)
    if c.size == 0:
        return None
    c = cv2.resize(c, None, fx=160.0 / c.shape[1], fy=160.0 / c.shape[1], interpolation=cv2.INTER_AREA if c.shape[1] > 160 else cv2.INTER_CUBIC)
    path = os.path.join(thumbs_dir, "start-%s.jpg" % track_id)
    cv2.imwrite(path, c, [cv2.IMWRITE_JPEG_QUALITY, 88])
    return path


# ------------------------------------------------------ prepare / score ---
if MODE == "prepare":
    # Finding the text is most of the work and depends only on where the robots are, so it
    # is done once per video; tracking again (other teams, other calibration) only re-scores.
    boxes = job["boxes"]  # [[frame id, x0, y0, x1, y1], ...]
    by_fid = {}
    for k, b in enumerate(boxes):
        by_fid.setdefault(int(b[0]), []).append(k)
    # Keep compact copies. A view would keep the entire decoded frame alive
    # for every sampled instant until CRAFT finishes.
    crops, crop_box_ids = [], []
    index = 0
    last_report = 0.0
    fids = sorted(by_fid)
    if not GPU:  # a CPU finds text several times slower: a third of the frames
        fids = fids[::3]
    for n, fid in enumerate(fids):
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
        for k in by_fid[fid]:
            crops.append(crop_box(frame, boxes[k][1:]).copy())
            crop_box_ids.append(k)
        if time.time() - last_report >= 0.5:
            last_report = time.time()
            print("PROGRESS %d 1000" % int(100 * n / max(1, len(fids))), flush=True)
    cap.release()
    found = detect_text_regions(crops, lambda f: print("PROGRESS %d 1000" % int(100 + 900 * f), flush=True))
    strips, widths, owner = [], [], []
    for k, rs in zip(crop_box_ids, found):
        for r in rs:
            g = cv2.resize(r, None, fx=32.0 / r.shape[0], fy=32.0 / r.shape[0], interpolation=cv2.INTER_CUBIC)
            strips.append(g)
            widths.append(g.shape[1])
            owner.append(k)
    strip = np.concatenate(strips, axis=1) if strips else np.zeros((32, 0), np.uint8)
    tmp = args.output + ".part.npz"
    np.savez_compressed(tmp, strip=strip, widths=np.array(widths, np.int32), owner=np.array(owner, np.int32))
    os.replace(tmp, args.output)
    print("PROGRESS 1000 1000", flush=True)
    print("DONE %.1f regions %d crops %d" % (time.time() - start, len(widths), len(crops)), flush=True)
    sys.exit(0)

if MODE == "score":
    if parseq is None:
        fail("the number reader is not installed")
    d = np.load(job["regions"])
    strip, widths, owner = d["strip"], d["widths"], d["owner"]
    keep = set(int(k) for k in job["boxes"]) if job.get("boxes") is not None else None
    regions, region_box = [], []
    x = 0
    for w, k in zip(widths, owner):
        if keep is None or int(k) in keep:
            regions.append(strip[:, x : x + int(w)])
            region_box.append(int(k))
        x += int(w)
    cands = [str(c) for c in job["candidates"]]
    scored = score_candidates(regions, cands) if regions else []
    with open(args.output + ".part", "w", encoding="utf-8") as fh:
        json.dump({"candidates": cands, "scores": [[k, lls, free_ll, digits, round(conf, 3)] for k, (digits, conf, lls, free_ll) in zip(region_box, scored)]}, fh)
    os.replace(args.output + ".part", args.output)
    print("DONE %.1f regions %d" % (time.time() - start, len(regions)), flush=True)
    sys.exit(0)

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
crops, crop_owners = [], []
# how many robot crops to read: all on a GPU, about one in four frames on a CPU
budget = int(job.get("budget") or 0) or 2400
if not GPU:  # a CPU reads several times slower: fewer crops so it stays a few minutes
    budget = min(budget, int(os.environ.get("TEAMREADER_CPU_BUDGET") or 600))
n_boxes = sum(len(tr.get("early", [])) for tr in job.get("tracks", []))
stride = max(1, -(-n_boxes // budget))
sampled = set()
for tr in job.get("tracks", []):
    for b in tr.get("early", [])[::stride]:
        sampled.add((tr["id"], int(b[0])))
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
            if (track_id, fid) in sampled:
                crops.append(crop_box(frame, xyxy).copy())
                crop_owners.append((track_id, fid))
        done += 1
    now = time.time()
    if now - last_report >= 0.5:
        last_report = now
        print("PROGRESS %d %d" % (int(done * 0.4), total), flush=True)
cap.release()

# Text in each robot crop: the scene-text detector, or the older bumper heuristic if it fails.
try:
    progress = lambda f: print("PROGRESS %d %d" % (int(total * (0.4 + 0.45 * f)), total), flush=True)
    found = detect_text_regions(crops, progress)
except Exception as e:  # noqa: BLE001
    print("WARN text detector failed, using the simple finder: %s" % str(e).splitlines()[0], flush=True)
    found = [text_regions(c) for c in crops]
for owner, rs in zip(crop_owners, found):
    for r in rs:
        regions.append(r)
        owners.append(owner)

reads = {tr["id"]: [] for tr in job.get("tracks", [])}
# Known team numbers (from the overlay or schedule): score each against every region.
candidates = [str(c) for c in (job.get("candidates") or [])]
scores = {tr["id"]: [] for tr in job.get("tracks", [])}
scored = False
if candidates and parseq is not None:
    try:
        for (track_id, fid), (digits, conf, lls, free_ll) in zip(owners, score_candidates(regions, candidates)):
            scores[track_id].append([fid, lls, free_ll])
            if digits:
                reads[track_id].append([digits, round(conf, 3), fid])
        scored = True
    except Exception as e:  # noqa: BLE001 - plain reads still work
        print("WARN candidate scoring failed: %s" % str(e).splitlines()[0], flush=True)
        reads = {tr["id"]: [] for tr in job.get("tracks", [])}
        scores = {}
if not scored:
    for (track_id, fid), (digits, conf) in zip(owners, read_batch(regions)):
        if digits:
            reads[track_id].append([digits, round(conf, 3), fid])
if os.environ.get("TEAMREADER_DUMP"):
    dump = os.environ["TEAMREADER_DUMP"]
    os.makedirs(dump, exist_ok=True)
    for i, ((track_id, fid), r) in enumerate(zip(owners, regions)):
        if i % 2 == 0:  # skip the upside-down copy
            cv2.imwrite(os.path.join(dump, "%s_%06d_%05d.png" % (track_id, fid, i)), r)

colours = {k: [round(v[0] / v[2], 4), round(v[1] / v[2], 4)] for k, v in colour_sum.items() if v[2]}
tmp = args.output + ".tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump({"overlay": overlay, "reads": reads, "candidates": candidates, "scores": scores, "colours": colours, "colour_series": colour_series, "thumbs": thumbs, "reader": "parseq" if parseq is not None else "easyocr"}, fh)
os.replace(tmp, args.output)
print("PROGRESS %d %d" % (total, total), flush=True)
print("DONE %.1f" % (time.time() - start), flush=True)
