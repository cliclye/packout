const fs = require('fs');
const path = require('path');
const { app, net } = require('electron');
const toolpaths = require('./toolpaths');
const { isWin, richEnv, findCommand, runProcess, capture, ensureDir, writeFileAtomic } = require('./util');
const { getSettings } = require('./storage');
const scout = require('./scout');
const { usablePoint } = require('../shared/pathData');
const teamid = require('./teamid');
const matchstart = require('./matchstart');

/**
 * Video → robot paths, using the same stages as scouting-ai:
 *   1. yt-dlp downloads the match video
 *   2. detector.py (Roboflow InferencePipeline) writes per-frame detections
 *   3. scout.js (port of AIScout) turns detections into per-team paths
 *
 * Each match lives in its own "run" folder under userData/ai/runs so work can
 * be resumed (e.g. re-track with a better field calibration) without redoing
 * the slow download/detection stages.
 */

const aiRoot = () => ensureDir(path.join(app.getPath('userData'), 'ai'));
const runsRoot = () => ensureDir(path.join(aiRoot(), 'runs'));
const runDir = (id) => path.join(runsRoot(), id);
const dataDir = () => ensureDir(path.join(aiRoot(), 'data'));
const venvDir = () => path.join(aiRoot(), 'venv');
const venvPython = () => path.join(venvDir(), isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');

// Roboflow's `inference` caches model weights in /tmp/cache by default, which
// macOS empties on reboot — so every few days detection silently re-downloaded
// the ~50 MB model, and failed outright without internet. Keep it with the app.
const DETECTOR_MODEL = '1294-ai-scouting/14';
const modelCacheDir = () => ensureDir(path.join(aiRoot(), 'model-cache'));
// written by detector.py once the model has loaded from this cache
const modelCached = () => fs.existsSync(path.join(modelCacheDir(), 'packout-ready-' + DETECTOR_MODEL.split('/').join('-')));
const detectorEnv = (apiKey) => {
  const cache = modelCacheDir();
  return richEnv({ ROBOFLOW_API_KEY: apiKey, MODEL_CACHE_DIR: cache, INFERENCE_HOME: cache });
};

/** Detection rate presets (frames analysed per second of video). */
const DETECT_SPEEDS = {
  auto: ['--fps', '30', '--min-fps', '15'], // full rate, halves itself on slow computers
  quality: ['--fps', '30'],
  fast: ['--fps', '10'], // for computers without a GPU / Neural Engine (~3x less work)
};

function resourcePath(...rel) {
  const candidates = [
    path.join(app.getAppPath(), 'src', 'resources', ...rel),
    path.join(process.resourcesPath || '', 'resources', ...rel),
    path.join(process.resourcesPath || '', ...rel),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

// ---------------------------------------------------------------- tooling ---

let emitFn = () => {};
const setEmitter = (fn) => (emitFn = fn);
const emit = (payload) => emitFn(payload);

let current = null; // { child, cancelled }

function track(child) {
  current = { child, cancelled: false };
}
function cancel() {
  if (!current) return false;
  current.cancelled = true;
  try {
    current.child.kill('SIGTERM');
  } catch {
    /* already gone */
  }
  return true;
}
const wasCancelled = () => Boolean(current && current.cancelled);

async function pythonVersion(cmd, preArgs = []) {
  try {
    const res = await capture(cmd, [...preArgs, '--version']);
    const m = /Python (\d+)\.(\d+)\.(\d+)/.exec(res.stdout || res.tail);
    return m ? { major: +m[1], minor: +m[2], text: m[0].replace('Python ', '') } : null;
  } catch {
    return null;
  }
}

/** Finds a Python the AI stack supports (3.9–3.12, same limit as scouting-ai). */
async function findPython() {
  const setting = getSettings().pythonPath;
  const candidates = [];
  if (setting) candidates.push({ cmd: setting, pre: [] });
  for (const n of ['python3.12', 'python3.11', 'python3.10', 'python3.9']) {
    const p = findCommand([n]);
    if (p) candidates.push({ cmd: p, pre: [] });
  }
  const generic = findCommand(isWin ? ['python', 'py'] : ['python3', 'python']);
  if (generic) candidates.push({ cmd: generic, pre: [] });
  const managed = toolpaths.managedPython();
  if (managed) candidates.push({ cmd: managed, pre: [] });

  let unsupported = null;
  for (const c of candidates) {
    const v = await pythonVersion(c.cmd, c.pre);
    if (!v) continue;
    if (v.major === 3 && v.minor >= 9 && v.minor <= 12) return { ok: true, path: c.cmd, pre: c.pre, version: v.text };
    unsupported = unsupported || { path: c.cmd, version: v.text };
  }
  return unsupported
    ? { ok: false, path: unsupported.path, version: unsupported.version, message: `Python ${unsupported.version} is not supported — install Python 3.12 (3.9–3.12 required).` }
    : { ok: false, message: 'Python 3 not found. Install Python 3.12 from python.org (macOS: brew install python@3.12).' };
}

async function envMissing() {
  const py = venvPython();
  if (!fs.existsSync(py)) return ['environment'];
  const res = await capture(py, [
    '-c',
    "import importlib.util as u; print(','.join(m for m in ('cv2','supervision','inference') if u.find_spec(m) is None))",
  ]);
  if (res.code !== 0) return ['environment'];
  return res.stdout.split(',').filter(Boolean);
}

async function toolStatus() {
  const [python, missing] = await Promise.all([findPython(), envMissing()]);
  const settings = getSettings();
  return {
    python,
    env: { ready: missing.length === 0, missing },
    ytdlp: (fs.existsSync(ytBin()) ? ytBin() : null) || findCommand(['yt-dlp', 'yt-dlp_macos']),
    ffmpeg: findCommand(['ffmpeg']),
    roboflowKey: Boolean(settings.roboflowApiKey),
    modelCached: modelCached(),
    workDir: aiRoot(),
  };
}

/** Creates a private venv and installs the inference stack (one-time, large download). */
async function setupEnvironment(onLog) {
  const py = await findPython();
  if (!py.ok) throw new Error(py.message);
  const log = (message) => { emit({ job: 'setup', type: 'log', message }); if (onLog) onLog(message); };

  if (!fs.existsSync(venvPython())) {
    log(`Creating virtual environment with Python ${py.version}…`);
    const res = await runProcess(py.path, [...py.pre, '-m', 'venv', venvDir()], { onLine: log, onStart: track });
    if (res.code !== 0) throw new Error('Could not create the Python environment.\n' + res.tail);
  }
  const pipArgs = ['-m', 'pip', 'install', '--disable-pip-version-check', '--progress-bar', 'off'];
  log('Updating pip…');
  await runProcess(venvPython(), [...pipArgs, '--upgrade', 'pip'], { onLine: log, onStart: track });
  log('Installing inference, supervision and OpenCV — this downloads a few hundred MB and can take several minutes…');
  const res = await runProcess(venvPython(), [...pipArgs, 'inference', 'supervision', 'opencv-python-headless', 'easyocr'], {
    onLine: log,
    onStart: track,
  });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0) throw new Error('Package installation failed.\n' + res.tail);
  const missing = await envMissing();
  if (missing.length) throw new Error('Installed, but these modules are still missing: ' + missing.join(', '));
  await warmupModel(log);
  await warmupReader(log);
  log('AI environment is ready.');
  return true;
}

/**
 * Downloads the detection model into the persistent cache now, while there is
 * internet, so a later detection run (e.g. at a venue with bad Wi-Fi) starts
 * immediately and works offline. Best-effort: detection downloads it anyway.
 */
async function warmupModel(log = () => {}) {
  const key = getSettings().roboflowApiKey;
  if (!key || modelCached()) return modelCached();
  log('Downloading the robot detection model so detection also works offline…');
  const res = await runProcess(venvPython(), [resourcePath('ai', 'detector.py'), '--warmup', '--model-id', DETECTOR_MODEL], {
    cwd: aiRoot(),
    env: detectorEnv(key),
    onStart: track,
  });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0) log('Could not download the model yet (' + (res.tail.split('\n').filter((l) => /ERROR/.test(l)).pop() || 'no connection') + '). It will be downloaded on the first detection.');
  return modelCached();
}

// ------------------------------------------------------------------- runs ---

const metaFile = (id) => path.join(runDir(id), 'run.json');

function readRun(id) {
  try {
    return JSON.parse(fs.readFileSync(metaFile(id), 'utf8'));
  } catch {
    return null;
  }
}
function saveRun(run) {
  writeFileAtomic(metaFile(run.id), JSON.stringify(run, null, 2));
  return run;
}

/** The last tracking result of a run, saved so a finished analysis can be reviewed without tracking again. */
const resultFile = (id) => path.join(runDir(id), 'track-result.json');

function getTrackResult(id) {
  const file = resultFile(id);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // unreadable: the analysis is tracked again
  }
}

