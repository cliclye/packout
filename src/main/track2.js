/**
 * Offline robot tracker: Kalman filtering + joint (Hungarian) association +
 * Rauch-Tung-Striebel smoothing.
 *
 * Why this exists: the original scouting-ai tracker matches every frame to the
 * robot's *last* position and silently skips frames where a robot is not
 * detected, which leaves gaps and lets paths jump whenever two robots cross or
 * a box flickers. Here every robot carries a constant-velocity motion model, so
 *
 *   - association uses where the robot *should* be, scaled by how uncertain we
 *     are (Mahalanobis distance), not just where it last was;
 *   - missed detections are coasted through instead of dropped;
 *   - because the whole video is available, a backward smoothing pass uses
 *     future detections to repair the past, and the result is sampled on a
 *     uniform time grid: one point per frame, no gaps, no teleports.
 *
 * Field coordinates are the scouting-ai ones (x, y in 0..1). The Y axis spans
 * half the physical distance of X, so filtering happens in (u, v) = (x, y / 2)
 * where distance is ordinary Euclidean distance.
 */

const { hungarian } = require('./hungarian');

const DEFAULTS = {
  accelSigma: 0.45,     // field-widths / s^2 (a robot reaching ~0.25 fw/s in about a second)
  measSigmaU: 0.012,   // detection noise, field widths
  measSigmaV: 0.008,
  gate: 16,            // Mahalanobis^2 gate (2 dof, p ~ 3e-4)
  missCost: 16,        // reject a bad match even when no other robot wants the box
  sizeWeight: 12,      // cost of a robot's box width changing by a factor e
  featWeight: 3,       // cost of a robot's colour signature differing by featSigma on average
  featSigma: 0.12,
  dedupe: 0.012,       // detections closer than this (metric) are the same robot
  coastDamping: 0.3,   // seconds before a robot lost from view is assumed to slow down
  maxPredict: 4,       // seconds a robot may coast before it is considered lost
  colourVeto: 1e6,     // cost of a clearly red robot taking a clearly blue box (or the reverse); 0 = off
  colourClear: 0.08,   // |red - blue| a colour signature needs to count as clearly one alliance
  colourLock: 10,      // clear sightings (net, one colour over the other) that fix a robot's alliance for good
  lostAfter: 1.5,      // a robot unseen longer than this: its position in between is unknown (not drawn, not imported)
};

/** One independent position/velocity filter (u and v do not interact). */
class Axis {
  constructor(p, v, p0, v0) {
    this.p = p;
    this.v = v;
    this.P00 = p0;
    this.P01 = 0;
    this.P11 = v0;
  }

  predict(dt, q) {
    this.p += this.v * dt;
    const { P00, P01, P11 } = this;
    this.P00 = P00 + 2 * dt * P01 + dt * dt * P11 + (q * dt ** 4) / 4;
    this.P01 = P01 + dt * P11 + (q * dt ** 3) / 2;
    this.P11 = P11 + q * dt * dt;
  }

  update(z, r) {
    const s = this.P00 + r;
    const k0 = this.P00 / s;
    const k1 = this.P01 / s;
    const y = z - this.p;
    this.p += k0 * y;
    this.v += k1 * y;
    const P01 = this.P01;
    this.P11 -= k1 * P01;
    this.P01 = (1 - k0) * P01;
    this.P00 = (1 - k0) * this.P00;
  }
}

class Track {
  constructor(team, start, cfg) {
    this.team = team;
    this.cfg = cfg;
    this.u = new Axis(start.x, 0, cfg.measSigmaU ** 2, 0.05);
    this.v = new Axis(start.y / 2, 0, cfg.measSigmaV ** 2, 0.05);
    this.width = start.w || 0;
    // Keep a long-term reference alongside the recent colour average.
    // A few overlapping boxes should not erase a robot's appearance.
    this.signature = start.f?.slice();
    this.trusted = 1;
    this.feat = start.f ? start.f.slice() : null;
    this.time = start.time;
    this.lastSeen = start.time;
    this.missed = 0;
    this.log = []; // per frame: filtered + predicted state for the smoother
    this.snapshot(start.time, true, null, start);
  }

  predictTo(time) {
    const dt = time - this.time;
    if (dt <= 0) return 0;
    const q = this.cfg.accelSigma ** 2;
    // A robot nobody has seen for a while has probably stopped or been pushed
    // around; bleed off the velocity so the prediction does not fly away.
    if (this.time - this.lastSeen > this.cfg.coastDamping) {
      const k = Math.exp(-dt / 0.6);
      this.u.v *= k;
      this.v.v *= k;
    }
    this.u.predict(dt, q);
    this.v.predict(dt, q);
    this.time = time;
    return dt;
  }

