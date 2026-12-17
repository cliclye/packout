/**
 * Synthetic accuracy benchmark for the robot tracker.
 *
 *   node test/track-sim.test.js [seeds=8] [--no-color]
 *   SEED_OFFSET=72 node test/track-sim.test.js 40  # independent matches
 *   TRACKER='{"gate":20}' overrides tracker settings
 *
 * Simulates six robots (random driving, bumping, pauses) and the detector's
 * failure modes (missed boxes, occlusion bursts when robots overlap, noisy and
 * outlier boxes, short-lived false positives), runs both trackers on the
 * resulting detections and scores them against the known true paths.
 *
 * It exits non-zero if the improved tracker is not clearly better than the
 * legacy one, so regressions in tracking quality fail loudly.
 */
const assert = require('assert');
const scout = require('../src/main/scout');

const WITH_COLOR = !process.argv.includes('--no-color');
const TRACKER = process.env.TRACKER ? JSON.parse(process.env.TRACKER) : undefined;
// OFF=outage,miss,ghost,crowd switches individual failure modes off, to see which one hurts.
const OFF = new Set((process.env.OFF || '').split(','));
const FPS = 30;
const DURATION = 150;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

function simulate(seed) {
  const r = rng(seed);
  const N = 6;
  // metric coordinates u = x, v = y / 2
  const bots = Array.from({ length: N }, (_, i) => {
    const left = i < 3;
    return {
      u: left ? 0.12 + 0.1 * r() : 0.78 + 0.1 * r(),
      v: 0.05 + 0.14 * (i % 3) + 0.03 * r(),
      vu: 0, vv: 0,
      goal: null, pause: 0,
      width: 0.06 + 0.025 * r(),
      // colour signature: alliance colour plus a per-robot offset
      color: [left ? 0.8 : 0.15, 0.3, left ? 0.15 : 0.8].map((c) => c + 0.12 * gauss(r)),
    };
  });
  const truth = bots.map(() => []);
  const frames = [];
  const dt = 1 / FPS;
  const ghosts = [];
  const outage = bots.map(() => 0);

  for (let f = 0; f < DURATION * FPS; f++) {
    const time = f * dt;
    // --- physics
    bots.forEach((b) => {
      if (b.pause > 0) { b.pause -= dt; b.vu *= 0.9; b.vv *= 0.9; }
      else {
        if (!b.goal || Math.hypot(b.goal.u - b.u, b.goal.v - b.v) < 0.03) {
          b.goal = { u: 0.05 + 0.9 * r(), v: 0.03 + 0.44 * r() };
          b.pause = r() < 0.5 ? 3 * r() : 0;
        }
        const du = b.goal.u - b.u; const dv = b.goal.v - b.v; const d = Math.hypot(du, dv) || 1;
        const maxV = 0.2;
        b.vu += (du / d) * 0.18 * dt + 0; b.vv += (dv / d) * 0.18 * dt;
        const sp = Math.hypot(b.vu, b.vv);
        if (sp > maxV) { b.vu *= maxV / sp; b.vv *= maxV / sp; }
      }
      b.u += b.vu * dt; b.v += b.vv * dt;
      b.u = Math.min(0.98, Math.max(0.02, b.u)); b.v = Math.min(0.49, Math.max(0.01, b.v));
    });
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      const du = bots[j].u - bots[i].u; const dv = bots[j].v - bots[i].v; const d = Math.hypot(du, dv);
      if (d < 0.04 && d > 0) { const push = (0.04 - d) / 2; bots[i].u -= (du / d) * push; bots[i].v -= (dv / d) * push; bots[j].u += (du / d) * push; bots[j].v += (dv / d) * push; }
    }
    bots.forEach((b, i) => truth[i].push({ time, u: b.u, v: b.v }));

    // --- detector
    const dets = [];
    bots.forEach((b, i) => {
      if (outage[i] > 0) { outage[i] -= dt; return; }
      if (!OFF.has('outage') && r() < dt / 10) { outage[i] = 0.2 + 1.3 * r(); return; }
      const crowded = bots.some((o, j) => j !== i && Math.hypot(o.u - b.u, o.v - b.v) < 0.07);
      if (!OFF.has('miss') && r() > (crowded && !OFF.has('crowd') ? 0.6 : 0.95)) return;
      const outlier = r() < 0.03;
      const s = outlier ? 6 : 1;
      const u = b.u + gauss(r) * 0.009 * s;
      const v = b.v + gauss(r) * 0.006 * s;
      const persp = 0.55 + 1.0 * (b.v / 0.5);
      const w = b.width * persp * (1 + gauss(r) * 0.06);
      const conf = Math.min(0.97, Math.max(0.4, (crowded ? 0.6 : 0.85) + gauss(r) * 0.08));
      const fs = (crowded ? 0.1 : 0.04);
      dets.push({ id: i, u, v, w, conf, f: WITH_COLOR ? b.color.map((c) => c + gauss(r) * fs) : undefined });
    });
    if (!OFF.has('ghost') && r() < 0.004) ghosts.push({ u: r(), v: 0.5 * r(), vu: 0.02 * gauss(r), vv: 0.01 * gauss(r), life: 1 + 4 * r() });
    for (let g = ghosts.length - 1; g >= 0; g--) {
      const gh = ghosts[g];
      gh.u += gh.vu * dt; gh.v += gh.vv * dt; gh.life -= dt;
      if (gh.life <= 0) ghosts.splice(g, 1);
      else if (r() < 0.85) dets.push({ u: gh.u, v: gh.v, w: 0.04, conf: 0.4 + 0.2 * r(), f: WITH_COLOR ? [r(), r(), r()] : undefined });
    }
    if (!dets.length) continue; // the detector writes nothing for empty frames
    dets.sort((a, b) => b.conf - a.conf);
    frames.push(dets.map((d) => {
      const p = new scout.Point(d.u, d.v * 2, time);
      p.conf = d.conf; p.w = d.w; p.id = d.id; if (d.f) p.f = d.f;
      return p;
    }));
  }
  const frameTimes = frames.map((f) => f[0].time);
  return { truth, frames, frameTimes };
}