function decorate(run) {
  const dir = runDir(run.id);
  const det = path.join(dir, 'output.json');
  const cover = path.join(dir, 'cover.png');
  const hasDetections = fs.existsSync(det);
  return {
    ...run,
    hasDetections,
    // a saved result only counts while it was made from the current detections
    hasResult: hasDetections && fs.existsSync(resultFile(run.id)) && fs.statSync(resultFile(run.id)).mtimeMs >= fs.statSync(det).mtimeMs,
    detectionsBytes: fs.existsSync(det) ? fs.statSync(det).size : 0,
    coverPath: fs.existsSync(cover) ? cover : null,
    videoExists: Boolean(run.videoPath && fs.existsSync(run.videoPath)),
  };
}

function listRuns() {
  const out = [];
  for (const name of fs.readdirSync(runsRoot())) {
    const run = readRun(name);
    if (run) out.push(decorate(run));
  }
  return out.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

function getRun(id) {
  const run = readRun(id);
  if (!run) throw new Error('That analysis no longer exists.');
  return decorate(run);
}

function newId() {
  return 'run_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function createRun({ label, matchNumber, sourceType, source, eventKey, eventName }) {
  const run = {
    id: newId(),
    label: label || '',
    matchNumber: matchNumber || '',
    // The competition this analysis is for, so it can't be imported into another event.
    eventKey: String(eventKey || '').trim().toLowerCase(),
    eventName: eventName || '',
    createdAt: new Date().toISOString(),
    sourceType, // 'url' | 'file'
    source: source || '',
    videoPath: sourceType === 'file' ? source : null,
    tracked: null,
  };
  ensureDir(runDir(run.id));
  return decorate(saveRun(run));
}

function updateRun(id, patch) {
  const run = readRun(id);
  if (!run) throw new Error('That analysis no longer exists.');
  return decorate(saveRun({ ...run, ...patch }));
}

function deleteRun(id) {
  if (!/^run_[a-z0-9]+$/.test(id)) return false;
  fs.rmSync(runDir(id), { recursive: true, force: true });
  return true;
}

/** Adopts a detector output.json (+ optional cover frame / video) produced elsewhere, e.g. by scouting-ai itself. */
function importDetections({ jsonPath, coverPath, videoPath, label, matchNumber, eventKey, eventName }) {
  if (!jsonPath || !fs.existsSync(jsonPath)) throw new Error('Detections file not found.');
  const sample = fs.readFileSync(jsonPath, 'utf8');
  let data;
  try {
    data = JSON.parse(sample);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  const first = Array.isArray(data) ? data[0] : null;
  if (!first || first.frame_id === undefined || first.x_min === undefined) {
    throw new Error('That does not look like a detector output.json (expected x_min / frame_id fields).');
  }
  const run = createRun({
    label: label || path.basename(path.dirname(jsonPath)),
    matchNumber,
    eventKey,
    eventName,
    sourceType: videoPath ? 'file' : 'detections',
    source: videoPath || jsonPath,
  });
  fs.copyFileSync(jsonPath, path.join(runDir(run.id), 'output.json'));
  if (coverPath && fs.existsSync(coverPath)) fs.copyFileSync(coverPath, path.join(runDir(run.id), 'cover.png'));
  if (videoPath) updateRun(run.id, { videoPath });
  return getRun(run.id);
}

function setCover(id, dataUrl) {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Invalid image data.');
  fs.writeFileSync(path.join(runDir(id), 'cover.png'), Buffer.from(m[2], 'base64'));
  return getRun(id);
}

// ------------------------------------------------------------ yt-dlp tool ---

// YouTube changes constantly; distro-packaged yt-dlp goes stale within weeks and
// then downloads fail (403 / 360p only). Keep a private, auto-updated copy.
const ytVenv = () => path.join(aiRoot(), 'ytdlp-venv');
const ytBin = () => path.join(ytVenv(), isWin ? 'Scripts' : 'bin', isWin ? 'yt-dlp.exe' : 'yt-dlp');
const ytStamp = () => path.join(aiRoot(), 'ytdlp.stamp');
const YT_MAX_AGE_MS = 3 * 24 * 3600 * 1000;

async function ensureYtDlp({ force = false, onLog } = {}) {
  const system = findCommand(['yt-dlp', 'yt-dlp_macos']);
  const have = fs.existsSync(ytBin());
  let age = Infinity;
  try {
    age = Date.now() - fs.statSync(ytStamp()).mtimeMs;
  } catch {
    /* never updated */
  }
  if (have && !force && age < YT_MAX_AGE_MS) return ytBin();
  const py = await findPython();
  if (!py.path) return have ? ytBin() : system;
  try {
    if (!fs.existsSync(ytVenv())) {
      if (onLog) onLog('Setting up a private yt-dlp…');
      const r = await runProcess(py.path, [...(py.pre || []), '-m', 'venv', ytVenv()], { onStart: track });
      if (r.code !== 0) throw new Error(r.tail);
    }
    if (onLog) onLog('Updating yt-dlp so YouTube downloads keep working…');
    const pip = path.join(ytVenv(), isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');
    const r = await runProcess(pip, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-U', 'yt-dlp[default]'], { onStart: track });
    if (r.code !== 0) throw new Error(r.tail);
    fs.writeFileSync(ytStamp(), String(Date.now()));
    return ytBin();
  } catch (e) {
    if (onLog) onLog('Could not update yt-dlp (' + String(e.message).split('\n').pop() + '); using the installed one.');
    return have ? ytBin() : system;
  }
}

// --------------------------------------------------------------- download ---

const YT_HINTS = [
  [/could not find .*cookies database/i, 'The selected browser profile is missing or inaccessible. Check the browser in Settings → AI Trace & YouTube, or choose a local video file.'],
  [/sign in to confirm|not a bot|cookies/i, 'YouTube wants a signed-in session. In Settings choose "Use cookies from browser" (e.g. Chrome) and try again.'],
  [/n challenge|javascript runtime|js runtime|deno/i, 'This yt-dlp needs a JavaScript runtime for YouTube. Install Deno (brew install deno) or Node, and keep yt-dlp up to date (yt-dlp -U).'],
  [/unsupported url/i, 'yt-dlp does not recognise that URL.'],
  [/http error 403/i, 'The site refused the download (HTTP 403). Packout keeps its own yt-dlp up to date; try “Update yt-dlp” in Settings, or add browser cookies there.'],
];

function describeYtError(tail) {
  for (const [re, hint] of YT_HINTS) if (re.test(tail)) return hint + '\n\n' + tail.split('\n').slice(-3).join('\n');
  return tail.split('\n').slice(-6).join('\n');
}

/** Downloads `url` into `dir` as `<base>.<ext>`; resolves to the file path. */
async function downloadWithYtDlp({ url, dir, base, format, mergeMp4 = true, onProgress, onLog }) {
  const ytdlp = await ensureYtDlp({ onLog });
  if (!ytdlp) throw new Error('yt-dlp is not installed. macOS: brew install yt-dlp · Windows: winget install yt-dlp');
  const settings = getSettings();
  ensureDir(dir);
  for (const f of fs.readdirSync(dir)) if (f.startsWith(base + '.')) fs.rmSync(path.join(dir, f), { force: true });

  const args = ['--no-playlist', '--newline', '--no-warnings', '--no-update', '-f', format, '-o', path.join(dir, `${base}.%(ext)s`)];
  if (mergeMp4 && findCommand(['ffmpeg'])) args.push('--merge-output-format', 'mp4');
  if (settings.ytdlpCookiesFile && fs.existsSync(settings.ytdlpCookiesFile)) args.push('--cookies', settings.ytdlpCookiesFile);
  else if (settings.ytdlpCookiesBrowser) args.push('--cookies-from-browser', settings.ytdlpCookiesBrowser);
  // Current YouTube needs a JS runtime for signature solving; yt-dlp only auto-uses deno.
  if (!findCommand(['deno'])) {
    const node = findCommand(['node']);
    if (node) args.push('--js-runtimes', `node:${node}`);
  }
  args.push(url);

  const res = await runProcess(ytdlp, args, {
    onStart: track,
    onLine: (line) => {
      const m = /\[download\]\s+([\d.]+)%/.exec(line);
      if (m && onProgress) onProgress(parseFloat(m[1]) / 100);
      else if (onLog) onLog(line);
    },
  });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0) throw new Error('Download failed.\n' + describeYtError(res.tail));
  const file = fs.readdirSync(dir).find((f) => f.startsWith(base + '.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (!file) throw new Error('Download finished but no video file was found.');
  return path.join(dir, file);
}

/** Plain HTTP(S) download for direct video links when yt-dlp is unavailable. */
async function downloadDirect({ url, dir, base, onProgress }) {
  ensureDir(dir);
  const res = await net.fetch(url);
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
  const ext = path.extname(new URL(url).pathname) || '.mp4';
  const dest = path.join(dir, base + ext);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest);
  let got = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    out.write(Buffer.from(value));
    if (total && onProgress) onProgress(got / total);
  }
  await new Promise((r) => out.end(r));
  return dest;
}

const DIRECT_RE = /\.(mp4|mov|m4v|webm|mkv)(\?|$)/i;

async function downloadForRun(id) {
  const run = getRun(id);
  if (run.sourceType !== 'url') throw new Error('This analysis uses a local video file.');
  const dir = runDir(id);
  const progress = (value) => emit({ runId: id, job: 'download', type: 'progress', value });
  const log = (message) => emit({ runId: id, job: 'download', type: 'log', message });
  let file;
  if (!DIRECT_RE.test(run.source) || findCommand(['yt-dlp', 'yt-dlp_macos'])) {
    // 720p matches what the field calibration / detector model were tuned on.
    file = await downloadWithYtDlp({
      url: run.source,
      dir,
      base: 'video',
      format: 'bv*[height=720][ext=mp4]/bv*[height<=720][ext=mp4]/bv*[height<=720]/b[height<=720]/b',
      onProgress: progress,
      onLog: log,
    });
  } else if (DIRECT_RE.test(run.source)) {
    file = await downloadDirect({ url: run.source, dir, base: 'video', onProgress: progress });
  } else {
    throw new Error('yt-dlp is not installed. macOS: brew install yt-dlp · Windows: winget install yt-dlp');
  }
  return updateRun(id, { videoPath: file });
}

/** Film-review download: keeps audio, stored under userData/DownloadedVideos. */
async function downloadMatchVideo({ url, matchNumber, jobId }) {
  const dir = ensureDir(path.join(app.getPath('userData'), 'DownloadedVideos'));
  const base = `match-${String(matchNumber || 'x').replace(/[^\w-]/g, '')}-${Date.now().toString(36)}`;
  const progress = (value) => emit({ job: 'film', jobId, type: 'progress', value });
  if (!DIRECT_RE.test(url) || findCommand(['yt-dlp', 'yt-dlp_macos'])) {
    return downloadWithYtDlp({
      url,
      dir,
      base,
      format: 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]/b',
      onProgress: progress,
    });
  }
  if (DIRECT_RE.test(url)) return downloadDirect({ url, dir, base, onProgress: progress });
  throw new Error('yt-dlp is not installed. macOS: brew install yt-dlp · Windows: winget install yt-dlp');
}

// ---------------------------------------------------------------- detect ----

async function detect(id) {
  const run = getRun(id);
  if (!run.videoExists) throw new Error('Download or choose a video first.');
  const settings = getSettings();
  if (!settings.roboflowApiKey) throw new Error('Add your Roboflow API key in Settings first.');
  if ((await envMissing()).length) throw new Error('The AI environment is not set up yet. Open AI Setup and install it first.');

  const dir = runDir(id);
  const output = path.join(dir, 'output.json');
  // The detector writes output.json.tmp and swaps it in at the end, so the previous detections
  // stay usable if this run is cancelled or fails.
  const startedAt = Date.now();
  const fresh = () => fs.existsSync(output) && fs.statSync(output).mtimeMs >= startedAt - 1000;
  const speed = DETECT_SPEEDS[settings.detectSpeed] || DETECT_SPEEDS.auto;
  const args = [
    resourcePath('ai', 'detector.py'),
    '--video', run.videoPath, '--output', output, '--cover', path.join(dir, 'cover.png'),
    '--model-id', DETECTOR_MODEL, ...speed,
  ];
  if (!modelCached()) emit({ runId: id, job: 'detect', type: 'log', message: 'First run: downloading the detection model (~50 MB). Later runs work offline.' });

  let hasFeatures = false;
  const res = await runProcess(venvPython(), args, {
    cwd: dir,
    env: detectorEnv(settings.roboflowApiKey),
    onStart: track,
    onLine: (line) => {
      const m = /^PROGRESS (\d+) (\d+)/.exec(line);
      if (m) emit({ runId: id, job: 'detect', type: 'progress', value: 0.45 * Math.min(1, +m[1] / Math.max(1, +m[2])), detail: `${m[1]} / ${m[2]} frames` });
      else if (/^FEATURES/.test(line)) hasFeatures = true;
      else if (/^NOTE /.test(line)) emit({ runId: id, job: 'detect', type: 'log', message: line.slice(5) });
      else if (!/^(DONE|WARNING|INFO)/.test(line) || /^DONE/.test(line)) emit({ runId: id, job: 'detect', type: 'log', message: line });
    },
  });
  if (wasCancelled() || res.code !== 0 || !fresh()) fs.rmSync(output + '.tmp', { force: true });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0 || !fresh()) {
    const msg = res.tail.split('\n').filter((l) => /ERROR|Error|error/.test(l)).pop() || res.tail.split('\n').slice(-4).join('\n');
    throw new Error('Detection failed.\n' + msg);
  }
  // The detector measures bumper colours while it has each frame in memory;
  // the separate pass over the video is only needed for older detector output.
  if (!hasFeatures) await addAppearance(id, output);
  // Bumper text for the identity check, while we're at it: Track robots then only re-scores it.
  try {
    await ensureBumperText(id, (v) => emit({ runId: id, job: 'detect', type: 'progress', value: 0.45 + 0.55 * v, detail: 'Finding bumper numbers' }));
  } catch (e) {
    if (/Cancelled/.test(e.message)) throw e;
    emit({ runId: id, job: 'detect', type: 'log', message: `Bumper numbers will be found when you track: ${e.message}` });
  }
  return getRun(id);
}

/**
 * Best-effort: stamps each detection with a colour signature so the tracker can
 * keep robots apart when they overlap. Detection results are already usable
 * without it, so any failure here is reported and ignored.
 */
async function addAppearance(id, output) {
  try {
    emit({ runId: id, job: 'detect', type: 'log', message: 'Reading robot colours from the video…' });
    const res = await runProcess(venvPython(), [resourcePath('ai', 'appearance.py'), '--video', getRun(id).videoPath, '--detections', output], {
      cwd: runDir(id),
      env: richEnv({}),
      onStart: track,
    });
    if (wasCancelled()) throw new Error('Cancelled');
    if (res.code !== 0) throw new Error(res.tail.split('\n').slice(-3).join(' '));
  } catch (e) {
    if (/Cancelled/.test(e.message)) throw e;
    emit({ runId: id, job: 'detect', type: 'log', message: `Skipped colour matching (${e.message}). Tracking still works, but crossing robots are harder to tell apart.` });
  }
}

// ------------------------------------------------------- team identification --

// text readers: <ocr>/easyocr (overlay, fallback) and <ocr>/doctr (PARSeq, bumpers)
const ocrDir = () => ensureDir(path.join(modelCacheDir(), 'ocr'));

/** Downloads the text-reading weights now so team identification works offline later. Best-effort. */
async function warmupReader(log = () => {}) {
  const parseqCached = () => { try { return fs.readdirSync(path.join(ocrDir(), 'doctr', 'models')).some((f) => f.startsWith('parseq')); } catch { return false; } };
  if (fs.existsSync(path.join(ocrDir(), 'easyocr', 'english_g2.pth')) && parseqCached()) return true;
  log('Downloading the text reader used to identify teams from bumpers…');
  const res = await runProcess(venvPython(), [resourcePath('ai', 'teamreader.py'), '--job', 'none', '--output', 'none', '--models', ocrDir(), '--warmup'], {
    cwd: aiRoot(), env: richEnv({}), onStart: track,
  });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0) log('Could not download the text reader yet; it will be downloaded the first time teams are identified.');
  return res.code === 0;
}

