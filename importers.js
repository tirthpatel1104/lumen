'use strict';
/* WebPresenter importers: PowerPoint (.pptx), Photoshop (.psd) and image sequences become presentations, props or media. */

const loadScript = (() => {
  const cache = {};
  return src => (cache[src] ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src;
    s.onload = res; s.onerror = () => { delete cache[src]; rej(new Error('could not load ' + src)); };
    document.head.append(s);
  }));
})();
const extOf = f => (f.name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
const baseName = f => f.name.replace(/\.[^.]+$/, '');
const canvasBlob = c => new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('image too large'))), 'image/png'));
async function storeBlob(blob) { const id = uid(); await DB.put(id, blob); return id; }
function busy(msg) {
  const t = h('div', { class: 'toast busy' }, msg); document.body.append(t);
  return { set: m => (t.textContent = m), done: () => t.remove() };
}
const nextFrame = () => new Promise(r => setTimeout(r, 0));
function blankSlide(elements, extra = {}) {
  return { id: uid(), groupId: null, label: '', elements, bg: null, notes: '', disabled: false, autoAdvance: 0, mediaCue: null, transition: null, ...extra };
}
// Every font a slide uses, including each run of PowerPoint text ("Overpass SemiBold" → Overpass).
const fontsOf = els => els.filter(e => e.type === 'text').flatMap(e => [e.font, ...(e.paras || []).flatMap(p => p.runs.flatMap(r => [r.f && fontFace(r.f).family, r.f2]))]).filter(Boolean);
// Refresh from PowerPoint: the new slides take the place of the old ones. What was set up in Lumen stays —
// the presentation's name, its place in playlists, and per slide (by position) its Cue To, group, label,
// media cue and whether it's hidden.
function replaceSlides(p, slides) {
  const old = p.slides;
  slides.forEach((s, i) => {
    const o = old[i]; if (!o) return;
    s.id = o.id; // the live slide and anything pointing at it stay put
    for (const k of ['cueTo', 'groupId', 'label', 'mediaCue', 'disabled']) if (o[k] != null && s[k] == null) s[k] = o[k];
  });
  rememberFonts(slides.flatMap(s => fontsOf(s.elements)));
  p.slides = slides;
  if (live.presId === p.id) live.seq = Math.max(0, Math.min(live.seq, seqOf(p).length - 1));
  commit(); renderAll(); broadcast();
  return p;
}
async function refreshFromPowerPoint(p) {
  if (!desktopOnly()) return;
  if (!p?.source?.path) return toast('Lumen doesn’t know where this PowerPoint is. Import it once more and Refresh will work from then on.');
  const b = busy('Refreshing ' + p.name + ' from PowerPoint…');
  try {
    const r = await lumen.sourceRead(p.source.path).catch(() => null);
    if (!r) return toast(`Can’t find “${p.source.path.split('/').pop()}” — has it been moved, renamed or deleted? Import it again.`);
    b.done();
    await importPptx(new File([r.data], r.name), { into: p, source: p.source.path, mtime: r.mtime });
  } finally { b.done(); }
}
function addImportedPres(name, slides, category) {
  rememberFonts(slides.flatMap(s => fontsOf(s.elements)));
  const p = { id: uid(), name, category, groups: [], slides, arrangements: [], activeArr: null, loop: false, themeId: data.settings.defaultTheme };
  data.presentations[p.id] = p;
  commit(); if (ui.mode !== 'show') ui.mode = 'show'; openPres(p.id); renderAll();
  return p;
}
const imageEl = (box, mediaId, extra = {}) => ({ id: uid(), type: 'image', x: Math.round(box.x), y: Math.round(box.y), w: Math.max(1, Math.round(box.w)), h: Math.max(1, Math.round(box.h)), mediaId, fit: 'fill', opacity: 1, embedded: true, ...extra });
function scaleCanvas(c, f) {
  if (f >= 1) return c;
  const o = document.createElement('canvas');
  o.width = Math.max(1, Math.round(c.width * f)); o.height = Math.max(1, Math.round(c.height * f));
  const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, o.width, o.height);
  return o;
}