function score(history, truthTrack, others, t0) {
  // sample the estimate by holding the last value, so a tracker with gaps pays for them
  let k = 0;
  const errs = [];
  let idWrong = 0; let n = 0; let stale = 0;
  for (const [index, tp] of truthTrack.entries()) {
    if (tp.time < t0) continue;
    while (k + 1 < history.length && history[k + 1].time <= tp.time) k++;
    const h = history[k];
    if (!h || h.time > tp.time + 0.5) continue;
    const e = Math.hypot(h.x - tp.u, (h.y - tp.v * 2) / 2);
    errs.push(e); n++;
    if (tp.time - h.time > 0.1) stale++;
    const nearestOther = Math.min(...others.map((o) => Math.hypot(h.x - o[index].u, (h.y - o[index].v * 2) / 2)));
    if (e > 0.05 && nearestOther < e) idWrong++;
  }
  errs.sort((a, b) => a - b);
  let jumps = 0;
  for (let i = 1; i < history.length; i++) if (Math.hypot(history[i].x - history[i - 1].x, (history[i].y - history[i - 1].y) / 2) > 0.03) jumps++;
  return {
    mean: errs.reduce((a, b) => a + b, 0) / Math.max(1, n),
    p95: errs[Math.floor(errs.length * 0.95)] || 0,
    idWrong: idWrong / Math.max(1, n),
    stale: stale / Math.max(1, n),
    jumps,
    samples: history.length,
  };
}