/**
 * Match start in video seconds, when the user left it blank:
 * robots starting to move after standing still, else the score overlay's
 * clock (TBA match videos open with autonomous already running), else the
 * first frame that shows every robot.
 */
/**
 * The broadcast score overlay read at 16 moments in the first half-minute
 * (match name, clock, team numbers). Saved next to the video and reused.
 * @returns [{ frame, tokens }] or null when the video or reader is unavailable
 */
const overlayReads = new Map();
function readOverlay(id, fps) {
  if (!overlayReads.has(id)) overlayReads.set(id, readOverlayOnce(id, fps).finally(() => overlayReads.delete(id)));
  return overlayReads.get(id);
}

async function readOverlayOnce(id, fps) {
  const run = getRun(id);
  const dir = runDir(id);
  const outFile = path.join(dir, 'clock-read.json');
  if (fs.existsSync(outFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      if (Array.isArray(saved.overlay) && saved.overlay.length) return saved.overlay;
    } catch { /* re-read below */ }
  }
  if (!run.videoExists || (await envMissing()).length) return null;
  const jobFile = path.join(dir, 'clock-job.json');
  const fids = Array.from({ length: 16 }, (_, i) => Math.round((1 + i * 2) * fps) + 1);
  writeFileAtomic(jobFile, JSON.stringify({ video: run.videoPath, overlay_frames: fids, tracks: [] }));
  fs.rmSync(outFile, { force: true });
  const res = await runProcess(venvPython(), [resourcePath('ai', 'teamreader.py'), '--job', jobFile, '--output', outFile, '--models', ocrDir()], { cwd: dir, env: richEnv({}), onStart: track });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0 || !fs.existsSync(outFile)) return null;
  return JSON.parse(fs.readFileSync(outFile, 'utf8')).overlay || null;
}