// Routes dropped or picked files to the right importer; returns the files it did not handle.
async function importAny(files, { psdMode } = {}) {
  const rest = [];
  for (const f of files) {
    const e = extOf(f);
    try {
      if (e === 'pptx' || e === 'ppsx') {
        const src = lumen?.pathForFile?.(f) || null, st = src ? await lumen.sourceStat(src).catch(() => null) : null;
        await importPptx(f, { source: src, mtime: st?.mtime });
      }
      else if (e === 'html' || e === 'htm') await importHtmlDeck(lumen.pathForFile?.(f));
      else if (e === 'psd' || e === 'psb') await importPsd(f, psdMode);
      else if (e === 'ppt' || e === 'pps') toast(`${f.name}: open it in PowerPoint and Save As .pptx first`);
      else if (e === 'key') toast(`${f.name}: in Keynote choose File → Export To → PowerPoint, then import the .pptx`);
      else rest.push(f);
    } catch (err) { console.error(err); toast(`Could not import ${f.name}: ${err.message}`); }
  }
  return rest;
}
function importMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, [
    { label: 'PowerPoint (.pptx)…', onClick: () => pickFiles('.pptx,.ppsx', importAny) },
    { label: 'HTML Slides (.html)…', onClick: async () => { if (!desktopOnly()) return; const src = await lumen.pickDeck(); if (src) importHtmlDeck(src).catch(err => toast('Could not import: ' + err.message)); } },
    { label: 'Photoshop (.psd)…', onClick: () => pickFiles('.psd,.psb', importAny) },
    { label: 'Images as Slides…', onClick: () => pickFiles('image/*', importImagesAsSlides) },
    { label: 'Lyrics (.txt)…', onClick: () => importText() },
  ]);
}
// Files dropped on the Library become presentations.
function wireImportDrops() {
  const side = $('#sidebar');
  side.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); side.classList.add('bin-drop'); } });
  side.addEventListener('dragleave', e => { if (!side.contains(e.relatedTarget)) side.classList.remove('bin-drop'); });
  side.addEventListener('drop', async e => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault(); side.classList.remove('bin-drop');
    const rest = await importAny([...e.dataTransfer.files], { psdMode: 'layers' });
    if (rest.some(f => f.type.startsWith('image/'))) importImagesAsSlides(rest);
    else if (rest.length) toast('Drop .pptx, .psd or image files here');
  });
}

// ---------- Images as slides (e.g. slides exported from PowerPoint, Keynote or Canva) ----------
async function importImagesAsSlides(files) {
  files = files.filter(f => f.type.startsWith('image/') && !/^ps[db]$/.test(extOf(f))).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!files.length) return;
  const v = await ask(`Make a presentation from ${files.length} image${files.length > 1 ? 's' : ''}`, [
    { key: 'n', label: 'Name', value: baseName(files[0]).replace(/[\s_.-]*\d+$/, '') || 'Imported Slides' },
    { key: 'fit', label: 'Picture', type: 'select', value: 'contain', options: [{ value: 'contain', label: 'Fit inside the slide' }, { value: 'cover', label: 'Fill the slide (crop edges)' }] },
  ], 'Create');
  if (!v) return;
  const b = busy('Importing images…');
  try {
    const slides = [];
    for (const [i, f] of files.entries()) {
      b.set(`Importing image ${i + 1} of ${files.length}…`);
      slides.push(blankSlide([imageEl({ x: 0, y: 0, w: W, h: H }, await storeBlob(f), { fit: v.fit })], { bg: '#000000', label: '' }));
    }
    addImportedPres(v.n || 'Imported Slides', slides, 'Images');
    toast(`Created “${v.n}” with ${slides.length} slides`);
  } finally { b.done(); }
}

