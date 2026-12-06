'use strict';
/* Lumen desktop shell: serves the app from app://lumen, places the Audience window on the projector,
   and owns the menus and permissions. */
const { app, BrowserWindow, Menu, protocol, net, session, shell, dialog, ipcMain, screen, powerSaveBlocker } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const library = require('./library');
const officeFonts = require('./officefonts');
const webFonts = require('./webfonts');
const relay = require('./relay');
const updater = require('./updater');
// During a live show an unexpected background error must never pop up a dialog or stop Lumen: note it and carry on.
const errLog = e => { try { require('fs').appendFileSync(require('path').join(app.getPath('userData'), 'errors.log'), `${new Date().toISOString()} ${e?.stack || e}\n`); } catch {} };
process.on('uncaughtException', errLog);
process.on('unhandledRejection', errLog);
const decks = require('./decks');
const analytics = require('./analytics');
const remote = require('./remote');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'app://lumen';
const PRELOAD = path.join(__dirname, 'preload.js');
const isMac = process.platform === 'darwin';

// A standard, secure scheme gives the app real storage, fetch() for its packs, and camera access.
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

// Development only: LUMEN_USER_DATA=/some/folder npm start runs with separate data (e.g. for testing).
if (!app.isPackaged && process.env.LUMEN_USER_DATA) app.setPath('userData', process.env.LUMEN_USER_DATA);

// Released builds refuse to start with a debugging port open (it would let others script the app's pages).
if (app.isPackaged && process.argv.some(a => /^--(remote-debugging|inspect)/.test(a))) app.exit(1);

if (!app.requestSingleInstanceLock()) app.quit();

let mainWin = null;

// Folders the pages never need to load.
const NEVER = /^\/(electron|node_modules|tools|dist|\.)/;

function serve() {
  protocol.handle('app', req => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (p === '/') p = '/index.html';
    // Media files the user imported or downloaded live outside the app bundle, in the user's library folder.
    // HTML slide decks live on their own origin (app://decks/…) so their scripts can't reach Lumen's pages.
    if (u.host === 'decks') return decks.serve(p, req);
    if (u.host === 'lumen' && p.startsWith('/library/')) return library.serveMedia(p.slice(9), req);
    // Office's own fonts, so imported PowerPoint slides use the fonts they were made with.
    if (u.host === 'lumen' && (p === '/officefonts.css' || p.startsWith('/officefont/'))) return officeFonts.serve(p);
    // Free fonts a PowerPoint needed that this Mac doesn't have, downloaded once (webfonts.js).
    if (u.host === 'lumen' && (p === '/webfonts.css' || p.startsWith('/webfont/'))) return webFonts.serve(p);
    const fileAbs = path.normalize(path.join(ROOT, p));
    if (u.host !== 'lumen' || !fileAbs.startsWith(ROOT + path.sep) || NEVER.test(p)) {
      return new Response('Not found', { status: 404 });
    }
    return net.fetch(pathToFileURL(fileAbs).toString());
  });
}

function permissions() {
  const ours = url => typeof url === 'string' && url.startsWith(ORIGIN + '/');
  const allowed = new Set(['media', 'fullscreen', 'clipboard-sanitized-write', 'speaker-selection']);
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    cb(perm === 'fullscreen' || (allowed.has(perm) && ours(details.requestingUrl || wc.getURL())));
  });
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => allowed.has(perm) && (origin === ORIGIN || ours(origin + '/')));
}

const webPreferences = { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, autoplayPolicy: 'no-user-gesture-required', devTools: !app.isPackaged,
  // A live show can't wait: windows behind others keep full-speed timers and video.
  backgroundThrottling: false };

function guard(win) {
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN + '/')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
}

