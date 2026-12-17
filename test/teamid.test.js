// Team identification for AI Trace (pure logic; the video reading is in teamreader.py).
//   node test/teamid.test.js
const assert = require('assert');
const T = require('../src/main/teamid');

// Restricting verification to frames with OCR must preserve box ownership,
// including nonconsecutive frame IDs and the flipped field orientation.
{
  const ids = [61, 63, 75];
  const times = [1, 1.03, 1.23];
  const frames = ids.map((fid) => [{ fid, x: 0.7, y: 0.8, box: [10, 20, 40, 60] }]);
  const robots = [0.3, 0.32].map((x, team) => ({ team, history: times.map((time) => ({ time, x, y: 0.2 })) }));
  const all = T.collectTrackBoxes({ robots }, frames, times);
  const subset = T.collectTrackBoxes({ robots }, frames, times, { fids: new Set([63]) });
  assert.deepStrictEqual(subset[0].boxes, [all[0].boxes[1]]);
  assert.deepStrictEqual(subset[1].boxes, []);
}

// Real overlay tokens read from a 2026 PNW championship broadcast (Qualification 18).
const overlay = require('./fixtures/overlay-tokens.json');
assert.deepStrictEqual(T.parseMatchName(overlay.flatMap((f) => f.tokens.map((t) => t.text))), { level: 'qm', number: 18, label: 'Qualification 18' });
assert.deepStrictEqual(T.parseOverlayTeams(overlay), { red: ['9430', '2471', '8248'], blue: ['955', '2521', '3663'] });
assert.strictEqual(T.parseMatchName(['Semifinal 3', 'Match 4']).level, 'playoff');
assert.strictEqual(T.parseMatchName(['REBUILT', '2:16']), null);

// Reads: only exact numbers or one wrong digit of the same length count. Fragments never vote.
assert.deepStrictEqual(T.matchRead('2521', ['2521', '955']), { team: '2521', weight: 1 });
assert.deepStrictEqual(T.matchRead('2621', ['2521', '955']), { team: '2521', weight: 0.5 });
assert.strictEqual(T.matchRead('48', ['488', '949']), null, 'a fragment is not a read');
assert.strictEqual(T.matchRead('9242', ['2926', '1778']), null);
assert.strictEqual(T.matchRead('248', ['8248', '488']), null, 'part of 8248 is not a near miss of 488');
assert.strictEqual(T.readSupports('2521', '2521'), 1);

const red = ['254', '1678', '971'];
const blue = ['118', '148', '2056'];
const colours = { P0: [0.3, 0], P1: [0.3, 0], P2: [0.3, 0], P3: [0, 0.3], P4: [0, 0.3], P5: [0, 0.3] };

// Clear reads put robots on their teams; the last robot of each colour follows by elimination.
const reads = {
  P0: [['971', 0.9, 1], ['971', 0.8, 2]],
  P1: [['254', 0.95, 1], ['254', 0.7, 3]],
  P2: [['16', 0.4, 1]],
  P3: [['118', 0.9, 1], ['118', 0.9, 2]],
  P4: [['2056', 0.9, 1], ['2056', 0.8, 5]],
  P5: [],
};
const out = T.assignAll(['P0', 'P1', 'P2', 'P3', 'P4', 'P5'], { red, blue }, reads, colours, { fps: 30, startFid: 0 });
assert.deepStrictEqual(['P0', 'P1', 'P2', 'P3', 'P4', 'P5'].map((p) => out[p].team), ['971', '254', '1678', '118', '2056', '148']);
assert.ok(Object.values(out).every((r) => r.sure), 'two sure robots per colour make the third sure');

// Robots can start on the "wrong" side mid-match: colour, not position, picks the alliance.
const mixed = T.assignAll(['P0', 'P1', 'P2', 'P3', 'P4', 'P5'], { red, blue }, { P1: [['148', 0.9, 1], ['148', 0.9, 2]] }, { ...colours, P1: [0, 0.3], P4: [0.3, 0] }, { fps: 30 });
assert.strictEqual(mixed.P1.team, '148');
assert.ok(red.includes(mixed.P4.team));

