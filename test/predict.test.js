// Prediction model regression test on a simulated event with known team strengths.
//   node test/predict.test.js
const assert = require('assert');
const P = require('../src/shared/predict');

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

function simulateEvent(seed) {
  const r = rng(seed);
  const teams = Array.from({ length: 36 }, (_, i) => String(100 + i));
  const skill = Object.fromEntries(teams.map((t) => [t, 20 + 30 * r()]));
  // previous-event rating: true skill on a different scoring scale, plus noise
  const priors = Object.fromEntries(teams.map((t) => [t, 1.3 * skill[t] + 6 * gauss(r)]));
  const matches = [];
  for (let n = 1; n <= 72; n++) {
    const pick = [...teams].sort(() => r() - 0.5).slice(0, 6).map((t) => `frc${t}`);
    const score = (keys) => Math.max(0, Math.round(keys.reduce((a, k) => a + skill[k.slice(3)], 0) + 18 * gauss(r)));
    const fouls = Math.round(Math.max(0, 6 * gauss(r)));
    const red = pick.slice(0, 3);
    const blue = pick.slice(3);
    matches.push({
      key: `sim_qm${n}`, comp_level: 'qm', match_number: n, set_number: 1, actual_time: 1000 + n * 400,
      alliances: { red: { team_keys: red, score: score(red) + fouls }, blue: { team_keys: blue, score: score(blue) } },
      score_breakdown: { red: { foulPoints: fouls }, blue: { foulPoints: 0 } },
    });
  }
  // what a predictor that knew every team's true strength would call
  const oracle = matches.filter((m) => m.alliances.red.score !== m.alliances.blue.score).map((m) => {
    const sum = (c) => m.alliances[c].team_keys.reduce((a, k) => a + skill[k.slice(3)], 0);
    return (sum('red') > sum('blue')) === (m.alliances.red.score > m.alliances.blue.score);
  });
  return { matches, priors, oracle: oracle.filter(Boolean).length / oracle.length };
}

let oracle = 0;
let withPriors = 0;
let without = 0;
let earlyWith = 0;
let earlyWithout = 0;
for (let seed = 1; seed <= 6; seed++) {
  const sim = simulateEvent(seed);
  const { matches, priors } = sim;
  oracle += sim.oracle;
  const a = P.backtest(matches, [], { priors });
  const b = P.backtest(matches, [], {});
  withPriors += a.accuracy;
  without += b.accuracy;
  const early = (bt) => [...bt.hits.entries()].filter(([k]) => Number(k.split('qm')[1]) <= 18 && bt.hits.get(k).ok !== undefined);
  earlyWith += early(a).filter(([, h]) => h.ok).length / Math.max(1, early(a).length);
  earlyWithout += early(b).filter(([, h]) => h.ok).length / Math.max(1, early(b).length);
  // probabilities never claim certainty
  for (const h of a.hits.values()) assert.ok(h.pRed >= 0.01 && h.pRed <= 0.99);
}
oracle /= 6; withPriors /= 6; without /= 6; earlyWith /= 6; earlyWithout /= 6;
console.log(`accuracy  oracle ${(oracle * 100).toFixed(1)}%  with priors ${(withPriors * 100).toFixed(1)}%  without ${(without * 100).toFixed(1)}%`);
console.log(`first 18  with priors ${(earlyWith * 100).toFixed(1)}%  without ${(earlyWithout * 100).toFixed(1)}%`);
assert.ok(withPriors > oracle - 0.08, 'model should come close to an oracle that knows true strengths');
assert.ok(withPriors > without, 'previous-event ratings should help overall');
assert.ok(earlyWith > earlyWithout, 'previous-event ratings should help early in the event');

// Foul points scored by the other alliance do not count towards a team's rating.
const opr = P.ridgeOpr([{ alliances: { red: { team_keys: ['frc1', 'frc2', 'frc3'], score: 100 }, blue: { team_keys: ['frc4', 'frc5', 'frc6'], score: 40 } }, score_breakdown: { red: { foulPoints: 60 }, blue: { foulPoints: 0 } } }]);
assert.ok(Math.abs(opr.ratings.get('1') - opr.ratings.get('4')) < 1e-6, 'a 60-point foul gift is not skill');
console.log('ok');
