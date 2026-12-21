// Competition reliability: sample-size context on rankings and claims, game-plan estimates,
// update-check rate limits, and safe "Clear all data".
//   node test/reliability.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ev = require('../src/shared/evidence');
const { summarize } = require('../src/shared/analytics');
const { buildField, buildProfile, insights } = require('../src/shared/deepstats');
const { buildGamePlan } = require('../src/shared/strategy');
const { buildModel, predictMatch } = require('../src/shared/predict');
const { normalizeMatch } = require('../src/shared/models');
const policy = require('../src/main/updatePolicy');
const { clearScope, describeCounts, applyClear, restoreClear } = require('../src/shared/dataTools');

let passed = 0;
const pending = [];
const test = (name, fn) => {
  const r = fn();
  const ok = () => { passed++; console.log(`ok - ${name}`); };
  if (r && typeof r.then === 'function') pending.push(r.then(ok));
  else ok();
};

// A scouting record: made/missed teleop shots, points come from the hub counts.
let seq = 0;
const rec = (team, matchNumber, made, missed, extra = {}) =>
  normalizeMatch({ id: `r${++seq}`, teamNumber: String(team), matchNumber, teleOpHub: made, teleOpHubMissed: missed, ...extra });

// Team 2976: one match, 4/4 shots (the reported case). Others: several matches, many shots.
const records = [
  rec(2976, 3, 4, 0),
  ...[1, 2, 4, 5].map((n) => rec(100, n, 9, 3)), // 36/48 = 75%
  ...[1, 2, 4, 5].map((n) => rec(200, n, 8, 2)), // 32/40 = 80%
  ...[1, 2, 4].map((n) => rec(300, n, 3, 6)), // 9/27 = 33%
  rec(400, 1, 0, 0), // attempted nothing: accuracy undefined
  rec(500, 2, 0, 5), // 0/5: a true 0%, but thin
];

// ---- evidence rules ---------------------------------------------------------------------
test('accuracy evidence: 4/4 over 1 match is real data but not enough to rank', () => {
  const e = ev.accuracyEvidence(4, 4, 1);
  assert.strictEqual(e.value, 1);
  assert.strictEqual(e.enough, false);
  assert.strictEqual(e.label, '4/4 shots · 1 match');
  assert.match(ev.accuracyGap(e), /needs 10\+ shots over 2\+ matches/);
});

test('accuracy evidence: no attempts is N/A (null), never 0', () => {
  const e = ev.accuracyEvidence(0, 0, 2);
  assert.strictEqual(e.value, null);
  assert.match(ev.accuracyGap(e), /undefined \(not 0%\)/);
});

test('accuracy evidence: 0 made of many is a true 0%', () => {
  const e = ev.accuracyEvidence(0, 12, 3);
  assert.strictEqual(e.value, 0);
  assert.strictEqual(e.enough, true);
});

test('rankWithEvidence keeps thin samples out of the ranking and drops N/A', () => {
  const sums = summarize(records, [], []);
  const value = (s) => (s.accuracy === null ? null : s.accuracy * 100);
  const { ranked, unranked } = ev.rankWithEvidence(sums, value, (s) => s.accuracyEnough);
  assert.deepStrictEqual(ranked.map((s) => s.teamNumber), ['200', '100', '300']);
  assert.deepStrictEqual(unranked.map((s) => s.teamNumber), ['2976', '500']);
  assert.ok(![...ranked, ...unranked].some((s) => s.teamNumber === '400'), 'no-attempt team is N/A, not ranked as 0');
});

test('summaries carry accuracyEnough and lowSample', () => {
  const sums = summarize(records, [], []);
  const t = sums.find((s) => s.teamNumber === '2976');
  assert.strictEqual(t.accuracy, 1);
  assert.strictEqual(t.accuracyEnough, false);
  assert.strictEqual(t.lowSample, true);
  assert.strictEqual(sums.find((s) => s.teamNumber === '100').lowSample, false);
  assert.notStrictEqual(t.role, 'Efficient Scorer', 'role needs enough shots');
});