/**
 * Which match the video shows, from its score overlay: { ok, match, teams: { red, blue } }.
 * The only reliable source for the six teams: a loaded schedule may be another event's.
 */
async function matchFromVideo(id) {
  let fps = 30;
  try { fps = loadDetections(id)[0]?.frame_fps || 30; } catch { /* no detections yet */ }
  const overlay = await readOverlay(id, fps);
  if (!overlay) return { ok: false, message: 'The video or the text reader is not available yet.' };
  const match = teamid.parseMatchName(overlay.flatMap((f) => f.tokens.map((t) => t.text)));
  const teams = teamid.parseOverlayTeams(overlay);
  const complete = teams.red.length === 3 && teams.blue.length === 3;
  return { ok: complete, match, teams: complete ? teams : null, message: complete ? '' : 'The team numbers on the score overlay could not be read.' };
}

async function detectStart(id, { calibration } = {}) {
  await ensureLayout(id);
  const run = getRun(id);
  const detections = loadDetections(id);
  const fps = detections[0]?.frame_fps || 30;
  const { frames, frameTimes } = scout.extractFrames(detections, calibration || run.calibration || scout.DEFAULT_CALIBRATION, 0);
  const motion = matchstart.fromMotion(frames, frameTimes);
  const overlay = await readOverlay(id, fps);
  const clock = overlay && matchstart.fromClock(overlay.map((o) => ({
    time: (o.frame - 1) / fps, tokens: o.tokens.map((t) => t.text),
  })), scout.AUTO_SECONDS);
  return matchstart.chooseStart(motion, clock) || matchstart.fromFirstFull(frames, frameTimes);
}