// Nothing legible: a complete answer, but nobody marked sure.
const none = T.assignAll(['P0', 'P1', 'P2', 'P3', 'P4', 'P5'], { red, blue }, {}, colours, {});
assert.ok(Object.values(none).every((r) => !r.sure));

// A wrong guess must not be sure: weak, conflicting reads stay unsure.
const weak = T.assignAll(['P0', 'P1', 'P2'], { red, blue: [] }, { P0: [['254', 0.4, 1], ['971', 0.35, 2]] }, null, {});
assert.ok(!weak.P0.sure);

// A blue robot must not get a red number just because its reads were wrong (the reported bug):
// strong reads of a red team on a clearly blue robot lose to the bumper colour.
const strongWrong = T.assignAll(['P0', 'P1', 'P2', 'P3', 'P4', 'P5'], { red, blue }, { ...reads, P3: Array.from({ length: 40 }, (_, i) => ['971', 0.95, i]) }, { ...colours, P3: { colour: 'blue', conf: 1 } }, { fps: 30 });
assert.ok(blue.includes(strongWrong.P3.team), `blue robot got ${strongWrong.P3.team}`);
assert.strictEqual(strongWrong.P3.bumper, 'blue');
// Four red-looking tracks (one robot tracked twice): only the least clearly red one may take a blue number, and it is not sure.
const four = T.assignAll(['P0', 'P1', 'P2', 'P3', 'P4', 'P5'], { red, blue }, {}, { P0: { colour: 'red', conf: 1 }, P1: { colour: 'red', conf: 1 }, P2: { colour: 'red', conf: 1 }, P5: { colour: 'red', conf: 0.2 }, P3: { colour: 'blue', conf: 1 }, P4: { colour: 'blue', conf: 1 } }, {});
assert.ok(['P0', 'P1', 'P2', 'P3', 'P4'].every((p) => four[p].alliance === four[p].bumper));
assert.strictEqual(four.P5.alliance, 'blue');
assert.ok(!four.P5.sure);

// Colour from the start of a track, and where it jumps to another robot (Q18: P4 starts on a
// red robot, then the tracker follows blue 955 and 2521).
const series = [];
for (let f = 451; f < 466; f++) series.push([f, 0.3, 0.01]);
for (let f = 466; f < 560; f++) series.push([f, 0.01, 0.25]);
const tc = T.trackColour(series, { fps: 30 });
assert.strictEqual(tc.colour, 'red');
assert.strictEqual(tc.cut, 466, `cut ${tc.cut}`);
// A few stray frames of the other colour (a neighbour's bumper in the box) are not a jump.
const noisy = series.slice(0, 15).concat([[466, 0.01, 0.3], [467, 0.01, 0.3], [468, 0.3, 0.01]], Array.from({ length: 30 }, (_, i) => [469 + i, 0.3, 0.02]));
assert.deepStrictEqual(T.trackColour(noisy, { fps: 30 }).cut, null);
assert.strictEqual(T.trackColour([[1, 0.01, 0.01]], {}).colour, null);

// Q18: P0 and P5 start on the same robot two frames apart; P1 is elsewhere.
assert.deepStrictEqual(T.duplicateStarts([{ id: 'P0', start: [499, 577, 251, 645, 322] }, { id: 'P1', start: [439, 275, 224, 340, 290] }, { id: 'P5', start: [497, 578, 251, 646, 321] }]), [['P0', 'P5']]);
assert.deepStrictEqual(T.duplicateStarts([{ id: 'P0', start: [100, 0, 0, 50, 50] }, { id: 'P1', start: [400, 0, 0, 50, 50] }]), [], 'same place, much later: not a duplicate');

