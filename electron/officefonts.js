'use strict';
/* Microsoft Office keeps its own fonts (Calibri, Aptos, Cambria, Century Gothic, …) inside the app bundles, where
   other apps can't see them. When Office is installed, Lumen uses the same font files so imported PowerPoint slides
   are set in the fonts they were designed with. Served as app://lumen/officefonts.css and /officefont/<n>. */
const fs = require('fs');
const path = require('path');

const DIRS = ['Microsoft PowerPoint', 'Microsoft Word', 'Microsoft Excel', 'Microsoft Outlook', 'Microsoft OneNote']
  .flatMap(a => ['DFonts', 'Fonts'].map(d => `/Applications/${a}.app/Contents/Resources/${d}`));
let cache = null;

// Family and style from the font's name table (typographic names 16/17 first, then 1/2).
function namesOf(buf, offset = 0) {
  const n = buf.readUInt16BE(offset + 4);
  for (let i = 0; i < n; i++) {
    const r = offset + 12 + i * 16;
    if (buf.toString('latin1', r, r + 4) !== 'name') continue;
    const t = buf.readUInt32BE(r + 8), count = buf.readUInt16BE(t + 2), strings = t + buf.readUInt16BE(t + 4), out = {};
    for (let j = 0; j < count; j++) {
      const e = t + 6 + j * 12, platform = buf.readUInt16BE(e), lang = buf.readUInt16BE(e + 4);
      const nameId = buf.readUInt16BE(e + 6), len = buf.readUInt16BE(e + 8), off = strings + buf.readUInt16BE(e + 10);
      if (![1, 2, 16, 17].includes(nameId) || out[nameId]) continue;
      if (platform === 3 && (lang === 0x409 || !out[nameId])) {
        let s = ''; for (let k = 0; k < len; k += 2) s += String.fromCharCode(buf.readUInt16BE(off + k));
        out[nameId] = s;
      } else if (platform === 1 && !out[nameId]) out[nameId] = buf.toString('latin1', off, off + len);
    }
    return out;
  }
  return {};
}
// weight and italic from the OS/2 table, falling back to the style name.
function styleOf(buf, offset, sub) {
  const n = buf.readUInt16BE(offset + 4);
  let weight = 0, italic = /italic|oblique/i.test(sub);
  for (let i = 0; i < n; i++) {
    const r = offset + 12 + i * 16;
    if (buf.toString('latin1', r, r + 4) !== 'OS/2') continue;
    const t = buf.readUInt32BE(r + 8);
    weight = buf.readUInt16BE(t + 4);
    if (buf.readUInt16BE(t + 62) & 1) italic = true;
  }
  if (!weight) weight = /thin/i.test(sub) ? 100 : /extra ?light|ultra ?light/i.test(sub) ? 200 : /light/i.test(sub) ? 300 : /semi ?bold|demi/i.test(sub) ? 600 : /extra ?bold|ultra ?bold/i.test(sub) ? 800 : /black|heavy/i.test(sub) ? 900 : /bold/i.test(sub) ? 700 : /medium/i.test(sub) ? 500 : 400;
  return { weight: Math.min(900, Math.max(100, Math.round(weight / 100) * 100)), italic };
}

function scan() {
  if (cache) return cache;
  const files = [], faces = [];
  for (const dir of DIRS) {
    let list = []; try { list = fs.readdirSync(dir); } catch { continue; }
    for (const f of list) {
      if (!/\.(ttf|otf)$/i.test(f)) continue; // browsers can't load .ttc collections
      const abs = path.join(dir, f);
      if (files.some(x => path.basename(x) === f)) continue;
      try {
        const buf = fs.readFileSync(abs);
        // A collection (.ttc) holds several fonts; @font-face can only name the first one.
        const offset = buf.toString('latin1', 0, 4) === 'ttcf' ? buf.readUInt32BE(12) : 0;
        const nm = namesOf(buf, offset);
        const family = nm[16] || nm[1], sub = nm[17] || nm[2] || '';
        if (!family) continue;
        const idx = files.push(abs) - 1;
        faces.push({ family, ...styleOf(buf, offset, sub), idx, ext: path.extname(f).slice(1).toLowerCase() });
        // Office documents also name faces by their legacy family ("Calibri Light", "Aptos Black"), so register that too.
        if (nm[16] && nm[1] && nm[1] !== nm[16]) faces.push({ family: nm[1], weight: '1 1000', italic: /italic/i.test(nm[2] || ''), idx, ext: path.extname(f).slice(1).toLowerCase() });
      } catch {}
    }
  }
  const fmt = { ttf: 'truetype', otf: 'opentype', ttc: 'truetype' };
  // No local(): it matches by full name, so "Calibri" would find the regular face even for bold.
  const css = faces.map(f => `@font-face{font-family:"${f.family.replace(/"/g, '')}";src:url("/officefont/${f.idx}.${f.ext}") format("${fmt[f.ext]}");font-weight:${f.weight};font-style:${f.italic ? 'italic' : 'normal'};font-display:block}`).join('\n');
  cache = { files, css };
  return cache;
}

function serve(p) {
  if (p === '/officefonts.css') return new Response(scan().css, { headers: { 'Content-Type': 'text/css; charset=utf-8' } });
  const m = /^\/officefont\/(\d+)\.(ttf|otf|ttc)$/.exec(p);
  const abs = m && scan().files[+m[1]];
  if (!abs) return new Response('Not found', { status: 404 });
  return new Response(fs.readFileSync(abs), { headers: { 'Content-Type': 'font/' + (m[2] === 'otf' ? 'otf' : 'ttf'), 'Cache-Control': 'max-age=86400' } });
}

module.exports = { serve };
