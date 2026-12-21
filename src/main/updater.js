const { app, net } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const { writeFileAtomic } = require('./util');
const policy = require('./updatePolicy');

const run = promisify(execFile);
const REPO = 'cliclye/packout';
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

let emit = () => {};
let cached = null; // { at, info } from the last successful check in this session
let saved = null; // persisted policy state: last successful check, current failure, backoff
const CHECK_TIMEOUT_MS = 15000;

const stateFile = () => path.join(app.getPath('userData'), 'update-state.json');
function loadState() {
  if (saved) return saved;
  try {
    saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {};
  } catch {
    saved = {};
  }
  return saved;
}
function saveState(next) {
  saved = next;
  try {
    writeFileAtomic(stateFile(), JSON.stringify(next));
  } catch {
    /* best effort: the in-memory state still applies this session */
  }
}
const timeText = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
let installing = false;

const setEmitter = (fn) => { emit = fn; };

const parts = (v) => String(v).replace(/^v/i, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
function isNewer(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/** The running app bundle (macOS) such as /Applications/Packout.app, or null when it can't be found. */
function macBundle() {
  const b = path.resolve(process.execPath, '..', '..', '..');
  return b.endsWith('.app') ? b : null;
}

function pickAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  if (isMac) {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    return list.find((a) => /darwin/i.test(a.name) && a.name.includes(arch) && /\.zip$/i.test(a.name)) || null;
  }
  if (isWin) return list.find((a) => /setup\.exe$/i.test(a.name)) || null;
  return null;
}

function writable(p) {
  try {
    fs.accessSync(p, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function canInstallHere() {
  if (!app.isPackaged) return false;
  if (isWin) return true;
  if (isMac) {
    const b = macBundle();
    return Boolean(b && writable(b) && writable(path.dirname(b)));
  }
  return false;
}

/**
 * Looks at the newest published GitHub release. Cached for 10 minutes unless forced.
 *
 * Never throws for a failed check: it returns the last successful result with `fresh: false`
 * and a `failure` saying what went wrong and when the next try is, so a failed check is never
 * shown as "you're on the newest version".
 */
async function check({ force = false } = {}) {
  const current = app.getVersion();
  const st = loadState();
  if (!force && cached && Date.now() - cached.at < 10 * 60 * 1000) return policy.report(st, { current, fresh: true, isNewer });
  const gate = policy.mayCheck(st, { force });
  if (!gate.allowed) return policy.report(st, { current, fresh: false, isNewer });

  let rel;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CHECK_TIMEOUT_MS);
    let res;
    try {
      res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { 'User-Agent': 'Packout-Desktop', Accept: 'application/vnd.github+json' },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const f = policy.classifyFailure(res.status, res.headers);
      saveState(policy.onFailure(st, f));
      return policy.report(saved, { current, fresh: false, isNewer });
    }
    rel = await res.json();
  } catch (e) {
    const message = e && e.name === 'AbortError' ? 'GitHub did not answer within 15 seconds.' : 'Could not reach GitHub (offline or blocked network).';
    saveState(policy.onFailure(st, { kind: 'network', message }));
    return policy.report(saved, { current, fresh: false, isNewer });
  }
  const latest = String(rel.tag_name || '').replace(/^v/i, '');
  const asset = pickAsset(rel.assets);
  const info = {
    current,
    latest,
    available: Boolean(latest) && isNewer(latest, current),
    notes: rel.body || '',
    page: rel.html_url,
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size } : null,
    canInstall: Boolean(asset) && canInstallHere(),
    checkedAt: Date.now(),
  };
  saveState(policy.onSuccess(st, info));
  cached = { at: Date.now(), info };
  return policy.report(saved, { current, fresh: true, isNewer });
}

/** A one-line description of a failed check, for errors thrown by install(). */
function failureText(info) {
  const f = info.failure;
  if (!f) return 'Could not check for updates.';
  return `${f.message}${f.retryAt ? ` Try again after ${timeText(f.retryAt)}.` : ''}`;
}

async function download(asset, dest) {
  const res = await net.fetch(asset.url, { headers: { 'User-Agent': 'Packout-Desktop' } });
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  const out = fs.createWriteStream(dest);
  const reader = res.body.getReader();
  let got = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
    got += value.length;
    const now = Date.now();
    if (total && now - last > 150) { last = now; emit({ type: 'progress', percent: Math.min(99, Math.round((got / total) * 100)) }); }
  }
  await new Promise((resolve, reject) => { out.end((e) => (e ? reject(e) : resolve())); });
  if (asset.size && got !== asset.size) throw new Error('The download was incomplete. Please try again.');
}

/**
 * Downloads the newest release and swaps it in. User data lives in the userData folder
 * (workspace.json, settings, AI runs), outside the app, so it is untouched.
 */
async function install() {
  if (installing) throw new Error('An update is already being installed.');
  const info = await check({ force: true });
  // If the check failed, a recent successful check (kept from earlier) can still drive the
  // install: the download itself comes from github.com, not the rate-limited API.
  if (!info.fresh && !(info.available && info.asset)) throw new Error(failureText(info));
  if (!info.available) throw new Error('You already have the newest version.');
  if (!info.canInstall) throw new Error('This copy of Packout can’t update itself. Download the new version from the release page.');
  installing = true;
  try {
    const work = path.join(os.tmpdir(), 'packout-update');
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    const file = path.join(work, info.asset.name);
    emit({ type: 'stage', message: `Downloading ${info.latest}…` });
    await download(info.asset, file);

    if (isWin) {
      // Squirrel's installer upgrades in place and starts the new version.
      emit({ type: 'stage', message: 'Installing…' });
      spawn(file, [], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => app.quit(), 600);
      return { restarting: true };
    }

    // macOS: unpack beside the current app (same volume, so the swap is an atomic rename), then let a
    // small detached script replace the bundle once this process has exited and reopen it.
    const bundle = macBundle();
    const stage = path.join(path.dirname(bundle), `.packout-update-${process.pid}`);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    emit({ type: 'stage', message: 'Unpacking…' });
    await run('/usr/bin/ditto', ['-x', '-k', file, stage]);
    const fresh = fs.readdirSync(stage).find((n) => n.endsWith('.app'));
    if (!fresh) throw new Error('The update file did not contain an app.');
    const script = path.join(work, 'swap.sh');
    writeFileAtomic(script, [
      '#!/bin/bash',
      'PID="$1"; NEW="$2"; OLD="$3"; STAGE="$4"',
      'for i in $(seq 1 100); do kill -0 "$PID" 2>/dev/null || break; sleep 0.3; done',
      'BACKUP="$OLD.previous"',
      'rm -rf "$BACKUP"',
      'if mv "$OLD" "$BACKUP" && mv "$NEW" "$OLD"; then',
      '  rm -rf "$BACKUP"',
      '  xattr -dr com.apple.quarantine "$OLD" 2>/dev/null',
      'else',
      '  [ -e "$BACKUP" ] && [ ! -e "$OLD" ] && mv "$BACKUP" "$OLD"',
      'fi',
      'rm -rf "$STAGE"',
      'open "$OLD"',
      '',
    ].join('\n'), 0o755);
    emit({ type: 'stage', message: 'Restarting…' });
    const log = fs.openSync(path.join(work, 'swap.log'), 'a');
    spawn('/bin/bash', [script, String(process.pid), path.join(stage, fresh), bundle, stage], { detached: true, stdio: ['ignore', log, log] }).unref();
    setTimeout(() => app.quit(), 400);
    return { restarting: true };
  } catch (e) {
    installing = false;
    throw e;
  }
}

module.exports = { check, install, setEmitter, isNewer };
