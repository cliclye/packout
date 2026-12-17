/**
 * Working out which team is which robot, so AI Trace can fill in the six team
 * slots by itself. Pure functions (no Electron, no Python) so they can be
 * tested; ai.js runs the video reading and calls these.
 *
 *   1. Which teams play: the broadcast overlay names the match ("Qualification
 *      18 of 100") and shows three team numbers per alliance. The match name
 *      is looked up in the loaded schedule; the overlay numbers are the fallback.
 *   2. Which alliance starts on the left: bumper colour of the starting robots.
 *   3. Which robot is which team: bumper numbers read across the whole match,
 *      each robot's reads only having to pick between its alliance's 3 teams.
 */

const TEAM_RE = /\d{1,5}/g;

// ------------------------------------------------------------ track boxes ---

/** Index of the frame whose time is closest to `t` (frameTimes is ascending). */
function nearestFrame(frameTimes, t) {
  let lo = 0;
  let hi = frameTimes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frameTimes[mid] < t) lo = mid + 1; else hi = mid;
  }
  if (lo > 0 && Math.abs(frameTimes[lo - 1] - t) < Math.abs(frameTimes[lo] - t)) lo--;
  return lo;
}

/**
 * Pixel boxes for each tracked robot, sampled across the match: the match is
 * cut into `perTrack` time slices and the largest (= closest to the camera,
 * most legible) matching detection in each slice is kept.
 * `redOnLeft` must be the value the tracking ran with.
 * @returns [{ id: robot.team, boxes: [[frameId, x0, y0, x1, y1], ...], start: box on its starting spot }]
 */
function collectTrackBoxes(result, frames, frameTimes, { perTrack = 40, maxDist = 0.04, redOnLeft = true, fids = null } = {}) {
  // scout.js stores paths mirrored (x and y) when red is on the left of the video
  const unmirror = (v) => (redOnLeft ? 1 - v : v);
  const dist = (p, h) => Math.hypot(p.x - unmirror(h.x), (p.y - unmirror(h.y)) / 2);
  // Every track's position per frame, so each box can go to the one track it belongs to.
  const byFrame = new Map(); // frame index -> [{ r, h }]
  result.robots.forEach((robot, r) => {
    for (const h of robot.history) {
      const i = nearestFrame(frameTimes, h.time);
      if (i === undefined || Math.abs(frameTimes[i] - h.time) > 0.1) continue;
      // Whole-match verification needs only frames with saved OCR scores.
      if (fids && !fids.has(frames[i]?.[0]?.fid)) continue;
      if (!byFrame.has(i)) byFrame.set(i, []);
      byFrame.get(i).push({ r, h });
    }
  });
  // A box belongs to the track nearest to it, and a track takes at most one box per frame.
  // Without this, a track coasting where no robot was detected grabs its neighbour's box,
  // and two tracks end up with the same robot's photo and bumper reads.
  const hitsOf = result.robots.map(() => []);
  for (const [i, pts] of byFrame) {
    const pairs = [];
    for (const p of frames[i]) {
      if (!p.box) continue;
      let best = null;
      for (const pt of pts) {
        const d = dist(p, pt.h);
        if (!best || d < best.d) best = { d, pt };
      }
      if (best && best.d < maxDist) pairs.push({ d: best.d, p, pt: best.pt });
    }
    pairs.sort((x, y) => x.d - y.d);
    const taken = new Set();
    for (const { p, pt } of pairs) {
      if (taken.has(pt.r)) continue;
      taken.add(pt.r);
      hitsOf[pt.r].push({ time: pt.h.time, fid: p.fid, box: p.box, area: (p.box[2] - p.box[0]) * (p.box[3] - p.box[1]) });
    }
  }
  const tracks = [];
  for (const [r, robot] of result.robots.entries()) {
    const hits = hitsOf[r].sort((x, y) => x.time - y.time);
    if (!hits.length) { tracks.push({ id: robot.team, boxes: [], start: null }); continue; }
    const first = hits[0];
    const t0 = hits[0].time;
    const t1 = hits[hits.length - 1].time;
    const span = Math.max(1e-6, t1 - t0);
    const slices = new Map();
    for (const hit of hits) {
      const k = Math.min(perTrack - 1, Math.floor(((hit.time - t0) / span) * perTrack));
      const cur = slices.get(k);
      if (!cur || hit.area > cur.area) slices.set(k, hit);
    }
    const row = (h) => [h.fid, ...h.box.map((v) => Math.round(v))];
    tracks.push({ id: robot.team, boxes: [...slices.values()].sort((a, b) => a.fid - b.fid).map(row), start: row(first) });
  }
  return tracks;
}