// ---- deep dive claims -------------------------------------------------------------------
test('deep dive does not rank 4/4 accuracy or call it "Accurate shooter"', () => {
  const sums = summarize(records, [], []);
  const field = buildField(records, [], sums);
  const p = field.profiles.get('2976');
  const r = field.ranks.get('2976');
  assert.strictEqual(r.accuracy.value, null, 'not ranked');
  assert.strictEqual(p.accuracy.overall, 1, 'value is still shown');
  assert.strictEqual(p.shots.label, '4/4 shots · 1 match');
  const notes = insights(p, r);
  assert.ok(!notes.strengths.some((s) => /Accurate shooter/.test(s)), notes.strengths.join(' | '));
  assert.ok(notes.risks.some((s) => /Small sample/.test(s)));
});

test('"Accurate shooter" with enough shots states made/attempted and matches', () => {
  const sums = summarize(records, [], []);
  const field = buildField(records, [], sums);
  const notes = insights(field.profiles.get('200'), field.ranks.get('200'));
  const s = notes.strengths.find((x) => /Accurate shooter/.test(x));
  assert.ok(s, notes.strengths.join(' | '));
  assert.match(s, /32\/40 shots over 4 matches/);
});

test('strength claims from a thin sample say what they rest on', () => {
  const thin = [rec(900, 1, 30, 2), rec(901, 1, 1, 1), rec(902, 1, 2, 2), rec(903, 1, 1, 3), rec(904, 1, 2, 1)];
  const sums = summarize(thin, [], []);
  const field = buildField(thin, [], sums);
  const notes = insights(field.profiles.get('900'), field.ranks.get('900'));
  const elite = notes.strengths.find((x) => /Elite scorer/.test(x));
  assert.ok(elite);
  assert.match(elite, /from 1 match/);
});

test('"Last 3 vs avg" and trend are N/A until 4 matches (not +0.0 from one match)', () => {
  const one = buildProfile([rec(2976, 3, 4, 0)], []);
  assert.strictEqual(one.form.vsAvg, null);
  assert.strictEqual(one.form.slope, null);
  const three = buildProfile([1, 2, 3].map((n) => rec(77, n, n, 0)), []);
  assert.strictEqual(three.form.vsAvg, null, 'with 3 matches the last 3 are the whole sample');
  const five = buildProfile([1, 2, 3, 4, 5].map((n) => rec(78, n, n * 2, 0)), []);
  assert.ok(five.form.enough);
  assert.ok(five.form.vsAvg > 0);
});

// ---- game plan estimates ----------------------------------------------------------------
test('game plan: alliance projection equals the win-chance model; scouting sum is separate', () => {
  // Scouting points on a different scale than TBA scores, and one unscouted opponent.
  const teams = ['1', '2', '3', '4', '5', '6'];
  const tba = [];
  let k = 0;
  const rate = { 1: 30, 2: 20, 3: 10, 4: 40, 5: 25, 6: 15 };
  for (let i = 0; i < 12; i++) {
    const red = [teams[i % 6], teams[(i + 1) % 6], teams[(i + 2) % 6]];
    const blue = teams.filter((t) => !red.includes(t));
    const sc = (a) => a.reduce((s, t) => s + rate[t], 0);
    tba.push({ key: `e_qm${++k}`, comp_level: 'qm', match_number: k, alliances: { red: { team_keys: red.map((t) => `frc${t}`), score: sc(red) }, blue: { team_keys: blue.map((t) => `frc${t}`), score: sc(blue) } } });
  }
  // Scouts count roughly double the real points for teams 1-5; team 6 is unscouted.
  const scout = ['1', '2', '3', '4', '5'].flatMap((t) => [1, 2].map((n) => rec(t, n, rate[t], 0)));
  const model = buildModel(tba, scout);
  const sums = summarize(scout, [], []);
  const field = buildField(scout, [], sums);
  const red = ['1', '2', '3'];
  const blue = ['4', '5', '6'];
  const pred = predictMatch(model, red, blue);
  const plan = buildGamePlan({ ours: '1', red, blue, pred, ctx: { field, model, paths: [], rankings: null, oprs: null } });
  assert.strictEqual(plan.ourProjected, pred.muR);
  assert.strictEqual(plan.oppProjected, pred.muB);
  assert.deepStrictEqual(plan.oppCoverage.missing, ['6']);
  assert.strictEqual(plan.oppCoverage.scouted, 2);
  assert.deepStrictEqual(plan.oppCoverage.thin.sort(), ['4', '5'], 'two scouted matches is a low sample');
  // The scouting sum covers scouted teams only (no model rating mixed in for team 6).
  const want = ['4', '5'].reduce((s, t) => s + field.profiles.get(t).avg.total, 0);
  assert.strictEqual(plan.oppScouted, want);
  // Scouting-only comparisons say which teams are missing or thin.
  const auto = plan.recs.find((r) => r.phase === 'Teleop');
  assert.ok(auto, 'teleop comparison exists');
  assert.match(auto.detail, /6 is not scouted and not counted/);
  // The unscouted card says what its rating rests on.
  assert.match(plan.opp.find((c) => c.team === '6').ratingBasis, /TBA results/);
});

