const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { ensureDir, writeFileAtomic } = require('./util');

const DEFAULT_SETTINGS = {
  roboflowApiKey: '',
  tbaApiKey: '',
  nexusApiKey: '',
  autoImportFolders: false,
  autoUpdateCheck: true,
  llmProvider: 'openai',
  llmApiKey: '',
  openaiModel: 'gpt-6-luna',
  anthropicModel: 'claude-haiku-5-5',
  ytdlpCookiesFile: '',
  ytdlpCookiesBrowser: '',
  pythonPath: '',
  detectSpeed: 'auto', // 'auto' | 'quality' | 'fast' — see DETECT_SPEEDS in ai.js
  theme: 'system',
  onboardingDone: false,
  fieldCalibration: null,
  redOnLeft: true,
  myTeam: '',
};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const workspaceFile = () => path.join(app.getPath('userData'), 'workspace.json');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

let settingsCache = null;

function getSettings() {
  if (!settingsCache) settingsCache = { ...DEFAULT_SETTINGS, ...(readJson(settingsFile()) || {}) };
  return settingsCache;
}

function setSettings(patch) {
  settingsCache = { ...getSettings(), ...patch };
  // API keys live here, so keep the file private to the user.
  writeFileAtomic(settingsFile(), JSON.stringify(settingsCache, null, 2), 0o600);
  return settingsCache;
}

function loadWorkspace() {
  const file = workspaceFile();
  return readJson(file) || readJson(file + '.bak');
}

function saveWorkspace(data) {
  const file = workspaceFile();
  ensureDir(path.dirname(file));
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, file + '.bak');
    } catch {
      /* best effort */
    }
  }
  writeFileAtomic(file, typeof data === 'string' ? data : JSON.stringify(data));
  return true;
}

const BACKUPS_KEPT = 20;

/**
 * Writes a recovery copy before a destructive action (like "Clear all data") into
 * <userData>/backups, keeping the newest BACKUPS_KEPT. Restorable with Import share file.
 * @returns the file path
 */
function saveBackup(label, text, { dir = path.join(app.getPath('userData'), 'backups'), now = new Date(), keep = BACKUPS_KEPT } = {}) {
  if (typeof text !== 'string' || !text.length) throw new Error('Nothing to back up.');
  ensureDir(dir);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const slug = String(label || 'competition').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'competition';
  let file = path.join(dir, `${stamp}-${slug}.packout`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${stamp}-${slug}-${i}.packout`);
  writeFileAtomic(file, text);
  // Prune oldest (names start with a sortable timestamp).
  const all = fs.readdirSync(dir).filter((n) => n.endsWith('.packout')).sort();
  for (const n of all.slice(0, Math.max(0, all.length - keep))) {
    try {
      fs.unlinkSync(path.join(dir, n));
    } catch {
      /* best effort */
    }
  }
  return file;
}

module.exports = { DEFAULT_SETTINGS, getSettings, setSettings, loadWorkspace, saveWorkspace, saveBackup };
