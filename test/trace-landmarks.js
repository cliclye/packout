// Manual spot checks, recorded before changing the tracker. Each tuple is
// [video seconds, team, footprint x, footprint y] on the main camera. Chosen
// from legible numbers and recognizable chassis, including partial occlusions.
// They are approximate image locations, not dense truth or field coordinates.
// Only compare the same source video and calibration. Score missing points
// separately so suppressing a difficult path cannot improve the hit count.
const { squareToQuad, fieldToImage, displayPoint } = require('../src/shared/fieldProjection');
const { usablePoint } = require('../src/shared/pathData');
const fixtures = require('./fixtures/trace-landmarks.json');

function checkLandmarks(videoHash, robots, calibration, redOnLeft, radius = 40) {
  const fixture = fixtures.find(f => f.videoHash === videoHash);
  if (!fixture) return null;
  const matrix = squareToQuad(calibration);
  const history = new Map(robots.map(r => [String(r.team), r.history]));
  const misses = [];
  let correct = 0, missing = 0;
  for (const [time, team, x, y] of fixture.points) {
    const samples = history.get(String(team)) || [];
    const sample = samples.reduce((a, b) => !a || Math.abs(b.time - time) < Math.abs(a.time - time) ? b : a, null);
    if (!sample || Math.abs(sample.time-time) > 0.1 || !usablePoint(sample)) {
      missing++;
      misses.push([time, team, 'missing']);
      continue;
    }
    const p = displayPoint(sample, redOnLeft);
    const image = fieldToImage(matrix, p.x, p.y);
    const distance = Math.hypot(x - image.x * fixture.width, y - image.y * fixture.height);
    if (distance <= radius) correct++;
    else misses.push([time, team, Math.round(distance)]);
  }
  const total = fixture.points.length;
  return { match: fixture.match, radius, correct, missing, offTarget: total - correct - missing, total, misses };
}

module.exports = { checkLandmarks };