const seeds = Number(process.argv[2]) || 8;
const offset = Number(process.env.SEED_OFFSET || 0);
const timings = [];
const agg = { legacy: [], improved: [] };
for (let s = 1; s <= seeds; s++) {
  const { truth, frames, frameTimes } = simulate((s + offset) * 101);
  const autoFrames = new Set();
  for (const legacy of [true, false]) {
    const teams = ['a', 'b', 'c', 'd', 'e', 'f'];
    let res;
    try {
      const start = performance.now();
      res = scout.trackRobots(frames, autoFrames, teams, { redOnLeft: false, legacy, frameTimes, tracker: TRACKER });
      if (!legacy) timings.push(performance.now() - start);
    } catch (e) {
      throw new Error(`Seed ${s}, ${legacy ? 'legacy' : 'improved'} tracker failed`, { cause: e });
    }
    // The tracker numbers robots by detection order at the start; map each to the nearest true robot there.
    const first = frameTimes[res.firstFrameIndex];
    const at = (i) => truth[i].reduce((best, p) => (Math.abs(p.time - first) < Math.abs(best.time - first) ? p : best));
    res.robots.forEach((rb, idx) => {
      const h0 = rb.history[0];
      let bi = 0; let bd = Infinity;
      truth.forEach((_, i) => { const d = Math.hypot(h0.x - at(i).u, (h0.y - at(i).v * 2) / 2); if (d < bd) { bd = d; bi = i; } });
      const others = truth.filter((_, i) => i !== bi);
      const m = score(rb.history, truth[bi], others.map((o) => o), first);
      agg[legacy ? 'legacy' : 'improved'].push(m);
    });
  }
}
const avg = (rows, k) => rows.reduce((a, r) => a + r[k], 0) / rows.length;
console.log(`seeds=${seeds}, robots scored per tracker: ${agg.improved.length}`);
assert.strictEqual(agg.improved.length, seeds * 6);
timings.sort((a, b) => a - b);
console.log('Median tracking time per match (ms)', timings[Math.floor(timings.length / 2)].toFixed(1));
console.log('metric                 legacy    improved');
const out = {};
for (const [k, label] of [['mean', 'mean error (fw)'], ['p95', '95% error (fw)'], ['idWrong', 'wrong-robot time'], ['stale', 'stale (>0.1s) time'], ['jumps', 'jumps >0.03/robot'], ['samples', 'samples/robot']]) {
  const a = avg(agg.legacy, k); const b = avg(agg.improved, k);
  out[k] = [a, b];
  console.log(label.padEnd(22), a.toFixed(4).padStart(8), b.toFixed(4).padStart(10));
}
assert(out.mean[1] < out.mean[0], 'improved tracker should have lower mean error');
assert(out.idWrong[1] <= out.idWrong[0], 'improved tracker should not swap robots more');
assert(out.jumps[1] <= out.jumps[0], 'improved tracker should not jump more');
// Pin the accuracy budget to the standard eight matches. Smaller samples
// can have very different occlusions and are useful for quick experiments.
if (!offset && seeds === 8 && !TRACKER && !process.env.OFF) {
  assert(out.mean[1] < (WITH_COLOR ? 0.025 : 0.25), `mean error regressed: ${out.mean[1]}`);
  assert(out.idWrong[1] < (WITH_COLOR ? 0.08 : 0.65), `wrong-robot time regressed: ${out.idWrong[1]}`);
  assert(out.stale[1] < 0.005, 'accuracy must not come from losing tracks');
}
// A stray box at the right position but implausible size must not pull a
// track off target. Two nearby tracks competing for one box can only use it once.
{
  const { trackOffline } = require('../src/main/track2');
  const point = (x, time, w = 0.05) => ({ x, y: 0.4, time, w, conf: 0.95 });
  const frames = [
    [point(0.3, 0), point(0.34, 0)],
    [point(0.3, 0.04, 0.25)],
    [point(0.33, 0.08)],
    [point(0.3, 0.12), point(0.34, 0.12)],
  ];
  const matches = [];
  trackOffline(frames, frames[0], ['A', 'B'], 0, new Set(), {
    onFrame: (i, time, assignment) => matches.push(assignment),
  });
  assert.deepStrictEqual(matches, [[-1, -1], [-1, 0], [0, 1]]);
}
// A robot hidden for 5 s: its position for the whole gap is a guess, so all of it is
// marked lost (not drawn, not imported). A 1 s blink is short enough to keep.
{
  const { trackOffline } = require('../src/main/track2');
  const frames = [];
  for (let i = 0; i <= 15 * FPS; i++) {
    const t = i / FPS;
    const hidden = (t > 5 && t < 10) || (t > 12 && t < 13);
    frames.push(hidden ? [] : [Object.assign({ x: 0.2 + t * 0.02, y: 0.5, time: t, conf: 0.9, w: 0.05 })]);
  }
  const [path] = trackOffline(frames, [frames[0][0]], ['A'], 0, new Set(), { redOnLeft: false });
  const at = (t) => path.history.reduce((b, h) => (Math.abs(h.time - t) < Math.abs(b.time - t) ? h : b));
  assert.strictEqual(at(3).lost, false, 'seen: not lost');
  assert.strictEqual(at(5.5).lost, true, 'just hidden for a long stretch: lost');
  assert.strictEqual(at(7.5).lost, true, 'hidden for a while: lost');
  assert.strictEqual(at(9.7).lost, true, 'about to be seen again after a long gap: still a guess');
  assert.strictEqual(at(10.5).lost, false, 'seen again');
  assert.strictEqual(at(12.5).lost, false, 'a 1 s blink: kept');
}
// Detections inside the broadcast's side-camera panels are dropped before tracking.
{
  const scout = require('../src/main/scout');
  const dets = [{ x_min: 1130, x_max: 1180, y_min: 490, y_max: 537, frame_width: 1280 }, { x_min: 600, x_max: 680, y_min: 380, y_max: 460, frame_width: 1280 }];
  const kept = scout.dropOverlayDetections(dets, { width: 1280, height: 720, overlays: [[0, 465, 1280, 720]] });
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(scout.dropOverlayDetections(dets, { width: 1280, height: 720, overlays: [] }).length, 2);
}

