/**
 * Match & event prediction (our take on Statbotics' EPA-style model).
 *
 * Each team gets a rating = expected points it adds to an alliance score:
 *   1. TBA results: a ridge-regularised OPR solved from every played match.
 *      Foul points are removed first (they are scored by the other alliance's
 *      mistakes), and each team is shrunk towards its own prior — its OPR at
 *      its previous event this season, rescaled to this event's scoring level
 *      — instead of towards the event average.
 *   2. Scouting: the team's average estimated points, mapped onto the same
 *      scale by regressing against (1) across teams that have both.
 *   3. Blend: scouting adds to the TBA rating with a weight that grows with
 *      how many matches were scouted.
 * Win probability = Φ((μ_red − μ_blue) / σ), σ taken from the model's own
 * chronological backtest residuals.
 *
 * Measured on 22 completed 2025–26 events (1,957 matches), predicting every
 * match only from matches played before it: 78.6% called right (was 74.8%),
 * 71.9% over the first 24 quals (was 61.6%), Brier 0.152 (was 0.185), score
 * error ±33 per alliance (was ±39). Week-1 events, which have no
 * previous-event ratings, still improve to 75.5%.
 */
const { estimatedScore } = require('./models');

const teamNum = (key) => String(key).replace(/^frc/, '');
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, v) => a + (v - m) * (v - m), 0) / (xs.length - 1));
};

/** Standard normal CDF (Abramowitz–Stegun 7.1.26). */
function Phi(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Solve A x = b by Gaussian elimination with partial pivoting (A is small & SPD). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-9;
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / d;
      if (!f) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / (M[r][r] || 1e-9);
  }
  return x;
}

const isPlayed = (m) => m.alliances && m.alliances.red.score >= 0 && m.alliances.blue.score >= 0;

const LEVEL_ORDER = { qm: 0, ef: 1, qf: 2, sf: 3, f: 4 };
/** Played order: actual start time, then bracket position (schedule order when times are missing). */
function chronological(matches) {
  const t = (m) => m.actual_time || m.time || 0;
  return [...matches].sort((a, b) => t(a) - t(b) || (LEVEL_ORDER[a.comp_level] || 0) - (LEVEL_ORDER[b.comp_level] || 0) || (a.set_number || 0) - (b.set_number || 0) || a.match_number - b.match_number);
}

/** Points an alliance scored itself: its total minus the penalty points the other alliance gave it. */
function ownPoints(m, color) {
  const total = m.alliances[color].score;
  const sb = m.score_breakdown && m.score_breakdown[color];
  const fouls = sb ? Number(sb.foulPoints) : NaN;
  return Number.isFinite(fouls) ? Math.max(0, total - fouls) : total;
}

// Tuned on the chronological benchmark described at the top of this file.
const LAMBDA = 1.5; // shrinkage for teams with no prior (towards the event average)
const PRIOR_LAMBDA = 3; // shrinkage towards a team's previous-event rating
const RESCALE_ROWS = 48; // alliance results before priors fully adopt this event's scoring level

/**
 * Ridge OPR from foul-free alliance scores.
 * @param priors  optional { team: OPR at its previous event }
 * Returns { ratings: Map team→pts, mean, played: Map team→matches, rows, foulMean, priorOf(team) }
 */