/**
 * Fills in the six team slots from the video.
 * @param params { calibration, redOnLeft, matchStart, schedule: [{matchNumber, redTeams, blueTeams}], slots }
 * @returns { ok, slots, redOnLeft, sure: bool[6], match, source, reads } or { ok:false, message }
 */
/**
 * Video time the tracker should start from (and trace paths back to): a second before the match
 * start, never below 0. A match starting in the first second gives 0, which is a real start —
 * it used to be read as "no start" and paths then began wherever the tracker first locked on.
 */
function trackFrom(matchStart) {
  if (matchStart === '' || matchStart == null) return null;
  const t = Number(matchStart);
  return Number.isFinite(t) && t >= 0 ? Math.max(0, t - 1) : null;
}

async function identifyTeams(id, params) {
  const run = getRun(id);
  if (!run.videoExists) throw new Error('Identifying teams needs the match video.');
  if ((await envMissing()).length) throw new Error('The AI environment is not set up yet.');
  await ensureLayout(id);
  const { calibration, schedule = [], slots = [] } = params;
  let redOnLeft = params.redOnLeft !== false;
  const progress = (value, detail) => emit({ runId: id, job: 'teams', type: 'progress', value, detail });
  let matchStart = Number(params.matchStart) || 0;
  let detectedStart = null;
  if (!matchStart) {
    progress(0, 'Finding when the match starts');
    detectedStart = await detectStart(id, { calibration });
    matchStart = detectedStart.time;
  }

  // 1. Track with placeholder labels: placeholder P<i> is slot i.
  progress(0, 'Finding the robots');
  const placeholders = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'];
  const detections = loadDetections(id);
  const { frames, autoFrames, frameTimes } = scout.extractFrames(detections, calibration || scout.DEFAULT_CALIBRATION, 0);
  const trackedRedOnLeft = redOnLeft;
  // No-shows: when the video never shows six robots on the field together, only that many are
  // tracked, and the teams left over after matching bumpers to robots did not play.
  const field = scout.robotsOnField(frames, frameTimes, Number(matchStart) || 0, (Number(matchStart) || 0) + 165);
  const slotTeams = field.count > 0 && field.count < 6
    ? scout.noShowSlots(frames, frameTimes, field.count, trackFrom(matchStart), placeholders)
    : placeholders;
  const tracked = placeholders.filter((p, i) => slotTeams[i] !== scout.NO_SHOW);
  let result;
  try {
    result = scout.trackRobots(frames, autoFrames, slotTeams, { redOnLeft, frameTimes, startTime: trackFrom(matchStart) });
  } catch (e) {
    if (e.code === 'NO_START_FRAME') return { ok: false, message: 'Could not find all six robots at the start of the match. Check the field calibration, or enter the teams by hand.' };
    throw e;
  }

  // A sharper copy just for reading bumpers: 1080p digits are 1.5x larger than the 720p used for detection.
  let readVideo = null;
  let sharperError = null;
  if (run.sourceType === 'url' && !params.skipHd) {
    const hd = fs.readdirSync(runDir(id)).find((f) => f.startsWith('read-hd.') && !f.endsWith('.part'));
    if (hd) readVideo = path.join(runDir(id), hd);
    else {
      progress(0, 'Fetching a sharper copy of the video for reading bumpers');
      try {
        readVideo = await downloadWithYtDlp({ url: run.source, dir: runDir(id), base: 'read-hd', format: 'bv*[height=1080][ext=mp4]/bv*[height=1080]', mergeMp4: false });
      } catch (e) {
        if (/Cancelled/.test(e.message)) throw e;
        readVideo = null; // bad internet or no 1080p: read from the detection video
        sharperError = /sign in|not a bot|cookies/i.test(e.message) ? 'signin' : 'failed';
      }
    }
  }

  // 2. Read the overlay (a few frames spread over the match) and every robot's bumpers.
  const ids = [...new Set(detections.map((d) => d.frame_id))].sort((a, b) => a - b);
  const startFid = Math.round((result.startTime || 0) * (detections[0]?.frame_fps || 30));
  const span = ids.filter((f) => f >= startFid);
  const overlayFrames = [0.05, 0.25, 0.45, 0.65, 0.85].map((q) => span[Math.floor(q * (span.length - 1))]).filter(Boolean);
  // every detection of each robot in its first seconds (identity is most reliable before robots cross)
  const early = teamid.collectTrackBoxes({ robots: result.robots.map((r) => ({ team: r.team, history: r.history.filter((h) => h.time <= (result.startTime || 0) + 12) })) }, frames, frameTimes, { perTrack: 100000, redOnLeft: trackedRedOnLeft });
  // The six numbers in play, when already known, so the reader can score each against every crop.
  let candidates = [];
  try {
    const vm = await matchFromVideo(id);
    if (vm.ok) candidates = [...vm.teams.red, ...vm.teams.blue];
  } catch { /* the reader reads the overlay itself */ }
  if (!candidates.length) {
    const typed = slots.map((s) => String(s || '').trim()).filter((s) => /^\d{1,5}$/.test(s));
    if (typed.length === 6) candidates = typed;
  }
  const job = {
    video: run.videoPath,
    read_video: readVideo,
    candidates,
    frame_width: detections[0]?.frame_width || null,
    colour_frames: Math.round(3 * (detections[0]?.frame_fps || 30)),
    thumbs_dir: runDir(id),
    overlay_frames: [...new Set(overlayFrames)],
    tracks: early.map((t) => ({ id: t.id, start: t.start, early: t.boxes })),
  };
  const dir = runDir(id);
  const jobFile = path.join(dir, 'teams-job.json');
  const outFile = path.join(dir, 'teams-read.json');
  writeFileAtomic(jobFile, JSON.stringify(job));
  fs.rmSync(outFile, { force: true });
  const res = await runProcess(venvPython(), [resourcePath('ai', 'teamreader.py'), '--job', jobFile, '--output', outFile, '--models', ocrDir()], {
    cwd: dir,
    env: richEnv({}),
    onStart: track,
    onLine: (line) => {
      const m = /^PROGRESS (\d+) (\d+)/.exec(line);
      if (m) progress(Math.min(1, +m[1] / Math.max(1, +m[2])), 'Reading bumpers and the score overlay');
    },
  });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0 || !fs.existsSync(outFile)) {
    const msg = res.tail.split('\n').filter((l) => /ERROR/.test(l)).pop() || res.tail.split('\n').slice(-3).join(' ');
    throw new Error('Could not read the video.\n' + msg.replace(/^ERROR:\s*/, ''));
  }
  const read = JSON.parse(fs.readFileSync(outFile, 'utf8'));

  // 3. Which teams: the schedule entry for the match named on the overlay, else the overlay numbers, else what was typed.
  const match = teamid.parseMatchName(read.overlay.flatMap((f) => f.tokens.map((t) => t.text)));
  const shown = teamid.parseOverlayTeams(read.overlay);
  let alliances = null;
  let source = null;
  const sched = match && match.level === 'qm' ? schedule.find((s) => Number(s.matchNumber) === match.number) : null;
  const shownAll = [...shown.red, ...shown.blue];
  const schedAll = sched ? [...sched.redTeams, ...sched.blueTeams].map(String) : [];
  const overlap = shownAll.filter((t) => schedAll.includes(t)).length;
  // The schedule is exact, but only if it is this event's: the loaded competition
  // can be a different event than the video (same match number, other teams).
  // It must agree with the overlay, or, when the overlay can't be read, the
  // bumpers must show at least two of its teams.
  const schedFull = sched && sched.redTeams.length === 3 && sched.blueTeams.length === 3;
  const bumperSupport = schedFull ? teamid.teamsSeenOnBumpers(read.reads || {}, schedAll) : 0;
  const schedOk = schedFull && (shownAll.length ? overlap >= 4 : bumperSupport >= 2);
  if (schedOk) {
    alliances = { red: sched.redTeams.map(String), blue: sched.blueTeams.map(String) };
    source = 'schedule';
  } else if (shown.red.length === 3 && shown.blue.length === 3) {
    alliances = shown;
    source = 'overlay';
  } else if (schedOk) {
    alliances = { red: sched.redTeams.map(String), blue: sched.blueTeams.map(String) };
    source = 'schedule';
  } else {
    const typed = slots.map((s) => String(s || '').trim());
    if (typed.every((s) => /^\d{1,5}$/.test(s))) {
      const left = typed.slice(0, 3);
      const right = typed.slice(3);
      alliances = params.redOnLeft !== false ? { red: left, blue: right } : { red: right, blue: left };
      source = 'typed';
    }
  }
  if (!alliances) {
    return { ok: false, match, message: 'Could not tell which teams are playing: the score overlay was not readable and this match is not in the loaded schedule. Enter the six teams (any order) and try again — Packout will still sort them into the right spots.' };
  }

  // 4. Robot ↔ team per side, from bumper reads.
  // 4. Every robot at once: bumper colour picks the alliance, near-exact bumper reads the number,
  //    and elimination settles the last robot of each colour.
  const fps = detections[0]?.frame_fps || 30;
  // Each robot's colour comes from its start; once its bumpers turn the other colour the
  // tracker has jumped to a different robot, so reads from there on are dropped.
  const colours = {};
  const reads = {};
  for (const p of placeholders) {
    const series = read.colour_series && read.colour_series[p];
    const c = series && series.length ? teamid.trackColour(series, { fps }) : null;
    if (c && c.colour) colours[p] = c;
    else if (read.colours && read.colours[p]) colours[p] = read.colours[p];
    reads[p] = (read.reads?.[p] || []).filter((x) => !(c && c.cut != null && x[2] != null && x[2] >= c.cut));
  }
  const scores = {};
  for (const p of placeholders) {
    const cut = colours[p] && colours[p].cut;
    scores[p] = (read.scores?.[p] || []).filter((x) => !(cut != null && x[0] >= cut));
  }
  // Reads after a robot's first close pass by another robot may belong to the other one.
  const t0 = result.startTime || 0;
  const met = teamid.firstEncounters(result.robots, { from: t0 + 0.3, to: t0 + 12 });
  const trustUntil = Object.fromEntries(placeholders.map((p) => [p, met[p] == null ? null : Math.round(met[p] * fps) + 1]));
  // No-shows: fewer robots than teams on the field all match long. The teams whose number is
  // never read on any bumper through the whole match are the ones that did not play.
  const allTeams = [...alliances.red, ...alliances.blue].map(String);
  let noShows = [];
  if (tracked.length < 6) {
    try {
      const meta = await ensureBumperText(id, (v) => progress(v, 'Finding bumper numbers in the video (once per video)'));
      progress(1, 'Checking which teams played');
      const sc = await scoreBumperText(id, allTeams);
      const from = Number(matchStart) || 0;
      noShows = teamid.findNoShows(tracked.length, teamid.bumperSeconds(sc, meta.boxes, { fps, from, to: from + 165 }));
    } catch (e) {
      if (/Cancelled/.test(e.message)) throw e;
    }
  }
  const playing = { red: alliances.red.filter((t) => !noShows.includes(String(t))), blue: alliances.blue.filter((t) => !noShows.includes(String(t))) };
  const assigned = teamid.assignAll(tracked, playing, reads, colours, { fps, startFid, scores, candidates: read.candidates || [], trustUntil });
  // Teams still without a robot (their numbers were read now and then) did not play either, but
  // that is a guess: sure only when every no-show was never read and the video clearly never has
  // one robot more on the field (a robot hidden most of the match could be missing from the count).
  const placed = new Set(tracked.map((p) => assigned[p] && assigned[p].team));
  const leftovers = tracked.length < 6 ? allTeams.filter((t) => !placed.has(t) && !noShows.includes(t)) : [];
  const noShowSure = noShows.length > 0 && !leftovers.length && !(field.longest[field.count] > 0);
  noShows = [...noShows, ...leftovers];
  for (const [i, p] of placeholders.entries()) {
    if (slotTeams[i] === scout.NO_SHOW) assigned[p] = { team: 'no_show', alliance: null, bumper: null, score: 0, sure: noShowSure, noShow: true };
  }
  // Two tracks on one robot: neither slot can be trusted until the user checks the photos.
  const duplicates = teamid.duplicateStarts(early);
  for (const pair of duplicates) for (const p of pair) if (assigned[p]) assigned[p].sure = false;
  const leftRed = ['P0', 'P1', 'P2'].filter((p) => (assigned[p].bumper || assigned[p].alliance) === 'red').length;
  const leftTracked = ['P0', 'P1', 'P2'].filter((p) => !assigned[p].noShow).length;
  const sideFromColour = Object.keys(colours).length >= 4 && leftTracked >= 2;
  if (sideFromColour) redOnLeft = leftRed >= 2;

  const all = assigned;
  return {
    ok: true,
    slots: placeholders.map((p) => all[p].team),
    missingSlot: result.missingSlot,
    sure: placeholders.map((p, i) => i !== result.missingSlot && all[p].sure),
    noShows, // team numbers that did not play (their slots are 'no_show')
    noShowSure,
    robotsOnField: field.count,
    // per slot: the alliance of the team placed there, and the bumper colour seen at the start
    alliances: placeholders.map((p) => all[p].alliance || null),
    teamAlliances: { red: alliances.red.map(String), blue: alliances.blue.map(String) },
    duplicates: duplicates.map((pair) => pair.map((p) => placeholders.indexOf(p))),
    bumpers: placeholders.map((p) => all[p].bumper || null),
    redOnLeft,
    sideFromColour,
    match,
    source,
    reads: Object.fromEntries(placeholders.map((p) => [p, all[p].score])),
    sharper: Boolean(readVideo),
    sharperError, // why the 1080p reading copy could not be fetched (null if not tried or fine)
    detectedStart,
    reader: read.reader,
    thumbs: placeholders.map((p) => (read.thumbs && read.thumbs[p]) || null),
  };
}

