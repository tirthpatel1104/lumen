'use strict';
/* Online presenter links: speakers' phones reach this Mac through the Lumen website (a Cloudflare relay) instead of
   the local Wi-Fi, so they work on any network or mobile data. This Mac keeps one WebSocket open to its own private
   room on the relay (a random room id + a secret key, kept in <userData>/relay.json; nobody else can use the room).
   Each phone request arrives over that socket and is answered by Lumen's own phone server (remote.js), exactly as if
   the phone were on the same Wi-Fi. Only the speaker pages go through the relay — never the operator's PIN remote. */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SITE = 'https://lumen.lumen-presenter.workers.dev';
const WS = SITE.replace(/^https/, 'wss');
// What a phone may ask for through the relay: the speaker page and its files, and the speaker API.
const ALLOWED = p => /^\/(p|presenter\.html|presenter\.js|core\.js|styles\.css)$/.test(p) || /^\/vendor\/fonts\/[\w.-]+\.(woff2|css)$/.test(p) || /^\/api\/p\//.test(p);

let file, ids = null, ws = null, want = false, connected = false, retry = 0, retryT = null, pingT = null, getPort, secret, onChange;
const open = new Map(); // request id → local http.ClientRequest

function loadIds() {
  if (ids) return ids;
  try { ids = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!ids || !/^[a-f0-9]{32}$/.test(ids.room) || !/^[a-f0-9]{64}$/.test(ids.key)) {
    ids = { room: crypto.randomBytes(16).toString('hex'), key: crypto.randomBytes(32).toString('hex') };
    try { fs.writeFileSync(file, JSON.stringify(ids)); } catch {}
  }
  return ids;
}
const base = () => `${SITE}/r/${loadIds().room}`;
const status = () => ({ on: want, connected, base: base() });
const changed = () => onChange?.(status());

function send(m) { try { ws?.send(JSON.stringify(m)); } catch {} }

function connect() {
  clearTimeout(retryT);
  if (!want || ws) return;
  const { room, key } = loadIds();
  let sock;
  try { sock = new WebSocket(`${WS}/connect/${room}?key=${key}`); } catch { return later(); }
  ws = sock;
  sock.onopen = () => {
    connected = true; retry = 0; changed();
    clearInterval(pingT);
    pingT = setInterval(() => send({ t: 'ping' }), 25000);
  };
  sock.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } handle(m); };
  sock.onclose = sock.onerror = () => {
    if (ws !== sock) return;
    ws = null; clearInterval(pingT);
    for (const r of open.values()) r.destroy();
    open.clear();
    if (connected) { connected = false; changed(); }
    later();
  };
}
function later() { if (!want) return; retryT = setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++)); }

// A phone's request, from the relay: answer it with Lumen's own phone server and stream the answer back.
function handle(m) {
  if (m.t === 'abort') { open.get(m.id)?.destroy(); open.delete(m.id); return; }
  if (m.t !== 'req') return;
  const id = m.id, p = String(m.path || '/');
  const pathOnly = p.split('?')[0];
  const port = getPort();
  if (!ALLOWED(pathOnly) || !port) {
    send({ t: 'head', id, status: port ? 404 : 503, headers: { 'content-type': 'application/json' } });
    send({ t: 'data', id, b64: Buffer.from(JSON.stringify({ error: port ? 'Not found' : 'Presenter links are switched off' })).toString('base64') });
    return send({ t: 'end', id });
  }
  const headers = { ...(m.headers || {}), 'x-lumen-relay': secret };
  const req = http.request({ host: '127.0.0.1', port, method: m.method === 'POST' ? 'POST' : 'GET', path: p, headers }, res => {
    send({ t: 'head', id, status: res.statusCode, headers: res.headers });
    res.on('data', chunk => { for (let i = 0; i < chunk.length; i += 196608) send({ t: 'data', id, b64: chunk.subarray(i, i + 196608).toString('base64') }); });
    res.on('end', () => { open.delete(id); send({ t: 'end', id }); });
    res.on('error', () => { open.delete(id); send({ t: 'end', id }); });
  });
  req.on('error', () => { open.delete(id); send({ t: 'head', id, status: 502, headers: {} }); send({ t: 'end', id }); });
  open.set(id, req);
  if (m.body) req.write(Buffer.from(m.body, 'base64'));
  req.end();
}

function set(on) {
  want = !!on;
  if (want) connect();
  else { clearTimeout(retryT); try { ws?.close(); } catch {} ws = null; if (connected) { connected = false; } changed(); }
  return status();
}

function init(opts) {
  file = path.join(opts.userData, 'relay.json');
  getPort = opts.getPort; secret = opts.secret; onChange = opts.onChange;
  const { ipcMain } = require('electron');
  ipcMain.handle('relay:set', (e, on) => (opts.fromUs(e) ? set(on) : null));
  ipcMain.handle('relay:status', e => (opts.fromUs(e) ? status() : null));
}

module.exports = { init, status, set };
