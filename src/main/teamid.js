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
function collectTrackBoxes(result, frames, frameTimes, { perTrack = 40, maxDist = 0.04, redOnLeft = true } = {}) {
  // scout.js stores paths mirrored (x and y) when red is on the left of the video
  const unmirror = (v) => (redOnLeft ? 1 - v : v);
  const dist = (p, h) => Math.hypot(p.x - unmirror(h.x), (p.y - unmirror(h.y)) / 2);
  // Every track's position per frame, so each box can go to the one track it belongs to.
  const byFrame = new Map(); // frame index -> [{ r, h }]
  result.robots.forEach((robot, r) => {
    for (const h of robot.history) {
      const i = nearestFrame(frameTimes, h.time);
      if (i === undefined || Math.abs(frameTimes[i] - h.time) > 0.1) continue;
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
function evidence(robots, teams, reads, { fps = 30, startFid = 0, halfLifeSec = 4, minConf = 0.3 } = {}) {
  const ev = {};
  for (const r of robots) {
    ev[r] = Object.fromEntries(teams.map((t) => [String(t), 0]));
    for (const [text, conf, fid] of reads[r] || []) {
      if (!(conf >= minConf)) continue;
      const m = matchRead(text, teams);
      if (!m) continue;
      const age = fid != null ? Math.max(0, (fid - startFid) / fps) : 0;
      ev[r][m.team] += m.weight * conf * Math.pow(0.5, age / halfLifeSec);
    }
  }
  return ev;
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
  const tagged = xs.map(([fid, r, b]) => ({ fid, c: frameColour(r, b) }));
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
  const ev = evidence(robots, teams, reads, opts);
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
    const own = team ? ev[r][team] : 0;
    const other = Math.max(0, ...teams.filter((t) => t !== team).map((t) => ev[r][t]));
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

module.exports = { teamsSeenOnBumpers, frameColour, trackColour, duplicateStarts, collectTrackBoxes, parseMatchName, parseOverlayTeams, redStartsLeft, redStartsLeftFromCrops, readSupports, matchRead, evidence, assignAll, assignSide };
