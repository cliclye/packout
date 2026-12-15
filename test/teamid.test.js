// Team identification for AI Trace (pure logic; the video reading is in teamreader.py).
//   node test/teamid.test.js
const assert = require('assert');
const T = require('../src/main/teamid');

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
console.log('ok - team identification and match start');