/**
 * Pairs of tracks that start on the same robot: their starting boxes, a few
 * frames apart, mostly overlap. Happens when one robot is not detected and its
 * track drifts onto a neighbour; the user then has to check both slots.
 * @param tracks [{ id, start: [frameId, x0, y0, x1, y1] }]
 */
function duplicateStarts(tracks, { maxFrames = 15, minIou = 0.4 } = {}) {
  const iou = (a, b) => {
    const w = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const h = Math.max(0, Math.min(a[4], b[4]) - Math.max(a[2], b[2]));
    const inter = w * h;
    const area = (r) => (r[3] - r[1]) * (r[4] - r[2]);
    return inter > 0 ? inter / (area(a) + area(b) - inter) : 0;
  };
  const out = [];
  for (let i = 0; i < tracks.length; i++) {
    for (let j = i + 1; j < tracks.length; j++) {
      const a = tracks[i].start;
      const b = tracks[j].start;
      if (a && b && Math.abs(a[0] - b[0]) <= maxFrames && iou(a, b) >= minIou) out.push([tracks[i].id, tracks[j].id]);
    }
  }
  return out;
}

// ---------------------------------------------------------------- overlay ---

const tint = ([b, g, r]) => (r > b + 25 && r > g + 10 ? 'red' : b > r + 25 ? 'blue' : null);

/** Match name from overlay text, e.g. { level: 'qm', number: 18, label: 'Qualification 18' }. */
function parseMatchName(texts) {
  const all = texts.join('  ');
  let m = /\b(?:qualification|qualifications|qual|quals)\s*(?:match\s*)?#?\s*(\d{1,3})\b/i.exec(all);
  if (m) return { level: 'qm', number: Number(m[1]), label: `Qualification ${Number(m[1])}` };
  m = /\b(playoff|semifinal|semi-final|final|finals|upper bracket|lower bracket|match)\s*(?:match\s*)?#?\s*(\d{1,3})\b/i.exec(all);
  if (m) return { level: 'playoff', number: Number(m[2]), label: `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${Number(m[2])}` };
  return null;
}

/**
 * Team numbers shown on the overlay: numbers that stay put across the sampled
 * frames (scores and timers change; team numbers don't), on a red or blue
 * background, taking per colour the three that sit closest together.
 * @param overlay [{ frame, tokens: [{ text, conf, x, y, w, h, bg }] }]
 */
function parseOverlayTeams(overlay) {
  const seen = new Map(); // key → { num, x, y, colour, frames:Set }
  for (const f of overlay) {
    for (const tok of f.tokens) {
      const colour = tint(tok.bg || [0, 0, 0]);
      if (!colour || /[:/]/.test(tok.text)) continue;
      let groups = [...String(tok.text).matchAll(TEAM_RE)];
      // "88 2471": logos and icons next to a number read as short junk digits
      if (groups.length > 1 && groups.some((g) => g[0].length >= 3)) groups = groups.filter((g) => g[0].length >= 3);
      for (const g of groups) {
        // place each number proportionally inside its token box
        const cx = tok.x + (tok.w * (g.index + g[0].length / 2)) / Math.max(1, String(tok.text).length);
        const key = `${g[0]}@${Math.round(cx / 25)}`;
        if (!seen.has(key)) seen.set(key, { num: String(Number(g[0])), x: cx, y: tok.y, colour, frames: new Set() });
        seen.get(key).frames.add(f.frame);
      }
    }
  }
  const nFrames = new Set(overlay.map((f) => f.frame)).size;
  const steady = [...seen.values()].filter((s) => s.frames.size >= Math.max(1, Math.ceil(nFrames * 0.6)) && Number(s.num) > 0);
  const pick = (colour) => {
    // Team numbers are almost always 3-5 digits; icons and logos read as 1-2 digit junk.
    const all = steady.filter((s) => s.colour === colour);
    const long = all.filter((s) => s.num.length >= 3);
    const xs = (long.length >= 3 ? long : all).sort((a, b) => a.x - b.x);
    let best = null;
    for (let i = 0; i + 2 < xs.length; i++) {
      const tri = xs.slice(i, i + 3);
      if (Math.max(...tri.map((t) => t.y)) - Math.min(...tri.map((t) => t.y)) > 14) continue;
      if (new Set(tri.map((t) => t.num)).size < 3) continue;
      const span = tri[2].x - tri[0].x;
      if (!best || span < best.span) best = { span, tri };
    }
    return best ? best.tri.map((t) => t.num) : [];
  };
  return { red: pick('red'), blue: pick('blue') };
}

// ------------------------------------------------------------------- side ---