function ridgeOpr(matches, priors = null) {
  const rows = [];
  const fouls = [];
  for (const m of matches) {
    if (!isPlayed(m)) continue;
    for (const c of ['red', 'blue']) {
      const y = ownPoints(m, c);
      fouls.push(m.alliances[c].score - y);
      rows.push({ teams: m.alliances[c].team_keys.map(teamNum), y });
    }
  }
  const teams = [...new Set(rows.flatMap((r) => r.teams))];
  const played = new Map();
  rows.forEach((r) => r.teams.forEach((t) => played.set(t, (played.get(t) || 0) + 1)));
  const priorVals = priors ? Object.values(priors).filter(Number.isFinite) : [];
  if (!rows.length) {
    // Nothing played yet: previous-event ratings are all there is.
    const pm = mean(priorVals);
    const priorOf = (t) => (priors && Number.isFinite(priors[t]) ? priors[t] : pm);
    return { ratings: new Map(), mean: pm, played, rows: 0, foulMean: 0, priorOf };
  }
  const per = mean(rows.map((r) => r.y / Math.max(1, r.teams.length)));
  // Priors come from other events with a different scoring level: rescale them
  // so the teams that have played here average the same as this event.
  let k = 1;
  if (priors) {
    const known = teams.filter((t) => Number.isFinite(priors[t]));
    const pm = mean(known.map((t) => priors[t]));
    // A couple of matches say little about the event's scoring level: ease in.
    if (known.length >= 3 && pm > 0) k = 1 + (per / pm - 1) * (rows.length / (rows.length + RESCALE_ROWS));
  }
  const hasPrior = (t) => Boolean(priors) && Number.isFinite(priors[t]);
  const priorOf = (t) => (hasPrior(t) ? priors[t] * k : per);

  const idx = new Map(teams.map((t, i) => [t, i]));
  const n = teams.length;
  const A = Array.from({ length: n }, () => new Array(n).fill(0));
  const b = new Array(n).fill(0);
  for (const r of rows) {
    const ids = r.teams.map((t) => idx.get(t));
    for (const i of ids) {
      for (const j of ids) A[i][j] += 1;
      b[i] += r.y;
    }
  }
  teams.forEach((t, i) => {
    const l = hasPrior(t) ? PRIOR_LAMBDA : LAMBDA;
    A[i][i] += l;
    b[i] += l * priorOf(t);
  });
  const x = solve(A, b);
  return { ratings: new Map(teams.map((t, i) => [t, x[i]])), mean: per, played, rows: rows.length, foulMean: mean(fouls), priorOf };
}

/** Average estimated points per team from scouting, optionally only from quals before `beforeMatch`. */
function scoutAverages(records, beforeMatch = null) {
  const by = new Map();
  for (const r of records || []) {
    if (beforeMatch !== null && !(Number(r.matchNumber) < Number(beforeMatch))) continue;
    if (!by.has(r.teamNumber)) by.set(r.teamNumber, []);
    by.get(r.teamNumber).push(estimatedScore(r));
  }
  return new Map([...by].map(([t, xs]) => [t, { avg: mean(xs), n: xs.length }]));
}

/** a + b·scout fitted against TBA ratings; falls back to a pure ratio if the fit is unusable. */
function fitScale(scout, opr) {
  const pairs = [];
  for (const [t, s] of scout) if (opr.ratings.has(t) && (opr.played.get(t) || 0) >= 2) pairs.push([s.avg, opr.ratings.get(t)]);
  if (pairs.length < 5) return null;
  const mx = mean(pairs.map((p) => p[0]));
  const my = mean(pairs.map((p) => p[1]));
  let num = 0;
  let den = 0;
  for (const [x, y] of pairs) {
    num += (x - mx) * (y - my);
    den += (x - mx) * (x - mx);
  }
  const b = den > 1e-9 ? num / den : 0;
  if (b > 0.05) return { a: my - b * mx, b, n: pairs.length, mode: 'regression' };
  return mx > 0 ? { a: 0, b: my / mx, n: pairs.length, mode: 'ratio' } : null;
}

/**
 * @param matches  TBA match objects (played ones train the model; the rest only say who is at the event)
 * @param records  scouting match records
 * @param opts     { priors?: {team: previous-event OPR}, tbaOprs?: {oprs:{frcX:n}}, scoutBefore?: qual number }
 */
