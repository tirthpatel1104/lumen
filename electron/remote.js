'use strict';
/* Lumen Remote: a small web server on the local network (off until switched on in Settings).
   - Operator (PIN): http://<this computer>:<port> — the full mobile remote, with thumbnails; /stage is the stage display.
   - Presenters: http://<this computer>:<port>/p#<code> — one link per speaker, usable once. The first device to open it
     claims it; that device then sees only that speaker's presentation (current & next slide, notes, messages, timer).
   The control window sends state; this server pushes it to devices and passes commands back. Presenter devices can't
   send commands, and each kind of device can only fetch the pictures it is allowed to see. */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let server = null, port = 0, pin = '', getWin, ROOT, tokenFile, mediaFilePath;
const tokens = new Set(), clients = new Set(), attempts = new Map();
let lastState = null, opIndex = {};
// Presenters: grants (from the control window), device tokens (kept on disk so phones stay connected across restarts).
let grants = new Map(), pStates = new Map(), pAllow = new Map(), pTokens = {};
const usedCodes = new Set();
const pClients = new Map(); // presenter id → Set of open event streams
const COMMANDS = new Set(['next', 'prev', 'take', 'goto', 'open', 'openPres', 'clear', 'logo', 'stageMsg', 'media', 'audio', 'audioStop', 'prop', 'message', 'timer', 'presenterMsg']);
const FILES = {
  '/': 'remote.html', '/remote.html': 'remote.html', '/stage': 'remote.html', '/remote.js': 'remote.js',
  '/p': 'presenter.html', '/presenter.html': 'presenter.html', '/presenter.js': 'presenter.js',
  '/core.js': 'core.js', '/styles.css': 'styles.css',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
const VID_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' };
const IMG_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp' };

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}
const cookie = (req, name) => (new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{48})`).exec(req.headers.cookie || '') || [])[1];
const authed = req => tokens.has(cookie(req, 'lumen_t'));
// The presenter a device belongs to, if its token is still valid (a new link makes old devices invalid).
function presenterOf(req) {
  const t = pTokens[cookie(req, 'lumen_p')];
  const g = t && grants.get(t.pid);
  return g && g.gen === t.gen ? t.pid : null;
}
function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((res, rej) => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e5) { req.destroy(); rej(new Error('too big')); } }); req.on('end', () => res(b)); });
}
// Requests from the online relay (relay.js) come from this Mac itself; they carry the phone's own address.
const RELAY_SECRET = crypto.randomBytes(24).toString('hex');
const viaRelay = req => req.headers['x-lumen-relay'] === RELAY_SECRET && /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress || '');
function tooMany(req) {
  const ip = (viaRelay(req) && req.headers['x-lumen-ip']) || req.socket.remoteAddress, now = Date.now();
  const a = (attempts.get(ip) || []).filter(t => now - t < 60000);
  attempts.set(ip, a);
  return { blocked: a.length >= 8, fail: () => a.push(now) };
}
const deviceName = req => {
  const ua = req.headers['user-agent'] || '';
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Device';
};
function saveTokens() { try { fs.writeFileSync(tokenFile, JSON.stringify(pTokens)); } catch {} }
// Writing to a phone that has just gone (closed page, new link, dropped connection) must never crash Lumen.
const live = res => !res.writableEnded && !res.destroyed;
function put(res, text) { if (!live(res)) return false; try { res.write(text); return true; } catch { return false; } }
function close(res, set) { set?.delete(res); try { if (live(res)) res.end(); } catch {} }
function broadcastTo(set, text) { for (const c of [...(set || [])]) if (!put(c, text)) set.delete(c); }
function stream(req, res, set, first) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  put(res, 'retry: 2000\n\n');
  if (first) put(res, `data: ${first}\n\n`);
  set.add(res);
  // A named event the page can see, so it can tell a live connection from one that has silently died.
  const ping = setInterval(() => { if (!put(res, 'event: ping\ndata: 1\n\n')) { clearInterval(ping); set.delete(res); } }, 15000);
  req.on('close', () => { clearInterval(ping); set.delete(res); reportPresenters(); });
}
function reportPresenters() {
  const counts = {};
  for (const [pid, set] of pClients) counts[pid] = set.size;
  getWin()?.webContents.send('remote:presenterClients', counts);
}

// ---------- Pictures for slide thumbnails ----------
// Library files are read from disk; pictures stored inside presentations come from the control window.
const pending = new Map();
const blobCache = new Map(); let cacheBytes = 0;
function askRenderer(id) {
  if (blobCache.has(id)) return Promise.resolve(blobCache.get(id));
  return new Promise((resolve, reject) => {
    const rid = crypto.randomBytes(8).toString('hex');
    const t = setTimeout(() => { pending.delete(rid); reject(new Error('timeout')); }, 10000);
    pending.set(rid, b => {
      clearTimeout(t);
      if (b?.buffer) { blobCache.set(id, b); cacheBytes += b.buffer.length; while (cacheBytes > 80e6 && blobCache.size) { const [k, v] = blobCache.entries().next().value; blobCache.delete(k); cacheBytes -= v.buffer.length; } }
      resolve(b);
    });
    getWin()?.webContents.send('remote:mediaReq', { rid, id });
  });
}
async function serveMedia(res, id, index) {
  if (!Object.prototype.hasOwnProperty.call(index || {}, id)) return send(res, 404, { error: 'Not found' });
  const file = index[id];
  try {
    if (file) {
      const type = IMG_TYPES[path.extname(file).toLowerCase()];
      if (!type) return send(res, 404, { error: 'Not a picture' }); // videos aren't streamed to phones
      return send(res, 200, fs.readFileSync(mediaFilePath(file)), type, { 'Cache-Control': 'private, max-age=3600' });
    }
    const b = await askRenderer(id);
    if (!b?.buffer || !/^image\//.test(b.type || '')) return send(res, 404, { error: 'Not found' });
    send(res, 200, b.buffer, b.type, { 'Cache-Control': 'private, max-age=3600' });
  } catch { send(res, 404, { error: 'Not found' }); }
}

// A library file the audience screen is using right now, streamed in pieces (videos ask for ranges).
function serveLibFile(req, res, name) {
  if (!Object.prototype.hasOwnProperty.call(opIndex || {}, 'file:' + name)) return send(res, 404, { error: 'Not found' });
  const ext = path.extname(name).toLowerCase(), type = VID_TYPES[ext] || IMG_TYPES[ext];
  if (!type) return send(res, 404, { error: 'Not found' });
  let file, size;
  try { file = mediaFilePath(name); size = fs.statSync(file).size; } catch { return send(res, 404, { error: 'Not found' }); }
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = size - 1, code = 200;
  if (m) {
    start = m[1] ? +m[1] : Math.max(0, size - +m[2]); end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    code = 206; head['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  head['Content-Length'] = end - start + 1;
  res.writeHead(code, head);
  if (req.method === 'HEAD') return res.end();
  const rs = fs.createReadStream(file, { start, end });
  rs.on('error', () => { try { res.destroy(); } catch {} });
  res.on('close', () => rs.destroy());
  rs.pipe(res);
}

async function onRequest(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  try {
    if (req.method === 'GET' && (FILES[p] || /^\/vendor\/fonts\/[\w.-]+\.(woff2|css)$/.test(p))) {
      const rel = FILES[p] || p.slice(1);
      return send(res, 200, fs.readFileSync(path.join(ROOT, rel)), TYPES[path.extname(rel)] || 'application/octet-stream');
    }
    // ----- Operator (PIN) -----
    if (p === '/api/login' && req.method === 'POST') {
      const lim = tooMany(req);
      if (lim.blocked) return send(res, 429, { ok: false, error: 'Too many tries — wait a minute' });
      const given = (/pin=(\d{4,8})/.exec(await readBody(req)) || [])[1] || '';
      const ok = given.length === pin.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pin));
      if (!ok) { lim.fail(); return send(res, 401, { ok: false, error: 'Wrong PIN' }); }
      const t = crypto.randomBytes(24).toString('hex');
      tokens.add(t);
      return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': `lumen_t=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400` });
    }
    // ----- Presenters (one-time code) -----
    if (p === '/api/p/redeem' && req.method === 'POST') {
      const lim = tooMany(req);
      if (lim.blocked) return send(res, 429, { ok: false, error: 'Too many tries — wait a minute' });
      const given = (/code=(\d{6})/.exec(await readBody(req)) || [])[1] || '';
      const already = presenterOf(req);
      const entry = [...grants].find(([, g]) => g.code && g.code === given);
      if (!entry) {
        if (already) return send(res, 200, { ok: true }); // this device already holds it (e.g. the link reopened)
        lim.fail();
        return send(res, 401, { ok: false, error: 'This link has already been used, or it’s been replaced. Ask the operator for a new one.' });
      }
      const [pid, g] = entry;
      usedCodes.add(`${pid}:${g.gen}:${g.code}`); g.code = null; // one time only
      const t = crypto.randomBytes(24).toString('hex');
      pTokens[t] = { pid, gen: g.gen, device: deviceName(req), at: Date.now() };
      saveTokens();
      getWin()?.webContents.send('remote:redeemed', { pid, device: deviceName(req) });
      return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': `lumen_p=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${3 * 86400}` });
    }
    if (p.startsWith('/api/p/')) {
      const pid = presenterOf(req);
      if (!pid) return send(res, 401, { error: 'This link is no longer active. Ask the operator for a new one.' });
      if (p === '/api/p/ping') return send(res, 200, { ok: true });
      // The current screen, on request (after a tap, or when the page comes back), in case the live stream dropped.
      if (p === '/api/p/state') return send(res, 200, pStates.get(pid) || 'null');
      // Presenters can step through (or jump within) their own presentation; Lumen checks it's theirs and live.
      if (p === '/api/p/cmd' && req.method === 'POST') {
        let c;
        try { c = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'Bad command' }); }
        if (!c || !['next', 'prev', 'goto', 'laser', 'video'].includes(c.cmd)) return send(res, 400, { error: 'Unknown command' });
        const n01 = v => Math.min(1, Math.max(0, +v || 0));
        getWin()?.webContents.send('remote:presenterCmd', { pid, cmd: c.cmd, seq: Math.max(0, Math.floor(+c.seq || 0)),
          // Laser: where the finger is on the slide (0–1 across and down), or off.
          ...(c.cmd === 'laser' ? { x: n01(c.x), y: n01(c.y), on: !!c.on } : {}),
          // Video: play / pause / restart / seek (to a time in seconds) for video number i on the slide.
          ...(c.cmd === 'video' ? { action: ['play', 'pause', 'restart', 'seek'].includes(c.action) ? c.action : 'pause', i: Math.max(0, Math.floor(+c.i || 0)), pos: Math.max(0, +c.pos || 0) } : {}) });
        return send(res, 200, { ok: true });
      }
      if (p === '/api/p/events') {
        if (!pClients.has(pid)) pClients.set(pid, new Set());
        stream(req, res, pClients.get(pid), pStates.get(pid));
        return reportPresenters();
      }
      const m = /^\/api\/p\/media\/([\w.-]{1,64})$/.exec(p);
      if (m) return serveMedia(res, m[1], pAllow.get(pid));
      return send(res, 404, { error: 'Not found' });
    }
    if (!p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
    if (!authed(req)) return send(res, 401, { error: 'PIN needed' });
    if (p === '/api/events') return stream(req, res, clients, lastState);
    if (p === '/api/time') return send(res, 200, { now: Date.now() });
    const lf = /^\/api\/lib\/([^/]{1,200})$/.exec(p);
    if (lf && (req.method === 'GET' || req.method === 'HEAD')) { let n; try { n = decodeURIComponent(lf[1]); } catch { return send(res, 400, { error: 'Bad name' }); } return serveLibFile(req, res, n); }
    const mm = /^\/api\/media\/([\w.-]{1,64})$/.exec(p);
    if (mm) return serveMedia(res, mm[1], opIndex);
    if (p === '/api/cmd' && req.method === 'POST') {
      let cmd;
      try { cmd = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'Bad command' }); }
      if (!cmd || !COMMANDS.has(cmd.cmd)) return send(res, 400, { error: 'Unknown command' });
      const s = v => String(v ?? '').slice(0, 300);
      getWin()?.webContents.send('remote:cmd', { cmd: cmd.cmd, seq: +cmd.seq || 0, idx: +cmd.idx || 0, layer: s(cmd.layer).slice(0, 20), text: s(cmd.text), on: !!cmd.on,
        id: s(cmd.id).slice(0, 64), plId: s(cmd.plId).slice(0, 64), action: s(cmd.action).slice(0, 20) });
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) { send(res, 500, { error: e.message }); }
}

function stop() {
  for (const c of [...clients]) close(c, clients);
  for (const set of pClients.values()) for (const c of [...set]) close(c, set);
  clients.clear(); pClients.clear(); tokens.clear();
  if (server) server.close();
  server = null; port = 0;
}
function start(wantPort, newPin) {
  return new Promise((resolve, reject) => {
    stop();
    pin = String(newPin);
    const s = http.createServer(onRequest);
    let p = wantPort;
    s.on('error', err => { if (err.code === 'EADDRINUSE' && p < wantPort + 10) { p++; s.listen(p, '0.0.0.0'); } else reject(err); });
    s.on('listening', () => { server = s; port = p; resolve(status()); });
    s.listen(p, '0.0.0.0');
  });
}
// macOS Internet Sharing (Lumen's own Wi-Fi) runs its network on a bridge interface (bridge100…), whatever address range it picks.
const sharedAddresses = () => Object.entries(os.networkInterfaces()).filter(([n]) => /^bridge1\d\d$/.test(n))
  .flatMap(([, list]) => (list || []).filter(a => a.family === 'IPv4' && !a.internal).map(a => a.address));
const status = () => ({ on: !!server, port, addresses: lanAddresses().map(a => `http://${a}:${port}`), shared: sharedAddresses().map(a => `http://${a}:${port}`), devices: clients.size });

