'use strict';
/* The only bridge between Lumen's pages and the desktop shell. */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (ch, ...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('lumen', {
  desktop: true,
  quit: () => call('app:quit'),
  // Anonymous usage counts (Settings › Usage Statistics)
  usageStats: () => call('analytics:get'),
  setUsageStats: on => call('analytics:set', !!on),
  // Library file & backups
  loadLibrary: () => call('lib:load'),
  saveLibrary: text => call('lib:save', String(text)),
  saveLibrarySync: text => ipcRenderer.sendSync('lib:saveSync', String(text)),
  saveBackup: text => call('backup:save', String(text)),
  listBackups: () => call('backup:list'),
  readBackup: name => call('backup:read', String(name)),
  // Media files
  pathForFile: file => { try { return webUtils.getPathForFile(file) || null; } catch { return null; } },
  importMediaPath: p => call('media:importPath', String(p)),
  // HTML slide decks
  importDeck: (src, oldId) => call('deck:import', String(src), oldId ? String(oldId) : null),
  pickDeck: () => call('deck:pick'),
  deleteDeck: id => call('deck:delete', String(id)),
  deckExists: id => call('deck:exists', String(id)),
  onDeckProgress: cb => ipcRenderer.on('deck:progress', (e, m) => cb(m)),
  openSharingSettings: () => call('sys:openSharing'),
  ensureFonts: families => call('fonts:ensure', families),
  kirtanCacheKeys: () => call('kirtan:cacheKeys'),
  kirtanCacheGet: key => call('kirtan:cacheGet', String(key)),
  kirtanCachePut: entries => call('kirtan:cachePut', entries),
  kirtanCacheAll: () => call('kirtan:cacheAll'),
  kirtanCacheSize: () => call('kirtan:cacheSize'),
  probeMedia: file => call('media:probe', String(file)),
  convertMedia: (file, alpha, job) => call('media:convert', { file: String(file), alpha: !!alpha, job: String(job) }),
  cancelConvert: job => call('media:convertCancel', String(job)),
  onConvertProgress: cb => ipcRenderer.on('media:convertProgress', (e, m) => cb(m)),
  writeMedia: (name, buffer) => call('media:write', String(name), buffer),
  readMedia: name => call('media:read', String(name)),
  pruneMedia: keep => call('media:prune', keep),
  missingMedia: names => call('media:missing', names),
  findMediaIn: names => call('media:findIn', names),
  reveal: which => call('reveal', String(which)),
  // YouTube
  ytCheck: () => call('yt:check'),
  ytInfo: (url, opts) => call('yt:info', String(url), { playlist: !!opts?.playlist }),
  ytDownload: opts => call('yt:download', opts),
  ytCancel: job => call('yt:cancel', String(job)),
  installTools: () => call('tools:install'),
  updateTools: () => call('tools:update'),
  installYtDlp: () => call('tools:installYt'),
  onToolsProgress: cb => ipcRenderer.on('tools:progress', (e, msg) => cb(msg)),
  onYtProgress: cb => ipcRenderer.on('yt:progress', (e, msg) => cb(msg)),
  // anirdesh.com kirtans
  anirdesh: (rel, form) => call('anirdesh:fetch', String(rel), form || null),
  // Programs & projects
  saveProgram: (text, name) => call('program:save', String(text), String(name || '')),
  exportProject: opts => call('project:export', opts),
  openProject: () => call('project:open'),
  // Screens and output windows
  screens: () => call('screens:list'),
  openWindow: (kind, displayId) => call('windows:open', String(kind), displayId ?? null),
  closeWindow: (kind, displayId) => call('windows:close', String(kind), displayId ?? null),
  windowsState: () => call('windows:state'),
  onWindowsChanged: cb => ipcRenderer.on('windows:changed', (e, st) => cb(st)),
  // Phone / tablet remote and network stage display
  remoteSet: (on, port, pin) => call('remote:set', !!on, port ?? null, String(pin ?? '')),
  remoteStatus: () => call('remote:status'),
  sharingInfo: () => call('sys:sharingInfo'),
  checkUpdate: () => call('update:check'),
  canSelfUpdate: () => call('update:can'),
  prepareUpdate: () => call('update:prepare'),
  installUpdate: () => call('update:install'),
  onUpdateProgress: cb => ipcRenderer.on('update:progress', (e, m) => cb(m)),
  sourceStat: p => call('source:stat', String(p)),
  sourceRead: p => call('source:read', String(p)),
  relaySet: on => call('relay:set', !!on),
  relayStatus: () => call('relay:status'),
  onRelayChanged: cb => ipcRenderer.on('relay:changed', (e, st) => cb(st)),
  remoteState: (text, index) => ipcRenderer.send('remote:state', String(text), index || null),
  onRemoteCmd: cb => ipcRenderer.on('remote:cmd', (e, c) => cb(c)),
  remotePresenters: msg => ipcRenderer.send('remote:presenters', msg),
  onPresenterRedeemed: cb => ipcRenderer.on('remote:redeemed', (e, m) => cb(m)),
  onPresenterCmd: cb => ipcRenderer.on('remote:presenterCmd', (e, m) => cb(m)),
  onPresenterClients: cb => ipcRenderer.on('remote:presenterClients', (e, m) => cb(m)),
  onMediaRequest: cb => ipcRenderer.on('remote:mediaReq', (e, m) => cb(m)),
  mediaReply: (rid, type, buffer) => ipcRenderer.send('remote:mediaRes', String(rid), type ? String(type) : null, buffer || null),
  // App menu commands (File › Save, Open, …)
  onMenu: cb => ipcRenderer.on('menu', (e, cmd) => cb(String(cmd))),
});
