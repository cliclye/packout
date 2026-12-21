// Competition-use fixes: next-match status, zero vs missing stats, saved AI Trace results.
//   node test/competition-fixes.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const { nextMatchStatus, STALE_MS } = require('../src/shared/matchStatus');
const { buildProfile, buildField, insights } = require('../src/shared/deepstats');
const { summarize } = require('../src/shared/analytics');
const { normalizeMatch } = require('../src/shared/models');

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

// ---- next match -----------------------------------------------------------------------
const ME = '5461';
// 60 quals; team 5461 plays in 26, 34 and 51
const schedule = Array.from({ length: 60 }, (_, i) => {
  const n = i + 1;
  const mine = [26, 34, 51].includes(n);
  return { matchNumber: n, name: `Quals ${n}`, redTeams: mine ? [ME, '1', '2'] : ['1', '2', '3'], blueTeams: ['4', '5', '6'] };
});
const tbaMatch = (n, done) => ({ comp_level: 'qm', match_number: n, alliances: { red: { score: done ? 40 : -1 }, blue: { score: done ? 30 : -1 } } });
const NOW = 1_800_000_000_000;

test('event complete on TBA: no upcoming match, even if Quals 26 was never scouted', () => {
  const live = { matches: schedule.map((s) => tbaMatch(s.matchNumber, true)), fetchedAt: NOW - 1000 };
  const r = nextMatchStatus(schedule, ME, live, { now: NOW, scouted: new Set([34, 51]) });
  assert.strictEqual(r.state, 'finished');
  assert.strictEqual(r.total, 3);
  assert.strictEqual(r.played, 3);
  assert.strictEqual(r.stale, false);
});

test('mid-event: next is the first unplayed match on TBA, not the first unscouted one', () => {
  const live = { matches: schedule.map((s) => tbaMatch(s.matchNumber, s.matchNumber <= 40)), fetchedAt: NOW };
  const r = nextMatchStatus(schedule, ME, live, { now: NOW, scouted: new Set() });
  assert.strictEqual(r.state, 'next');
  assert.strictEqual(r.match.matchNumber, 51);
  assert.strictEqual(r.left, 1);
  assert.strictEqual(r.played, 2);
});

test('a match TBA does not list yet counts as not played', () => {
  const live = { matches: schedule.filter((s) => s.matchNumber < 30).map((s) => tbaMatch(s.matchNumber, true)), fetchedAt: NOW };
  const r = nextMatchStatus(schedule, ME, live, { now: NOW });
  assert.strictEqual(r.state, 'next');
  assert.strictEqual(r.match.matchNumber, 34);
});

test('old results are flagged stale', () => {
  const live = { matches: schedule.map((s) => tbaMatch(s.matchNumber, false)), fetchedAt: NOW - STALE_MS - 1 };
  const r = nextMatchStatus(schedule, ME, live, { now: NOW });
  assert.strictEqual(r.state, 'next');
  assert.strictEqual(r.stale, true);
});

test('no results: never calls a match "next"; loading and unknown are their own states', () => {
  assert.strictEqual(nextMatchStatus(schedule, ME, null, { loading: true }).state, 'loading');
  const r = nextMatchStatus(schedule, ME, null, { error: 'offline', scouted: new Set([26]) });
  assert.strictEqual(r.state, 'unknown');
  assert.strictEqual(r.error, 'offline');
  assert.strictEqual(r.guess.matchNumber, 34); // only offered as unconfirmed
  assert.strictEqual(r.match, undefined);
});

test('no team / no schedule / not on schedule', () => {
  assert.strictEqual(nextMatchStatus(schedule, '', null).state, 'no-team');
  assert.strictEqual(nextMatchStatus([], ME, null).state, 'no-schedule');
  assert.strictEqual(nextMatchStatus(schedule, '9999', null).state, 'not-scheduled');
});

// ---- zero vs missing stats --------------------------------------------------------------
const rec = (team, n, d = {}) => normalizeMatch({ teamNumber: team, matchNumber: String(n), ...d });

test('one match with no shots: accuracy is missing (null), not 0%; consistency needs 3+ matches', () => {
  const p = buildProfile([rec(ME, 26, { teleOpClimb: 2 })], []);
  assert.strictEqual(p.matches, 1);
  assert.strictEqual(p.avg.shots, 0); // a real zero
  assert.strictEqual(p.accuracy.overall, null);
  assert.strictEqual(p.accuracy.auto, null);
  assert.strictEqual(p.shots.attempts, 0);
  assert.strictEqual(p.perMatch[0].efficiency, null);
  assert.strictEqual(p.reliability.sd, null);
  assert.strictEqual(p.reliability.cv, null);
});