// A schedule from another event must not be trusted just because the match numbers match:
// without a readable overlay it needs at least two of its teams read clearly on bumpers.
const q10reads = { P0: [['2976', 0.9, 1], ['2976', 0.8, 2]], P1: [['955', 0.9, 1], ['955', 0.7, 3]], P2: [['4089', 0.3, 1]] };
assert.strictEqual(T.teamsSeenOnBumpers(q10reads, ['4089', '2910', '9988', '488', '2930', '1294']), 0, 'PNW Block Party Q10 is not this video');
assert.strictEqual(T.teamsSeenOnBumpers(q10reads, ['2976', '2522', '955', '3218', '4915', '4488']), 2);

// Candidate scoring: a crop where "4488" fits well counts for 4488; junk where every number fits badly counts for nothing.
{
  const cands = ['2976', '2522', '955', '3218', '4915', '4488'];
  const sc = { A: [[400, [-30, -31, -28, -29, -30, -0.1], -0.1], [404, [-30, -31, -28, -29, -30, -0.2], -0.2]], B: [[400, [-26, -30, -33, -31, -32, -34], -14]] };
  const ev = T.scoreEvidence(['A', 'B'], cands, cands, sc, { fps: 30, startFid: 400 });
  assert(ev.A['4488'] > 1.5, 'clear 4488 crops count');
  assert(Object.values(ev.B).every((v) => v === 0), 'junk that fits nothing counts for nothing');
  // a stylised 8 read as "B": the candidate is compared with the best digits-only reading
  const ev2 = T.scoreEvidence(['C'], cands, cands, { C: [[400, [-30, -30, -30, -30, -30, -3.5], -0.8]] }, { fps: 30, startFid: 400 });
  assert(ev2.C['4488'] > 0.5);
}

// Close passes: reads after a robot met another count less, and cannot make it "sure".
{
  const robots = [
    { team: 'P0', history: [0, 1, 2, 3].map((t) => ({ time: t, x: 0.1 + t * 0.05, y: 0.5 })) },
    { team: 'P1', history: [0, 1, 2, 3].map((t) => ({ time: t, x: 0.4 - t * 0.05, y: 0.5 })) },
    { team: 'P2', history: [0, 1, 2, 3].map((t) => ({ time: t, x: 0.9, y: 0.1 })) },
  ];
  const met = T.firstEncounters(robots);
  assert.strictEqual(met.P0, 3);
  assert.strictEqual(met.P1, 3);
  assert.strictEqual(met.P2, null);
  const reads = { P0: [['2522', 0.9, 200], ['2522', 0.9, 201]], P1: [['955', 0.9, 30], ['955', 0.9, 31]] };
  const out = T.assignAll(['P0', 'P1'], { red: ['2522', '955', '2976'], blue: ['1', '2', '3'] }, reads, { P0: { colour: 'red', conf: 1 }, P1: { colour: 'red', conf: 1 } }, { fps: 30, startFid: 0, trustUntil: { P0: 91, P1: 91 } });
  assert.strictEqual(out.P0.team, '2522');
  assert.strictEqual(out.P0.sure, false, 'only read after a close pass: not sure');
  assert.strictEqual(out.P1.sure, true);
}

// Side from bumper colour of the crops.
assert.strictEqual(T.redStartsLeftFromCrops({ P0: [0.3, 0.02], P1: [0.25, 0.05], P2: [0.2, 0.1], P3: [0.02, 0.3], P4: [0.05, 0.2], P5: [0.03, 0.25] }), true);
assert.strictEqual(T.redStartsLeftFromCrops({}), null);

// ------------------------------------------------------------ match start
const M = require('../src/main/matchstart');
assert.strictEqual(M.clockSeconds('0:18'), 18);
assert.strictEqual(M.clockSeconds('2:15'), 135);
// TBA video opening mid-autonomous: clock 0:18 at 8 s, 0:12 at 14 s → started at 6 s. A stray teleop read is outvoted.
assert.deepStrictEqual(M.fromClock([{ time: 8, tokens: ['0:18', '9430'] }, { time: 14, tokens: ['0:12'] }, { time: 20, tokens: ['0:06'] }, { time: 150, tokens: ['0:15'] }], 20), { time: 6, source: 'clock', agree: 3 });
assert.strictEqual(M.fromClock([{ time: 40, tokens: ['2:09'] }], 20), null);

