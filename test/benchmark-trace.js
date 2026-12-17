/**
 * Run the production AI pipeline from a local video through verified CSVs.
 * node test/benchmark-trace.js <Packout/ai/runs/run_...> [previous-report.json]
 * Uses installed weights, Python, and calibration. Each invocation creates a
 * fresh run in a temporary directory. Redirect stdout to save the JSON report.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { checkLandmarks } = require('./trace-landmarks');

if (!process.argv[2]) throw new Error('Pass a saved Packout run directory.');
const source = path.resolve(process.argv[2]);
const home = path.resolve(source, '../../..');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hash = (file) => digest(fs.readFileSync(file));
const saved = read(path.join(source, 'run.json'));
const video = saved.videoPath;
const settings = read(path.join(home, 'settings.json'));
const calibration = saved.calibration || settings.fieldCalibration;
const redOnLeft = saved.redOnLeft ?? settings.redOnLeft;
const previous = process.argv[3] && read(process.argv[3]);
const seconds = (start) => Math.round(performance.now() - start) / 1000;
const timings = {};
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'packout-full-'));

function loadPipeline() {
  // Only the model cache and Python installation are shared. Keep settings
  // in memory so no keys are copied to disk in the benchmark workspace.
  fs.mkdirSync(path.join(root, 'ai'));
  for (const name of ['venv', 'model-cache']) {
    fs.symlinkSync(path.join(home, 'ai', name), path.join(root, 'ai', name), 'junction');
  }
  const load = Module._load;
  Module._load = function (id, ...args) {
    if (id === 'electron') return { app: { getPath: () => root, getAppPath: () => path.resolve(__dirname, '..') } };
    return load.call(this, id, ...args);
  };
  try {
    require('../src/main/storage').getSettings = () => ({ ...settings, detectSpeed: 'quality' });
    const util = require('../src/main/util');
    const run = util.runProcess;
    util.runProcess = async (cmd, args, opts) => {
      const start = performance.now();
      const result = await run(cmd, args, opts);
      if (args[0].endsWith('.py')) {
        const stage = path.basename(args[0].endsWith('teamreader.py') ? args[2] : args[0]);
        timings[stage] = seconds(start);
        console.error(stage, timings[stage], 'seconds');
      }
      return result;
    };
    return require('../src/main/ai');
  } finally {
    Module._load = load;
  }
}

async function benchmark() {
  const ai = loadPipeline();
  const videoHash = hash(video);
  if (previous) assert.equal(previous.results.videoHash, videoHash, 'Different match video');
  let last = 0;
  ai.setEmitter((event) => {
    if (event.type === 'log' && /parallel model|fewer workers/i.test(event.message)) console.error(event.message);
    if (event.type === 'progress' && performance.now() - last > 15000) {
      console.error(event.detail, Math.floor(event.value * 100) + '%');
      last = performance.now();
    }
  });
  const start = performance.now();
  const { id } = ai.createRun({ sourceType: 'file', source: video, label: 'Benchmark' });
  const dir = path.join(root, 'ai/runs', id);
  await ai.detect(id);
  assert(fs.existsSync(path.join(dir, 'bumper-text.npz')), 'Bumper preparation failed');
  timings.detect = seconds(start);
  const startTime = performance.now();
  const matchStart = (await ai.detectStart(id, { calibration })).time;
  const match = await ai.matchFromVideo(id);
  timings.startAndMatch = seconds(startTime);
  assert(match.ok, match.message);
  const identifyTime = performance.now();
  const { red, blue } = match.teams;
  const teams = await ai.identifyTeams(id, {
    calibration, redOnLeft, matchStart, slots: redOnLeft ? [...red, ...blue] : [...blue, ...red],
  });
  timings.identify = seconds(identifyTime);
  assert(teams.ok, teams.message);
  const trackTime = performance.now();
  const tracked = await ai.trackRun(id, { calibration, matchStart, teams: teams.slots, redOnLeft: teams.redOnLeft });
  assert(tracked.ok && tracked.verify, tracked.verifyError || tracked.message);
  const csv = ai.saveCsv({ robots: tracked.robots, dir: path.join(root, 'csv') });
  timings.trackAndExport = seconds(trackTime);
  timings.total = seconds(start);
  const { usablePoint } = require('../src/shared/pathData');
  assert.equal(tracked.robots.length, 6);
  assert.equal(csv.length, tracked.robots.filter(r => r.history.filter(usablePoint).length >= 2).length);
  assert(csv.length >= (tracked.missingSlot == null ? 6 : 5), 'Unexpected missing track exports');
  const output = path.join(dir, 'output.json');
  const rows = read(output);
  const results = {
    videoHash, detectionHash: hash(output), robotBoxes: rows.filter((d) => d.class_name === 'Robot').length,
    matchStart, slots: teams.slots, sure: teams.sure, checks: tracked.verify.checks,
    pathHash: digest(JSON.stringify(tracked)), csvHashes: csv.map(hash),
  };
  const landmarks = checkLandmarks(videoHash, tracked.robots, calibration, teams.redOnLeft);
  console.log(JSON.stringify({ timings, results, landmarks }, null, 2));
  if (previous) assert.deepEqual(results, previous.results, 'Trace outputs differ from the reference run');
}

benchmark().finally(() => fs.rmSync(root, { recursive: true, force: true }));
