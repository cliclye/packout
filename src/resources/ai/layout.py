"""
Finds broadcast picture-in-picture panels (side cameras, sponsor logos) that
cover the bottom of the field view, so their contents are not tracked as robots.

Event streams often put a band of extra camera feeds across the bottom of the
picture. The field calibration reaches under that band (the near wall is hidden
behind it), so a robot or a sign inside a side camera would be mapped onto the
field as an extra robot. The band's top edge is a sharp line that stays put for
the whole video, while the field behind it changes: a row where most columns
step sharply in (almost) every sampled frame.

Usage: layout.py --video v.mp4 --output out.json
Output: { "width", "height", "overlays": [[x0, y0, x1, y1], ...] }  (pixels; empty when none)
"""
import argparse
import json
import os

import cv2
import numpy as np

parser = argparse.ArgumentParser()
parser.add_argument("--video", required=True)
parser.add_argument("--output", required=True)
parser.add_argument("--samples", type=int, default=24)
args = parser.parse_args()

cap = cv2.VideoCapture(args.video)
if not cap.isOpened():
    print("ERROR: could not open video", flush=True)
    raise SystemExit(2)
n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

steps = []  # per sampled frame: (H-1, W) bool, sharp change between a row and the next
for i in range(args.samples):
    cap.set(cv2.CAP_PROP_POS_FRAMES, int((0.05 + 0.9 * i / max(1, args.samples - 1)) * max(1, n - 1)))
    ok, frame = cap.read()
    if not ok:
        continue
    g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY).astype(np.int16)
    steps.append(np.abs(np.diff(g, axis=0)) > 30)
cap.release()

overlays = []
if len(steps) >= 8:
    S = np.stack(steps)  # frames x rows x cols
    # a column belongs to the border at a row if it steps there in >= 80% of frames
    persistent = S.mean(axis=0) >= 0.8  # rows x cols
    lo = int(H * 0.45)  # only the lower part of the picture
    share = persistent[lo:].mean(axis=1)
    row = int(np.argmax(share)) + lo
    if share[row - lo] >= 0.5:
        # the panel spans the columns where the border is (allowing short gaps)
        cols = persistent[max(0, row - 1) : row + 2].any(axis=0).astype(np.uint8)
        k = max(3, W // 40)
        cols = cv2.morphologyEx(cols.reshape(1, -1), cv2.MORPH_CLOSE, np.ones((1, k), np.uint8)).ravel()
        x = 0
        while x < W:
            if cols[x]:
                x0 = x
                while x < W and cols[x]:
                    x += 1
                if x - x0 >= W * 0.1:
                    overlays.append([x0, row + 1, x, H])
            x += 1

tmp = args.output + ".tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump({"width": W, "height": H, "overlays": overlays}, fh)
os.replace(tmp, args.output)
print("DONE %d" % len(overlays), flush=True)