  /** Squared Mahalanobis distance of a detection from the (already predicted) state. */
  mahalanobis(det) {
    const ru = this.cfg.measSigmaU ** 2 / confScale(det);
    const rv = this.cfg.measSigmaV ** 2 / confScale(det);
    const du = det.x - this.u.p;
    const dv = det.y / 2 - this.v.p;
    return (du * du) / (this.u.P00 + ru) + (dv * dv) / (this.v.P00 + rv);
  }

  sizeCost(det) {
    if (!(this.width > 0) || !(det.w > 0)) return 0;
    const l = Math.log(det.w / this.width);
    return this.cfg.sizeWeight * l * l;
  }

  /** How different a detection's colour signature is from this robot's (0 when unknown). */
  featCost(det) {
    if (!this.feat || !det.f || det.f.length !== this.feat.length) return 0;
    let sum = 0;
    for (let i = 0; i < this.feat.length; i++) {
      const reference = (this.feat[i] + (this.signature?.[i] ?? this.feat[i])) / 2;
      sum += ((det.f[i] - reference) / this.cfg.featSigma) ** 2;
    }
    return (this.cfg.featWeight * sum) / this.feat.length;
  }

  /** 'red' | 'blue' when this robot's bumper colour is clear, else null. feat = [red, blue, ...]. */
  alliance() {
    if (this.locked) return this.locked;
    return colourOf(this.feat, this.cfg.colourClear);
  }

  update(det) {
    // Once a robot has clearly shown one colour it keeps that alliance: the
    // running colour average must not drift (through unclear boxes) far enough
    // to let it take the other alliance's robots.
    if (!this.locked && this.cfg.colourLock > 0) {
      const c = colourOf(det.f, this.cfg.colourClear);
      if (c) this.votes = (this.votes || 0) + (c === 'red' ? 1 : -1);
      if (Math.abs(this.votes || 0) >= this.cfg.colourLock) this.locked = this.votes > 0 ? 'red' : 'blue';
    }
    const s = confScale(det);
    this.u.update(det.x, this.cfg.measSigmaU ** 2 / s);
    this.v.update(det.y / 2, this.cfg.measSigmaV ** 2 / s);
    if (det.w > 0) this.width = this.width > 0 ? 0.8 * this.width + 0.2 * det.w : det.w;
    if (det.f && this.feat && det.f.length === this.feat.length) {
      const trusted = det.conf >= 0.7 && this.signature;
      if (trusted) this.trusted++;
      for (let i = 0; i < this.feat.length; i++) {
        this.feat[i] += 0.1 * (det.f[i] - this.feat[i]);
        if (trusted) this.signature[i] += (det.f[i] - this.signature[i]) / this.trusted;
      }
    } else if (det.f && !this.feat) {
      this.feat = det.f.slice();
    }
    this.lastSeen = this.time;
    this.missed = 0;
  }

  state() {
    return {
      pu: this.u.p, vu: this.u.v, a: [this.u.P00, this.u.P01, this.u.P11],
      pv: this.v.p, vv: this.v.v, b: [this.v.P00, this.v.P01, this.v.P11],
    };
  }

  snapshot(time, measured, pred, box) {
    this.log.push({ time, measured, box, f: this.state(), pred });
  }
}

/** Alliance colour of a colour signature [red, blue, ...] when clear, else null. */
function colourOf(f, clear) {
  if (!f || f.length < 2) return null;
  const d = f[0] - f[1];
  return d > clear ? 'red' : d < -clear ? 'blue' : null;
}

// Boxes with low confidence say less about where the robot is.
function confScale(det) {
  const c = Math.max(Number.isFinite(det.conf) ? det.conf : 0.7, 0.3);
  return c * c;
}

/** Drops boxes that sit on top of a stronger one (frames are sorted by confidence). */
function dedupe(dets, minDist) {
  const kept = [];
  for (const d of dets) {
    if (kept.some((k) => (k.x - d.x) ** 2 + ((k.y - d.y) / 2) ** 2 < minDist ** 2)) continue;
    kept.push(d);
  }
  return kept;
}

/**
 * Tracks `starts.length` robots through `frames` (arrays of detections with
 * x, y, time, conf, w) beginning at `startIndex`.
 *
 * @param {object[][]} frames        per-frame detections, time-ordered
 * @param {object[]}   starts        one start point per robot, in team order
 * @param {string[]}   teams         team label per robot
 * @param {number}     startIndex    frame the starts were taken from
 * @param {Set<number>} autoFrames   frame indices that are autonomous
 * @param {object}     opts          { redOnLeft, onProgress, ...DEFAULTS overrides }
 * @returns {{team:string, history:{isAuto:boolean,x:number,y:number,time:number,est:boolean}[]}[]}
 */