// ---- update checks ----------------------------------------------------------------------
const NOW = 1_800_000_000_000;
const isNewer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;

test('rate limit is read from GitHub headers and bounded', () => {
  const reset = Math.floor((NOW + 20 * 60 * 1000) / 1000);
  const f = policy.classifyFailure(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }, NOW);
  assert.strictEqual(f.kind, 'rate-limit');
  assert.strictEqual(f.retryAt, reset * 1000);
  const far = policy.classifyFailure(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(NOW / 1000) + 99999) }, NOW);
  assert.strictEqual(far.retryAt, NOW + policy.MAX_WAIT_MS, 'capped at an hour');
  const past = policy.classifyFailure(429, { 'retry-after': '1' }, NOW);
  assert.strictEqual(past.retryAt, NOW + policy.MIN_WAIT_MS, 'at least a minute');
  assert.strictEqual(policy.classifyFailure(403, {}, NOW).kind, 'http', 'a bare 403 is not assumed to be a rate limit');
  // Headers objects with get() work too (Electron's net.fetch)
  const h = new Map([['x-ratelimit-remaining', '0'], ['x-ratelimit-reset', String(reset)]]);
  assert.strictEqual(policy.classifyFailure(403, { get: (n) => h.get(n) ?? null }, NOW).kind, 'rate-limit');
});

test('backoff doubles and is capped; rate limit blocks even "Check now"', () => {
  assert.strictEqual(policy.backoffMs(1), 2 * 60 * 1000);
  assert.strictEqual(policy.backoffMs(3), 8 * 60 * 1000);
  assert.strictEqual(policy.backoffMs(20), policy.MAX_WAIT_MS);
  let st = policy.onFailure({}, { kind: 'rate-limit', message: 'x', retryAt: NOW + 600000 }, NOW);
  assert.deepStrictEqual(policy.mayCheck(st, { force: true, now: NOW + 1000 }).allowed, false);
  assert.strictEqual(policy.mayCheck(st, { now: NOW + 600001 }).allowed, true);
  st = policy.onFailure({}, { kind: 'network', message: 'offline' }, NOW);
  assert.strictEqual(st.failure.retryAt, NOW + 2 * 60 * 1000);
  assert.strictEqual(policy.mayCheck(st, { now: NOW + 1000 }).allowed, false, 'automatic checks wait');
  assert.strictEqual(policy.mayCheck(st, { force: true, now: NOW + 1000 }).allowed, true, 'Check now may retry a network error');
  st = policy.onFailure(st, { kind: 'network', message: 'offline' }, NOW);
  assert.strictEqual(st.failures, 2);
  assert.strictEqual(st.failure.retryAt, NOW + 4 * 60 * 1000);
});

