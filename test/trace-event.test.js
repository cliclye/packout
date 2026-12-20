// AI Trace analyses can't be imported into the wrong competition.
//   node test/trace-event.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const { checkTraceImport, runEventStatus, misfiledAiPaths, matchesWithTeams } = require('../src/shared/traceEvent');

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

// 2026wabe-like schedule: Quals 6 is 10079/492/4180 vs 9988/4513/3681.
const wabe = [
  { matchNumber: 5, redTeams: ['1', '2', '3'], blueTeams: ['4', '5', '6'] },
  { matchNumber: 6, redTeams: ['10079', '492', '4180'], blueTeams: ['9988', '4513', '3681'] },
  { matchNumber: 7, redTeams: ['10079', '4513', '1'], blueTeams: ['2', '3', '4'] },
  { matchNumber: 8, redTeams: ['492', '9988', '5'], blueTeams: ['6', '4180', '3681'] },
];
// The Glacier Peak video tracked as "Match 6": 4089/4131/488 vs 3681/1294/4180.
const glacier = ['4089', '4131', '488', '3681', '1294', '4180'];

test('a legacy analysis from another event is blocked by its teams', () => {
  const c = checkTraceImport({ runEventKey: '', compEventKey: '2026wabe', schedule: wabe, matchNumber: '6', teams: glacier });
  assert.strictEqual(c.level, 'block');
  assert.strictEqual(c.code, 'other-event');
  assert.match(c.message, /4089/);
});

test('an analysis saved for another event is blocked even if teams overlap', () => {
  const six = ['10079', '492', '4180', '9988', '4513', '3681'];
  const c = checkTraceImport({ runEventKey: '2026wamil', compEventKey: '2026wabe', schedule: wabe, matchNumber: '6', teams: six });
  assert.strictEqual(c.level, 'block');
  assert.strictEqual(c.code, 'other-event');
  assert.match(c.message, /2026wamil/);
});

test('event keys compare case- and space-insensitively', () => {
  const six = ['10079', '492', '4180', '9988', '4513', '3681'];
  const c = checkTraceImport({ runEventKey: ' 2026WABE ', compEventKey: '2026wabe', schedule: wabe, matchNumber: 6, teams: six });
  assert.strictEqual(c.level, 'ok');
});

test('the right teams for the match import', () => {
  const c = checkTraceImport({ runEventKey: '2026wabe', compEventKey: '2026wabe', schedule: wabe, matchNumber: '6', teams: ['10079', '492', '4180', '9988', '4513', '3681'] });
  assert.strictEqual(c.level, 'ok');
});

test('no-show slots are ignored', () => {
  const c = checkTraceImport({ compEventKey: '2026wabe', schedule: wabe, matchNumber: '6', teams: ['10079', 'no_show', '4180', '9988', '', '3681'] });
  assert.strictEqual(c.level, 'ok');
});

test('teams from this event but the wrong match number are blocked, with the right match suggested', () => {
  const c = checkTraceImport({ compEventKey: '2026wabe', schedule: wabe, matchNumber: '6', teams: ['492', '9988', '5', '6', '4180', '3681'] });
  assert.strictEqual(c.level, 'block');
  assert.strictEqual(c.code, 'team-mismatch');
  assert.strictEqual(c.suggest, 8);
  assert.deepStrictEqual(c.foreign, ['5', '6']);
});

test('a missing match number blocks import and suggests one', () => {
  const c = checkTraceImport({ compEventKey: '2026wabe', schedule: wabe, matchNumber: '', teams: ['10079', '492', '4180', '9988', '4513', '3681'] });
  assert.strictEqual(c.level, 'block');
  assert.strictEqual(c.code, 'no-match');
  assert.strictEqual(c.suggest, 6);
});

test('without a schedule the import is only warned about', () => {
  const c = checkTraceImport({ compEventKey: '2026wabe', schedule: [], matchNumber: '6', teams: glacier });
  assert.strictEqual(c.level, 'warn');
  assert.strictEqual(c.code, 'no-schedule');
});

test('a match off the schedule warns when the teams are at the event, blocks when they are not', () => {
  const here = checkTraceImport({ compEventKey: '2026wabe', schedule: wabe, matchNumber: '70', teams: ['10079', '492', '4180', '9988', '4513', '3681'] });
  assert.strictEqual(here.level, 'warn');
  assert.strictEqual(here.code, 'not-scheduled');
  const away = checkTraceImport({ compEventKey: '2026wabe', schedule: wabe, matchNumber: '70', teams: glacier });
  assert.strictEqual(away.level, 'block');
  assert.strictEqual(away.code, 'other-event');
});