// ---------------------------------------------------------------- tracking --

let lastDetections;
function loadDetections(id) {
  const file = path.join(runDir(id), 'output.json');
  if (!fs.existsSync(file)) throw new Error('No detections yet — run detection first.');
  const layout = readRun(id)?.layout;
  const { mtimeMs, size, ctimeMs } = fs.statSync(file);
  const key = JSON.stringify([file, mtimeMs, ctimeMs, size, layout]);
  if (lastDetections?.key === key) return lastDetections.rows;
  const rows = scout.dropOverlayDetections(JSON.parse(fs.readFileSync(file, 'utf8')), layout);
  // Keep at most one normal-size video in memory across setup and retracking.
  lastDetections = size <= 24 * 1024 * 1024 ? { key, rows } : null;
  return rows;
}

/** Finds the video's picture-in-picture panels once (about a second) and saves them on the run. */
async function ensureLayout(id) {
  const run = readRun(id);
  if (!run || run.layout !== undefined) return run && run.layout;
  const decorated = getRun(id);
  if (!decorated.videoExists || (await envMissing()).length) return null;
  const out = path.join(runDir(id), 'layout.json');
  const res = await runProcess(venvPython(), [resourcePath('ai', 'layout.py'), '--video', decorated.videoPath, '--output', out], { cwd: runDir(id), env: richEnv({}), onStart: track });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0 || !fs.existsSync(out)) return null;
  const layout = JSON.parse(fs.readFileSync(out, 'utf8'));
  updateRun(id, { layout });
  return layout;
}

