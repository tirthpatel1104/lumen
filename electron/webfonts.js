'use strict';
/* Fonts a PowerPoint uses that aren't on this Mac (often embedded in the .pptx in a compressed form browsers can't
   read, e.g. Cormorant Garamond, Lora, Poppins from Google Slides or Canva). When the font is a free Google Font,
   Lumen downloads it once, keeps it in <userData>/Fonts, and uses it from then on — offline too.
   Served as app://lumen/webfonts.css and /webfont/<file>. */
const fs = require('fs');
const path = require('path');
const { ipcMain, net } = require('electron');

let DIR, INDEX, fromUs, index = null;
// An older browser's name makes Google send plain .woff files (one per weight), which Chromium reads.
const UA = 'Mozilla/5.0 (Windows NT 6.1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/34.0';
const WEIGHTS = '100,200,300,400,500,600,700,800,900,100italic,200italic,300italic,400italic,500italic,600italic,700italic,800italic,900italic';

const load = () => { if (!index) { try { index = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { index = {}; } } return index; };
const save = () => { try { fs.writeFileSync(INDEX + '.tmp', JSON.stringify(index)); fs.renameSync(INDEX + '.tmp', INDEX); } catch {} };
const safe = s => String(s).replace(/[^\w-]+/g, '_').slice(0, 60);

async function fetchFamily(family) {
  const r = await net.fetch('https://fonts.googleapis.com/css?family=' + encodeURIComponent(family).replace(/%20/g, '+') + ':' + WEIGHTS, { headers: { 'User-Agent': UA } });
  if (!r.ok) return null;
  const css = await r.text(), faces = [];
  for (const m of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
    const b = m[1];
    const url = /src:\s*url\((https:\/\/fonts\.gstatic\.com\/s\/[^)]+)\)/.exec(b)?.[1]; // only real Google Fonts, not stand-ins
    if (!url) continue;
    const weight = +(/font-weight:\s*(\d+)/.exec(b)?.[1] || 400), italic = /font-style:\s*italic/.test(b);
    const ext = /\.(woff2?|ttf|otf)$/.exec(url)?.[1] || 'woff';
    const file = `${safe(family)}-${weight}${italic ? 'i' : ''}.${ext}`;
    const fr = await net.fetch(url);
    if (!fr.ok) continue;
    fs.writeFileSync(path.join(DIR, file), Buffer.from(await fr.arrayBuffer()));
    faces.push({ file, weight, italic });
  }
  return faces.length ? faces : null;
}

function css() {
  const fmt = { woff: 'woff', woff2: 'woff2', ttf: 'truetype', otf: 'opentype' };
  return Object.entries(load()).filter(([, v]) => v.faces).flatMap(([fam, v]) => v.faces.map(f =>
    `@font-face{font-family:"${fam.replace(/"/g, '')}";src:url("/webfont/${encodeURIComponent(f.file)}") format("${fmt[f.file.split('.').pop()] || 'woff'}");font-weight:${f.weight};font-style:${f.italic ? 'italic' : 'normal'};font-display:block}`)).join('\n');
}

function serve(p) {
  if (p === '/webfonts.css') return new Response(css(), { headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' } });
  const name = path.basename(p);
  const abs = path.join(DIR, name);
  if (!/^[\w-]+\.(woff2?|ttf|otf)$/.test(name) || !fs.existsSync(abs)) return new Response('Not found', { status: 404 });
  return new Response(fs.readFileSync(abs), { headers: { 'Content-Type': 'font/' + name.split('.').pop() } });
}

function init(opts) {
  DIR = path.join(opts.userData, 'Fonts'); INDEX = path.join(DIR, 'fonts.json'); fromUs = opts.fromUs;
  fs.mkdirSync(DIR, { recursive: true });
  // families: fonts the deck uses that this Mac doesn't have. Returns how many were newly added.
  ipcMain.handle('fonts:ensure', async (e, families) => {
    if (!fromUs(e)) throw new Error('Not allowed');
    const idx = load(), week = 7 * 864e5;
    let added = 0;
    for (const fam of (Array.isArray(families) ? families : []).slice(0, 40)) {
      if (typeof fam !== 'string' || !fam.trim() || fam.length > 80) continue;
      const cur = idx[fam];
      if (cur?.faces || (cur && Date.now() - cur.at < week)) continue; // have it, or Google didn't have it recently
      try {
        const faces = await fetchFamily(fam.trim());
        idx[fam] = faces ? { faces, at: Date.now() } : { at: Date.now() };
        if (faces) added++;
      } catch { /* offline: try again next time */ }
    }
    save();
    return added;
  });
}

module.exports = { init, serve };