function trackOffline(frames, starts, teams, startIndex, autoFrames, opts = {}) {
  // With appearance to disambiguate nearby robots we can allow faster
  // direction changes and carry velocity across longer occlusions.
  const motion = starts.some((s) => s.f) ? { accelSigma: 0.6, coastDamping: 0.5 } : {};
  const cfg = { ...DEFAULTS, ...motion, ...opts };
  const { redOnLeft = true, onProgress = null } = opts;
  const frameTime = [];
  let t = frames[startIndex] && frames[startIndex][0] ? frames[startIndex][0].time : 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.length) t = f[0].time;
    frameTime.push(t);
  }

  const pass = runPass(frames, starts, teams, startIndex, cfg, onProgress);

  return pass.tracks.map((tr) => ({
    team: tr.team,
    history: sampleUniform(tr.log, frameTime, startIndex, autoFrames, redOnLeft, cfg.lostAfter),
  }));
}

// If row minima are distinct, they already form an optimal assignment.
// Capped entries are interchangeable misses, including in rectangular matrices.
function associate(cost, miss) {
  const used = new Set();
  const result = [];
  for (const row of cost) {
    let j = -1;
    let best = miss;
    for (let i = 0; i < row.length; i++) {
      if (row[i] < best) { j = i; best = row[i]; }
    }
    if (j >= 0 && used.has(j)) {
      return hungarian(cost).map((col, k) => (col >= 0 && cost[k][col] < miss ? col : -1));
    }
    if (j >= 0) used.add(j);
    result.push(j);
  }
  return result;
}

/** Greedy frame-by-frame association with a Kalman filter per robot. */
function runPass(frames, starts, teams, startIndex, cfg, onProgress) {
  const tracks = starts.map((s, i) => new Track(teams[i], s, cfg));
  const last = frames.length - 1;
  let unmatched = [];

  for (let i = startIndex + 1; i < frames.length; i++) {
    if (onProgress && (i % 250 === 0 || i === last)) onProgress(last > 0 ? i / last : 1);
    const dets = frames[i].length ? dedupe(frames[i], cfg.dedupe) : [];
    const time = dets.length ? dets[0].time : null;
    if (time === null || time <= tracks[0].time) continue;

    // The predicted state is recorded (for smoothing) before the measurement update.
    for (const tr of tracks) tr.predictTo(time);
    const preds = tracks.map(tr => tr.state());

    // A coasting track has a broad gate. Include the uncertainty penalty
    // from the Gaussian likelihood so it cannot cheaply steal a visible robot.
    const cost = tracks.map((tr) => {
      const own = cfg.colourVeto ? tr.alliance() : null;
      const uncertainty = Math.min(8, Math.log1p(tr.u.P00 / cfg.measSigmaU ** 2)
        + Math.log1p(tr.v.P00 / cfg.measSigmaV ** 2));
      return dets.map((d) => {
        if (tr.signature && time - tr.lastSeen > 0.5 && d.conf < 0.55) {
          // A faint box needs support from a nearby box in the preceding frame.
          const nearby = (p) => time - p.time < 0.12 && Math.hypot(p.x - d.x, (p.y - d.y) / 2) < 0.025;
          if (!unmatched.some(nearby) || tr.featCost(d) > 2) return cfg.missCost;
        }
        const m = tr.mahalanobis(d);
        if (m > cfg.gate) return cfg.missCost;
        const other = own && colourOf(d.f, cfg.colourClear);
        const veto = other && other !== own ? cfg.colourVeto : 0;
        return Math.min(cfg.missCost, m + uncertainty + tr.sizeCost(d) + tr.featCost(d) + veto);
      });
    });
    const asg = associate(cost, cfg.missCost);
    unmatched = dets.filter((_, j) => !asg.includes(j));
    if (cfg.onFrame) cfg.onFrame(i, time, asg, dets, tracks);
    tracks.forEach((tr, k) => {
      if (asg[k] >= 0) tr.update(dets[asg[k]]);
      else tr.missed++;
      tr.snapshot(time, asg[k] >= 0, preds[k], dets[asg[k]]);
    });
  }
  repairOcclusions(tracks, cfg);
  return { tracks };
}

// ----------------------------------------------------------- smoothing -----

