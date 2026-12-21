const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, nativeTheme, session, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');

const storage = require('./main/storage');
const importer = require('./main/importer');
const adb = require('./main/adb');
const netApi = require('./main/net');
const ai = require('./main/ai');
const scout = require('./main/scout');
const updater = require('./main/updater');
const tools = require('./main/tools');
const { findCommand } = require('./main/util');

try {
  // Windows installer launches the app with squirrel flags; exit early for those.
  if (require('electron-squirrel-startup')) app.quit();
} catch {
  /* not on Windows / not installed */
}

// Local files (match videos, pit photos, calibration frames) are served through a
// custom scheme so the renderer never needs file:// access.
protocol.registerSchemesAsPrivileged([
  { scheme: 'packout-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: false } },
]);

const MEDIA_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.png', '.jpg', '.jpeg']);

// Dev-only: PACKOUT_DEBUG_PORT=9333 npm start lets test scripts drive the window over CDP.
if (!app.isPackaged && process.env.PACKOUT_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.PACKOUT_DEBUG_PORT);
// Dev-only: PACKOUT_USER_DATA=/some/dir npm start runs against a throwaway data folder instead of your real one.
if (!app.isPackaged && process.env.PACKOUT_USER_DATA) app.setPath('userData', process.env.PACKOUT_USER_DATA);

let mainWindow = null;

const send = (channel, payload) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
};

function createWindow() {
  const settings = storage.getSettings();
  nativeTheme.themeSource = ['light', 'dark'].includes(settings.theme) ? settings.theme : 'system';

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0c0e13' : '#f5f6f8',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !process.env.PACKOUT_DEBUG_PORT, // keep timers honest when driven by test scripts
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    let same = false;
    try {
      same = new URL(url).origin === new URL(MAIN_WINDOW_WEBPACK_ENTRY).origin;
    } catch {
      /* malformed -> block */
    }
    if (!same) e.preventDefault();
  });
  mainWindow.on('closed', () => (mainWindow = null));
  mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);
}

const MEDIA_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/**
 * Serves a local file, answering HTTP Range requests with 206 partial content.
 * <video> only lets you seek when the server honours ranges; net.fetch on a
 * file:// URL ignores them, which made the replay video impossible to scrub.
 */
// Lets the app's own pages read pixels from local frames/videos (e.g. grabbing a preview frame onto a canvas).
const CORS = { 'Access-Control-Allow-Origin': '*' };
function serveFile(file, range) {
  const size = fs.statSync(file).size;
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m || (m[1] === '' && m[2] === '')) {
    return new Response(Readable.toWeb(fs.createReadStream(file)), {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes', ...CORS },
    });
  }
  let start;
  let end;
  if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; } // suffix range: last N bytes
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
    status: 206,
    headers: {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      ...CORS,
    },
  });
}

app.whenReady().then(() => {
  protocol.handle('packout-media', async (request) => {
    try {
      const url = new URL(request.url);
      const file = decodeURIComponent(url.pathname.replace(/^\//, ''));
      if (!MEDIA_EXTS.has(path.extname(file).toLowerCase()) || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
      return serveFile(file, request.headers.get('range'));
    } catch {
      return new Response('Bad request', { status: 400 });
    }
  });

  if (app.isPackaged) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: packout-media:; media-src 'self' blob: packout-media:; connect-src 'self'; font-src 'self' data:",
          ],
        },
      });
    });
  }

  // Dev runs (npm start) would otherwise show Electron's atom in the Dock.
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    try {
      app.dock.setIcon(path.join(app.getAppPath(), 'assets', 'icon.png'));
    } catch {
      /* cosmetic */
    }
  }

  ai.setEmitter((payload) => send('ai:event', payload));
  updater.setEmitter((payload) => send('update:event', payload));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  adb.stop();
  if (process.platform !== 'darwin') app.quit();
});

// ------------------------------------------------------------------- IPC ----

