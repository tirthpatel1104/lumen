'use strict';
/* Anonymous usage counts, so the author can see how many copies of Lumen are in use and roughly where (the city
   the internet connection is in, e.g. Dublin or Leicester). It sends only: a random number made the first time
   Lumen opens (so one copy counts once), the Lumen version and the operating system — when Lumen opens and once an
   hour while it's open. No names, emails, files, presentations or anything typed; the server keeps the city, never
   the IP address. Users can switch it off in Settings. Nothing is sent unless a URL is set in analytics-key.js. */
const { ipcMain, net, app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

let URL_ = '';
try { URL_ = String(require('./analytics-key.js') || '').trim(); } catch {}
const ENDPOINT = /^https:\/\/[^/]+/.test(URL_) ? URL_.replace(/\/+$/, '') + '/ping' : null;

let prefFile, enabled = true, installId = null, osName = null;

function osInfo() {
  if (process.platform === 'win32') return Promise.resolve('Windows ' + os.release());
  if (process.platform === 'darwin') return new Promise(res => execFile('/usr/bin/sw_vers', ['-productVersion'], (err, out) => res('macOS ' + (err ? '' : String(out).trim()))));
  return Promise.resolve('Linux');
}
const savePrefs = () => { try { fs.writeFileSync(prefFile, JSON.stringify({ enabled, id: installId })); } catch {} };
async function track(ev) {
  if (!ENDPOINT || !enabled || !app.isPackaged) return; // development runs are never counted
  osName ||= await osInfo();
  try {
    await net.fetch(ENDPOINT, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: installId, v: app.getVersion(), os: osName, ev }) });
  } catch {} // offline at the venue: counted next time
}

function init({ userData, fromUs }) {
  prefFile = path.join(userData, 'usage-stats.json');
  try { const pr = JSON.parse(fs.readFileSync(prefFile, 'utf8')); enabled = pr.enabled !== false; installId = pr.id || null; } catch {}
  if (!installId || !/^[a-f0-9-]{16,40}$/.test(installId)) { installId = crypto.randomUUID(); savePrefs(); }
  ipcMain.handle('analytics:get', e => (fromUs(e) ? { available: !!ENDPOINT, enabled } : null));
  ipcMain.handle('analytics:set', (e, on) => {
    if (!fromUs(e)) return;
    enabled = !!on;
    savePrefs();
    return enabled;
  });
  // One event when Lumen opens, then one an hour while it stays open (so "active now" counts are meaningful).
  track('start');
  setInterval(() => track('active'), 60 * 60 * 1000).unref?.();
}

module.exports = { init };