/** Rauch-Tung-Striebel backward pass for one axis; returns smoothed [p, v] per log entry. */
function smoothAxis(log, axis) {
  const n = log.length;
  const key = axis === 'u' ? ['pu', 'vu', 'a'] : ['pv', 'vv', 'b'];
  const ps = new Array(n);
  const vs = new Array(n);
  ps[n - 1] = log[n - 1].f[key[0]];
  vs[n - 1] = log[n - 1].f[key[1]];
  for (let k = n - 2; k >= 0; k--) {
    const f = log[k].f;
    const next = log[k + 1];
    const dt = next.time - log[k].time;
    const pr = next.pred;
    if (!pr || dt <= 0) { ps[k] = f[key[0]]; vs[k] = f[key[1]]; continue; }
    const [P00, P01, P11] = f[key[2]];
    const [Q00, Q01, Q11] = pr[key[2]]; // predicted covariance at k+1
    // C = P F^T Pp^-1 with F = [[1, dt], [0, 1]]
    const m00 = P00 + dt * P01; const m01 = P01; // (P F^T)[0][*]
    const m10 = P01 + dt * P11; const m11 = P11; // (P F^T)[1][*]
    const det = Q00 * Q11 - Q01 * Q01;
    if (!(Math.abs(det) > 1e-18)) { ps[k] = f[key[0]]; vs[k] = f[key[1]]; continue; }
    const i00 = Q11 / det; const i01 = -Q01 / det; const i11 = Q00 / det;
    const c00 = m00 * i00 + m01 * i01; const c01 = m00 * i01 + m01 * i11;
    const c10 = m10 * i00 + m11 * i01; const c11 = m10 * i01 + m11 * i11;
    const dp = ps[k + 1] - pr[key[0]];
    const dv = vs[k + 1] - pr[key[1]];
    ps[k] = f[key[0]] + c00 * dp + c01 * dv;
    vs[k] = f[key[1]] + c10 * dp + c11 * dv;
  }
  return { ps, vs };
}