/** Every handler resolves to {ok,data} / {ok:false,error} so errors reach the UI with clean messages. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      console.error(`[${channel}]`, e);
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });
}

handle('settings:get', () => storage.getSettings());
handle('settings:set', (patch) => {
  const next = storage.setSettings(patch || {});
  if (patch && patch.theme) nativeTheme.themeSource = ['light', 'dark'].includes(patch.theme) ? patch.theme : 'system';
  return next;
});
handle('workspace:load', () => storage.loadWorkspace());
handle('workspace:save', (data) => storage.saveWorkspace(data));
handle('workspace:backup', (label, text) => storage.saveBackup(label, text));

handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths;
});
handle('dialog:video', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:open', async (filters, title) => {
  const r = await dialog.showOpenDialog(mainWindow, { title, properties: ['openFile'], filters });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:save', async ({ content, defaultPath, filters }) => {
  const r = await dialog.showSaveDialog(mainWindow, { defaultPath, filters });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, content, 'utf8');
  return r.filePath;
});
handle('fs:read-text', (file) => {
  const st = fs.statSync(file);
  if (st.size > 256 * 1024 * 1024) throw new Error('File is too large.');
  return fs.readFileSync(file, 'utf8');
});
// Small JPEG preview of a local image (used to embed pit photos in shared files).
handle('files:thumbnail', (file, maxWidth = 640) => {
  if (!file || !fs.existsSync(file)) return null;
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return null;
  const { width } = img.getSize();
  const scaled = width > maxWidth ? img.resize({ width: maxWidth, quality: 'good' }) : img;
  return `data:image/jpeg;base64,${scaled.toJPEG(72).toString('base64')}`;
});
// Prints generated report HTML to a PDF the user picks a location for. Returns the path, or null if cancelled.
handle('pdf:export', async ({ html, defaultName, landscape }) => {
  const r = await dialog.showSaveDialog(mainWindow, { defaultPath: defaultName || 'report.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return null;
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdf = await win.webContents.printToPDF({ landscape: Boolean(landscape), pageSize: 'Letter', printBackground: true });
    fs.writeFileSync(r.filePath, pdf);
  } finally {
    win.destroy();
  }
  return r.filePath;
});
handle('shell:reveal', (file) => shell.showItemInFolder(file));
handle('shell:open-external', (url) => {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only web links can be opened.');
  return shell.openExternal(url);
});

handle('sync:default-folders', () => importer.defaultFolders());
handle('sync:import-path', (target) => importer.importPath(target));

handle('adb:status', () => adb.status());
handle('adb:start', () => adb.start((ev) => send('adb:event', ev)));
handle('adb:stop', () => adb.stop());

handle('tba:fetch', (endpoint, key) => netApi.fetchBlueAlliance(endpoint, key || storage.getSettings().tbaApiKey));
handle('video:title', (videoId) => netApi.fetchVideoTitle(videoId));
handle('update:check', (opts) => updater.check(opts || {}));
handle('update:install', () => updater.install());
handle('app:version', () => app.getVersion());
handle('nexus:fetch', (endpoint) => netApi.fetchNexus(endpoint, storage.getSettings().nexusApiKey));
handle('llm:chat', (req) => {
  const s = storage.getSettings();
  const provider = s.llmProvider === 'anthropic' ? 'anthropic' : 'openai';
  return netApi.chat({
    provider,
    apiKey: s.llmApiKey,
    model: provider === 'anthropic' ? s.anthropicModel : s.openaiModel,
    system: req.system,
    messages: req.messages,
  });
});

handle('tools:status', async () => {
  const status = await ai.toolStatus();
  return { ...status, adb: findCommand(['adb']) };
});

handle('tools:install-all', (opts) => tools.installAll(opts || {}, (ev) => send('tools:event', ev)));
handle('tools:update-ytdlp', async () => { await ai.ensureYtDlp({ force: true, onLog: (m) => send('ai:event', { job: 'setup', type: 'log', message: m }) }); return true; });
handle('video:download', ({ url, matchNumber, jobId }) => ai.downloadMatchVideo({ url, matchNumber, jobId }));

handle('ai:setup', () => ai.setupEnvironment());
handle('ai:cancel', () => ai.cancel());
handle('ai:runs', () => ai.listRuns());
handle('ai:run', (id) => ai.getRun(id));
handle('ai:create', (p) => ai.createRun(p));
handle('ai:update', (id, patch) => ai.updateRun(id, patch));
handle('ai:delete', (id) => ai.deleteRun(id));
handle('ai:import-detections', (p) => ai.importDetections(p));
handle('ai:set-cover', (id, dataUrl) => ai.setCover(id, dataUrl));
handle('ai:download', (id) => ai.downloadForRun(id));
handle('ai:detect', (id) => ai.detect(id));
handle('ai:track', (id, params) => ai.trackRun(id, params));
handle('ai:track-result', (id) => ai.getTrackResult(id));
handle('ai:identify-teams', (id, params) => ai.identifyTeams(id, params));
handle('ai:detect-start', (id, params) => ai.detectStart(id, params));
handle('ai:match-from-video', (id) => ai.matchFromVideo(id));
handle('ai:save-csv', (p) => ai.saveCsv(p));
handle('ai:default-calibration', () => scout.DEFAULT_CALIBRATION);


handle('schedule:bundled', () => {
  const candidates = [
    path.join(app.getAppPath(), 'src', 'resources', 'schedule.txt'),
    path.join(process.resourcesPath || '', 'resources', 'schedule.txt'),
    path.join(process.resourcesPath || '', 'schedule.txt'),
  ];
  const file = candidates.find((p) => fs.existsSync(p));
  if (!file) return [];
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const matches = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const name = lines[i];
    const parts = lines[i + 1].split('\t').map((p) => p.trim());
    if (parts.length >= 6) {
      matches.push({
        matchNumber: parseInt(name.replace(/\D/g, '') || '0', 10),
        name,
        redTeams: parts.slice(0, 3),
        blueTeams: parts.slice(3, 6),
        timeLabel: parts.slice(6).join(' '),
      });
    }
  }
  return matches;
});