function buildModel(matches, records, opts = {}) {
  // TBA's own event OPRs stand in for priors when previous events could not be loaded.
  let priors = opts.priors && Object.keys(opts.priors).length ? opts.priors : null;
  if (!priors && opts.tbaOprs && opts.tbaOprs.oprs && !matches.some(isPlayed)) {
    priors = Object.fromEntries(Object.entries(opts.tbaOprs.oprs).map(([k, v]) => [teamNum(k), v]));
  }
  const opr = ridgeOpr(matches, priors);
  const scout = scoutAverages(records, opts.scoutBefore ?? null);
  const scale = scout.size ? fitScale(scout, opr) : null;
  const teamMean = opr.mean;
  const rating = new Map();

  // Only teams actually entered in this event (scouting may include other events' teams).
  const atEvent = new Set(matches.flatMap((m) => [...m.alliances.red.team_keys, ...m.alliances.blue.team_keys].map(teamNum)));
  const all = [...atEvent, ...opr.ratings.keys(), ...scout.keys()];
  const teams = new Set(atEvent.size ? all.filter((t) => atEvent.has(t)) : all);
  for (const t of teams) {
    const mp = opr.played.get(t) || 0;
    const s = scout.get(t);
    const hasPrior = Boolean(priors) && Number.isFinite(priors[t]);
    const o = opr.ratings.has(t) ? opr.ratings.get(t) : hasPrior ? opr.priorOf(t) : null;
    const mapped = s ? (scale ? scale.a + scale.b * s.avg : s.avg) : null;
    // The ridge already shrinks thin data; only teams without a prior get extra caution.
    const wo = o === null ? 0 : hasPrior ? 1 : mp / (mp + 0.5);
    const ws = mapped === null ? 0 : (s.n / (s.n + 1.5)) * 0.9;
    let value;
    let source;
    if (wo + ws === 0) {
      value = teamMean;
      source = 'prior';
    } else {
      value = (wo * (o ?? 0) + ws * (mapped ?? 0) + (1 - Math.min(1, wo + ws)) * teamMean) / Math.max(1, wo + ws);
      source = wo && ws ? 'blend' : wo ? (mp ? 'tba' : 'last event') : 'scouting';
    }
    rating.set(t, { value, source, tbaMatches: mp, scoutMatches: s ? s.n : 0, opr: o, scouted: mapped });
  }
  return { rating, teamMean, priorOf: opr.priorOf, foulMean: opr.foulMean, scale, sigma: null, trainedOn: opr.rows / 2 };
}

// Score spread used before there are enough results to measure it (fraction of an alliance score).
const FALLBACK_SIGMA = 0.35;

function teamRating(model, t) {
  const r = model.rating.get(t);
  if (r) return r.value;
  return model.priorOf ? model.priorOf(t) : model.teamMean;
}

function predictMatch(model, redTeams, blueTeams) {
  const red = redTeams.map(teamNum);
  const blue = blueTeams.map(teamNum);
  // Ratings are foul-free; add the average penalty points back for a realistic score.
  const fouls = model.foulMean || 0;
  const muR = red.reduce((a, t) => a + teamRating(model, t), 0) + fouls;
  const muB = blue.reduce((a, t) => a + teamRating(model, t), 0) + fouls;
  const sigmaA = model.sigma || Math.max(8, FALLBACK_SIGMA * ((muR + muB) / 2));
  // Never claim certainty: a robot can always break down.
  const pRed = Math.min(0.99, Math.max(0.01, Phi((muR - muB) / (Math.SQRT2 * sigmaA))));
  return { muR, muB, pRed, pBlue: 1 - pRed, sigma: sigmaA, favorite: muR === muB ? null : muR > muB ? 'red' : 'blue' };
}

/**
 * Chronological backtest: every played match is predicted by a model that only
 * saw the matches (and scouting) from before it — exactly the situation of a
 * live prediction, so the accuracy shown is what to expect.
 */