/**
 * true if the red alliance starts on the left, false if blue, null if the
 * bumper colours (detector `feat`: [red, blue, sat, val]) don't say clearly.
 */
function redStartsLeft(frames, firstFrameIndex, window = 30) {
  let left = 0;
  let right = 0;
  let n = 0;
  for (let i = firstFrameIndex; i < Math.min(frames.length, firstFrameIndex + window); i++) {
    for (const p of frames[i]) {
      if (!p.f) continue;
      const redness = p.f[0] - p.f[1];
      if (p.x < 0.5) left += redness; else right += redness;
      n++;
    }
  }
  if (n < 6) return null;
  const diff = (left - right) / n;
  if (Math.abs(diff) < 0.01) return null;
  return diff > 0;
}

/**
 * Same question from the bumper colours the text reader measured on each
 * robot's crops ({ robotId: [red, blue] } fractions). Left robots are P0–P2.
 */
function redStartsLeftFromCrops(colours, leftIds = ['P0', 'P1', 'P2'], rightIds = ['P3', 'P4', 'P5']) {
  const redness = (ids) => {
    const xs = ids.map((i) => colours[i]).filter(Boolean);
    return xs.length ? xs.reduce((a, [r, b]) => a + r - b, 0) / xs.length : null;
  };
  const l = redness(leftIds);
  const r = redness(rightIds);
  if (l === null || r === null || Math.abs(l - r) < 0.02) return null;
  return l > r;
}

// ------------------------------------------------------------- assignment ---
//
// Tuned on hand-labelled broadcast matches: a read only counts when it is one
// of the known numbers exactly, or the same length with a single wrong digit.
// Everything else the reader returns from a blurry bumper is noise, and noise
// must not be allowed to vote. "Sure" was never wrong on the test matches.

function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

/** Which candidate one read supports, and how much: exact = 1, one wrong digit of the same length = 0.5. */
function matchRead(text, teams) {
  const s = String(text || '').replace(/\D/g, '');
  if (!s) return null;
  // "248" is part of 8248: a fragment of one team's number must not count as a near miss of another
  if (teams.some((t) => String(t) !== s && String(t).includes(s))) return null;
  const near = teams.map((t) => ({ t, d: levenshtein(s, String(t)) }));
  const best = Math.min(...near.map((n) => n.d));
  const hits = near.filter((n) => n.d === best);
  if (hits.length !== 1) return null;
  const t = String(hits[0].t);
  if (best === 0) return { team: t, weight: 1 };
  if (best === 1 && s.length === t.length) return { team: t, weight: 0.5 };
  return null;
}

/** Backwards-compatible single-number check (used by tests and the overlay fallback). */
function readSupports(text, team) {
  const m = matchRead(text, [team]);
  return m ? m.weight : 0;
}

/**
 * Evidence per robot: { robotId: { team: score } } from reads [[digits, conf, frameId], ...].
 * Reads soon after tracking starts count most: the tracker can swap two robots
 * that cross, so a read from later on may belong to the other one.
 */
function evidence(robots, teams, reads, { fps = 30, startFid = 0, halfLifeSec = 4, minConf = 0.3, trustUntil = null, lateWeight = 0.3 } = {}) {
  const ev = {};
  for (const r of robots) {
    ev[r] = Object.fromEntries(teams.map((t) => [String(t), 0]));
    for (const [text, conf, fid] of reads[r] || []) {
      if (!(conf >= minConf)) continue;
      const m = matchRead(text, teams);
      if (!m) continue;
      const age = fid != null ? Math.max(0, (fid - startFid) / fps) : 0;
      ev[r][m.team] += m.weight * conf * Math.pow(0.5, age / halfLifeSec) * trust(trustUntil, r, fid, lateWeight);
    }
  }
  return ev;
}

/**
 * Evidence per robot from the reader's direct scoring of each known team number
 * against every bumper crop: scores = { robot: [[frameId, [logLik per candidate], freeLogLik], ...] }.
 * A crop supports a team when that number fits well in absolute terms, is
 * (nearly) as likely as any number the model could read there (`free` is the
 * best digits-only reading), and is clearly more likely than the other teams. Each
 * frame counts once (its best crop), recent-to-start frames count most.
 */