test('teams that attend this event but never played together here are another event', () => {
  // 1-6 and 10079/492 are all at this event, but never in one match together
  const c = checkTraceImport({ compEventKey: '2026wabe', schedule: wabe, matchNumber: '6', teams: ['1', '2', '3', '10079', '492', '4180'] });
  assert.strictEqual(c.level, 'block');
  assert.strictEqual(c.code, 'other-event');
  assert.match(c.message, /never played a match together/);
  assert.strictEqual(runEventStatus({ matchNumber: '6', teams: ['1', '2', '3', '10079', '492', '4180'] }, { eventKey: '2026wabe', schedule: wabe }).state, 'other');
});

test('matchesWithTeams finds where the tracked teams played', () => {
  assert.deepStrictEqual(matchesWithTeams(wabe, ['10079', '4513']), [6, 7]);
  assert.deepStrictEqual(matchesWithTeams(wabe, glacier), []);
});

test('analyses list: saved events and legacy analyses judged by their teams', () => {
  const comp = { eventKey: '2026wabe', schedule: wabe };
  assert.strictEqual(runEventStatus({ eventKey: '2026wabe' }, comp).state, 'this');
  const other = runEventStatus({ eventKey: '2026wamil' }, comp);
  assert.strictEqual(other.state, 'other');
  assert.strictEqual(other.eventKey, '2026wamil');
  // the legacy Glacier Peak "Match 6"
  const legacy = runEventStatus({ matchNumber: '6', teams: glacier, tracked: { teams: glacier } }, comp);
  assert.strictEqual(legacy.state, 'other');
  assert.strictEqual(legacy.guessed, true);
  assert.strictEqual(runEventStatus({ matchNumber: '6', teams: ['10079', '492', '4180', '9988', '4513', '3681'] }, comp).state, 'this');
  // never tracked and no event: unknown, not hidden
  assert.strictEqual(runEventStatus({ matchNumber: '6' }, comp).state, 'unknown');
  assert.strictEqual(runEventStatus({ matchNumber: '6', teams: glacier }, { eventKey: '2026wabe', schedule: [] }).state, 'unknown');
});

test('misfiled AI paths already imported are found, grouped per analysis and match', () => {
  const path = (id, team, match, source = 'ai') => ({ id, teamNumber: team, matchNumber: match, source, samples: [] });
  const comp = {
    eventKey: '2026wabe',
    schedule: wabe,
    paths: [
      // a wrong-event analysis: 4180 and 3681 happen to be in match 6, but the analysis is misfiled as a whole
      ...glacier.map((t) => path(`ai:run_bad:${t}`, t, '6')),
      // a correct analysis
      ...['10079', '492', '4180', '9988', '4513', '3681'].map((t) => path(`ai:run_good:${t}`, t, '6')),
      // CSV paths are never touched
      path('csv1', '4089', '6', 'csv'),
    ],
  };
  const groups = misfiledAiPaths(comp);
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].runId, 'run_bad');
  assert.strictEqual(groups[0].matchNumber, 6);
  assert.strictEqual(groups[0].ids.length, 6);
  assert.ok(groups[0].ids.every((id) => id.startsWith('ai:run_bad:')));
  assert.deepStrictEqual(misfiledAiPaths({ ...comp, schedule: [] }), []);
});

test('new analyses keep the competition they were made for; old ones still load', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'packout-test-'));
  const fake = { app: { getPath: () => tmp, isPackaged: false, getAppPath: () => process.cwd() }, net: {} };
  const origLoad = Module._load;
  Module._load = function load(req, ...rest) {
    return req === 'electron' ? fake : origLoad.call(this, req, ...rest);
  };
  try {
    const ai = require('../src/main/ai');
    const run = ai.createRun({ label: 'Match 6', matchNumber: '6', sourceType: 'url', source: 'https://example.com/v', eventKey: ' 2026WABE ', eventName: 'Bordie Through Time' });
    assert.strictEqual(run.eventKey, '2026wabe');
    assert.strictEqual(run.eventName, 'Bordie Through Time');
    // a legacy run.json without an event
    const legacyId = 'run_legacy1';
    const dir = path.join(tmp, 'ai', 'runs', legacyId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ id: legacyId, label: 'Match 6', matchNumber: '6', createdAt: new Date().toISOString(), sourceType: 'url', source: 'x', teams: glacier }));
    const legacy = ai.getRun(legacyId);
    assert.ok(legacy);
    assert.ok(!legacy.eventKey);
    // stamping an event later keeps everything else
    const stamped = ai.updateRun(legacyId, { eventKey: '2026wabe', eventName: 'Bordie Through Time' });
    assert.strictEqual(stamped.eventKey, '2026wabe');
    assert.deepStrictEqual(stamped.teams, glacier);
  } finally {
    Module._load = origLoad;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed`);