// ---------- Photoshop ----------
function psdComposite(psd) {
  if (psd.canvas) return psd.canvas;
  const c = document.createElement('canvas'); c.width = psd.width; c.height = psd.height;
  const g = c.getContext('2d');
  const draw = (layers, op) => {
    for (const l of layers || []) {
      if (l.hidden) continue;
      const o = op * (l.opacity ?? 1);
      if (l.children) draw(l.children, o);
      else if (l.canvas) { g.globalAlpha = o; g.drawImage(maskedCanvas(l), l.left || 0, l.top || 0); }
    }
  };
  draw(psd.children, 1);
  return c;
}
// Applies a layer's pixel mask (grey = partial reveal) to its pixels.
function maskedCanvas(l) {
  const m = l.mask, c = l.canvas;
  if (!m?.canvas || m.disabled || !c) return c;
  const w = c.width, hh = c.height;
  const mc = document.createElement('canvas'); mc.width = w; mc.height = hh;
  const mg = mc.getContext('2d');
  mg.fillStyle = `rgba(0,0,0,${(m.defaultColor ?? 0) / 255})`; mg.fillRect(0, 0, w, hh);
  const md = m.canvas.getContext('2d').getImageData(0, 0, m.canvas.width, m.canvas.height);
  for (let i = 0; i < md.data.length; i += 4) { md.data[i + 3] = md.data[i]; md.data[i] = md.data[i + 1] = md.data[i + 2] = 0; }
  const dx = (m.left || 0) - (l.left || 0), dy = (m.top || 0) - (l.top || 0);
  mg.clearRect(dx, dy, m.canvas.width, m.canvas.height);
  const tmp = document.createElement('canvas'); tmp.width = m.canvas.width; tmp.height = m.canvas.height; tmp.getContext('2d').putImageData(md, 0, 0);
  mg.drawImage(tmp, dx, dy);
  const out = document.createElement('canvas'); out.width = w; out.height = hh;
  const g = out.getContext('2d'); g.drawImage(c, 0, 0); g.globalCompositeOperation = 'destination-in'; g.drawImage(mc, 0, 0);
  return out;
}
function psdTextEl(l, box, s, opacity) {
  const t = l.text, st = t.style || {}, ps = t.paragraphStyle || {};
  const tr = t.transform || [1, 0, 0, 1, 0, 0];
  const size = Math.max(8, Math.round((st.fontSize || 24) * (Math.hypot(tr[2], tr[3]) || 1) * s));
  const fc = st.fillColor;
  const color = fc && 'r' in fc ? '#' + [fc.r, fc.g, fc.b].map(x => Math.round(clamp(x, 0, 255)).toString(16).padStart(2, '0')).join('') : '#ffffff';
  const ps2 = st.font?.name || 'Helvetica';
  // PostScript names like "MyriadPro-Bold", "BebasNeueBold" or "ArialMT" → a CSS family name.
  const family = ps2.split('-')[0].replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/(\s(Regular|Bold|Light|Medium|Black|Heavy|Book|Thin|Semi\s?Bold|Extra\s?Bold|Italic|Oblique))+$/i, '').replace(/\s?(MT|PS|Std)$/, '').trim() || 'Helvetica Neue';
  const align = { center: 'center', right: 'right' }[ps.justification] || 'left';
  const el = textElFromTheme(String(t.text || '').replace(/\r\n?/g, '\n').replace(/\n+$/, ''), baseTheme({
    font: family, size, color, align, valign: 'top', lineHeight: 1.15, shadow: false,
    bold: /bold|black|heavy|semibold/i.test(ps2) || !!st.fauxBold, italic: /italic|oblique/i.test(ps2) || !!st.fauxItalic, uppercase: st.fontCaps === 2,
  }));
  // Photoshop's layer bounds hug the glyphs; give the box headroom so autofit doesn't shrink the line.
  const padX = Math.round(size * 0.6);
  Object.assign(el, { x: Math.round(box.x - (align === 'left' ? 4 : align === 'right' ? padX : padX / 2)), y: Math.round(box.y - size * 0.25), w: Math.round(box.w + padX + 4), h: Math.round(box.h + size * 0.5), padding: 0, opacity, tracking: Math.round((st.tracking || 0) / 1000 * size) });
  // Rotated text (e.g. vertical side-screen labels): the layer bounds are the rotated box, so unrotate around its centre.
  const rot = Math.round(Math.atan2(tr[1], tr[0]) * 180 / Math.PI);
  if (rot) {
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2, quarter = Math.abs(Math.abs(rot) - 90) < 20;
    const w = (quarter ? box.h : box.w) + padX, hh = (quarter ? box.w : box.h) + size * 0.5;
    Object.assign(el, { x: Math.round(cx - w / 2), y: Math.round(cy - hh / 2), w: Math.round(w), h: Math.round(hh), rot });
  }
  return el;
}