function init(opts) {
  ({ getWin, mediaFilePath } = opts);
  ROOT = opts.root;
  tokenFile = path.join(opts.userData, 'presenter-devices.json');
  try { pTokens = JSON.parse(fs.readFileSync(tokenFile, 'utf8')) || {}; } catch { pTokens = {}; }
  const { ipcMain } = require('electron');
  const ok = e => opts.fromUs(e) && opts.isLicensed();
  ipcMain.handle('remote:set', async (e, on, wantPort, newPin) => {
    if (!ok(e)) throw new Error('Not allowed');
    if (!on) { stop(); return status(); }
    if (!/^\d{4,8}$/.test(String(newPin))) throw new Error('The PIN must be 4–8 digits');
    return start(Math.max(1024, Math.min(65000, +wantPort || 8790)), newPin);
  });
  ipcMain.handle('remote:status', e => (ok(e) ? status() : null));
  // The control window sends its state; every connected operator device gets it.
  ipcMain.on('remote:state', (e, text, index) => {
    if (!opts.fromUs(e) || typeof text !== 'string' || text.length > 8e6) return;
    lastState = text;
    if (index && typeof index === 'object') opIndex = index;
    broadcastTo(clients, `data: ${text}\n\n`);
  });
  // Presenters: who has which code, what each one may see, and their screen's state.
  ipcMain.on('remote:presenters', (e, msg) => {
    if (!opts.fromUs(e) || !msg || typeof msg !== 'object') return;
    // A code that has been used stays used, even if the control window hasn't caught up yet.
    grants = new Map((msg.grants || []).map(g => [g.id, { gen: g.gen, code: g.code && !usedCodes.has(`${g.id}:${g.gen}:${g.code}`) ? String(g.code) : null }]));
    // Forget devices of presenters that were removed or given a new link.
    let changed = false;
    for (const [t, v] of Object.entries(pTokens)) { const g = grants.get(v.pid); if (!g || g.gen !== v.gen) { delete pTokens[t]; changed = true; } }
    if (changed) { saveTokens(); for (const [pid, set] of pClients) if (!grants.has(pid) || ![...Object.values(pTokens)].some(v => v.pid === pid)) for (const c of [...set]) close(c, set); }
    for (const [pid, json] of Object.entries(msg.states || {})) {
      if (typeof json !== 'string') continue;
      if (pStates.get(pid) !== json) { pStates.set(pid, json); broadcastTo(pClients.get(pid), `data: ${json}\n\n`); }
    }
    for (const [pid, allow] of Object.entries(msg.allow || {})) pAllow.set(pid, allow);
    for (const pid of [...pStates.keys()]) if (!grants.has(pid)) { pStates.delete(pid); pAllow.delete(pid); }
  });
  ipcMain.on('remote:mediaRes', (e, rid, type, buffer) => {
    if (!opts.fromUs(e)) return;
    const done = pending.get(rid); if (!done) return;
    pending.delete(rid);
    done(buffer ? { type: String(type || ''), buffer: Buffer.from(buffer) } : null);
  });
}

module.exports = { init, stop, RELAY_SECRET, port: () => (server ? port : 0) };