// Robots still for 3 s, then one drives off at 5 s.
const fps = 30;
const frames = [];
const times = [];
for (let i = 0; i < 10 * fps; i++) {
  const t = i / fps;
  times.push(t);
  frames.push([0.1, 0.3, 0.5, 0.7, 0.8, 0.9].map((x, k) => ({ x: k === 0 && t > 5 ? x + (t - 5) * 0.4 : x + 0.002 * Math.sin(i + k), y: 0.5 })));
}
const start = M.fromMotion(frames, times);
assert.ok(start && Math.abs(start.time - 5) < 0.5, `motion start ${start && start.time}`);
// Already moving when the video starts: no motion answer.
const moving = frames.map((f, i) => f.map((p, k) => ({ x: p.x + (k === 1 ? i / fps * 0.3 : 0), y: p.y })));
assert.strictEqual(M.fromMotion(moving, times), null);
// A broadcast can hide three robots during auto. Seeing four again after a
// long gap should not turn the first motion at 14.8 s into the buzzer.
const partial = frames.map((f, i) => times[i] > 1.7 && times[i] < 5 ? f.slice(0, 2) : f);
assert.strictEqual(M.fromMotion(partial, times), null);
const late = { time: 14.8, source: 'motion' };
const countdown = M.fromClock([7, 9, 11, 13, 15, 25].map(time => ({ time, tokens: ['0:' + String(26-time).padStart(2, '0')] })));
assert.strictEqual(M.chooseStart(late, countdown).time, 6);
assert.strictEqual(M.chooseStart(late, { time: 6, agree: 2 }), late);
assert.strictEqual(M.chooseStart(late, null), late);
assert.strictEqual(M.fromClock([{ time: 10, tokens: ['0:16', '0:16'] }]), null);
// Whole-match bumper check (resolveLabels / verifyIdentities)
{
  const path = (team, f, lostFrom = Infinity, lostTo = -Infinity) => ({
    team,
    history: Array.from({ length: 600 }, (_, i) => ({ time: i / 10, ...f(i / 10), lost: i / 10 >= lostFrom && i / 10 < lostTo })),
  });
  const parked = (x, y) => () => ({ x, y });
  // A leaves the view from 20-30 s; when it comes back the tracker has put A's label on B's robot and B's on A's.
  const robots = [
    path('A', parked(0.2, 0.2), 20, 30),
    path('B', parked(0.6, 0.6)),
    path('C', parked(0.9, 0.1)), path('D', parked(0.9, 0.4)), path('E', parked(0.9, 0.7)), path('F', parked(0.1, 0.9)),
  ];
  const reads = (team, from, to) => Array.from({ length: Math.round((to - from) / 2) }, (_, k) => ({ time: from + 2 * k, team, w: 0.9 }));
  const see = { A: [...reads('A', 1, 19), ...reads('B', 32, 58)], B: [...reads('B', 1, 19), ...reads('A', 32, 58)] };
  const rl = T.resolveLabels(robots, see);
  assert.strictEqual(rl.label('A', 10), 'A');
  assert.strictEqual(rl.label('A', 40), 'B', 'label moves back to the robot its bumper shows');
  assert.strictEqual(rl.label('B', 40), 'A');
  assert.ok(rl.changes.every((c) => c.time === 30), 'the swap is placed where the robot came back into view');
  // one stray read never moves a label
  const stray = T.resolveLabels(robots, { A: [...reads('A', 1, 19), { time: 40, team: 'B', w: 0.9 }], B: reads('B', 1, 19) });
  assert.strictEqual(stray.changes.length, 0);
  // came back, never read again: unconfirmed, and the team's path has no line across the gap
  const ver = T.verifyIdentities(robots, { A: reads('A', 1, 19), B: reads('B', 1, 58) });
  const a = ver.robots.find((r) => r.team === 'A');
  assert.ok(a.history.filter((p) => p.time >= 30).every((p) => p.unconfirmed), 'not confirmed after coming back');
  assert.ok(a.history.filter((p) => p.time < 20).every((p) => !p.unconfirmed));
  assert.ok(ver.unconfirmed.A > 25 && ver.unconfirmed.B === 0);
  // read again after coming back: confirmed
  const ok = T.verifyIdentities(robots, { A: [...reads('A', 1, 19), ...reads('A', 33, 40)], B: reads('B', 1, 58) });
  assert.strictEqual(ok.unconfirmed.A, 0);
}