test('a failed check is never reported as "newest version"', () => {
  // Never succeeded: no latest, not fresh, failure present.
  let st = policy.onFailure({}, { kind: 'rate-limit', message: 'limited', retryAt: NOW + 1 }, NOW);
  let r = policy.report(st, { current: '2.3.1', fresh: false, isNewer });
  assert.strictEqual(r.fresh, false);
  assert.strictEqual(r.latest, null);
  assert.strictEqual(r.available, false);
  assert.ok(r.failure);
  // Succeeded earlier, then failed: last result kept, labelled stale, with its time.
  st = policy.onSuccess({}, { latest: '2.3.1', page: 'p' }, NOW - 3600000);
  st = policy.onFailure(st, { kind: 'rate-limit', message: 'limited', retryAt: NOW + 1 }, NOW);
  r = policy.report(st, { current: '2.3.1', fresh: false, isNewer });
  assert.strictEqual(r.fresh, false);
  assert.strictEqual(r.lastSuccessAt, NOW - 3600000);
  assert.strictEqual(r.failure.kind, 'rate-limit');
  // A saved check from before an update is re-evaluated against the running version.
  st = policy.onSuccess({}, { latest: '2.3.1' }, NOW);
  assert.strictEqual(policy.report(st, { current: '2.3.0', fresh: true, isNewer }).available, true);
  assert.strictEqual(policy.report(st, { current: '2.4.0', fresh: true, isNewer }).available, false);
  // Success clears the failure and the backoff counter.
  st = policy.onSuccess(policy.onFailure({}, { kind: 'http', message: 'x' }, NOW), { latest: '2.3.1' }, NOW);
  assert.strictEqual(st.failure, null);
  assert.strictEqual(st.failures, 0);
});