function scoreEvidence(robots, teams, candidates, scores, { fps = 30, startFid = 0, halfLifeSec = 4, slack = 3, minShare = 0.6, floor = -10, trustUntil = null, lateWeight = 0.3 } = {}) {
  const ev = {};
  const idx = teams.map((t) => candidates.indexOf(String(t)));
  for (const r of robots) {
    ev[r] = Object.fromEntries(teams.map((t) => [String(t), 0]));
    const perFrame = new Map();
    for (const [fid, lls, free] of (scores && scores[r]) || []) {
      const vals = idx.map((i) => (i >= 0 ? lls[i] : -Infinity));
      const top = Math.max(...vals);
      // every number fits badly: not a team number (a logo, a light, part of the robot)
      if (!(top > -Infinity) || top < floor) continue;
      const z = vals.reduce((a, v) => a + Math.exp(v - top), 0);
      const best = perFrame.get(fid) || teams.map(() => 0);
      vals.forEach((v, k) => {
        const share = Math.exp(v - top) / z; // among the six numbers
        const plausible = 1 / (1 + Math.exp(-(v - free + slack))); // vs the model's own best reading
        const w = share >= minShare ? share * plausible : 0;
        if (w > best[k]) best[k] = w;
      });
      perFrame.set(fid, best);
    }
    for (const [fid, ws] of perFrame) {
      const age = Math.max(0, (fid - startFid) / fps);
      const decay = Math.pow(0.5, age / halfLifeSec) * trust(trustUntil, r, fid, lateWeight);
      ws.forEach((w, k) => { ev[r][String(teams[k])] += w * decay; });
    }
  }
  return ev;
}

/** Weight of a read: full until the robot's first close pass by another robot, `late` after it. */
function trust(trustUntil, robot, fid, late) {
  if (!trustUntil || fid == null) return 1;
  const until = trustUntil[robot];
  return until == null || fid <= until ? 1 : late;
}

/**
 * When each robot first came close enough to another for the tracker to mix
 * them up: after that, its bumper reads may be the other robot's.
 * @param robots [{ team, history: [{ time, x, y }] }] (x, y as field fractions)
 * @returns { team: time | null }
 */
function firstEncounters(robots, { minM = 0.75, from = -Infinity, to = Infinity, step = 0.1, field = { x: 16.54, y: 8.07 } } = {}) {
  const at = robots.map((r) => {
    const m = new Map();
    for (const h of r.history || []) if (h.time >= from && h.time <= to) m.set(Math.round(h.time / step), h);
    return m;
  });
  const out = Object.fromEntries(robots.map((r) => [r.team, null]));
  const bins = [...new Set(at.flatMap((m) => [...m.keys()]))].sort((a, b) => a - b);
  for (const b of bins) {
    for (let i = 0; i < robots.length; i++) {
      const p = at[i].get(b);
      if (!p) continue;
      for (let j = i + 1; j < robots.length; j++) {
        const q = at[j].get(b);
        if (!q) continue;
        if (Math.hypot((p.x - q.x) * field.x, (p.y - q.y) * field.y) < minM) {
          if (out[robots[i].team] == null) out[robots[i].team] = p.time;
          if (out[robots[j].team] == null) out[robots[j].team] = q.time;
        }
      }
    }
  }
  return out;
}

/**
 * Bumper-number sightings per robot: one per frame where a team number clearly
 * fits (see scoreEvidence), as { time, team, w }.
 */
function sightings(robot, teams, candidates, scores, { fps = 30, slack = 3, minShare = 0.6, floor = -10, minW = 0.3 } = {}) {
  const idx = teams.map((t) => candidates.indexOf(String(t)));
  const perFrame = new Map();
  for (const [fid, lls, free] of (scores && scores[robot]) || []) {
    const vals = idx.map((i) => (i >= 0 ? lls[i] : -Infinity));
    const top = Math.max(...vals);
    if (!(top > -Infinity) || top < floor) continue;
    const z = vals.reduce((a, v) => a + Math.exp(v - top), 0);
    const k = vals.indexOf(top);
    const share = 1 / z;
    const w = share >= minShare ? share / (1 + Math.exp(-(top - free + slack))) : 0;
    if (w >= minW && w > (perFrame.get(fid)?.w || 0)) perFrame.set(fid, { time: (fid - 1) / fps, team: String(teams[k]), w });
  }
  return [...perFrame.values()].sort((a, b) => a.time - b.time);
}

/**
 * Close passes between robots over the whole match, as events { time, end, a, b }
 * (indexes into robots). Consecutive close moments of one pair are one event.
 */
