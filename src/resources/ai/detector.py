"""
Robot detector for Packout. Runs the Roboflow model locally over a match video
and writes a flat JSON array the app's tracker reads:
x_min, y_min, x_max, y_max, class_id, confidence, tracker_id, class_name,
frame_width, frame_height, frame_id, frame_fps  (+ feat on Robot boxes)

Built to stay quick on slow computers and bad internet:

  * Models are loaded with `get_model` and fed frames directly instead
    of going through InferencePipeline, so nothing is paced to real time and
    the frame stride is exact (every Nth frame, not "whatever the clock let
    through").
  * A background thread decodes the video while the model runs, and frames
    that are not analysed are only `grab()`bed (no colour conversion / copy).
  * On Apple Silicon, independent Core ML sessions can process adjacent batches
    concurrently. Results are always written in frame order.
  * The bumper-colour signature (`feat`, formerly appearance.py) is measured on
    the frame that is already in memory, which removes a whole second pass
    over the video.
  * With --min-fps below --fps, the detector measures how fast this computer
    really is and, if a full-rate run would take longer than the video itself,
    drops to --min-fps for the rest of the video.
  * Optional foundation models, the version check and metrics are switched off
    before `inference` is imported: they cost seconds of import time and make
    network calls that stall on a bad connection. Model weights live in
    MODEL_CACHE_DIR (set by the app to a persistent folder), so after the first
    download detection works with no internet at all.

Usage:
  detector.py --video match.mp4 --output output.json [--cover cover.png]
              [--fps 30] [--min-fps 15] [--batch 4] [--workers 1]
  detector.py --warmup            # only download / cache the model, then exit

Prints `PROGRESS done total`, `NOTE text`, `FEATURES` and `DONE seconds` lines.
"""
import argparse
import json
import os
import platform
import queue
import sys
import threading
import time

from detector_batches import predict_batches

_LEAN_ENV = {
    "TF_ENABLE_ONEDNN_OPTS": "0",
    "DISABLE_VERSION_CHECK": "True",
    "METRICS_ENABLED": "False",
    "OTEL_METRICS_ENABLED": "False",
    "INFERENCE_WARNINGS_DISABLED": "True",
}
for _name in (
    "CLIP", "PE", "SAM", "SAM2", "SAM3", "OWLV2", "GAZE", "DOCTR", "EASYOCR",
    "TROCR", "PPOCR", "GROUNDINGDINO", "YOLO_WORLD",
):
    _LEAN_ENV["CORE_MODEL_%s_ENABLED" % _name] = "False"
for _k, _v in _LEAN_ENV.items():
    os.environ.setdefault(_k, _v)

parser = argparse.ArgumentParser()
parser.add_argument("--video")
parser.add_argument("--output")
parser.add_argument("--cover", default=None, help="write a preview frame (PNG) for field calibration")
parser.add_argument("--model-id", default="1294-ai-scouting/14")
parser.add_argument("--fps", type=float, default=30, help="video frames analysed per second of video")
parser.add_argument("--min-fps", type=float, default=None, help="allow dropping to this rate on slow computers")
parser.add_argument("--batch", type=int, default=4)
parser.add_argument("--workers", type=int, choices=(1, 2, 3, 4), help="override the number of local model instances")
# The model's own default (0.4) misses partly hidden robots: on a test match only 1 frame in 8
# showed all six. 0.25 doubles that with almost no extra false boxes; the tracker trusts weak
# boxes less (see confScale in track2.js).
parser.add_argument("--confidence", type=float, default=0.25, help="keep robot boxes at least this confident")
parser.add_argument("--warmup", action="store_true", help="download and cache the model, then exit")
args = parser.parse_args()


def fail(message, code=2):
    print("ERROR: " + message, flush=True)
    sys.exit(code)


api_key = os.environ.get("ROBOFLOW_API_KEY", "").strip()
if not api_key:
    fail("ROBOFLOW_API_KEY is not set. Add your Roboflow API key in Settings.")
if not args.warmup:
    if not args.video or not args.output:
        fail("--video and --output are required")
    if not os.path.isfile(args.video):
        fail("video not found: " + args.video)

start = time.time()

# Importing inference is noisy; keep stdout clean for progress parsing.
_stdout = sys.stdout
sys.stdout = open(os.devnull, "w")
try:
    import cv2
    import numpy as np
    import supervision as sv
    from inference import get_model