function hermite(p0, v0, p1, v1, h, s) {
  const s2 = s * s;
  const s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * h * v0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * h * v1;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Smooths a track and samples it on an even time grid (one point per video frame). */
function sampleUniform(log, frameTime, startIndex, autoFrames, redOnLeft, lostAfter = DEFAULTS.lostAfter) {
  // Drop log entries whose time did not advance (defensive) and the trailing run of
  // coasted frames: nothing was seen after it, so extending the path would be a guess.
  let n = log.length;
  while (n > 1 && !log[n - 1].measured) n--;
  const L = log.slice(0, n);
  if (L.length < 2) return [];
  const su = smoothAxis(L, 'u');
  const sv = smoothAxis(L, 'v');

  const dts = [];
  for (let k = 1; k < L.length; k++) dts.push(L[k].time - L[k - 1].time);
  dts.sort((a, b) => a - b);
  const step = dts.length ? dts[Math.floor(dts.length / 2)] || 1 / 30 : 1 / 30;

  // map time -> frame index (for the auto flag) via a pointer over frameTime
  let fi = startIndex;
  const isAutoAt = (time) => {
    while (fi + 1 < frameTime.length && frameTime[fi + 1] <= time + 1e-9) fi++;
    return autoFrames.has(fi);
  };

  // times the robot was actually seen, to mark stretches where it was not seen for a while
  const seen = L.filter((e) => e.measured).map((e) => e.time);
  let si = 0;
  // length of the unseen stretch a moment falls in (0 when the robot is seen around then)
  const unseenFor = (time) => {
    while (si + 1 < seen.length && seen[si + 1] <= time) si++;
    const before = seen[si] <= time ? time - seen[si] : Infinity;
    const after = si + 1 < seen.length ? seen[si + 1] - time : seen[si] >= time ? seen[si] - time : Infinity;
    return before + after;
  };

  const out = [];
  const t0 = L[0].time;
  const t1 = L[L.length - 1].time;
  let k = 0;
  const total = Math.floor((t1 - t0) / step + 1e-9);
  for (let n2 = 0; n2 <= total; n2++) {
    const time = t0 + n2 * step;
    while (k + 2 < L.length && L[k + 1].time <= time) k++;
    const a = L[k];
    const b = L[k + 1];
    const h = b.time - a.time;
    const s = h > 0 ? Math.min(1, Math.max(0, (time - a.time) / h)) : 0;
    const u = hermite(su.ps[k], su.vs[k], su.ps[k + 1], su.vs[k + 1], h, s);
    const v = hermite(sv.ps[k], sv.vs[k], sv.ps[k + 1], sv.vs[k + 1], h, s);
    const x = clamp01(u);
    const y = clamp01(v * 2);
    const near = (s < 0.5 ? a : b).measured;
    out.push({
      isAuto: isAutoAt(time),
      x: redOnLeft ? 1 - x : x,
      y: redOnLeft ? 1 - y : y,
      time: Math.round(time * 1e4) / 1e4,
      est: !near,
      // inside a stretch where the robot went unseen too long: the position is a guess, so it isn't drawn
      lost: unseenFor(time) > lostAfter,
    });
  }
  // The very first sample is always flagged auto, like the original tracker.
  if (out.length) out[0].isAuto = true;
  return out;
}

// At a close pass or simultaneous occlusion, compare stable appearances from
// either side of the encounter. A one-frame match can be noisy; require a
// clear improvement in both directions before joining a different track.
function repairOcclusions(tracks, cfg) {
  const n = tracks.length,
    L = tracks[0].log.length;
  if (n < 2 || L < 24 || !tracks.some((t) => t.signature)) return;
  // Distance in field widths, plus the distance the robot could have
  // travelled between the two dependable observations.
  const edge = 0.055;
  const lookup = (log, i, step) => {
    let origin = log[i].time;
    let sum,
      sq,
      k = 0,
      pos;
    for (let j = i + step; j >= 0 && j < L && Math.abs(log[j].time - origin) < 2.2; j += step) {
      let p = log[j].box;
      if (!p?.f || p.conf < 0.68) continue;
      if (sum && sum.length !== p.f.length) return null;
      if (!sum) {
        sum = p.f.map(() => 0);
        sq = sum.slice();
        pos = p;
      }
      for (let b = 0; b < sum.length; b++) {
        sum[b] += p.f[b];
        sq[b] += p.f[b] * p.f[b];
      }
      if (++k >= 20) break;
    }
    if (k < 6) return null;
    const avg = sum.map((v) => v / k),
      noise = sq.map((v, l) => Math.max(0, v / k - avg[l] ** 2));
    return { avg, noise, pos };
  };
  function metric(a, b) {
    if (!a || !b) return 1e4;
    if (a.avg.length !== b.avg.length) return 1e4;
    let cost = 0;
    for (let i = 0; i < a.avg.length; i++) {
      let d = a.avg[i] - b.avg[i];
      cost += (d * d) / (0.001 + a.noise[i] + b.noise[i]);
    }
    return cost;
  }
  const touched = new Set();
  const logs = tracks.map((t) => t.log);
  const last = new Array(n).fill(-100);
  for (let i = 8; i < L - 8; i++) {
    let pending = false;
    for (let k = 0; k < n; k++) {
      const l = logs[k];
      if (l[i].measured && !l[i - 1].measured && !l[i - 2].measured && !l[i - 3].measured) pending = true;
    }
    if (!pending) continue;
    const before = logs.map((l) => lookup(l, i, -1)),
      after = logs.map((l) => lookup(l, i, 1));
    const cost = before.map((p, j) =>
      after.map((q, k) => {
        if (j === k) return p && q ? metric(p, q) : 0;
        if (!p || !q || i - last[j] < 30 || i - last[k] < 30) return 1e4;
        let dt = q.pos.time - p.pos.time;
        if (Math.hypot(p.pos.x - q.pos.x, (p.pos.y - q.pos.y) / 2) > edge + 0.35 * dt) return 1e4;
        return metric(p, q) + 2;
      }),
    );
    if (cost.every((row, j) => row[j] <= 2)) continue;
    const asg = hungarian(cost);
    const moved = asg.map((k, j) => (k === j ? -1 : j)).filter((j) => j >= 0);
    if (!moved.length || moved.some((j) => cost[j][asg[j]] > 4)) continue;
    const cut = i;
    // Keep the measured observations and refilter across the join.
    const rest = moved.map((j) => logs[asg[j]].slice(cut));
    for (let m = 0; m < moved.length; m++) {
      const j = moved[m];
      logs[j].length = cut;
      for (const item of rest[m]) logs[j].push(item);
      touched.add(j);
      last[j] = i;
    }
  }
  for (const j of touched) {
    const tr = tracks[j],
      old = logs[j];
    const t = new Track(tr.team, old[0].box, cfg);
    for (let i = 1; i < L; i++) {
      t.predictTo(old[i].time);
      const pr = t.state();
      if (old[i].box) t.update(old[i].box);
      t.snapshot(old[i].time, !!old[i].box, pr, old[i].box);
    }
    tracks[j] = t;
  }
}

module.exports = { trackOffline, DEFAULTS };