test('a real 0% (all shots missed) stays 0%', () => {
  const p = buildProfile([rec(ME, 1, { teleOpHubMissed: 6 })], []);
  assert.strictEqual(p.accuracy.overall, 0);
  // shots also says whether there is enough evidence to rank it (see test/reliability.test.js)
  assert.deepStrictEqual(p.shots, { made: 0, attempts: 6, matchesWithShots: 1, enough: false, label: '0/6 shots · 1 match' });
});

test('spread is computed from 3 matches on', () => {
  const p = buildProfile([rec('1', 1, { teleOpHub: 2 }), rec('1', 2, { teleOpHub: 4 }), rec('1', 3, { teleOpHub: 6 })], []);
  assert.ok(p.reliability.sd > 0);
  assert.ok(p.reliability.cv > 0);
});

test('teams with missing values are left out of rankings instead of ranked as 0', () => {
  const matches = [rec(ME, 26)];
  for (const t of ['10', '20']) for (let n = 1; n <= 3; n++) matches.push(rec(t, n, { teleOpHub: Number(t) / 10 + n, teleOpHubMissed: 1 }));
  const summaries = summarize(matches, [], []);
  const field = buildField(matches, [], summaries);
  const r = field.ranks.get(ME);
  assert.strictEqual(r.accuracy.value, null);
  assert.strictEqual(r.accuracy.pct, null);
  assert.strictEqual(r.accuracy.of, 2);
  assert.strictEqual(r.consistency.value, null);
  assert.strictEqual(field.ranks.get('20').accuracy.rank, 1);
  // insights must not crash or claim anything about missing metrics
  const notes = insights(field.profiles.get(ME), r);
  assert.ok(!notes.strengths.concat(notes.risks).some((s) => /accura|consistent|Swingy/i.test(s)));
});

test('summaries: accuracy null without shots, consistency null below 3 matches, pick score unchanged', () => {
  const [s] = summarize([rec(ME, 26, { teleOpClimb: 3 })], [], []);
  assert.strictEqual(s.accuracy, null);
  assert.strictEqual(s.shotAttempts, 0);
  assert.strictEqual(s.consistency, null);
  assert.strictEqual(s.shootingEfficiency, 0); // legacy pick-score input, as in the Mac app
  assert.ok(Number.isFinite(s.pickScore));
  assert.ok(Number.isFinite(s.reliability));
  const three = summarize([1, 2, 3].map((n) => rec('7', n, { teleOpHub: 5, teleOpHubMissed: 5 })), [], [])[0];
  assert.strictEqual(three.accuracy, 0.5);
  assert.strictEqual(three.consistency, 100);
});

// ---- saved AI Trace results ---------------------------------------------------------------
test('a tracked analysis keeps its result, so Review & import opens without tracking again', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'packout-test-'));
  const fake = { app: { getPath: () => tmp, isPackaged: false, getAppPath: () => process.cwd() }, net: {} };
  const origLoad = Module._load;
  Module._load = function load(req, ...rest) {
    return req === 'electron' ? fake : origLoad.call(this, req, ...rest);
  };
  try {
    const ai = require('../src/main/ai');
    const run = ai.createRun({ name: 'Match 6', matchNumber: '6' });
    const dir = path.join(tmp, 'ai', 'runs', run.id);
    assert.strictEqual(ai.getRun(run.id).hasResult, false);
    assert.strictEqual(ai.getTrackResult(run.id), null);
    fs.writeFileSync(path.join(dir, 'output.json'), '[]');
    const later = new Date(Date.now() + 2000);
    fs.writeFileSync(path.join(dir, 'track-result.json'), JSON.stringify({ ok: true, robots: [{ team: '254', history: [] }] }));
    fs.utimesSync(path.join(dir, 'track-result.json'), later, later);
    assert.strictEqual(ai.getRun(run.id).hasResult, true);
    assert.strictEqual(ai.getTrackResult(run.id).robots[0].team, '254');
    // detections made after the result: the result is out of date
    const evenLater = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(dir, 'output.json'), evenLater, evenLater);
    assert.strictEqual(ai.getRun(run.id).hasResult, false);
    // an unreadable file is treated as no result, not a crash
    fs.writeFileSync(path.join(dir, 'track-result.json'), '{oops');
    assert.strictEqual(ai.getTrackResult(run.id), null);
  } finally {
    Module._load = origLoad;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed`);