finally:
    sys.stdout.close()
    sys.stdout = _stdout


def ready_marker():
    """File the app checks to know this model is in the cache (works offline)."""
    cache = os.environ.get("MODEL_CACHE_DIR", "")
    return os.path.join(cache, "packout-ready-" + args.model_id.replace("/", "-")) if cache else None


def load_model():
    marker = ready_marker()
    try:
        model = get_model(model_id=args.model_id, api_key=api_key)
    except Exception as e:  # noqa: BLE001 - surface a readable reason to the app
        text = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
        if not (marker and os.path.isfile(marker)):
            fail("could not download the detection model — the first run for a model needs internet. (%s)" % text)
        fail("could not load the detection model (%s)" % text)
    if marker and not os.path.isfile(marker):
        try:
            with open(marker, "w") as fh:
                fh.write(time.strftime("%Y-%m-%dT%H:%M:%S"))
        except OSError:
            pass
    return model


if args.warmup:
    load_model()
    print("DONE %.1f" % (time.time() - start), flush=True)
    sys.exit(0)

cap = cv2.VideoCapture(args.video)
if not cap.isOpened():
    fail("could not open video (unsupported codec?): " + args.video)
total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
video_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0

if args.cover:
    # Same frame the original used (t=10s), clamped for short clips.
    t = min(10.0, max(0.0, (total_frames / video_fps) / 2.0))
    cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
    ok, frame = cap.read()
    if ok:
        cv2.imwrite(args.cover, frame)
    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)


def uses_coreml(model):
    # The adapter serializes calls to one ONNX session. Only auto-enable
    # extra copies on the tested backend. Older adapters stay single-model.
    try:
        session = model._model._session
        return "CoreMLExecutionProvider" in session.get_providers()
    except (AttributeError, TypeError, RuntimeError):
        return False


def load_detectors(frame_count):
    primary = load_model()
    models = [primary]
    workers = args.workers
    if workers is None:
        # Compiling another session takes longer than it saves on short clips.
        parallel = (
            sys.platform == "darwin" and platform.machine() == "arm64"
            and args.model_id == "1294-ai-scouting/14" and frame_count >= 512
            and uses_coreml(primary)
        )
        # Two sessions win on short videos. A third improves sustained
        # throughput, but only pays for its startup on longer runs.
        workers = 1
        if parallel:
            workers = 3 if frame_count >= 1536 else 2
    for _ in range(1, workers):
        try:
            extra = get_model(model_id=args.model_id, api_key=api_key)
            if args.workers is None and not uses_coreml(extra):
                break
            models.append(extra)
        except Exception:  # an optional copy must never be required to run
            print("NOTE Could not start an extra detector. Continuing with fewer workers.", flush=True)
            break
    if len(models) > 1:
        print("NOTE Detecting robots with %d parallel model instances." % len(models), flush=True)
    return models


def stride_for(fps):
    return max(1, int(round(video_fps / max(1.0, fps))))


stride = [stride_for(args.fps)]
models = load_detectors(total_frames / stride[0])
slow_stride = stride_for(args.min_fps) if args.min_fps and args.min_fps < args.fps else None

# ---------------------------------------------------------------- decoding ---
# frame_id is 1-based, matching what InferencePipeline used to write.
frames_q = queue.Queue(maxsize=max(8, args.batch * 3))
stop = threading.Event()


def reader():
    index = 0
    next_keep = 0
    try:
        while not stop.is_set():
            if index < next_keep:
                if not cap.grab():
                    break
                index += 1
                continue
            ok, frame = cap.read()
            if not ok:
                break
            frames_q.put((index + 1, frame))
            index += 1
            next_keep += stride[0]
    finally:
        frames_q.put(None)


threading.Thread(target=reader, daemon=True).start()

# -------------------------------------------------------------- appearance ---


def appearance(bgr, x0, y0, x1, y1):
    """[red, blue, saturation, brightness] of the bumper band (lower 55% of the box).
    Same measurement appearance.py makes, but only the crop is converted to HSV."""
    fh, fw = bgr.shape[:2]
    y0 = y0 + int((y1 - y0) * 0.45)
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(fw, x1), min(fh, y1)
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None
    crop = cv2.cvtColor(bgr[y0:y1, x0:x1], cv2.COLOR_BGR2HSV).reshape(-1, 3)
    h, s, v = crop[:, 0], crop[:, 1], crop[:, 2]
    vivid = (s > 110) & (v > 70)
    red = vivid & ((h <= 10) | (h >= 170))
    blue = vivid & (h >= 100) & (h <= 130)
    n = float(len(crop))
    return [
        round(float(red.sum()) / n, 4),
        round(float(blue.sum()) / n, 4),
        round(float(s.mean()) / 255.0, 4),
        round(float(v.mean()) / 255.0, 4),
    ]