function closePasses(robots, { minM = 0.75, step = 0.1, gap = 1, field = { x: 16.54, y: 8.07 } } = {}) {
  const at = robots.map((r) => {
    const m = new Map();
    for (const h of r.history || []) m.set(Math.round(h.time / step), h);
    return m;
  });
  const bins = [...new Set(at.flatMap((m) => [...m.keys()]))].sort((x, y) => x - y);
  const open = new Map();
  const events = [];
  for (const b of bins) {
    for (let i = 0; i < robots.length; i++) {
      const p = at[i].get(b);
      if (!p) continue;
      for (let j = i + 1; j < robots.length; j++) {
        const q = at[j].get(b);
        if (!q || Math.hypot((p.x - q.x) * field.x, (p.y - q.y) * field.y) >= minM) continue;
        const key = i + ':' + j;
        const ev = open.get(key);
        if (ev && b * step - ev.end <= gap) ev.end = b * step;
        else {
          const e = { time: b * step, end: b * step, a: i, b: j };
          events.push(e);
          open.set(key, e);
        }
      }
    }
  }
  return events.sort((x, y) => x.time - y.time);
}

/** Moments a track is seen again after being lost (hidden longer than the tracker trusts). */
function reentries(history) {
  const out = [];
  for (let i = 1; i < history.length; i++) if (history[i - 1].lost && !history[i].lost) out.push(history[i].time);
  return out;
}

/**
 * The most consistent labelling of the tracks over the whole match. At every
 * moment the six tracks carry the six teams (never one team twice). Two labels
 * may swap where their robots pass close, or where one robot comes back into
 * view after being lost, at a cost of `switchCost`; anywhere else at `anyCost`.
 * Every bumper sighting adds its weight when it agrees with its track's label
 * and subtracts it when it doesn't. The best total is found exactly (Viterbi
 * over the 720 orderings), so a single stray read never moves a label, and a
 * robot followed by two tracks can't make labels flip back and forth.
 *
 * @param robots [{ team: trackId, history: [{ time, x, y, lost }] }], team = starting label
 * @param see    { trackId: [{ time, team, w }] }
 * @returns { changes: [{ time, track, from, to, swappedWith }], label(trackId, time), segments: { team: [{ track, from, to }] } }
 */
function resolveLabels(robots, see, { switchCost = 2, anyCost = 6, ...opts } = {}) {
  const ids = robots.map((r) => r.team);
  const n = ids.length;
  const teams = ids.map(String);
  const perms = [...permutations([...Array(n).keys()], n)];
  const index = new Map(perms.map((p, i) => [p.join(','), i]));
  const pairs = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push([i, j]);
  const pairOf = (a, b) => pairs.findIndex(([i, j]) => (i === a && j === b) || (i === b && j === a));
  // Every event traverses these same transitions. Store them contiguously
  // by swap so the inner loop can walk the 720 possible states in order.
  const swapTo = pairs.map(([i, j]) => Int32Array.from(perms, (p) => {
    const q = p.slice();
    [q[i], q[j]] = [q[j], q[i]];
    return index.get(q.join(','));
  }));
  const all = pairs.map((_, k) => k);
  // events in time order: places a swap is plausible, and sightings
  const events = [];
  for (const e of closePasses(robots, opts)) {
    for (let t = e.time; t < e.end; t += 1) events.push({ time: t, swap: [pairOf(e.a, e.b)], cost: switchCost });
    events.push({ time: e.end, swap: [pairOf(e.a, e.b)], cost: switchCost });
  }
  robots.forEach((r, k) => {
    const mine = pairs.map(([i, j], p) => (i === k || j === k ? p : -1)).filter((p) => p >= 0);
    for (const t of reentries(r.history || [])) events.push({ time: t, swap: mine, cost: switchCost });
  });
  robots.forEach((r, k) => {
    for (const s of see[r.team] || []) {
      const ti = teams.indexOf(String(s.team));
      if (ti >= 0) events.push({ time: s.time, obs: { k, ti, w: s.w } });
    }
  });
  events.sort((a, b) => a.time - b.time || (b.swap ? 1 : 0) - (a.swap ? 1 : 0));
  const S = perms.length;
  let score = new Float64Array(S).fill(-Infinity);
  score[index.get([...Array(n).keys()].join(','))] = 0;
  let next = new Float64Array(S);
  const steps = []; // one per swap step: { time, back } (back[s] = ordering before, or -1)
  const relax = (time, swaps, cost) => {
    next.set(score);
    const back = new Int32Array(S).fill(-1);
    for (const p of swaps) {
      const prev = swapTo[p];
      for (let s2 = 0; s2 < S; s2++) {
        const s1 = prev[s2];
        if (score[s1] - cost > next[s2]) {
          next[s2] = score[s1] - cost;
          back[s2] = s1;
        }
      }
    }
    [score, next] = [next, score];
    steps.push({ time, back });
  };
  for (const ev of events) {
    if (ev.swap) relax(ev.time, ev.swap, ev.cost);
    else {
      relax(ev.time, all, anyCost);
      const { k, ti, w } = ev.obs;
      for (let s2 = 0; s2 < S; s2++) score[s2] += perms[s2][k] === ti ? w : -w;
    }
  }
  let cur = 0;
  for (let s2 = 1; s2 < S; s2++) if (score[s2] > score[cur]) cur = s2;
  const timeline = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const prev = steps[i].back[cur];
    if (prev >= 0) {
      timeline.push({ time: steps[i].time, from: perms[prev], to: perms[cur] });
      cur = prev;
    }
  }
  timeline.reverse();
  const line = Object.fromEntries(ids.map((t, k) => [t, [{ from: -Infinity, team: teams[k] }]]));
  const changes = [];
  for (const { time, from, to } of timeline) {
    const moved = [...Array(n).keys()].filter((k) => from[k] !== to[k]);
    for (const k of moved) {
      line[ids[k]].push({ from: time, team: teams[to[k]] });
      const other = moved.find((o) => o !== k && to[o] === from[k]);
      changes.push({ time: Math.round(time * 10) / 10, track: ids[k], from: teams[from[k]], to: teams[to[k]], swappedWith: other !== undefined ? ids[other] : null });
    }
  }
  const label = (t, time) => {
    let team = line[t][0].team;
    for (const seg of line[t]) if (seg.from <= time) team = seg.team;
    return team;
  };
  const segments = {};
  for (const t of ids) {
    line[t].forEach((seg, i) => {
      (segments[seg.team] = segments[seg.team] || []).push({ track: t, from: seg.from, to: i + 1 < line[t].length ? line[t][i + 1].from : Infinity });
    });
  }
  return { changes, label, segments };
}

