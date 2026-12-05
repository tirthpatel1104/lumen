'use strict';
/* HTML slide decks.
   A deck is copied into <userData>/Decks/<id>/ and served from its own origin, app://decks/<id>/…, so its scripts can
   never reach Lumen's own pages or APIs (Lumen talks to it only with postMessage). Every HTML page served from there
   gets deckbridge.js added, which finds the slides, shows the one Lumen asks for and reports back.
   On import, Lumen opens the deck in a hidden window, reads its slides (count, build steps, titles, notes) and
   photographs each one for thumbnails, the stage display and presenter phones. */
const { BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

let DECKS, ROOT, fromUs, getWin;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
};
const BRIDGE_TAG = '<script src="/__lumen/deckbridge.js"></script>';
const okId = id => typeof id === 'string' && /^[a-z0-9]{6,24}$/.test(id);

// ---------- Serving app://decks/<id>/<path> ----------
function serve(pathname, req) {
  if (pathname === '/__lumen/deckbridge.js') return fileResponse(path.join(ROOT, 'deckbridge.js'), req);
  const m = /^\/([a-z0-9]{6,24})\/(.*)$/.exec(pathname);
  if (!m) return new Response('Not found', { status: 404 });
  const base = path.join(DECKS, m[1]);
  const abs = path.normalize(path.join(base, m[2] || 'index.html'));
  if (!abs.startsWith(base + path.sep)) return new Response('Not found', { status: 404 });
  if (/\.html?$/i.test(abs)) {
    let html;
    try { html = fs.readFileSync(abs, 'utf8'); } catch { return new Response('Not found', { status: 404 }); }
    // The bridge goes in last, after the deck's own markup and scripts.
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, BRIDGE_TAG + '</body>') : html + BRIDGE_TAG;
    return new Response(html, { headers: { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' } });
  }
  return fileResponse(abs, req);
}
function fileResponse(abs, req) {
  let st;
  try { st = fs.statSync(abs); if (!st.isFile()) throw 0; } catch { return new Response('Not found', { status: 404 }); }
  const size = st.size, type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    let start, end;
    if (m[1] === '') { start = Math.max(0, size - +m[2]); end = size - 1; } else { start = +m[1]; end = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(abs, { start, end })), { status: 206, headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(abs)), { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
}

// ---------- Copying a deck in ----------
// A deck in its own folder is copied whole. An HTML file sitting in a general folder (Desktop, Downloads…) is copied
// with just the files it refers to (images, stylesheets, scripts, fonts, videos), found by reading the HTML and CSS.
const GENERIC = () => [os.homedir(), ...['Desktop', 'Downloads', 'Documents', 'Movies', 'Pictures', 'Music'].map(d => path.join(os.homedir(), d)), '/', '/Users', '/Volumes'];
async function folderStats(dir, limit = 3000) {
  let files = 0, bytes = 0;
  const walk = async d => {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) { files++; bytes += (await fsp.stat(p)).size; if (files > limit) throw new Error('too many'); }
    }
  };
  try { await walk(dir); return { files, bytes }; } catch { return { files: Infinity, bytes: Infinity }; }
}
async function copyDir(src, dst) {
  await fsp.mkdir(dst, { recursive: true });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const a = path.join(src, e.name), b = path.join(dst, e.name);
    if (e.isDirectory()) await copyDir(a, b); else if (e.isFile()) await fsp.copyFile(a, b);
  }
}
const REF_RE = [/\b(?:src|href|poster|data-src|data-background(?:-image|-video)?)\s*=\s*["']([^"'#?]+)/gi, /url\(\s*["']?([^"')#?]+)/gi, /@import\s+["']([^"']+)/gi, /srcset\s*=\s*["']([^"']+)/gi];
function refsIn(text) {
  const out = new Set();
  for (const re of REF_RE) for (const m of text.matchAll(re)) for (const part of m[1].split(',')) {
    const r = part.trim().split(/\s+/)[0];
    if (r && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|data:|#)/i.test(r)) out.add(decodeURIComponent(r));
  }
  return [...out];
}
async function copyReferenced(htmlPath, root, dst) {
  const seen = new Set(), queue = [htmlPath];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue; seen.add(f);
    const rel = path.relative(root, f);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue; // never reach outside the deck's folder
    let st; try { st = await fsp.stat(f); } catch { continue; }
    if (!st.isFile()) continue;
    await fsp.mkdir(path.join(dst, path.dirname(rel)), { recursive: true });
    await fsp.copyFile(f, path.join(dst, rel));
    if (/\.(html?|css)$/i.test(f) && st.size < 20e6) for (const r of refsIn(await fsp.readFile(f, 'utf8'))) queue.push(path.resolve(path.dirname(f), r));
  }
}

// ---------- Reading and photographing the slides ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function analyze(id, entry, onProgress) {
  const win = new BrowserWindow({ show: false, width: 1920, height: 1080, useContentSize: true, paintWhenInitiallyHidden: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  try {
    win.webContents.setFrameRate(30);
    await win.loadURL(`app://decks/${id}/${entry.split('/').map(encodeURIComponent).join('/')}?lumen=capture`);
    let info = null;
    for (let t = 0; t < 120 && !info; t++) { info = await win.webContents.executeJavaScript('window.__lumenDeck && window.__lumenDeck.ready ? window.__lumenDeck.info() : null').catch(() => null); if (!info) await sleep(250); }
    if (!info) throw new Error('the deck did not finish loading (see the HTML slide guide)');
    if (!info.slides.length) throw new Error('no slides found — mark each slide with <section class="slide"> (see the HTML slide guide)');
    const thumbs = [];
    for (let i = 0; i < info.slides.length; i++) {
      onProgress?.(i, info.slides.length);
      // Show the slide fully built and wait for its animations to settle before taking the picture.
      await win.webContents.executeJavaScript(`window.__lumenDeck.capture(${i})`);
      const img = await win.webContents.capturePage();
      thumbs.push(img.resize({ width: 1920, height: 1080, quality: 'best' }).toJPEG(85));
    }
    return { info, thumbs };
  } finally { win.destroy(); }
}

function init(opts) {
  ({ fromUs, getWin, root: ROOT } = opts);
  DECKS = path.join(opts.userData, 'Decks');
  fs.mkdirSync(DECKS, { recursive: true });
  const handle = (name, fn) => ipcMain.handle(name, (e, ...a) => { if (!fromUs(e)) throw new Error('Not allowed'); return fn(e, ...a); });

  // Import: the HTML file (or a folder containing index.html) → copied deck + slide info + thumbnails.
  handle('deck:import', async (e, src, oldId) => {
    if (typeof src !== 'string' || !path.isAbsolute(src)) throw new Error('Bad path');
    let st = await fsp.stat(src), htmlPath = src;
    if (st.isDirectory()) {
      const names = await fsp.readdir(src);
      const idx = names.find(n => /^index\.html?$/i.test(n)) || names.find(n => /\.html?$/i.test(n));
      if (!idx) throw new Error('that folder has no .html file');
      htmlPath = path.join(src, idx);
    } else if (!/\.html?$/i.test(src)) throw new Error('choose an .html file');
    const folder = path.dirname(htmlPath);
    const id = okId(oldId) ? oldId : crypto.randomBytes(6).toString('hex');
    const dst = path.join(DECKS, id), tmp = dst + '.new';
    await fsp.rm(tmp, { recursive: true, force: true });
    // The whole folder only when it's clearly the deck's own: not a general folder, one HTML page at the top, not huge.
    const generic = GENERIC().includes(path.resolve(folder));
    const pages = (await fsp.readdir(folder)).filter(n => /\.html?$/i.test(n)).length;
    const stats = generic || pages !== 1 ? null : await folderStats(folder);
    if (stats && stats.files <= 3000 && stats.bytes <= 1.5e9) await copyDir(folder, tmp);
    else await copyReferenced(htmlPath, folder, tmp);
    await fsp.rm(dst, { recursive: true, force: true });
    await fsp.rename(tmp, dst);
    const entry = path.relative(folder, htmlPath).split(path.sep).join('/');
    const send = (i, n) => getWin()?.webContents.send('deck:progress', { i, n });
    const { info, thumbs } = await analyze(id, entry, send);
    return { id, entry, name: (info.title || path.basename(htmlPath).replace(/\.html?$/i, '')).slice(0, 120), slides: info.slides, thumbs, size: stats?.bytes || null };
  });
  handle('deck:pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWin(), { title: 'Import HTML Slides', buttonLabel: 'Import', properties: ['openFile', 'openDirectory'], filters: [{ name: 'HTML slides', extensions: ['html', 'htm'] }] });
    return canceled ? null : filePaths[0] || null;
  });
  handle('deck:delete', async (e, id) => { if (okId(id)) await fsp.rm(path.join(DECKS, id), { recursive: true, force: true }); return true; });
  handle('deck:exists', async (e, id) => okId(id) && fs.existsSync(path.join(DECKS, id)));
}
const deckDir = id => (okId(id) ? path.join(DECKS, id) : null);

module.exports = { init, serve, deckDir };