// Hidden segments cannot silently enter CSVs or fill gaps in imported paths.
{
  const { usablePoint, resamplePath } = require('../src/shared/pathData');
  const history = Array.from({ length: 51 }, (_, i) => ({
    time: i / 10, x: i / 100, y: 0.3, lost: i > 10 && i < 25, unconfirmed: i >= 25 && i < 40,
  }));
  const kept = history.filter(usablePoint);
  assert.strictEqual(kept.length, 22);
  assert(resamplePath(kept).every((s) => s.time <= 1 || s.time >= 4));
}
console.log('ok - team identification and match start');

// No-shows: four robots drive the whole match, so only four are counted, two slots become
// no-show (by side at the start), and the two teams no robot matches are the ones that did not play.
{
  const scout = require('../src/main/scout');
  const spots = [[0.2, 0.8], [0.25, 0.3], [0.8, 0.7], [0.75, 0.25]]; // 2 left, 2 right
  const frameTimes = [];
  const frames = [];
  for (let i = 0; i < 300; i++) {
    const t = i / 10;
    frameTimes.push(t);
    frames.push(spots.map(([x, y], k) => ({ x: x + 0.002 * Math.sin(t + k), y, time: t, conf: 0.9 })));
  }
  const field = scout.robotsOnField(frames, frameTimes, 0, 30);
  assert.strictEqual(field.count, 4);
  assert.strictEqual(field.longest[4], 0, 'never five robots at once');
  const labels = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'];
  assert.deepStrictEqual(scout.noShowSlots(frames, frameTimes, 4, 0, labels), ['P0', 'P1', scout.NO_SHOW, 'P3', 'P4', scout.NO_SHOW]);

  // a hidden sixth robot that shows up with the others for a while still counts
  const six = frames.map((f, i) => (i > 100 && i < 140 ? [...f, { x: 0.5, y: 0.5, time: f[0].time, conf: 0.9 }, { x: 0.6, y: 0.9, time: f[0].time, conf: 0.9 }] : f));
  assert.strictEqual(scout.robotsOnField(six, frameTimes, 0, 30).count, 6);

  // 4 tracks, 6 teams: bumper reads place 3219/3826 (red) and 9317/488 (blue); 4131 and 1294 are left over
  const alliances = { red: ['3219', '4131', '3826'], blue: ['9317', '1294', '488'] };
  const reads = { P0: [['3219', 0.9, 30]], P1: [['3826', 0.9, 30]], P3: [['9317', 0.9, 30]], P4: [['488', 0.9, 30]] };
  const colours = { P0: { colour: 'red', conf: 0.9 }, P1: { colour: 'red', conf: 0.9 }, P3: { colour: 'blue', conf: 0.9 }, P4: { colour: 'blue', conf: 0.9 } };
  const out = T.assignAll(['P0', 'P1', 'P3', 'P4'], alliances, reads, colours, { fps: 30 });
  assert.deepStrictEqual(['P0', 'P1', 'P3', 'P4'].map((p) => out[p].team), ['3219', '3826', '9317', '488']);
  const placed = new Set(Object.values(out).map((o) => o.team));
  assert.deepStrictEqual([...alliances.red, ...alliances.blue].filter((t) => !placed.has(t)), ['4131', '1294']);
}
console.log('no-show checks passed');