/**
 * Re-checks every robot's identity over the whole match from bumper numbers and
 * rebuilds each team's path from the tracks that actually followed it.
 *
 * - Labels move between tracks only where the bumper reads show it (see
 *   resolveLabels): where robots passed close, or where one came back into view.
 * - A stretch after a robot came back into view with no bumper read on it is
 *   "unconfirmed": nothing proves the label is still on the right robot.
 *
 * @param robots tracker output, robot.team = the team each track started as
 * @param see    { team: [{ time, team, w }] } sightings per track (sightings())
 * @returns { robots: [{ team, history: [...points, unconfirmed?] }], changes, unconfirmed: { team: seconds }, checks: { team: count } }
 */
function verifyIdentities(robots, see) {
  const rl = resolveLabels(robots, see);
  const byTrack = Object.fromEntries(robots.map((r) => [r.team, r.history || []]));
  // per track: stretches between coming back into view and the next loss (or the end)
  const stretches = (track) => {
    const h = byTrack[track];
    const out = [];
    for (let i = 1; i < h.length; i++) {
      if (!(h[i - 1].lost && !h[i].lost)) continue;
      let j = i;
      while (j + 1 < h.length && !h[j + 1].lost) j++;
      out.push({ from: h[i].time, to: h[j].time });
    }
    return out;
  };
  const out = [];
  const unconfirmed = {};
  const checks = {};
  for (const r of robots) {
    const team = String(r.team);
    const segs = (rl.segments[team] || []).slice().sort((a, b) => a.from - b.from);
    const history = [];
    let secs = 0;
    for (const seg of segs) {
      const pts = byTrack[seg.track].filter((p) => p.time >= seg.from && p.time < seg.to);
      if (!pts.length) continue;
      // reads of this team on this track inside the segment
      const reads = (see[seg.track] || []).filter((x) => x.team === team && x.time >= seg.from && x.time < seg.to).map((x) => x.time);
      checks[team] = (checks[team] || 0) + reads.length;
      const open = stretches(seg.track).filter((st) => st.to >= seg.from && st.from < seg.to && !reads.some((t) => t >= st.from && t <= st.to));
      pts.forEach((p, i) => {
        const q = { ...p };
        // The label moved to another track here; the exact moment is uncertain and the two
        // tracks can be apart, so leave a short gap rather than drawing a line between them.
        if (history.length && p.time < seg.from + 0.6) q.lost = true;
        if (open.some((st) => p.time >= st.from && p.time <= st.to)) {
          q.unconfirmed = true;
          if (!p.lost && i + 1 < pts.length) secs += pts[i + 1].time - p.time;
        }
        history.push(q);
      });
    }
    unconfirmed[team] = Math.round(secs * 10) / 10;
    out.push({ team: r.team, history });
  }
  return { robots: out, changes: rl.changes, unconfirmed, checks };
}

/** One frame's bumper colour from its [red, blue] vivid-pixel fractions, or null when unclear. */
function frameColour(red, blue, { min = 0.03, ratio = 2 } = {}) {
  if (red >= min && red >= ratio * blue) return 'red';
  if (blue >= min && blue >= ratio * red) return 'blue';
  return null;
}