// ---------- Window state: reopen exactly as the operator left things ----------
const fs = require('fs');
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
let winState = { main: null, outputs: [] }, quitting = false;
function loadWinState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    // Older Lumen kept one Audience and one Stage window: { children: { output: {...}, stage: {...} } }.
    const old = s.children ? Object.entries(s.children).filter(([, c]) => c?.open).map(([kind, c]) => ({ kind, ...c })) : [];
    winState = { main: s.main || null, outputs: Array.isArray(s.outputs) ? s.outputs : old };
  } catch {}
}
function saveWinState() {
  if (mainWin && !mainWin.isDestroyed()) winState.main = { bounds: mainWin.getNormalBounds(), maximized: mainWin.isMaximized(), fullscreen: mainWin.isFullScreen() };
  if (!quitting) winState.outputs = [...children.values()].filter(w => !w.isDestroyed()).map(w => ({ kind: w._kind, displayId: w._displayId ?? null, bounds: w.getNormalBounds(), fullscreen: w.isFullScreen() }));
  try { fs.writeFileSync(stateFile(), JSON.stringify(winState)); } catch {}
}
const onScreen = b => b && screen.getAllDisplays().some(d => b.x < d.bounds.x + d.bounds.width - 40 && b.x + b.width > d.bounds.x + 40 && b.y >= d.bounds.y - 10 && b.y < d.bounds.y + d.bounds.height - 40);

// Audience and Stage windows: as many of each as there are screens — one per screen. Another screen (a projector,
// a TV, a stage monitor) is always filled completely; the laptop's own screen gets a normal window.
const children = new Map(); // "output@<displayId>" → window
const childTitle = kind => (kind === 'output' ? 'Lumen — Audience' : 'Lumen — Stage');
const childKey = (kind, displayId) => `${kind}@${displayId ?? 'here'}`;
function openChild(kind, { displayId = null, restore = null } = {}) {
  if (kind !== 'output' && kind !== 'stage') return;
  const all = screen.getAllDisplays(), here = mainWin ? screen.getDisplayMatching(mainWin.getBounds()) : screen.getPrimaryDisplay();
  let d = all.find(x => x.id === displayId) || null;
  if (!d && displayId == null && kind === 'output') d = all.find(x => x.id !== here.id) || null; // first time: the projector if there is one
  const key = childKey(kind, d ? d.id : null);
  const existing = children.get(key);
  if (existing && !existing.isDestroyed()) { existing.focus(); return; }
  let place;
  const full = { x: d?.bounds.x, y: d?.bounds.y, width: d?.bounds.width, height: d?.bounds.height, fullscreen: true };
  if (d && d.id !== here.id) place = full;
  else if (restore && !restore.fullscreen && onScreen(restore.bounds)) place = { ...restore.bounds };
  else if (d && restore?.fullscreen) place = full;
  else place = { width: 960, height: 560 };
  const w = new BrowserWindow({ ...place, title: childTitle(kind), backgroundColor: '#000000', autoHideMenuBar: true, icon: path.join(ROOT, 'build/icon.png'), webPreferences });
  w._kind = kind; w._displayId = d ? d.id : null;
  guard(w);
  children.set(key, w);
  w.on('closed', () => {
    if (children.get(key) === w) children.delete(key);
    if (!quitting) saveWinState();
    mainWin?.webContents.send('windows:changed', windowsOpen());
  });
  w.loadURL(`${ORIGIN}/index.html?view=${kind}`);
  saveWinState();
  mainWin?.webContents.send('windows:changed', windowsOpen());
}
const openOf = kind => [...children.values()].filter(w => !w.isDestroyed() && w._kind === kind);
const windowsOpen = () => ({ output: openOf('output').length > 0, stage: openOf('stage').length > 0,
  displays: { output: openOf('output').map(w => w._displayId), stage: openOf('stage').map(w => w._displayId) } });

function createMain() {
  loadWinState();
  const m = winState.main;
  const bounds = m && onScreen(m.bounds) ? m.bounds : { width: 1480, height: 920 };
  mainWin = new BrowserWindow({ ...bounds, minWidth: 1100, minHeight: 680, title: 'Lumen', backgroundColor: '#121212', show: false, icon: path.join(ROOT, 'build/icon.png'), webPreferences });
  guard(mainWin);
  mainWin.once('ready-to-show', () => {
    if (!m || m.maximized) mainWin.maximize();
    if (m?.fullscreen) mainWin.setFullScreen(true);
    mainWin.show();
  });
  // Reopen the Audience and Stage windows that were open when Lumen last closed.
  mainWin.webContents.once('did-finish-load', () => {
    for (const c of winState.outputs || []) openChild(c.kind, { displayId: c.displayId, restore: c });
  });
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    const v = url.startsWith(ORIGIN + '/') && /[?&]view=(output|stage)/.exec(url);
    if (v) openChild(v[1]);
    else if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  let saveT;
  const later = () => { clearTimeout(saveT); saveT = setTimeout(saveWinState, 500); };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) mainWin.on(ev, later);
  mainWin.on('close', () => { quitting = true; saveWinState(); });
  mainWin.on('closed', () => { mainWin = null; app.quit(); });
  mainWin.loadURL(ORIGIN + '/index.html');
}
app.on('before-quit', () => { quitting = true; saveWinState(); remote.stop(); });