/**
 * @param params { teams: string[6], calibration, matchStart, teleopStart, redOnLeft, manualStarts }
 */
// Bumper numbers are checked in one frame out of every BUMPER_EVERY.
const BUMPER_EVERY = 10;

/** Every robot box in one frame of each BUMPER_EVERY, as [frame id, x0, y0, x1, y1] (rounded like teamid.collectTrackBoxes). */
function bumperBoxes(detections) {
  const first = new Map();
  for (const d of detections) {
    if (d.class_name !== 'Robot') continue;
    const b = Math.floor((d.frame_id - 1) / BUMPER_EVERY);
    if (!first.has(b) || d.frame_id < first.get(b)) first.set(b, d.frame_id);
  }
  const keep = new Set(first.values());
  return detections
    .filter((d) => d.class_name === 'Robot' && keep.has(d.frame_id))
    .map((d) => [d.frame_id, Math.round(d.x_min), Math.round(d.y_min), Math.round(d.x_max), Math.round(d.y_max)])
    .sort((a, b) => a[0] - b[0]);
}

/**
 * Finds the bumper text of every detected robot (one frame in ten) and saves it with the
 * run. This is the slow part of checking identities and depends only on the detections,
 * so it runs once per video (at the end of detection); tracking again only re-scores it.
 */
async function ensureBumperText(id, onProgress = () => {}) {
  const dir = runDir(id);
  const file = path.join(dir, 'bumper-text.npz');
  const metaFile = path.join(dir, 'bumper-text.json');
  await ensureLayout(id).catch(() => null);
  const detectedAt = fs.statSync(path.join(dir, 'output.json')).mtimeMs;
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    // Existing analyses keep their cached OCR. Re-running detection refreshes it.
    if ([1, 2].includes(meta.version) && meta.detectedAt === detectedAt && fs.existsSync(file)) return meta;
  } catch { /* not prepared yet */ }
  const run = getRun(id);
  const detections = loadDetections(id);
  const boxes = bumperBoxes(detections);
  const jobFile = path.join(dir, 'bumper-text-job.json');
  writeFileAtomic(jobFile, JSON.stringify({ mode: 'prepare', video: run.videoPath, frame_width: detections[0]?.frame_width || null, boxes }));
  const res = await runProcess(venvPython(), [resourcePath('ai', 'teamreader.py'), '--job', jobFile, '--output', file, '--models', ocrDir()], {
    cwd: dir,
    env: richEnv({}),
    onStart: track,
    onLine: (line) => {
      const m = /^PROGRESS (\d+) (\d+)/.exec(line);
      if (m) onProgress(Math.min(1, +m[1] / Math.max(1, +m[2])));
    },
  });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0 || !fs.existsSync(file)) throw new Error('Could not find bumper numbers: ' + res.tail.split('\n').slice(-2).join(' '));
  const meta = { version: 2, detectedAt, boxes };
  writeFileAtomic(metaFile, JSON.stringify(meta));
  return meta;
}