// After a disappearance, one faint box must not re-establish an identity.
{
  const { trackOffline } = require('../src/main/track2');
  const point = (time, conf) => ({ x: 0.2, y: 0.5, time, conf, f: [0.25, 0, 0.3, 0.4] });
  const frames = [[point(0, 0.9)], [point(0.75, 0.4)], [point(0.8, 0.9)]];
  const matched = [];
  trackOffline(frames, frames[0], ['1'], 0, new Set(), { onFrame: (_, t, assignment) => matched.push(assignment[0]) });
  assert.deepStrictEqual(matched, [-1, 0]);
  // A second matching weak sighting is enough to recover the track.
  matched.length = 0;
  frames[2] = [point(0.8, 0.4)];
  trackOffline(frames, frames[0], ['1'], 0, new Set(), { onFrame: (_, t, assignment) => matched.push(assignment[0]) });
  assert.deepStrictEqual(matched, [-1, 0]);
}
// A duplicate box cannot stand in for a sixth starter. Preserve the empty
// slot on the correct alliance, and prefer a later complete set if available.
{
  const teams = ['1', '2', '3', '4', '5', '6'];
  for (const missing of [2, 5]) {
    const frames = Array.from({ length: 12 }, (_, i) => {
      const row = teams.map((_, j) => {
        const x = j < 3 ? 0.25 : 0.75;
        const y = 0.8 - 0.3 * (j % 3);
        return Object.assign(new scout.Point(x, y, i / 30), { w: 0.05, conf: 0.95,
          box: [x, y, x + 0.05, y + 0.1], f: j < 3 ? [0.3, 0] : [0, 0.3] });
      });
      if (i < 6) row[missing] = { ...row[missing - 1] };
      return row;
    });
    const run = rows => scout.trackRobots(rows, new Set(), teams);
    const partial = run(frames.slice(0, 6));
    assert.strictEqual(partial.missingSlot, missing);
    assert.deepStrictEqual(partial.robots.map(r => r.team), teams);
    assert.deepStrictEqual(partial.robots.filter(r => !r.history.length).map(r => r.team), [teams[missing]]);
    const manual = scout.trackRobots(frames.slice(0, 6), new Set(), teams, {
      startTime: 2 / 30, frameTimes: frames.slice(0, 6).map(row => row[0].time),
      manualStarts: { left: [0.2, 0.5, 0.8], right: [0.2, 0.5, 0.8] },
    });
    assert.strictEqual(manual.autoStartFound, false);
    assert.strictEqual(manual.firstFrameIndex, 2);
    assert.strictEqual(manual.missingSlot, null);
    // A supplied coordinate alone must not fabricate a path.
    assert.deepStrictEqual(manual.robots.filter(r => !r.history.length).map(r => r.team), [teams[missing]]);
    assert(manual.robots.every(r => !r.history.length || r.history[0].time >= 0.066));
    const complete = run(frames);
    assert.strictEqual(complete.missingSlot, null);
    assert.strictEqual(complete.firstFrameIndex, 6);
    assert.throws(() => run(frames.slice(0, 6).map(row => row.map(p => ({ ...p, f: null })))),
      { code: 'NO_START_FRAME' });
  }
}
console.log('ok');