// Screens, for choosing the projector and stage monitor.
ipcMain.handle('screens:list', e => {
  if (!fromUs(e)) return [];
  const here = mainWin ? screen.getDisplayMatching(mainWin.getBounds()).id : null, primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({ id: d.id, label: d.label || `Screen ${i + 1}`, width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor), primary: d.id === primary, control: d.id === here }));
});
ipcMain.handle('windows:open', (e, kind, displayId) => { if (fromUs(e)) openChild(String(kind), { displayId: displayId == null ? null : Number(displayId) }); });
// Close one window (kind + screen), or every window of a kind.
ipcMain.handle('windows:close', (e, kind, displayId) => {
  if (!fromUs(e)) return;
  for (const w of openOf(String(kind))) if (displayId === undefined || displayId === null ? true : w._displayId === Number(displayId)) w.close();
});
ipcMain.handle('windows:state', e => (fromUs(e) ? windowsOpen() : null));

function buildMenu() {
  const template = [
    ...(isMac ? [{ label: 'Lumen', submenu: [{ role: 'about' }, { label: 'Check for Updates…', click: () => mainWin?.webContents.send('menu', 'update') }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [
      { label: 'Save Program…', accelerator: 'CmdOrCtrl+S', click: () => mainWin?.webContents.send('menu', 'save') },
      { label: 'Open Program or Project…', accelerator: 'CmdOrCtrl+O', click: () => mainWin?.webContents.send('menu', 'open') },
      { label: 'Export Project Folder…', accelerator: 'CmdOrCtrl+Shift+E', click: () => mainWin?.webContents.send('menu', 'export') },
      { label: 'Restore from Backup…', click: () => mainWin?.webContents.send('menu', 'backups') },
      { type: 'separator' },
      { label: 'Download from YouTube…', accelerator: 'CmdOrCtrl+Shift+Y', click: () => mainWin?.webContents.send('menu', 'youtube') },
      { label: 'Find Kirtan…', accelerator: 'CmdOrCtrl+K', click: () => mainWin?.webContents.send('menu', 'kirtan') },
      { type: 'separator' },
      isMac ? { role: 'close' } : { role: 'quit' },
    ] },
    // Undo/redo are left out on purpose: ⌘Z / Ctrl+Z go to Lumen's own history.
    { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { type: 'separator' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }])] },
    { role: 'windowMenu' },
    ...(isMac ? [] : [{ role: 'help', submenu: [{ label: 'Check for Updates…', click: () => mainWin?.webContents.send('menu', 'update') }, { label: 'About Lumen', click: () => dialog.showMessageBox(mainWin || undefined, { type: 'info', title: 'About Lumen', message: `Lumen ${app.getVersion()}` }) }] }]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const fromUs = e => (e.senderFrame?.url || '').startsWith(ORIGIN + '/');
ipcMain.handle('app:quit', e => { if (fromUs(e)) app.quit(); });
// Lumen's own Wi-Fi is made with macOS Internet Sharing; this opens its settings page.
// What macOS Internet Sharing is set to, for Lumen's own Wi-Fi checklist (read-only; nothing is changed).
ipcMain.handle('sys:sharingInfo', async e => {
  if (!fromUs(e) || process.platform !== 'darwin') return null;
  const { execFile } = require('child_process');
  const run = (cmd, args) => new Promise(res => execFile(cmd, args, { timeout: 8000 }, (err, out) => res(err ? '' : String(out))));
  const F = '/Library/Preferences/SystemConfiguration/com.apple.nat.plist';
  const get = (k, fmt = 'raw') => run('/usr/bin/plutil', ['-extract', k, fmt, '-o', '-', F]).then(x => x.trim());
  const [on, fromName, fromDev, devs, wifiName, pw, ports] = await Promise.all([get('NAT.Enabled'), get('NAT.PrimaryInterface.PrimaryUserReadable'), get('NAT.PrimaryInterface.Device'),
    get('NAT.SharingDevices', 'json'), get('NAT.AirPort.NetworkName'), get('NAT.AirPort.NetworkPassword'), run('/usr/sbin/networksetup', ['-listallhardwareports'])]);
  const names = {};
  for (const m of ports.matchAll(/Hardware Port: (.+)\nDevice: (\S+)/g)) names[m[2]] = m[1];
  const running = Object.keys(require('os').networkInterfaces()).some(n => /^bridge1\d\d$/.test(n));
  if (!on && !fromName && !devs) return { configured: false, running };
  let to = []; try { to = JSON.parse(devs || '[]').map(d => names[d] || d); } catch {}
  const from = fromName || names[fromDev] || '';
  return { configured: true, on: on === '1' || on === 'true', running, from, to, toWifi: to.includes('Wi-Fi'), fromWifi: from === 'Wi-Fi', wifiName, wifiPassword: !!pw };
});
// Is there a newer Lumen? The Lumen website publishes the latest version, what's new, and where to download it.
ipcMain.handle('update:check', async e => {
  if (!fromUs(e)) return null;
  try {
    const r = await net.fetch(updater.UPDATE_URL + '?v=' + app.getVersion(), { cache: 'no-store' });
    if (!r.ok) return null;
    const u = await r.json();
    // The right download for this computer: mac-arm64 (Apple Silicon), mac-x64 (Intel Mac) or win-x64 (Windows).
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64', key = (process.platform === 'win32' ? 'win-' : 'mac-') + arch;
    const d = u.downloads || {};
    return { current: app.getVersion(), latest: String(u.version || ''), date: u.date || '', notes: Array.isArray(u.notes) ? u.notes.slice(0, 30).map(String) : [],
      url: d[key] || (process.platform === 'win32' ? d['win-x64'] : null) || u.page || '', arch, os: process.platform === 'win32' ? 'win' : 'mac' };
  } catch { return null; } // offline: try again later
});
// Refresh from PowerPoint: the file an imported deck came from.
const SOURCE_OK = p => typeof p === 'string' && path.isAbsolute(p) && /\.(pptx|ppsx)$/i.test(p);
ipcMain.handle('source:stat', (e, p) => {
  if (!fromUs(e) || !SOURCE_OK(p)) return null;
  try { const st = require('fs').statSync(p); return { mtime: st.mtimeMs, size: st.size }; } catch { return null; }
});
ipcMain.handle('source:read', async (e, p) => {
  if (!fromUs(e) || !SOURCE_OK(p)) throw new Error('Not allowed');
  const fsp = require('fs').promises, st = await fsp.stat(p), buf = await fsp.readFile(p);
  return { name: path.basename(p), mtime: st.mtimeMs, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
});
ipcMain.handle('sys:openSharing', e => { if (fromUs(e) && process.platform === 'darwin') shell.openExternal('x-apple.systempreferences:com.apple.Sharing-Settings.extension'); });

app.on('second-instance', () => { const w = mainWin; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(() => {
  library.init({ userData: app.getPath('userData'), documents: app.getPath('documents'), fromUs, getWin: () => mainWin, isLicensed: () => true,
    testPaths: app.isPackaged ? null : { save: process.env.LUMEN_TEST_SAVE, open: process.env.LUMEN_TEST_OPEN } });
  // macOS App Nap would slow Lumen down when it isn't the front app (late slide changes, late phone updates).
  powerSaveBlocker.start('prevent-app-suspension');
  updater.init({ fromUs, getWin: () => mainWin });
  webFonts.init({ userData: app.getPath('userData'), fromUs });
  relay.init({ userData: app.getPath('userData'), fromUs, getPort: remote.port, secret: remote.RELAY_SECRET, onChange: st => mainWin?.webContents.send('relay:changed', st) });
  decks.init({ userData: app.getPath('userData'), root: ROOT, fromUs, getWin: () => mainWin });
  remote.init({ root: ROOT, userData: app.getPath('userData'), mediaFilePath: library.mediaFilePath, fromUs, isLicensed: () => true, getWin: () => mainWin });
  analytics.init({ userData: app.getPath('userData'), fromUs });
  app.setAboutPanelOptions({ applicationName: 'Lumen', applicationVersion: app.getVersion() });
  serve(); permissions(); buildMenu();
  createMain();
});
