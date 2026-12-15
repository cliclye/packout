/**
 * Benchmark a saved AI Trace run without modifying its files.
 * node test/benchmark-ocr.js <ai/runs/run_...> [box-count=640]
 * Requires a prepared run, its video and Packout's AI environment.
 * Set TRACE_READER to compare a different revision of teamreader.py.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseOverlayTeams, sightings } = require('../src/main/teamid');

if (!process.argv[2]) throw new Error('Pass a saved AI Trace run directory.');
const run = path.resolve(process.argv[2]);
const count = Number(process.argv[3] || 640);
assert(Number.isInteger(count) && count > 0);
const ai = path.resolve(run, '../..');
const python = path.join(ai, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const reader = process.env.TRACE_READER || path.resolve(__dirname, '../src/resources/ai/teamreader.py');
const models = path.join(ai, 'model-cache/ocr');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const job = read(path.join(run, 'bumper-text-job.json'));
const { red, blue } = parseOverlayTeams(read(path.join(run, 'clock-read.json')).overlay);
const candidates = [...red, ...blue].sort();
assert.equal(new Set(candidates).size, 6, 'Requires six distinct teams on the saved overlay.');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packout-ocr-'));

function measure(name, params) {
  const input = path.join(dir, 'job.json');
  const output = path.join(dir, name);
  fs.writeFileSync(input, JSON.stringify(params));
  const start = performance.now();
  const log = execFileSync(python, [reader, '--job', input, '--output', output, '--models', models], { encoding: 'utf8' });
  console.log(name, ((performance.now() - start) / 1000).toFixed(2), 's', log.trim().split('\n').at(-1));
  return output;
}

try {
  const boxes = job.boxes.slice(0, count);
  const regions = measure('prepare', { ...job, mode: 'prepare', boxes });
  const { scores } = read(measure('score', { mode: 'score', regions, candidates }));
  assert(scores.length && scores.every(([k, lls, free]) =>
    boxes[k] && lls.length === candidates.length && lls.every(Number.isFinite) && Number.isFinite(free)));
  // Use box IDs in place of frame IDs to count at most one vote per robot box.
  const hits = sightings('box', candidates, candidates, { box: scores });
  console.log('Exact roster reads', scores.filter((s) => candidates.includes(s[3])).length);
  console.log('Boxes with a confident candidate', hits.length, 'of', boxes.length);
  console.log('Distinct candidates seen', new Set(hits.map((h) => h.team)).size);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