test('renderer status text: failure names the last successful check, success names the time', () => {
  // updates.js is an ES module for the renderer; evaluate its pure function with a tiny shim.
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/lib/updates.js'), 'utf8');
  const body = src.slice(src.indexOf('const at = '), src.indexOf('/** Whether "Check now"'));
  // eslint-disable-next-line no-new-func
  const updateStatusText = new Function(`${body.replace('export function', 'function')}; return updateStatusText;`)();
  const failed = updateStatusText({ info: { latest: '2.3.1', available: false, lastSuccessAt: NOW - 3600000, failure: { kind: 'rate-limit', message: 'GitHub is limiting update checks from this network.', retryAt: Date.now() + 600000 } } });
  assert.match(failed, /^Couldn’t check for updates/);
  assert.match(failed, /Last successful check .*2\.3\.1 was the newest then/);
  assert.match(failed, /Next try after/);
  assert.ok(!/You’re on the newest version/.test(failed));
  const never = updateStatusText({ info: { latest: null, available: false, lastSuccessAt: null, failure: { kind: 'network', message: 'offline' } } });
  assert.match(never, /unknown whether a newer version exists/);
  const ok = updateStatusText({ info: { latest: '2.3.1', available: false, fresh: true, lastSuccessAt: NOW } });
  assert.match(ok, /newest version \(checked /);
});

test('updater persists state and serves the last good result when GitHub rate-limits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packout-upd-'));
  let respond = null;
  const fake = {
    app: { getVersion: () => '2.3.1', getPath: () => dir, isPackaged: false, quit() {} },
    net: { fetch: async () => respond() },
  };
  const origLoad = Module._load;
  Module._load = function load(req, ...rest) {
    return req === 'electron' ? fake : origLoad.call(this, req, ...rest);
  };
  try {
    delete require.cache[require.resolve('../src/main/updater')];
    const updater = require('../src/main/updater');
    respond = () => ({ ok: true, status: 200, headers: new Map(), json: async () => ({ tag_name: 'v2.3.1', assets: [], html_url: 'u', body: '' }) });
    let r = await updater.check({ force: true });
    assert.strictEqual(r.fresh, true);
    assert.strictEqual(r.latest, '2.3.1');
    const reset = Math.floor(Date.now() / 1000) + 900;
    let calls = 0;
    respond = () => { calls++; return { ok: false, status: 403, headers: { get: (n) => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) })[n] ?? null } }; };
    r = await updater.check({ force: true });
    assert.strictEqual(r.fresh, false);
    assert.strictEqual(r.failure.kind, 'rate-limit');
    assert.strictEqual(r.latest, '2.3.1', 'last good result kept');
    assert.ok(r.lastSuccessAt);
    r = await updater.check({ force: true });
    assert.strictEqual(calls, 1, '"Check now" during the limit window makes no request');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'update-state.json'), 'utf8'));
    assert.strictEqual(saved.failure.kind, 'rate-limit');
    assert.strictEqual(saved.lastInfo.latest, '2.3.1');
    // A network failure (fetch throws) is reported, not thrown.
    delete require.cache[require.resolve('../src/main/updater')];
    fs.rmSync(path.join(dir, 'update-state.json'));
    const u2 = require('../src/main/updater');
    respond = () => { throw new Error('ENOTFOUND'); };
    r = await u2.check({ force: true });
    assert.strictEqual(r.fresh, false);
    assert.strictEqual(r.failure.kind, 'network');
  } finally {
    Module._load = origLoad;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- clear all data ---------------------------------------------------------------------
const comp = {
  id: 'c1',
  name: 'Bordie Through Time',
  matches: [{ id: 'm1' }, { id: 'm2' }, { id: 'sample:m3' }],
  pits: [{ id: 'p1' }],
  paths: [{ id: 'r1' }, { id: 'sample:r2' }],
  videos: [{ id: 'v1' }],
  schedule: [{ matchNumber: 1 }],
  strategyNotes: { a: 'keep' },
  picklist: { order: ['1'] },
  log: [],
};

test('clear-all scope names the competition, counts and what is kept', () => {
  const s = clearScope(comp, 'all');
  assert.strictEqual(s.compName, 'Bordie Through Time');
  assert.deepStrictEqual(s.counts, { matches: 3, pits: 1, paths: 2, videos: 1 });
  assert.strictEqual(s.total, 7);
  assert.strictEqual(describeCounts(s.counts), '3 scouting records, 1 pit entry, 2 robot paths and 1 match video link');
  assert.ok(s.kept.includes('other competitions'));
  assert.ok(s.kept.includes('the match schedule'));
});

test('clear-all removes only records; schedule, notes and picklist stay; undo restores', () => {
  const s = clearScope(comp, 'all');
  const cleared = applyClear(comp, s);
  assert.deepStrictEqual([cleared.matches.length, cleared.pits.length, cleared.paths.length, cleared.videos.length], [0, 0, 0, 0]);
  assert.strictEqual(cleared.schedule, comp.schedule);
  assert.strictEqual(cleared.strategyNotes, comp.strategyNotes);
  assert.strictEqual(cleared.picklist, comp.picklist);
  // A record imported after the clear survives the undo.
  const later = { ...cleared, matches: [{ id: 'm9' }] };
  const back = restoreClear(later, s);
  assert.deepStrictEqual(back.matches.map((x) => x.id).sort(), ['m1', 'm2', 'm9', 'sample:m3']);
  assert.strictEqual(back.videos.length, 1);
});

test('removing demo data keeps real records; clearing paths keeps scouting', () => {
  const demo = applyClear(comp, clearScope(comp, 'samples'));
  assert.deepStrictEqual(demo.matches.map((x) => x.id), ['m1', 'm2']);
  assert.deepStrictEqual(demo.paths.map((x) => x.id), ['r1']);
  assert.strictEqual(demo.videos.length, 1);
  const p = clearScope(comp, 'paths');
  assert.deepStrictEqual(p.counts, { matches: 0, pits: 0, paths: 2, videos: 0 });
  assert.ok(p.kept.includes('scouting and pit records'));
});

test('backup is written before clearing and old backups are pruned', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packout-bak-'));
  const origLoad = Module._load;
  Module._load = function load(req, ...rest) {
    return req === 'electron' ? { app: { getPath: () => dir } } : origLoad.call(this, req, ...rest);
  };
  try {
    delete require.cache[require.resolve('../src/main/storage')];
    const storage = require('../src/main/storage');
    const bdir = path.join(dir, 'backups');
    const files = [];
    for (let i = 0; i < 4; i++) files.push(storage.saveBackup('Bordie Through Time before clear', `{"n":${i}}`, { dir: bdir, now: new Date(2026, 11, 20, 10, 0, i), keep: 3 }));
    assert.match(path.basename(files[0]), /^2026-12-20_100000-bordie-through-time-before-clear\.packout$/);
    const left = fs.readdirSync(bdir).sort();
    assert.strictEqual(left.length, 3, 'keeps the newest 3');
    assert.ok(!left.includes(path.basename(files[0])), 'oldest pruned');
    assert.strictEqual(fs.readFileSync(files[3], 'utf8'), '{"n":3}');
    assert.throws(() => storage.saveBackup('x', '', { dir: bdir }), /Nothing to back up/);
  } finally {
    Module._load = origLoad;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

Promise.all(pending).then(() => console.log(`\n${passed} passed`)).catch((e) => {
  console.error(e);
  process.exit(1);
});