/**
 * A robot's bumper colour, taken from its first moments (where its photo is
 * taken and robots stand apart), and the frame where its track starts showing
 * the other colour for a while: from there the tracker is following a
 * different robot, so later bumper reads must not count for this one.
 * @param series [[frameId, red, blue], ...] every frame the reader looked at
 * @returns { colour: 'red'|'blue'|null, conf: 0..1, cut: frameId|null }
 */
function trackColour(series, { fps = 30, startSec = 0.3, flipRun = 6 } = {}) {
  const xs = (series || []).filter((s) => Array.isArray(s) && s.length >= 3).slice().sort((a, b) => a[0] - b[0]);
  if (!xs.length) return { colour: null, conf: 0, cut: null };
  const f0 = xs[0][0];
  // A real bumper is one clean colour (the other is ~0); a mix of both is carpet, field
  // or lights around a robot whose bumpers are hidden, and says nothing.
  const tagged = xs.map(([fid, r, b]) => ({ fid, c: frameColour(r, b, { ratio: 4 }) }));
  // the first moments (tracks can jump to another robot within half a second),
  // or the first 5 frames with a clear colour if the start is murky
  let win = tagged.filter((t) => t.fid - f0 <= startSec * fps && t.c);
  if (win.length < 3) win = tagged.filter((t) => t.c).slice(0, 5);
  const red = win.filter((t) => t.c === 'red').length;
  const blue = win.length - red;
  if (!win.length || red === blue) return { colour: null, conf: 0, cut: null };
  const colour = red > blue ? 'red' : 'blue';
  const conf = (Math.abs(red - blue) / win.length) * Math.min(1, win.length / 5);
  // first lasting run of the other colour after the start window
  const lastStart = win[win.length - 1].fid;
  let run = 0;
  let cut = null;
  for (const t of tagged) {
    if (t.fid <= lastStart || !t.c) continue;
    if (t.c !== colour) {
      run += 1;
      if (run === 1) cut = t.fid;
      if (run >= flipRun) break;
    } else {
      run = 0;
      cut = null;
    }
  }
  return { colour, conf: Math.round(conf * 100) / 100, cut: run >= flipRun ? cut : null };
}

function permutations(xs, k = xs.length) {
  if (k === 0) return [[]];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)], k - 1).map((p) => [x, ...p]));
}

/**
 * Team for every robot at once.
 * @param robots     robot ids (P0..P5)
 * @param alliances  { red: [3 numbers], blue: [3 numbers] }
 * @param reads      { robotId: [[digits, conf, frameId], ...] }
 * @param colours    { robotId: { colour, conf } } bumper colour at the start (from trackColour),
 *                   or the older { robotId: [redFraction, blueFraction] }
 * @returns { robotId: { team, alliance, score, sure } }
 */
function assignAll(robots, alliances, reads, colours, opts = {}) {
  const red = alliances.red.map(String);
  const blue = alliances.blue.map(String);
  const teams = [...red, ...blue];
  const gather = (o) => {
    const e = evidence(robots, teams, reads, o);
    if (o.scores && o.candidates && o.candidates.length) {
      const sev = scoreEvidence(robots, teams, o.candidates.map(String), o.scores, o);
      const k = o.scoreWeight ?? 1;
      for (const r of robots) for (const t of teams) e[r][t] += k * sev[r][t];
    }
    return e;
  };
  const ev = gather(opts);
  // "sure" only counts reads from before the robot's first close pass by another
  // robot: after it, the tracker may be following the other one
  const evSure = opts.trustUntil ? gather({ ...opts, lateWeight: 0 }) : ev;
  const info = (r) => {
    const c = colours && colours[r];
    if (!c) return { colour: null, conf: 0 };
    if (Array.isArray(c)) return { colour: frameColour(c[0], c[1], { min: 0.02, ratio: 1.5 }), conf: 0.5 };
    return { colour: c.colour || null, conf: c.conf ?? 0.5 };
  };
  const colourOf = (r) => info(r).colour;
  // Bumper colour is near-certain, so a robot only gets the other alliance's
  // number when there are more robots of one colour than that alliance has
  // teams (a duplicated track), and then the least clearly coloured one does.
  const penalty = (r) => opts.colourPenalty ?? 1000 * (0.5 + info(r).conf);
  const score = (r, t) => ev[r][t] - (colourOf(r) && !(colourOf(r) === 'red' ? red : blue).includes(t) ? penalty(r) : 0);
  let best = null;
  for (const perm of permutations(teams, Math.min(robots.length, teams.length))) {
    const total = perm.reduce((a, t, i) => a + score(robots[i], t), 0);
    if (!best || total > best.total) best = { total, perm };
  }
  const out = {};
  robots.forEach((r, i) => {
    const team = best ? best.perm[i] : null;
    const own = team ? evSure[r][team] : 0;
    const other = Math.max(0, ...teams.filter((t) => t !== team).map((t) => evSure[r][t]));
    out[r] = {
      team,
      alliance: team ? (red.includes(team) ? 'red' : 'blue') : colourOf(r),
      bumper: colourOf(r),
      score: Math.round(own * 100) / 100,
      // its own bumper reads clearly name this team, and the bumper colour agrees
      sure: Boolean(team) && own >= (opts.sureMin ?? 1) && own >= (opts.sureRatio ?? 3) * Math.max(other, 0.05)
        && !(colourOf(r) && colourOf(r) !== (red.includes(team) ? 'red' : 'blue')),
    };
  });
  // Process of elimination: when two robots of an alliance are sure (and the
  // colours agree), the third robot of that colour can only be the last number.
  for (const [colour, nums] of [['red', red], ['blue', blue]]) {
    const grp = robots.filter((r) => out[r].alliance === colour && colourOf(r) === colour);
    if (grp.length === 3 && grp.every((r) => nums.includes(out[r].team))) {
      const unsure = grp.filter((r) => !out[r].sure);
      if (unsure.length === 1) out[unsure[0]].sure = true;
    }
  }
  return out;
}