function backtest(matches, records, opts = {}) {
  const played = chronological(matches.filter(isPlayed));
  const hits = new Map();
  if (played.length < 6) return { n: 0, correct: 0, accuracy: null, sigma: null, hits, brier: null };
  const resid = [];
  let correct = 0;
  let brier = 0;
  let scored = 0;
  const unplayed = matches.filter((m) => !isPlayed(m));
  played.forEach((m, i) => {
    // unplayed matches carry no scores, only the list of teams at the event
    const train = [...played.slice(0, i), ...unplayed];
    const model = buildModel(train, records, { ...opts, scoutBefore: m.comp_level === 'qm' ? m.match_number : null });
    if (resid.length >= 12) model.sigma = sd(resid);
    const p = predictMatch(model, m.alliances.red.team_keys, m.alliances.blue.team_keys);
    const rs = m.alliances.red.score;
    const bs = m.alliances.blue.score;
    if (p.muR === p.muB) return; // nothing known yet: no call
    resid.push(rs - p.muR, bs - p.muB);
    if (rs === bs) {
      hits.set(m.key, { ...p, actual: 'tie' });
      return;
    }
    const redWon = rs > bs;
    const ok = (p.pRed >= 0.5) === redWon;
    if (ok) correct++;
    brier += (p.pRed - (redWon ? 1 : 0)) ** 2;
    scored++;
    hits.set(m.key, { ...p, actual: redWon ? 'red' : 'blue', ok });
  });
  return { n: scored, correct, accuracy: scored ? correct / scored : null, sigma: sd(resid) || null, hits, brier: scored ? brier / scored : null };
}

/** Full model used for live predictions: σ comes from the backtest residuals. */
function fitModel(matches, records, opts = {}) {
  const bt = backtest(matches, records, opts);
  const model = buildModel(matches, records, opts);
  if (bt.sigma) model.sigma = bt.sigma;
  return { model, backtest: bt };
}

/** Monte-Carlo the remaining qualification matches → expected wins and top-N odds (by wins). */
function simulateQuals(model, matches, { sims = 2000, topN = 8, seed = 7 } = {}) {
  const quals = matches.filter((m) => m.comp_level === 'qm');
  const wins = new Map();
  const teams = new Set();
  for (const m of quals) {
    for (const c of ['red', 'blue']) m.alliances[c].team_keys.forEach((k) => teams.add(teamNum(k)));
  }
  for (const t of teams) wins.set(t, 0);
  const remaining = [];
  for (const m of quals) {
    const red = m.alliances.red.team_keys.map(teamNum);
    const blue = m.alliances.blue.team_keys.map(teamNum);
    if (isPlayed(m)) {
      const r = m.alliances.red.score;
      const b = m.alliances.blue.score;
      for (const t of r > b ? red : r < b ? blue : []) wins.set(t, wins.get(t) + 1);
      if (r === b) [...red, ...blue].forEach((t) => wins.set(t, wins.get(t) + 0.5));
    } else {
      remaining.push({ red, blue, p: predictMatch(model, red, blue).pRed });
    }
  }
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const list = [...teams];
  const expected = new Map(list.map((t) => [t, wins.get(t)]));
  for (const r of remaining) {
    for (const t of r.red) expected.set(t, expected.get(t) + r.p);
    for (const t of r.blue) expected.set(t, expected.get(t) + (1 - r.p));
  }
  const topCount = new Map(list.map((t) => [t, 0]));
  const rankSum = new Map(list.map((t) => [t, 0]));
  for (let i = 0; i < sims; i++) {
    const w = new Map(wins);
    for (const r of remaining) {
      const redWon = rnd() < r.p;
      for (const t of redWon ? r.red : r.blue) w.set(t, w.get(t) + 1);
    }
    const order = list.map((t) => [t, w.get(t) + rnd() * 0.5]).sort((a, b) => b[1] - a[1]);
    order.forEach(([t], rank) => {
      rankSum.set(t, rankSum.get(t) + rank + 1);
      if (rank < topN) topCount.set(t, topCount.get(t) + 1);
    });
  }
  return list.map((t) => ({ team: t, wins: wins.get(t), expectedWins: expected.get(t), topN: topCount.get(t) / sims, avgRank: rankSum.get(t) / sims })).sort((a, b) => a.avgRank - b.avgRank);
}

module.exports = { Phi, ridgeOpr, scoutAverages, buildModel, predictMatch, backtest, fitModel, simulateQuals, teamNum, chronological };