async function importPsd(file, defMode = 'layers') {
  const v = await ask(`Import “${file.name}”`, [
    { key: 'mode', label: 'Import as', type: 'select', value: defMode, options: [
      { value: 'layers', label: 'New presentation — each layer can be moved and edited' },
      { value: 'flat', label: 'New presentation — one flattened picture' },
      { value: 'prop', label: 'Prop (overlay such as a lower third) — layers kept' },
      { value: 'media', label: 'Media bin — flattened background' },
    ] },
    { key: 'text', label: 'Photoshop text layers', type: 'select', value: 'text', options: [
      { value: 'text', label: 'Make them editable text' },
      { value: 'image', label: 'Keep them as pictures (exact look)' },
    ] },
  ], 'Import');
  if (!v) return;
  const b = busy('Reading ' + file.name + '…');
  try {
    await loadScript('vendor/ag-psd.js');
    await nextFrame();
    const psd = agPsd.readPsd(await file.arrayBuffer(), { skipThumbnail: true });
    const s = Math.min(W / psd.width, H / psd.height), offX = (W - psd.width * s) / 2, offY = (H - psd.height * s) / 2;
    const name = baseName(file);
    const fullBox = { x: offX, y: offY, w: psd.width * s, h: psd.height * s };

    if (v.mode === 'flat' || v.mode === 'media') {
      b.set('Flattening…'); await nextFrame();
      const id = await storeBlob(await canvasBlob(scaleCanvas(psdComposite(psd), Math.min(1, s * 2))));
      if (v.mode === 'media') { data.media.push({ id, name, type: 'image', fit: 'contain' }); commit(); ui.binTab = 'media'; renderAll(); toast(`Added “${name}” to the Media bin`); return; }
      addImportedPres(name, [blankSlide([imageEl(fullBox, id)], { bg: '#000000' })], 'Photoshop');
      return;
    }

    const els = [];
    let n = 0, styled = 0;
    const hasStyles = l => l.effects && !l.effects.disabled && Object.values(l.effects).some(v => (Array.isArray(v) ? v : [v]).some(x => x?.enabled));
    const walk = async (layers, op) => {
      for (const l of layers || []) {
        if (l.hidden) continue;
        const o = op * (l.opacity ?? 1);
        if (l.children) { await walk(l.children, o); continue; }
        if (v.mode === 'prop' && /^background$/i.test(l.name || '') && l === psd.children?.[0]) continue;
        const box = { x: offX + (l.left || 0) * s, y: offY + (l.top || 0) * s, w: ((l.right || 0) - (l.left || 0)) * s, h: ((l.bottom || 0) - (l.top || 0)) * s };
        if (l.text && v.text === 'text' && String(l.text.text || '').trim()) { els.push(psdTextEl(l, box, s, o)); continue; }
        if (!l.canvas?.width || !l.canvas.height) continue;
        if (hasStyles(l)) styled++;
        b.set(`Converting layer ${++n}: ${l.name || ''}`); await nextFrame();
        els.push(imageEl(box, await storeBlob(await canvasBlob(scaleCanvas(maskedCanvas(l), Math.min(1, s * 1.5)))), { opacity: o, name: l.name || '' }));
      }
    };
    await walk(psd.children, 1);
    if (!els.length) {
      const id = await storeBlob(await canvasBlob(scaleCanvas(psdComposite(psd), Math.min(1, s * 2))));
      els.push(imageEl(fullBox, id));
    }
    if (v.mode === 'prop') {
      rememberFonts(fontsOf(els));
      data.props.push({ id: uid(), name, elements: els });
      commit(); ui.binTab = 'props'; if (ui.mode !== 'show') ui.mode = 'show'; renderAll();
      toast(`Added prop “${name}” with ${els.length} layers`);
    } else {
      addImportedPres(name, [blankSlide(els, { bg: '#000000' })], 'Photoshop');
      toast(`Imported ${els.length} layers from ${file.name}`);
    }
    if (styled) setTimeout(() => toast(`${styled} layer${styled > 1 ? 's use' : ' uses'} Photoshop layer styles (shadow, glow, overlay), shown without them — import “flattened” for the exact look`), 2300);
  } finally { b.done(); }
}

// ---------- HTML slide decks ----------
// The deck is copied into Lumen and plays live in the output (with its own animations); each slide also gets a
// photographed thumbnail, which the slide grid, stage display, phones and presenter links use.
let deckProgressWired = false, deckBusy = null;
async function importHtmlDeck(src, existing = null) {
  if (!desktop) return toast('HTML slides need the Lumen desktop app');
  if (!src) return toast('Drop the .html file from Finder, or use Import › HTML Slides');
  if (!deckProgressWired) { deckProgressWired = true; lumen.onDeckProgress(({ i, n }) => deckBusy?.set(`Reading HTML slides… slide ${i + 1} of ${n}`)); }
  const b = deckBusy = busy('Opening HTML slides…');
  try {
    const r = await lumen.importDeck(src, existing?.htmlDeck?.id || null);
    const slides = [];
    for (const [i, sl] of r.slides.entries()) {
      const id = await storeBlob(new Blob([r.thumbs[i]], { type: 'image/jpeg' }));
      const old = existing?.slides.find(x => x.html?.index === i);
      slides.push(blankSlide([imageEl({ x: 0, y: 0, w: W, h: H }, id, { fit: 'contain', name: 'HTML slide ' + (i + 1) })], {
        id: old?.id || uid(), label: sl.title || '', notes: sl.notes || old?.notes || '', groupId: old?.groupId || null,
        html: { deck: r.id, entry: r.entry, index: i, steps: sl.steps || 0, videos: sl.videos || 0 } }));
    }
    let p;
    if (existing) {
      existing.slides = slides; existing.htmlDeck = { id: r.id, entry: r.entry, src }; existing.arrangements = []; existing.activeArr = null;
      p = existing; commit(); renderAll();
      toast(`Reloaded ${slides.length} HTML slides`);
    } else {
      p = addImportedPres(r.name, slides, 'HTML');
      p.htmlDeck = { id: r.id, entry: r.entry, src }; commit();
      const steps = r.slides.reduce((n, x) => n + (x.steps || 0), 0);
      toast(`Imported ${slides.length} HTML slides` + (steps ? ` with ${steps} build step${steps === 1 ? '' : 's'}` : ''));
    }
    return p;
  } finally { b.done(); deckBusy = null; }
}