/**
 * How many of `teams` the bumper reads clearly show (read exactly, at least
 * twice with fair confidence, by any robot). Used to check that a schedule
 * entry belongs to the match in the video before trusting it.
 */
/**
 * Seconds of video in which each team's number was confidently read on some bumper, over the whole
 * match. `scores` rows are [box, logLik per candidate, free-read logLik]; boxes[box][0] is the frame.
 * A team that played is read at least now and then; a no-show is never read.
 */
function bumperSeconds(sc, boxes, { fps = 30, from = 0, to = Infinity, floor = -10, slack = 3, minW = 0.5 } = {}) {
  const C = sc.candidates.map(String);
  const secs = Object.fromEntries(C.map((c) => [c, new Set()]));
  for (const [k, lls, free] of sc.scores || []) {
    const fid = boxes[k] && boxes[k][0];
    if (fid == null) continue;
    const t = (fid - 1) / fps;
    if (t < from || t > to) continue;
    const top = Math.max(...lls);
    if (!(top > floor)) continue;
    const z = lls.reduce((a, v) => a + Math.exp(v - top), 0);
    const w = (1 / z) / (1 + Math.exp(-(top - free + slack)));
    if (w >= minW) secs[C[lls.indexOf(top)]].add(Math.floor(t));
  }
  return Object.fromEntries(C.map((c) => [c, secs[c].size]));
}

/**
 * Teams that did not play. Only when the video never shows all six robots together (`onField` < 6),
 * the teams never read on a bumper (at most `maxSeconds`) are no-shows, quietest first and at most
 * 6 - onField of them. Teams that might have played are never guessed away: if the video is short of
 * robots but every team was read, nobody is marked.
 */
function findNoShows(onField, seconds, { maxSeconds = 1 } = {}) {
  const missing = 6 - onField;
  if (!(missing > 0)) return [];
  return Object.entries(seconds)
    .filter(([, n]) => n <= maxSeconds)
    .sort((a, b) => a[1] - b[1])
    .slice(0, missing)
    .map(([t]) => t);
}

function teamsSeenOnBumpers(reads, teams, { minConf = 0.5, minReads = 2 } = {}) {
  const count = new Map();
  for (const rs of Object.values(reads || {})) {
    for (const [text, conf] of rs) {
      if (conf >= minConf && teams.includes(String(text))) count.set(String(text), (count.get(String(text)) || 0) + 1);
    }
  }
  return [...count.values()].filter((n) => n >= minReads).length;
}

/** Older per-side assignment, kept for callers that already split robots by side. */
function assignSide(robots, teams, reads, opts = {}) {
  const half = Math.ceil(teams.length / 2);
  const res = assignAll(robots, { red: teams.slice(0, half), blue: teams.slice(half) }, reads, null, opts);
  return res;
}

module.exports = { bumperSeconds, findNoShows, verifyIdentities, resolveLabels, reentries, sightings, closePasses, firstEncounters, scoreEvidence, teamsSeenOnBumpers, frameColour, trackColour, duplicateStarts, collectTrackBoxes, parseMatchName, parseOverlayTeams, redStartsLeft, redStartsLeftFromCrops, readSupports, matchRead, evidence, assignAll, assignSide };
