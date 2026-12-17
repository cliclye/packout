/**
 * When does the match start in this video?
 *
 *   1. Motion: robots sit still on their starting spots before the match, so
 *      the start is the first moment a robot moves after a still period.
 *   2. Overlay clock: match videos posted on The Blue Alliance usually begin
 *      with autonomous already running, so there is no still period. The score
 *      overlay's clock then says how far in we are: "0:18" during a 20 s
 *      autonomous means the match started 2 s earlier. A clear countdown
 *      also corrects late motion estimates when the camera hides robots.
 *   3. Otherwise: the first frame that shows every robot.
 *
 * Pure functions over scout.extractFrames output and OCR tokens.
 */

const STILL_EPS = 0.02; // field widths a resting robot may appear to jitter in LAG seconds
const MOVE_EPS = 0.035; // field widths that count as starting to move in LAG seconds
const LAG = 0.5; // seconds between the frames compared
const STILL_FOR = 2; // seconds every robot must be still before the start
const MIN_ROBOTS = 4;

function frameAt(frameTimes, t) {
  let lo = 0;
  let hi = frameTimes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frameTimes[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Largest distance any robot in frame i moved since LAG seconds earlier (null if too few robots). */
function maxMotion(frames, frameTimes, i) {
  const pts = frames[i];
  if (!pts || pts.length < MIN_ROBOTS) return null;
  const j = frameAt(frameTimes, frameTimes[i] - LAG);
  if (j === i || Math.abs(frameTimes[i] - LAG - frameTimes[j]) > 0.25) return null;
  const prev = frames[j];
  if (!prev || prev.length < MIN_ROBOTS) return null;
  let worst = 0;
  for (const p of pts) {
    let near = Infinity;
    for (const q of prev) near = Math.min(near, Math.hypot(p.x - q.x, (p.y - q.y) / 2));
    worst = Math.max(worst, near);
  }
  return worst;
}

/**
 * Start from motion: the robots are still from the first frames on, and the
 * start is the first sustained movement after >= STILL_FOR seconds of that.
 * null when the video opens with robots already moving.
 */
function fromMotion(frames, frameTimes) {
  let stillSince = null;
  let movingRun = 0;
  let movingBeforeStill = 0; // seconds of movement before any long still period
  let lastT = null;
  let lastObserved = -Infinity;
  for (let i = 0; i < frames.length; i++) {
    const t = frameTimes[i];
    const dt = lastT === null ? 0 : Math.min(0.5, t - lastT);
    lastT = t;
    const m = maxMotion(frames, frameTimes, i);
    if (m === null) { movingRun = 0; continue; }
    // Missing frames are not evidence that the field stayed still.
    if (t - lastObserved > LAG) { stillSince = null; movingRun = 0; }
    lastObserved = t;
    const settled = stillSince !== null && t - stillSince >= STILL_FOR;
    if (m < STILL_EPS) {
      if (stillSince === null) stillSince = t;
      movingRun = 0;
      continue;
    }
    if (!settled) {
      // movement before the robots have stood still: being placed, or a video
      // that began mid-match (then it keeps moving and there is no answer)
      stillSince = null;
      movingBeforeStill += dt;
      if (movingBeforeStill > 3) return null;
      continue;
    }
    if (m > MOVE_EPS) {
      movingRun++;
      if (movingRun >= 3) {
        // the movement began within the LAG window before the first moving frame
        const first = frameTimes[i - movingRun + 1];
        return { time: Math.max(0, Math.round((first - LAG * 0.6) * 10) / 10), source: 'motion' };
      }
    }
    // between still and moving: a robot is just starting, keep watching
  }
  return null;
}

/** "0:18" / "2:15" / "18" → seconds. */
function clockSeconds(text) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(text));
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return null;
}

/**
 * Start from the overlay clock.
 * @param reads  [{ time: video seconds, tokens: [text, ...] }] for frames early in the video
 * @param autoSeconds length of autonomous for this game
 * Reads during autonomous show at most autoSeconds; each one implies
 * start = time - (autoSeconds - clock). The answer is the value most reads
 * agree on (a clock read in the last seconds of teleop disagrees with them).
 */
function fromClock(reads, autoSeconds = 20) {
  const implied = [];
  for (const r of reads) {
    for (const c of new Set(r.tokens.map(clockSeconds))) {
      if (c === null || c > autoSeconds || c === 0) continue;
      implied.push(r.time - (autoSeconds - c));
    }
  }
  if (implied.length < 2) return null;
  implied.sort((a, b) => a - b);
  // largest group of reads within 1.5 s of each other
  let best = null;
  for (let i = 0; i < implied.length; i++) {
    let j = i;
    while (j + 1 < implied.length && implied[j + 1] - implied[i] <= 1.5) j++;
    if (!best || j - i > best.j - best.i) best = { i, j };
  }
  if (best.j - best.i + 1 < 2) return null;
  const group = implied.slice(best.i, best.j + 1);
  const t = group[Math.floor(group.length / 2)];
  return { time: Math.max(0, Math.round(t * 10) / 10), source: 'clock', agree: group.length };
}

function chooseStart(motion, clock) {
  if (!motion) return clock;
  if (clock && clock.agree >= 3 && Math.abs(clock.time - motion.time) > 1.5) return clock;
  return motion;
}

/** First frame with at least `count` robots (the field is in view and robots are placed). */
function fromFirstFull(frames, frameTimes, count = 6) {
  for (let n = count; n >= MIN_ROBOTS; n--) {
    const i = frames.findIndex((f) => f.length >= n);
    if (i >= 0) return { time: Math.round(frameTimes[i] * 10) / 10, source: 'first-frame' };
  }
  return { time: 0, source: 'first-frame' };
}

module.exports = { fromMotion, fromClock, chooseStart, fromFirstFull, clockSeconds, maxMotion };