# ------------------------------------------------------------------- output ---
tmp_output = args.output + ".tmp"
out = open(tmp_output, "w", encoding="utf-8")
out.write("[")
first_record = [True]


def write_record(rec):
    out.write(("" if first_record[0] else ",") + json.dumps(rec))
    first_record[0] = False


def as_list(results):
    return results if isinstance(results, list) else [results]


single_only = threading.Event()


def run_model(model, batch):
    images = [frame for _, frame in batch]
    # Some older ONNX models accept only one image. Never silently truncate
    # a batch when an adapter returns fewer predictions than requested.
    if len(images) > 1 and not single_only.is_set():
        try:
            results = as_list(model.infer(images, confidence=args.confidence))
            if len(results) == len(images):
                return results
        except Exception:
            pass
        single_only.set()
    return [as_list(model.infer(img, confidence=args.confidence))[0] for img in images]


def handle(batch, results):
    for (frame_id, frame), result in zip(batch, results):
        dets = sv.Detections.from_inference(result)
        if len(dets) == 0:
            continue
        fh, fw = frame.shape[:2]
        names = dets.data.get("class_name")
        for i in range(len(dets)):
            x0, y0, x1, y1 = (float(c) for c in dets.xyxy[i])
            name = str(names[i]) if names is not None else ""
            rec = {
                "x_min": x0, "y_min": y0, "x_max": x1, "y_max": y1,
                "class_id": int(dets.class_id[i]) if dets.class_id is not None else 0,
                "confidence": float(dets.confidence[i]) if dets.confidence is not None else 1.0,
                "tracker_id": "",
                "class_name": name,
                "frame_width": fw, "frame_height": fh,
                "frame_id": frame_id, "frame_fps": video_fps,
            }
            if name == "Robot":
                feat = appearance(frame, int(x0), int(y0), int(x1), int(y1))
                if feat is not None:
                    rec["feat"] = feat
            write_record(rec)


# --------------------------------------------------------------------- loop ---
last_report = 0.0
analysed = 0
measure_from = None  # (time, analysed) after the first batch, which includes warm-up
decided = slow_stride is None
last_frame_id = 0


def batches():
    while True:
        batch = []
        size = 1 if single_only.is_set() else max(1, args.batch)
        while len(batch) < size:
            item = frames_q.get()
            if item is None:
                if batch:
                    yield batch
                return
            batch.append(item)
        yield batch


completed = False
try:
    for batch, results in predict_batches(batches(), models, run_model):
        handle(batch, results)
        analysed += len(batch)
        last_frame_id = batch[-1][0]
        now = time.time()

        if measure_from is None:
            measure_from = (now, analysed)
        elif not decided and analysed - measure_from[1] >= 48:
            per_frame = (now - measure_from[0]) / (analysed - measure_from[1])
            remaining = max(0, total_frames - last_frame_id) / stride[0]
            projected = remaining * per_frame
            video_left = max(0, total_frames - last_frame_id) / video_fps
            decided = True
            if projected > video_left:
                stride[0] = slow_stride
                print(
                    "NOTE This computer is analysing %.0f frames/s — switching to %.0f frames/s of video so detection finishes sooner."
                    % (1.0 / per_frame, video_fps / slow_stride),
                    flush=True,
                )

        if now - last_report >= 0.5:
            last_report = now
            print("PROGRESS %d %d" % (min(last_frame_id, total_frames), total_frames), flush=True)
    completed = True
finally:
    stop.set()
    # unblock the reader if it is waiting on a full queue
    try:
        while True:
            frames_q.get_nowait()
    except queue.Empty:
        pass
    out.write("]")
    out.close()
    if not completed:
        os.remove(tmp_output)

cap.release()
os.replace(tmp_output, args.output)
print("FEATURES", flush=True)
print("PROGRESS %d %d" % (total_frames, total_frames), flush=True)
print("DONE %.1f" % (time.time() - start), flush=True)