/** How well each of the six team numbers fits each saved bumper text (cached per set of teams). */
async function scoreBumperText(id, teams) {
  const dir = runDir(id);
  const candidates = teams.map(String).sort();
  const outFile = path.join(dir, `bumper-scores-${candidates.join('-')}.json`);
  const textFile = path.join(dir, 'bumper-text.npz');
  if (fs.existsSync(outFile) && fs.statSync(outFile).mtimeMs >= fs.statSync(textFile).mtimeMs) return JSON.parse(fs.readFileSync(outFile, 'utf8'));
  const jobFile = path.join(dir, 'bumper-scores-job.json');
  writeFileAtomic(jobFile, JSON.stringify({ mode: 'score', regions: textFile, candidates }));
  const res = await runProcess(venvPython(), [resourcePath('ai', 'teamreader.py'), '--job', jobFile, '--output', outFile, '--models', ocrDir()], { cwd: dir, env: richEnv({}), onStart: track });
  if (wasCancelled()) throw new Error('Cancelled');
  if (res.code !== 0 || !fs.existsSync(outFile)) throw new Error('Could not read bumper numbers: ' + res.tail.split('\n').slice(-2).join(' '));
  return JSON.parse(fs.readFileSync(outFile, 'utf8'));
}

/**
 * Re-checks that each label stayed on its robot through the whole match from bumper
 * numbers (teamid.verifyIdentities). Uses the bumper text saved for the video, so
 * tracking again is quick.
 */
async function verifyTracks(id, result, teams, { frames, frameTimes, redOnLeft, fps }) {
  const progress = (value, detail) => emit({ runId: id, job: 'track', type: 'progress', value, detail });
  const meta = await ensureBumperText(id, (v) => progress(v * 0.9, 'Finding bumper numbers in the video (once per video)'));
  progress(0.9, 'Checking every robot\'s bumper number through the match');
  const sc = await scoreBumperText(id, teams);
  const key = (b) => b.join(',');
  const byBox = new Map();
  const fids = new Set();
  for (const [k, lls, free] of sc.scores) {
    fids.add(meta.boxes[k][0]);
    const kk = key(meta.boxes[k]);
    if (!byBox.has(kk)) byBox.set(kk, []);
    byBox.get(kk).push([lls, free]);
  }
  const scores = {};
  for (const t of teamid.collectTrackBoxes(result, frames, frameTimes, { perTrack: 1e6, redOnLeft, fids })) {
    scores[t.id] = [];
    for (const b of t.boxes) for (const [lls, free] of byBox.get(key(b)) || []) scores[t.id].push([b[0], lls, free]);
  }
  const C = sc.candidates;
  const see = Object.fromEntries(result.robots.map((r) => [r.team, teamid.sightings(r.team, C, C, scores, { fps })]));
  return teamid.verifyIdentities(result.robots, see);
}

async function trackRun(id, params) {
  await ensureLayout(id).catch(() => null);
  const { teams, calibration, teleopStart = 0, matchStart = 0, redOnLeft = true, manualStarts = null } = params;
  const detections = loadDetections(id);
  const { frames, autoFrames, frameTimes } = scout.extractFrames(detections, calibration || scout.DEFAULT_CALIBRATION, Number(teleopStart) || 0);
  try {
    const result = scout.trackRobots(frames, autoFrames, teams, {
      redOnLeft, manualStarts, frameTimes,
      matchStart: Number(matchStart) || 0,
      teleopStart: Number(teleopStart) || 0,
      // start a moment before the buzzer so the robots are seen on their starting spots
      startTime: trackFrom(matchStart),
    });
    const autoFrameCount = autoFrames.size;
    // Bumper numbers through the whole match keep each label on its own robot, also
    // after it leaves the view and comes back.
    let verify = null;
    let verifyError = null;
    const sixTeams = teams.length === 6 && teams.every((t) => /^\d{1,5}$/.test(String(t).trim())) && new Set(teams.map(String)).size === 6;
    if (params.verify !== false && sixTeams) {
      try {
        verify = await verifyTracks(id, result, teams, { frames, frameTimes, redOnLeft, fps: detections[0]?.frame_fps || 30 });
        result.robots = verify.robots;
      } catch (e) {
        if (/Cancelled/.test(e.message)) throw e;
        verifyError = e.message;
      }
    }
    updateRun(id, { tracked: { at: new Date().toISOString(), teams, startPercent: result.startPercent, autoStartFound: result.autoStartFound } });
    const out = {
      ok: true,
      ...result,
      frameCount: frames.length,
      autoFrameCount,
      verify: verify ? { changes: verify.changes, unconfirmed: verify.unconfirmed, checks: verify.checks } : null,
      verifyError,
    };
    try {
      writeFileAtomic(resultFile(id), JSON.stringify({ ...out, savedAt: new Date().toISOString(), params: { teams, matchStart, redOnLeft } }));
    } catch (e) {
      console.error('Could not save the tracking result', e);
    }
    return out;
  } catch (e) {
    if (e.code === 'NO_START_FRAME') {
      return { ok: false, needsManualStart: true, message: e.message, leftShows: e.leftShows, rightShows: e.rightShows, amountShows: e.amountShows, frameCount: frames.length };
    }
    throw e;
  }
}

/** Appends to data/<team>.csv in exactly the format AIScout writes. */
function saveCsv({ robots, dir }) {
  const written = [];
  const target = dir ? ensureDir(dir) : dataDir();
  for (const r of robots) {
    const file = path.join(target, `${String(r.team).replace(/[^\w-]/g, '')}.csv`);
    const samples = r.history.filter(usablePoint);
    if (samples.length < 2) continue;
    fs.appendFileSync(file, scout.historyToCsv(samples));
    written.push(file);
  }
  return written;
}

module.exports = {
  setEmitter, cancel, toolStatus, setupEnvironment, findPython, ytBin, ytVenv,
  listRuns, getRun, createRun, updateRun, deleteRun, importDetections, setCover,
  ensureYtDlp, downloadForRun, downloadMatchVideo, detect, warmupModel, warmupReader, identifyTeams, detectStart, matchFromVideo, trackRun, getTrackResult, saveCsv,
  paths: { aiRoot, dataDir },
};
