'use strict';
/* Lumen: Edit mode, Reflow mode, and toolbar dialogs (Themes, Arrangements, Settings). */

// ---------- Edit mode ----------
// The editor edits either a slide of the current presentation or a prop (ui.editProp).
const editTarget = () => {
  if (ui.editProp) return data.props.find(p => p.id === ui.editProp) || null;
  const p = curPres(); return p ? p.slides[ui.selSlide] || p.slides[0] : null;
};
const selEl = () => editTarget()?.elements.find(e => e.id === ui.selEl) || null;
let ed = {};

function editProp(pr) { if (pr.kind === 'l3') return editL3(pr); ui.editProp = pr.id; ui.selEl = null; ui.mode = 'edit'; renderAll(); }

function renderEditor() {
  const body = $('#center-body'); clearNode(body);
  const p = curPres();
  if (!ui.editProp && !p) { body.append(h('div', { class: 'empty' }, 'Select a presentation to edit.')); return; }
  const thumbs = h('div', { class: 'ed-slides' });
  const stage = h('div', { class: 'ed-stage' });
  const screen = h('div', { class: 'ed-screen' });
  stage.append(screen);
  const add = (type, label) => h('button', { class: 'small-btn', onclick: () => addElement(type) }, icon(type), ' ', label);
  const tools = h('div', { class: 'ed-tools' },
    add('text', 'Text'), add('shape', 'Shape'), add('image', 'Picture…'),
    h('span', { class: 'spacer' }),
    ui.editProp ? h('span', { style: { color: 'var(--live)' } }, 'Editing prop: ' + editTarget()?.name) : null,
    ui.editProp ? h('button', { class: 'small-btn primary', onclick: () => { ui.editProp = null; ui.selEl = null; setMode('show'); } }, 'Done') : null,
    h('span', { style: { color: 'var(--faint)' } }, 'Double-click text to edit · drag to move · arrows nudge (⇧ ×10) · drop or paste PNGs onto the slide'));
  const main = h('div', { class: 'ed-main' }, tools, stage);
  const insp = h('div', { class: 'inspector' });
  body.append(h('div', { class: 'editor' }, thumbs, main, insp));
  ed = { thumbs, screen, stage, insp, canvas: makeScreen(screen) };
  stage._onResize = r => {
    const w = Math.max(100, Math.min(r.width - 48, (r.height - 48) * 16 / 9));
    screen.style.width = w + 'px'; screen.style.height = w * 9 / 16 + 'px';
  };
  RO.observe(stage);
  ed.canvas.addEventListener('pointerdown', edPointerDown);
  wireEditorImageDrops(stage);
  renderEdThumbs(); renderEdCanvas(); renderInspector();
}
function renderEdThumbs() {
  const box = ed.thumbs; if (!box) return; clearNode(box);
  if (ui.editProp) {
    data.props.forEach(pr => {
      const t = h('div', { class: 'tile' + (pr.id === ui.editProp ? ' selected' : '') });
      const th = h('div', { class: 'thumb' }); const c = makeScreen(th); renderProp(c, pr, { still: true });
      t.append(th, h('div', { class: 'tile-label', style: { background: '#7a2e55' } }, h('span', { class: 'gname' }, pr.name)));
      t.onclick = () => { if (pr.kind === 'l3') return editL3(pr); ui.editProp = pr.id; ui.selEl = null; renderEditor(); };
      box.append(t);
    });
    return;
  }
  const p = curPres();
  p.slides.forEach((s, si) => {
    const t = slideTile(p, si, si, { compact: true });
    t.draggable = false;
    t.onclick = () => { ui.selSlide = si; ui.selEl = null; renderEdThumbs(); renderEdCanvas(); renderInspector(); };
    t.oncontextmenu = e => { e.preventDefault(); slideMenu(e, p, si); };
    box.append(t);
  });
  const add = h('div', { class: 'add-tile' }, '+');
  add.onclick = () => { p.slides.splice(ui.selSlide + 1, 0, newSlide('', themeById(p.themeId), p.slides[ui.selSlide]?.groupId)); ui.selSlide++; commit(); renderEditor(); };
  box.append(add);
  box.querySelector('.tile.selected')?.scrollIntoView({ block: 'nearest' });
}
function renderEdCanvas() {
  const c = ed.canvas, s = editTarget(); if (!c || !s) return;
  c.innerHTML = '';
  if (!ui.editProp && s.mediaCue) { const m = data.media.find(x => x.id === s.mediaCue); if (m) c.append(mediaNode(m, { play: false })); }
  if (s.bg) c.append(h('div', { class: 'media-fill', style: { background: s.bg } }));
  for (const el of s.elements) {
    const n = elNode(el, { editor: true });
    if (el.id === ui.selEl) { n.classList.add('sel'); for (const d of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) n.append(h('div', { class: 'handle', 'data-dir': d })); }
    c.append(n);
  }
}
let liveRaf = 0;
function edChanged() {
  renderEdCanvas();
  const s = editTarget();
  if (!liveRaf && (s?.id === live.slideId || live.props.includes(s?.id))) liveRaf = requestAnimationFrame(() => { liveRaf = 0; broadcast(); });
}
function edCommit() { commit(); renderEdThumbs(); broadcast(); }

function addElement(type) {
  const s = editTarget(); if (!s) return;
  const th = themeById(curPres()?.themeId || data.settings.defaultTheme);
  let el;
  if (type === 'text') el = { ...textElFromTheme('New text', th), x: 460, y: 390, w: 1000, h: 300 };
  else if (type === 'shape') el = { id: uid(), type: 'shape', x: 660, y: 340, w: 600, h: 400, fill: '#2f6fdb', fillAlpha: 1, radius: 0, opacity: 1 };
  else return pickFiles('image/png,image/jpeg,image/gif,image/webp,image/svg+xml,.png,.jpg,.jpeg,.gif,.webp,.svg', files => addImageFiles(files));
  s.elements.push(el); ui.selEl = el.id; edCommit(); renderEdCanvas(); renderInspector();
}

// ---------- Pictures on slides (PNG overlays) ----------
// Pictures are stored with the presentation and keep their transparency, so a PNG overlay sits on top of whatever
// video is playing from the Media bin (slides have no background unless you give them one).
const IMG_FILE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;
const isImageFile = f => /^image\//.test(f.type) || IMG_FILE.test(f.name || '');
function imageSize(f) {
  return new Promise(res => {
    const u = URL.createObjectURL(f), im = new Image();
    im.onload = () => { res({ w: im.naturalWidth || 800, h: im.naturalHeight || 600 }); URL.revokeObjectURL(u); };
    im.onerror = () => { res({ w: 800, h: 600 }); URL.revokeObjectURL(u); };
    im.src = u;
  });
}
// The size a picture shows at: its own pixels on the real output (a 1920 × 1080 PNG fills a 1080p screen,
// a 3840 × 2160 one fills a 4K screen), never bigger than the slide.
function placedSize(sz) {
  const f = Math.min(W / outputSize().w, W / sz.w, H / sz.h);
  return { w: Math.max(1, Math.round(sz.w * f)), h: Math.max(1, Math.round(sz.h * f)) };
}
async function addImageFiles(files, at = null) {
  const s = editTarget(); if (!s) return;
  const imgs = files.filter(isImageFile);
  if (!imgs.length) return toast('Choose a picture: PNG, JPG, GIF, WebP or SVG');
  let n = 0;
  for (const f of imgs) {
    try {
      const { w, h: hh } = placedSize(await imageSize(f));
      const cx = at ? at.x + n * 30 : W / 2 + n * 30, cy = at ? at.y + n * 30 : H / 2 + n * 30;
      const el = { id: uid(), type: 'image', x: Math.round(clamp(cx - w / 2, 0, W - w)), y: Math.round(clamp(cy - hh / 2, 0, H - hh)), w, h: hh,
        mediaId: await storeBlob(f), fit: 'contain', opacity: 1, embedded: true, name: f.name || 'Pasted picture' };
      s.elements.push(el); ui.selEl = el.id; n++;
    } catch (e) { toast('Could not add ' + (f.name || 'that picture') + ': ' + e.message); }
  }
  if (!n) return;
  edCommit(); renderEdCanvas(); renderInspector();
  if (s.bg && imgs.some(f => /png|gif|webp|svg/i.test(f.type || f.name))) toast('Tip: this slide has a background colour. Turn off Background in the inspector to see your video behind the picture.');
}
async function replaceImage(el) {
  pickFiles('image/*,.png,.jpg,.jpeg,.gif,.webp,.svg', async ([f]) => {
    if (!f || !isImageFile(f)) return;
    const sz = await imageSize(f), cx = el.x + el.w / 2, cy = el.y + el.h / 2;
    // Keep the box's width and centre, take the new picture's shape.
    el.h = Math.round(el.w * sz.h / sz.w); el.x = Math.round(cx - el.w / 2); el.y = Math.round(cy - el.h / 2);
    Object.assign(el, { mediaId: await storeBlob(f), embedded: true, name: f.name });
    edCommit(); renderEdCanvas(); renderInspector();
  });
}
async function imageNaturalSize(el) {
  const u = await mediaURL(el.mediaId); if (!u) return null;
  return new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res(null); im.src = u; });
}
// Drop pictures onto the slide being edited, or paste one (⌘V).
function wireEditorImageDrops(stage) {
  stage.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; stage.classList.add('ed-drop'); } });
  stage.addEventListener('dragleave', e => { if (!stage.contains(e.relatedTarget)) stage.classList.remove('ed-drop'); });
  stage.addEventListener('drop', e => {
    const files = [...(e.dataTransfer?.files || [])];
    stage.classList.remove('ed-drop');
    if (!files.length) return;
    e.preventDefault(); e.stopPropagation();
    const r = ed.canvas.getBoundingClientRect(), k = ed.canvas._scale || 1;
    addImageFiles(files, { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k });
  });
}
document.addEventListener('paste', e => {
  if (ui.mode !== 'edit' || !ed?.canvas?.isConnected) return;
  const t = document.activeElement;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  const files = [...(e.clipboardData?.files || [])].filter(isImageFile);
  if (!files.length) return;
  e.preventDefault();
  addImageFiles(files);
});
function edPointerDown(e) {
  const s = editTarget(); if (!s) return;
  const node = e.target.closest('.el'), hd = e.target.closest('.handle');
  if (node && node.querySelector('[contenteditable=true]')) return;
  if (!node) { if (ui.selEl) { ui.selEl = null; renderEdCanvas(); renderInspector(); } return; }
  const el = s.elements.find(x => x.id === node.dataset.id); if (!el) return;
  if (e.detail >= 2 && el.type === 'text') return startTextEdit(el);
  e.preventDefault();
  if (ui.selEl !== el.id) { ui.selEl = el.id; renderEdCanvas(); renderInspector(); }
  const scale = ed.canvas._scale, dir = hd?.dataset.dir;
  const st = { x: e.clientX, y: e.clientY, ox: el.x, oy: el.y, ow: el.w, oh: el.h };
  let moved = false;
  const guides = [];
  const move = ev => {
    const dx = (ev.clientX - st.x) / scale, dy = (ev.clientY - st.y) / scale;
    if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
    guides.forEach(g => g.remove()); guides.length = 0;
    if (!dir) {
      el.x = Math.round(st.ox + dx); el.y = Math.round(st.oy + dy);
      if (!ev.altKey) { // snap to canvas center lines
        if (Math.abs(el.x + el.w / 2 - W / 2) < 12) { el.x = Math.round(W / 2 - el.w / 2); guides.push(h('div', { class: 'guide', style: { left: W / 2 - 1 + 'px', top: 0, width: '2px', height: H + 'px' } })); }
        if (Math.abs(el.y + el.h / 2 - H / 2) < 12) { el.y = Math.round(H / 2 - el.h / 2); guides.push(h('div', { class: 'guide', style: { top: H / 2 - 1 + 'px', left: 0, height: '2px', width: W + 'px' } })); }
      }
    } else {
      if (dir.includes('e')) el.w = Math.max(20, Math.round(st.ow + dx));
      if (dir.includes('s')) el.h = Math.max(20, Math.round(st.oh + dy));
      if (dir.includes('w')) { const w = Math.max(20, Math.round(st.ow - dx)); el.x = st.ox + st.ow - w; el.w = w; }
      if (dir.includes('n')) { const hh = Math.max(20, Math.round(st.oh - dy)); el.y = st.oy + st.oh - hh; el.h = hh; }
    }
    const n = ed.canvas.querySelector(`[data-id="${el.id}"]`);
    if (n) Object.assign(n.style, { left: el.x + 'px', top: el.y + 'px', width: el.w + 'px', height: el.h + 'px' });
    guides.forEach(g => ed.canvas.append(g));
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    guides.forEach(g => g.remove());
    if (moved) { edChanged(); edCommit(); renderInspector(); }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up, { once: true });
}
function startTextEdit(el) {
  const n = ed.canvas.querySelector(`[data-id="${el.id}"] .txt`); if (!n) return;
  n.textContent = el.text; n.style.fontSize = el.size + 'px';
  n.contentEditable = 'true'; n.focus();
  const r = document.createRange(); r.selectNodeContents(n); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  n.addEventListener('keydown', ev => { if (ev.key === 'Escape') n.blur(); ev.stopPropagation(); });
  n.addEventListener('blur', () => { el.text = n.innerText.replace(/\n$/, ''); n.contentEditable = 'false'; edCommit(); renderEdCanvas(); renderInspector(); }, { once: true });
}
function editorKey(e) {
  const el = selEl(), s = editTarget();
  if (!el) return;
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); s.elements = s.elements.filter(x => x !== el); ui.selEl = null;
    if (s.builds) s.builds = s.builds.map(b => ({ ...b, els: b.els.filter(id => id !== el.id) })).filter(b => b.els.length); edCommit(); renderEdCanvas(); renderInspector(); return; }
  if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); const c = { ...clone(el), id: uid(), x: el.x + 30, y: el.y + 30 }; s.elements.push(c); ui.selEl = c.id; edCommit(); renderEdCanvas(); renderInspector(); return; }
  if (e.key === 'Enter' && el.type === 'text') { e.preventDefault(); startTextEdit(el); return; }
  const d = e.shiftKey ? 10 : 1;
  const mv = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
  if (mv) { e.preventDefault(); el.x += mv[0]; el.y += mv[1]; edChanged(); clearTimeout(ed.nudgeT); ed.nudgeT = setTimeout(() => { edCommit(); renderInspector(); }, 400); }
}

// ---------- Inspector ----------
const irow = (label, ...inputs) => h('div', { class: 'irow' }, h('label', {}, label), inputs.length > 1 ? h('div', { class: 'inline' }, inputs) : inputs[0]);
function bindInput(inp, get, set, { live: liveUpdate = true } = {}) {
  const isChk = inp.type === 'checkbox';
  if (isChk) inp.checked = !!get(); else inp.value = get() ?? '';
  inp.addEventListener(isChk ? 'change' : 'input', () => { set(isChk ? inp.checked : inp.type === 'number' || inp.type === 'range' ? parseFloat(inp.value) || 0 : inp.value); if (liveUpdate) edChanged(); });
  inp.addEventListener('change', () => edCommit());
  return inp;
}
const numI = (o, k, attrs = {}) => bindInput(h('input', { type: 'number', ...attrs }), () => o[k], v => (o[k] = v));
const colorI = (o, k) => bindInput(h('input', { type: 'color' }), () => o[k] || '#ffffff', v => (o[k] = v));
const chkI = (o, k) => bindInput(h('input', { type: 'checkbox' }), () => o[k], v => (o[k] = v));
const rangeI = (o, k, min, max, step) => bindInput(h('input', { type: 'range', min, max, step }), () => o[k] ?? 1, v => (o[k] = v));
function selI(o, k, opts, after) {
  const s = h('select', {}, opts.map(([v, l]) => h('option', { value: v, selected: String(o[k] ?? '') === String(v) }, l)));
  s.onchange = () => { o[k] = s.value === '' ? null : s.value; edChanged(); edCommit(); after && after(); };
  return s;
}
function toggles(o, k, opts) {
  const g = h('div', { class: 'toggle-group' });
  for (const [v, l] of opts) {
    const b = h('button', { class: o[k] === v ? 'on' : '' }, l);
    b.onclick = () => { o[k] = v; $$('button', g).forEach(x => x.classList.toggle('on', x === b)); edChanged(); edCommit(); };
    g.append(b);
  }
  return g;
}
function flagToggles(o, keys) {
  const g = h('div', { class: 'toggle-group' });
  for (const [k, l, st] of keys) {
    const b = h('button', { class: o[k] ? 'on' : '', style: st }, l);
    b.onclick = () => { o[k] = !o[k]; b.classList.toggle('on', o[k]); edChanged(); edCommit(); };
    g.append(b);
  }
  return g;
}
function renderInspector() {
  const box = ed.insp; if (!box) return; box.innerHTML = '';
  const s = editTarget(); if (!s) return;
  const el = selEl();
  const sec = (title, ...rows) => h('div', { class: 'ins-sec' }, h('h4', {}, title), rows);
  if (el) {
    box.append(sec(el.type === 'text' ? 'Text Box' : el.type === 'shape' ? 'Shape' : el.type === 'video' ? 'Video' : 'Image',
      h('div', { class: 'xy' }, ...['x', 'y', 'w', 'h'].map(k => h('label', {}, k.toUpperCase(), numI(el, k)))),
      irow('Opacity', rangeI(el, 'opacity', 0, 1, 0.01)),
      irow('Rotation', numI(el, 'rot', { step: 1, min: -360, max: 360 })),
      h('div', { class: 'irow' }, h('label', {}, 'Arrange'), h('div', { class: 'inline' },
        h('button', { class: 'small-btn', onclick: () => { const i = s.elements.indexOf(el); if (i < s.elements.length - 1) { s.elements.splice(i, 1); s.elements.splice(i + 1, 0, el); edChanged(); edCommit(); } } }, 'Forward'),
        h('button', { class: 'small-btn', onclick: () => { const i = s.elements.indexOf(el); if (i > 0) { s.elements.splice(i, 1); s.elements.splice(i - 1, 0, el); edChanged(); edCommit(); } } }, 'Back'),
        h('button', { class: 'small-btn danger', onclick: () => editorKey({ key: 'Delete', preventDefault() {} }) }, 'Delete'))),
      h('div', { class: 'irow' }, h('label', {}, 'Align'), h('div', { class: 'inline' },
        h('button', { class: 'small-btn', onclick: () => { el.x = Math.round((W - el.w) / 2); edChanged(); edCommit(); renderInspector(); } }, 'Center H'),
        h('button', { class: 'small-btn', onclick: () => { el.y = Math.round((H - el.h) / 2); edChanged(); edCommit(); renderInspector(); } }, 'Center V'),
        h('button', { class: 'small-btn', onclick: () => { Object.assign(el, { x: 0, y: 0, w: W, h: H }); edChanged(); edCommit(); renderInspector(); } }, 'Fill')))));
    if (el.type === 'text') {
      const ta = h('textarea', { rows: 4 }); bindInput(ta, () => el.text, v => (el.text = v));
      box.append(sec('Content', ta, h('div', { style: { color: 'var(--faint)', fontSize: '10.5px' } }, 'Tokens: {clock} {date} {timer1} {timer:Name}')));
      box.append(sec('Font',
        irow('Family', selI(el, 'font', (FONTS.includes(el.font) ? FONTS : [el.font, ...FONTS]).map(f => [f, f]))),
        irow('Weight', selI(el, 'weight', [['', 'From Bold'], ['100', '100 Thin'], ['200', '200 Extra Light'], ['300', '300 Light'], ['400', '400 Regular'], ['500', '500 Medium'], ['600', '600 Semibold'], ['700', '700 Bold'], ['800', '800 Extra Bold'], ['900', '900 Black']])),
        irow('Size', numI(el, 'size', { min: 8, max: 600 }), h('label', { class: 'bar-field chk', title: 'Shrink text to fit box' }, chkI(el, 'autofit'), 'Fit')),
        irow('Color', colorI(el, 'color')),
        irow('Style', flagToggles(el, [['bold', 'B', { fontWeight: 700 }], ['italic', 'I', { fontStyle: 'italic' }], ['underline', 'U', { textDecoration: 'underline' }], ['uppercase', 'AA']])),
        irow('Align', toggles(el, 'align', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']])),
        irow('Vertical', toggles(el, 'valign', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']])),
        irow('Line height', numI(el, 'lineHeight', { step: 0.05, min: 0.5, max: 3 })),
        irow('Tracking', numI(el, 'tracking', { step: 1 })),
        irow('Padding', numI(el, 'padding', { min: 0 }))));
      box.append(sec('Effects',
        irow('Shadow', chkI(el, 'shadow')),
        irow('Outline', numI(el, 'outlineW', { min: 0, max: 20 }), colorI(el, 'outlineC')),
        irow('Fill', bindInput(h('input', { type: 'checkbox' }), () => !!el.fill, v => (el.fill = v ? el.fill || '#000000' : null)), colorI(el, 'fill')),
        irow('Fill opacity', rangeI(el, 'fillAlpha', 0, 1, 0.01)),
        irow('Corner radius', numI(el, 'radius', { min: 0 }))));
    } else if (el.type === 'shape') {
      box.append(sec('Fill', irow('Color', colorI(el, 'fill')), irow('Opacity', rangeI(el, 'fillAlpha', 0, 1, 0.01)), irow('Fade up', chkI(el, 'gradient')), irow('Radius', numI(el, 'radius', { min: 0 })),
        irow('Border', numI(el, 'borderW', { min: 0 }), colorI(el, 'borderC'))));
    } else if (el.type === 'video') {
      box.append(sec('Video', irow('Start', h('label', { class: 'bar-field chk' }, chkI(el, 'auto'), 'Automatically when the slide shows')),
        irow('Loop', chkI(el, 'loop')), irow('Volume', rangeI(el, 'vol', 0, 1, 0.05)),
        h('div', { class: 'hint-text' }, 'Control it live from the Slide Video panel on the right (play, pause, scrub, speed, restart, loop).')));
    } else if (el.type === 'image') {
      const srcs = data.media.filter(m => m.type === 'image').map(m => [m.id, m.name]);
      if (!srcs.some(([id]) => id === el.mediaId)) srcs.unshift([el.mediaId, el.name ? 'On this slide: ' + el.name : 'Picture on this slide']);
      box.append(sec('Image', irow('Source', selI(el, 'mediaId', srcs)),
        irow('Fit', selI(el, 'fit', [['contain', 'Fit'], ['cover', 'Fill'], ['fill', 'Stretch']])),
        h('div', { class: 'irow' }, h('label', {}, 'Picture'), h('div', { class: 'inline' },
          h('button', { class: 'small-btn', onclick: () => replaceImage(el) }, 'Replace…'),
          h('button', { class: 'small-btn', onclick: async () => { const sz = await imageNaturalSize(el); if (!sz) return; const cx = el.x + el.w / 2, cy = el.y + el.h / 2; Object.assign(el, placedSize(sz)); el.x = Math.round(cx - el.w / 2); el.y = Math.round(cy - el.h / 2); edChanged(); edCommit(); renderInspector(); } }, 'Actual Size'),
          h('button', { class: 'small-btn', onclick: () => { Object.assign(el, { x: 0, y: 0, w: W, h: H, fit: 'contain' }); edChanged(); edCommit(); renderInspector(); } }, 'Full Screen')))));
    }
  }
  if (ui.editProp) {
    const n = h('input', { type: 'text' }); bindInput(n, () => s.name, v => (s.name = v), { live: false });
    box.append(sec('Prop', irow('Name', n), irow('Live', h('button', { class: 'small-btn' + (live.props.includes(s.id) ? ' on' : ''), onclick: () => { toggleProp(s.id); renderInspector(); } }, live.props.includes(s.id) ? 'On air' : 'Off'))));
    return;
  }
  const p = curPres();
  const notes = h('textarea', { rows: 4, placeholder: 'Visible on the stage display' }); bindInput(notes, () => s.notes, v => (s.notes = v));
  const label = h('input', { type: 'text', placeholder: 'Overrides group name' }); bindInput(label, () => s.label, v => (s.label = v), { live: false });
  if (s.html) box.append(sec('HTML Slide', h('div', { class: 'hint-text' }, `Slide ${s.html.index + 1} of the HTML deck${s.html.steps ? `, with ${s.html.steps} build step${s.html.steps === 1 ? '' : 's'}` : ''}. It plays live from the HTML file with its own animations; the picture here is only its thumbnail. To change it, edit the HTML and choose Reload HTML Slides (right-click the presentation).`),
    p?.htmlDeck ? h('button', { class: 'small-btn', onclick: () => importHtmlDeck(p.htmlDeck.src, p).catch(err => toast('Could not reload: ' + err.message)) }, 'Reload HTML Slides') : null));
  box.append(sec('Slide',
    irow('Group', selI(s, 'groupId', [['', 'None'], ...p.groups.map(g => [g.id, g.name])], renderEdThumbs)),
    irow('Label', label),
    irow('Background', bindInput(h('input', { type: 'checkbox' }), () => !!s.bg, v => (s.bg = v ? s.bg || '#1d3557' : null)), bindInput(h('input', { type: 'color' }), () => (s.bg && s.bg.startsWith('#') ? s.bg : '#1d3557'), v => (s.bg = v))),
    irow('Media cue', selI(s, 'mediaCue', [['', 'None'], ...data.media.map(m => [m.id, m.name])], renderEdThumbs)),
    irow('Transition', selI(s, 'transition', [['', 'Default'], ...TRANSITIONS], renderInspector)),
    s.transition && TRANSITION_DIRS[s.transition] ? irow('Direction', selI(s, 'transitionDir', TRANSITION_DIRS[s.transition])) : null,
    s.transition === 'split' ? irow('Orientation', bindInput(h('select', {}, h('option', { value: 'horz' }, 'Horizontal'), h('option', { value: 'vert' }, 'Vertical')), () => s.transitionOpt?.orient || 'horz', v => (s.transitionOpt = { ...(s.transitionOpt || {}), orient: v }))) : null,
    s.transition && s.transition !== 'cut' ? irow('Duration', numI(s, 'transitionDur', { min: 0, max: 10, step: 0.1, placeholder: String(data.settings.transDur), title: 'Seconds (blank = default)' })) : null,
    irow('Auto-advance', numI(s, 'autoAdvance', { min: 0, step: 1, title: 'Seconds (0 = off)' })),
    irow('Disabled', chkI(s, 'disabled')),
    irow('Notes', notes)));
  box.append(animationSection(s, el));
  box.append(sec('Presentation', irow('Theme', h('button', { class: 'small-btn', onclick: () => openThemes() }, 'Choose Theme…')),
    irow('Groups', h('button', { class: 'small-btn', onclick: () => editGroups(p) }, 'Edit Groups…'))));
}

// ---------- Animations (builds) ----------
const BUILD_PRESETS = [
  ['in', 'Appear', {}, 0], ['in', 'Fade In', { opacity: 0 }], ['in', 'Fly In from Left', { from: 'l' }], ['in', 'Fly In from Right', { from: 'r' }],
  ['in', 'Fly In from Bottom', { from: 'b' }], ['in', 'Fly In from Top', { from: 't' }], ['in', 'Float In', { opacity: 0, dy: 60 }],
  ['in', 'Wipe In', { clip: 'wipe:r' }], ['in', 'Wipe Down', { clip: 'wipe:d' }], ['in', 'Split', { clip: 'split:h' }], ['in', 'Zoom In', { opacity: 0, scale: 0.3 }],
  ['out', 'Disappear', {}, 0], ['out', 'Fade Out', { opacity: 0 }], ['out', 'Fly Out to Left', { from: 'l' }], ['out', 'Fly Out to Right', { from: 'r' }],
  ['out', 'Zoom Out', { opacity: 0, scale: 0.3 }], ['emph', 'Pulse', { scale: 1.12 }], ['emph', 'Spin', { rot: 360 }, 1],
];
const elLabel = el => !el ? 'Missing' : el.type === 'text' ? '“' + (el.lines ? el.text.split('\n').filter((_, i) => el.lines.includes(i)).join(' ') : el.text).replace(/\s+/g, ' ').slice(0, 26) + '”' : el.type === 'image' ? (el.name || 'Picture') : 'Shape';
function animationSection(s, el) {
  const builds = s.builds || (s.builds = []);
  const rows = [];
  const add = h('select', {}, h('option', { value: '' }, el ? 'Add animation to selected…' : 'Select an element to animate it'),
    ...['in', 'out', 'emph'].map(k => h('optgroup', { label: { in: 'Entrance', out: 'Exit', emph: 'Emphasis' }[k] },
      BUILD_PRESETS.map((p, i) => p[0] === k ? h('option', { value: i }, p[1]) : null))));
  add.disabled = !el;
  add.onchange = () => {
    const [kind, name, fx, dur = 0.5] = BUILD_PRESETS[+add.value];
    builds.push({ id: uid(), els: [el.id], kind, name, fx: clone(fx), dur, delay: 0, step: buildSteps(s) + 1 });
    edCommit(); renderInspector();
  };
  rows.push(add);
  builds.forEach((b, i) => {
    const target = b.els.map(id => s.elements.find(e => e.id === id)).filter(Boolean);
    const step = h('input', { type: 'number', min: '0', step: '1', title: 'Click number (0 = as the slide appears)', class: 'b-step' }); step.value = b.step || 0;
    step.onchange = () => { b.step = Math.max(0, parseInt(step.value) || 0); edCommit(); };
    const dur = h('input', { type: 'number', min: '0', step: '0.1', title: 'Duration (s)', class: 'b-num' }); dur.value = b.dur;
    dur.onchange = () => { b.dur = Math.max(0, parseFloat(dur.value) || 0); edCommit(); };
    const delay = h('input', { type: 'number', min: '0', step: '0.1', title: 'Delay after the click (s)', class: 'b-num' }); delay.value = b.delay || 0;
    delay.onchange = () => { b.delay = Math.max(0, parseFloat(delay.value) || 0); edCommit(); };
    const name = h('button', { class: 'b-name ' + b.kind, title: 'Select the animated element', onclick: () => { ui.selEl = b.els[0]; renderEdCanvas(); renderInspector(); } },
      h('b', {}, b.name), ' ', h('span', {}, elLabel(target[0]) + (target.length > 1 ? ` +${target.length - 1}` : '')));
    const del = h('button', { class: 'icon-btn', html: I.trash, title: 'Remove animation', onclick: () => { builds.splice(i, 1); edCommit(); renderInspector(); } });
    rows.push(h('div', { class: 'b-item' + (el && b.els.includes(el.id) ? ' sel' : '') },
      h('div', { class: 'b-top' }, name, del),
      h('div', { class: 'b-meta' }, h('label', {}, 'Click', step), h('label', {}, 'Duration', dur), h('label', {}, 'Delay', delay))));
  });
  if (!builds.length) rows.push(h('div', { style: { color: 'var(--faint)', fontSize: '10.5px' } }, 'Click 0 plays as the slide appears; each higher number waits for another click (→ / Space).'));
  return h('div', { class: 'ins-sec' }, h('h4', {}, 'Animations' + (builds.length ? ` · ${buildSteps(s)} click${buildSteps(s) === 1 ? '' : 's'}` : '')), rows);
}

// ---------- Reflow mode ----------
function presToText(p) {
  let out = [], lastG;
  for (const s of p.slides) {
    if (s.groupId !== lastG) { const g = groupOf(p, s.groupId); if (g) out.push(`[${g.name}]`); lastG = s.groupId; }
    out.push(s.elements.find(e => e.type === 'text')?.text || '', '');
  }
  return out.join('\n').trim() + '\n';
}
let reflowTA = null;
function renderReflow() {
  const body = $('#center-body'); clearNode(body);
  const p = curPres();
  if (!p) { reflowTA = null; body.append(h('div', { class: 'empty' }, 'Select a presentation to reflow.')); return; }
  reflowTA = h('textarea', { spellcheck: 'false' });
  reflowTA.value = presToText(p);
  reflowTA.dataset.pres = p.id;
  reflowTA.addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); applyReflow(); toast('Reflow applied'); } });
  body.append(h('div', { class: 'reflow' }, h('div', { class: 'ed-tools' },
    h('span', { style: { color: 'var(--dim)' } }, 'Blank line = new slide · [Group Name] = new group · formatting of existing slides is kept'),
    h('button', { class: 'small-btn primary', onclick: () => { applyReflow(); toast('Reflow applied'); } }, 'Apply (⌘↵)')), reflowTA));
  reflowTA.focus();
}
function applyReflow() {
  if (!reflowTA) return;
  const p = data.presentations[reflowTA.dataset.pres];
  if (!p || reflowTA.value === presToText(p)) return;
  p.slides = buildSlides(reflowTA.value, themeById(p.themeId), p.groups, p.slides);
  ui.selSlide = Math.min(ui.selSlide, p.slides.length - 1);
  commit(); broadcast();
}

// ---------- Arrangements ----------
function editArrangement() {
  const p = curPres(); if (!p) return;
  let arr = p.arrangements.find(a => a.id === p.activeArr);
  const work = arr ? clone(arr) : { id: uid(), name: 'New Arrangement', order: [...new Set(p.slides.map(s => s.groupId).filter(Boolean))] };
  const name = h('input', { type: 'text' }); name.value = work.name; name.oninput = () => (work.name = name.value);
  const order = h('div', { class: 'chips' }), avail = h('div', { class: 'chips' });
  const draw = () => {
    order.innerHTML = ''; avail.innerHTML = '';
    work.order.forEach((gid, i) => { const g = groupOf(p, gid); if (!g) return; order.append(h('span', { class: 'chip', style: { background: g.color }, title: 'Click to remove', onclick: () => { work.order.splice(i, 1); draw(); } }, g.name)); });
    if (!work.order.length) order.append(h('span', { style: { color: 'var(--faint)', padding: '3px' } }, 'Click groups below to build the order'));
    p.groups.forEach(g => avail.append(h('span', { class: 'chip', style: { background: g.color }, onclick: () => { work.order.push(g.id); draw(); } }, '+ ' + g.name)));
  };
  draw();
  const body = h('div', { class: 'form' }, h('label', { class: 'field' }, h('span', {}, 'Name'), name),
    h('div', { class: 'field' }, h('span', {}, 'Order (click to remove)'), order), h('div', { class: 'field' }, h('span', {}, 'Groups (click to add)'), avail));
  const close = openModal(arr ? 'Edit Arrangement' : 'New Arrangement', body, [
    { label: 'Cancel', onClick: () => close() },
    arr ? { label: 'Delete', danger: true, onClick: () => { p.arrangements = p.arrangements.filter(a => a.id !== arr.id); p.activeArr = null; close(); commit(); renderAll(); } } : null,
    { label: 'Save', primary: true, onClick: () => {
      if (arr) Object.assign(arr, work); else { p.arrangements.push(work); }
      p.activeArr = work.id; close(); commit(); renderAll();
    } },
  ].filter(Boolean), { wide: true });
}

// ---------- Themes ----------
function openThemes() {
  const p = curPres();
  const grid = h('div', { class: 'theme-grid' });
  for (const t of data.themes) {
    const th = h('div', { class: 'mthumb' }); const c = makeScreen(th);
    c.append(h('div', { class: 'media-fill', style: { background: t.slideBg || 'linear-gradient(135deg,#203a43,#2c5364)' } }));
    renderElements(c, t.roles ? [roleEl('ગુજરાતી પંક્તિ', t, 'gu'), roleEl('English line', t, 'en')] : [textElFromTheme('Sample text\nfor this theme', t)], {});
    const card = h('div', { class: 'theme-card' }, th, h('div', { class: 'mname' }, t.name + (data.settings.defaultTheme === t.id ? ' (default)' : '')));
    card.onclick = () => { if (!p) return toast('Select a presentation first'); close(); applyTheme(p, t); };
    card.oncontextmenu = e => { e.preventDefault(); showMenu(e.clientX, e.clientY, [
      { label: 'Set as Default for New Presentations', onClick: () => { data.settings.defaultTheme = t.id; commit(); close(); openThemes(); } },
      { label: 'Delete Theme', disabled: data.themes.length < 2, onClick: () => { data.themes = data.themes.filter(x => x !== t); commit(); close(); openThemes(); } },
    ]); };
    grid.append(card);
  }
  const saveCur = () => {
    const s = p?.slides[ui.selSlide]; const el = s?.elements.find(e => e.type === 'text');
    if (!el) return toast('Select a slide with a text box first');
    ask('Save Theme', [{ key: 'n', label: 'Theme name', value: 'My Theme' }]).then(v => {
      if (!v) return;
      data.themes.push({ id: uid(), name: v.n || 'My Theme', font: el.font, size: el.size, color: el.color, bold: el.bold, italic: el.italic, uppercase: el.uppercase, align: el.align, valign: el.valign, lineHeight: el.lineHeight, shadow: el.shadow, outlineW: el.outlineW, outlineC: el.outlineC, fill: el.fill, fillAlpha: el.fillAlpha, box: { x: el.x, y: el.y, w: el.w, h: el.h }, slideBg: s.bg });
      commit(); close(); openThemes();
    });
  };
  const close = openModal('Themes' + (p ? ' — click to apply to “' + p.name + '”' : ''), grid, [
    { label: 'Close', onClick: () => close() },
    { label: 'Save Selected Slide as Theme…', onClick: saveCur },
  ], { wide: true });
}

// ---------- Settings ----------
function importText() {
  pickFiles('.txt,text/plain', async files => {
    for (const f of files) { const p = makePres(f.name.replace(/\.[^.]+$/, ''), await f.text(), themeById(data.settings.defaultTheme)); data.presentations[p.id] = p; }
    commit(); renderSidebar(); toast(`Imported ${files.length} song${files.length > 1 ? 's' : ''}`);
  });
}
const OUTPUT_PRESETS = [[1280, 720, 'HD 720p'], [1920, 1080, 'Full HD 1080p'], [2560, 1440, 'QHD 1440p'], [3840, 2160, '4K UHD'], [1024, 768, '4:3 XGA'], [1920, 1200, '16:10 WUXGA'], [1080, 1920, 'Vertical 1080 × 1920']];
function setOutputSize(w, hh) {
  w = clamp(Math.round(w), 320, 8192); hh = clamp(Math.round(hh), 240, 8192);
  const old = data.settings.output || { w: 1920, h: 1080 };
  data.settings.output = { w, h: hh };
  try { localStorage.setItem(OUT_KEY, JSON.stringify(data.settings.output)); } catch {}
  commit(); saveNow();
  // Same shape: only the label changes. A new aspect ratio changes the canvas, so every window reloads.
  if (old.w * hh !== old.h * w) { broadcast(); setTimeout(() => location.reload(), 150); }
  else { $('#res-label').textContent = `${w} × ${hh}`; broadcast(); toast(`Output set to ${w} × ${hh}`); }
}
function openSettings() {
  const st = data.settings;
  const toolsRow = h('div'); toolsSettingsRow().then(r => toolsRow.append(r));
  // Anonymous usage counts: shown only when this build has a usage-map address.
  const usageRow = h('div');
  if (desktop) lumen.usageStats().then(u => {
    if (!u?.available) return;
    const c = h('input', { type: 'checkbox' }); c.checked = !!u.enabled;
    c.onchange = () => lumen.setUsageStats(c.checked);
    usageRow.append(sec('Usage Statistics', h('label', { class: 'bar-field chk' }, c, 'Share anonymous usage (Lumen version and rough location)')));
  });
  const trans = h('select', {}, TRANSITIONS.map(([v, l]) => h('option', { value: v, selected: st.transition === v }, l)));
  trans.onchange = () => { st.transition = trans.value; commit(); };
  const dur = h('input', { type: 'number', min: '0', max: '5', step: '0.1' }); dur.value = st.transDur;
  dur.onchange = () => { st.transDur = clamp(parseFloat(dur.value) || 0, 0, 5); commit(); };
  const o = st.output || { w: 1920, h: 1080 };
  const preset = h('select', {}, OUTPUT_PRESETS.map(([w, hh, l]) => h('option', { value: `${w}x${hh}`, selected: o.w === w && o.h === hh }, `${l} — ${w} × ${hh}`)),
    h('option', { value: 'custom', selected: !OUTPUT_PRESETS.some(([w, hh]) => o.w === w && o.h === hh) }, 'Custom…'));
  const ow = h('input', { type: 'number', min: '320', max: '8192', step: '1' }), oh = h('input', { type: 'number', min: '240', max: '8192', step: '1' });
  ow.value = o.w; oh.value = o.h;
  preset.onchange = () => { if (preset.value !== 'custom') { const [w, hh] = preset.value.split('x').map(Number); ow.value = w; oh.value = hh; } };
  const applyOut = h('button', { class: 'small-btn primary', onclick: () => setOutputSize(+ow.value, +oh.value) }, 'Apply');
  const strip = h('input', { type: 'checkbox' }); strip.checked = st.kirtanStripNumbers !== false;
  strip.onchange = () => { st.kirtanStripNumbers = strip.checked; commit(); };
  const sec = (title, ...rows) => h('div', { class: 'set-sec' }, h('h4', {}, title), rows);
  // Updates: which version this is, and Update Now when there's a newer one (for whoever chose Later on the pop-up).
  const updRow = h('div');
  if (desktop && lumen.checkUpdate) {
    const status = h('span', { class: 'hint-text' }, 'Checking for updates…');
    const btn = h('button', { class: 'small-btn', onclick: () => { close(); checkForUpdate({ manual: true }); } }, 'Check for Updates');
    updRow.append(sec('Updates', h('div', { class: 'irow' }, h('label', {}, 'Lumen'), h('div', { class: 'inline' }, btn, status))));
    lumen.checkUpdate().then(u => {
      if (!u) { status.textContent = 'Couldn’t check — is this computer online?'; return; }
      if (u.latest && newerVersion(u.latest, u.current)) { status.textContent = `You have ${u.current} · Lumen ${u.latest} is available`; btn.textContent = 'Update Now…'; btn.classList.add('primary'); }
      else status.textContent = `You have the newest version (${u.current})`;
    }).catch(() => { status.textContent = 'Couldn’t check — is this computer online?'; });
  }
  const body = h('div', { class: 'form settings' },
    updRow,
    sec('Output',
      h('div', { class: 'irow' }, h('label', {}, 'Resolution'), preset),
      h('div', { class: 'irow' }, h('label', {}, 'Pixels'), h('div', { class: 'inline' }, ow, h('span', {}, '×'), oh, applyOut)),
      h('div', { class: 'hint-text' }, 'Slides keep their layout at any size. Choosing 3840 × 2160 renders text, shapes and pictures sharply on a 4K screen; videos play at their own resolution. Changing the shape (e.g. 4:3) reloads the windows.')),
    sec('Screen Test',
      h('div', { class: 'irow' }, h('label', {}, 'Test pattern'), h('div', { class: 'inline' },
        h('button', { class: 'small-btn' + (live.testPattern ? ' on' : ''), onclick: e => { testPattern(!live.testPattern); e.target.textContent = live.testPattern ? 'Hide Test Pattern' : 'Show Test Pattern'; e.target.classList.toggle('on', live.testPattern); } }, live.testPattern ? 'Hide Test Pattern' : 'Show Test Pattern'))),
      h('div', { class: 'hint-text' }, 'Fills every Audience screen with a grid, circle, corner marks and colour bars — for lining up a projector (keystone, focus, edges). The grid squares and circle should look square and round; all four corner marks should be visible.')),
    sec('Logo',
      h('div', { class: 'irow' }, h('label', {}, 'Clear to Logo'), h('div', { class: 'inline' }, h('button', { class: 'small-btn', onclick: () => { close(); logoDialog(); } }, data.settings.logo ? 'Change Logo…' : 'Upload Logo…'),
        h('span', { class: 'hint-text' }, data.settings.logo ? data.settings.logo.name || 'Logo set' : 'No logo yet')))),
    sec('Transitions',
      h('div', { class: 'irow' }, h('label', {}, 'Default'), trans),
      h('div', { class: 'irow' }, h('label', {}, 'Duration (s)'), dur)),
    sec('Program & Projects',
      h('div', { class: 'irow' }, h('label', {}, 'Program'), h('div', { class: 'inline' }, h('button', { class: 'small-btn', onclick: () => { close(); saveProgramFile(); } }, 'Save to File…'), h('button', { class: 'small-btn', onclick: () => { close(); openProgramOrProject(); } }, 'Open…'))),
      h('div', { class: 'irow' }, h('label', {}, 'Project'), h('button', { class: 'small-btn', onclick: () => { close(); exportProjectDialog(); } }, 'Export Project Folder…')),
      h('div', { class: 'irow' }, h('label', {}, 'Backups'), h('button', { class: 'small-btn', onclick: () => { close(); openBackups(); } }, 'Restore from Backup…')),
      h('div', { class: 'irow' }, h('label', {}, 'Media files'), h('div', { class: 'inline' }, h('button', { class: 'small-btn', onclick: () => desktopOnly() && lumen.reveal('media') }, 'Show Folder'), h('button', { class: 'small-btn', onclick: cleanUpMedia }, 'Remove Unused…')))),
    sec('Remote & Network Stage Display', remoteSettingsRow()),
    usageRow,
    sec('YouTube Downloads',
      h('div', { class: 'irow' }, h('label', {}, 'Tools'), toolsRow)),
    sec('Kirtans',
      h('div', { class: 'irow' }, h('label', {}, 'Verse numbers'), h('label', { class: 'bar-field chk' }, strip, 'Leave out verse numbers at the end of lines'))),
    sec('Library',
      h('div', { class: 'irow' }, h('label', {}, 'Songs'), h('button', { class: 'small-btn', onclick: importText }, 'Import .txt lyric files…')),
      h('div', { class: 'irow' }, h('label', {}, 'Setup'), h('button', { class: 'small-btn', onclick: () => { close(); runSetup(); } }, 'Run Setup Again…')),
      h('div', { class: 'irow' }, h('label', {}, 'Reset'), h('button', { class: 'small-btn danger', onclick: () => { if (!confirm('Erase everything and start with an empty library? A backup is made first.')) return; backupNow(true).finally(() => { data = defaultData(); migrate(); live.presId = null; ui.presId = null; commit(); close(); renderAll(); }); } }, 'Start Fresh…'))));
  const close = openModal('Settings', body, [{ label: 'Done', primary: true, onClick: () => close() }], { wide: true });
}
function openHelp() {
  const rows = [['→ ↓ Space PageDown', 'Next slide'], ['← ↑ ⇧Space PageUp', 'Previous slide'], ['Letter keys', 'Jump to group by hotkey (e.g. V, C, B)'], ['F1', 'Clear All'], ['F2', 'Clear Slide'], ['F3', 'Clear Media'], ['F4', 'Clear Props'], ['F5', 'Clear Messages'], ['F6', 'Clear Audio'], ['F7', 'Clear to Logo (shows your logo)'], ['Space / Enter (Preview first)', 'Take the cued slide live'], ['[ / ]', 'Slow down / speed up the live video'], ['\\', 'Live video back to normal speed'],
    ['⌘1 / ⌘2 / ⌘3', 'Show / Edit / Reflow'], ['⌘N', 'New presentation'], ['⌘K', 'Find a kirtan'], ['⇧⌘Y', 'Download from YouTube'], ['⌘S / ⌘O', 'Save program / Open program or project'], ['⇧⌘E', 'Export project folder'], ['⌘Z / ⇧⌘Z', 'Undo / Redo'], ['⌘D', 'Duplicate slide / element'], ['Delete', 'Delete slide / element'], ['Arrows (Edit)', 'Nudge element (⇧ = 10px)'], ['Enter (Edit)', 'Edit selected text'], ['Double-click (Output)', 'Toggle full screen'], ['M (Output window)', 'Unmute video audio']];
  const t = h('table', { class: 'kbd-table' }, rows.map(([k, d]) => h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, d))));
  const close = openModal('Keyboard Shortcuts', t, [{ label: 'Close', primary: true, onClick: () => close() }]);
}

// ---------- Boot ----------
async function bootControl() {
  await DB.open().catch(() => toast('Media storage unavailable in this browser mode'));
  await loadData();
  loadWebFonts();
  $('#app').hidden = false;
  hydrateIcons();
  preview = new Output($('#preview'), { muted: false });
  preview.onMediaEnd = mediaEnded; // Cue To after a video (cueto.js)
  preview.reportVideos = true; // the preview's deck tells the Slide Video panel where its videos are
  nextHost = $('#next-preview');
  // Back to exactly where the operator left off; a first run opens the first playlist.
  if (!restoreSession()) {
    const firstPl = data.playlists[0]?.items.findIndex(i => i.type === 'pres');
    if (firstPl >= 0) { ui.presId = data.playlists[0].items[firstPl].presId; ui.plId = data.playlists[0].id; ui.plIdx = firstPl; }
    else ui.presId = Object.keys(data.presentations)[0] || null;
  }

  $$('#modes button').forEach(b => (b.onclick = () => setMode(b.dataset.mode)));
  $('#tb-undo').onclick = undo; $('#tb-redo').onclick = redo;
  $('#tb-kirtan').onclick = openKirtanSearch; $('#tb-youtube').onclick = openYouTube; $('#tb-themes').onclick = () => openThemes();
  $('#tb-project').onclick = projectMenu;
  $('#tb-presenters').onclick = openPresenters;
  $('#res-label').textContent = `${data.settings.output.w} × ${data.settings.output.h}`;
  if (desktop) lumen.onMenu(cmd => ({ save: saveProgramFile, open: openProgramOrProject, export: exportProjectDialog, backups: openBackups, youtube: openYouTube, kirtan: openKirtanSearch, update: () => checkForUpdate({ manual: true }) })[cmd]?.());
  const binJump = tab => () => { ui.binTab = tab; if (ui.mode !== 'show') setMode('show'); else renderBin(); };
  $('#tb-props').onclick = binJump('props'); $('#tb-messages').onclick = binJump('messages');
  $('#tb-timers').onclick = binJump('timers'); $('#tb-stage').onclick = binJump('stage');
  $('#tb-audience').onclick = e => screenMenu('output', e.currentTarget); $('#tb-stagewin').onclick = e => screenMenu('stage', e.currentTarget);
  $('#tb-settings').onclick = openSettings; $('#tb-help').onclick = openHelp;
  $('#lib-add').onclick = newPresentation;
  $('#lib-import').onclick = importMenu;
  wireImportDrops();
  $('#pl-add').onclick = async () => { const v = await ask('New Playlist', [{ key: 'n', label: 'Name', value: 'New Playlist' }]); if (v?.n) { data.playlists.push({ id: uid(), name: v.n, items: [] }); commit(); renderSidebar(); } };
  $('#lib-search').oninput = e => { ui.filter = e.target.value; renderSidebar(); };
  $('#arr-sel').onchange = e => { const p = curPres(); p.activeArr = e.target.value || null; commit(); renderCenter(); broadcast(); };
  $('#arr-edit').onclick = editArrangement;
  $('#pres-loop').onchange = e => { const p = curPres(); if (p) { p.loop = e.target.checked; commit(); } };
  $('#zoom').oninput = e => { ui.zoom = +e.target.value; $('.slide-grid')?.style.setProperty('--tile', ui.zoom + 'px'); };
  $$('#bin-tabs button').forEach(b => (b.onclick = () => { ui.binTab = b.dataset.tab; renderBin(); }));
  $('#clear-all').onclick = () => clearLayer('all');
  $$('.layers button').forEach(b => (b.onclick = () => (b.dataset.layer === 'logo' ? toggleLogo() : clearLayer(b.dataset.layer))));
  $('.layers [data-layer=logo]').oncontextmenu = e => { e.preventDefault(); logoDialog(); };
  $('#go-next').onclick = () => next(); $('#go-prev').onclick = prev;
  $('#take-btn').onclick = take;
  initSlideVideoPanel();
  $('#pv-mode').onchange = e => { data.settings.previewMode = e.target.checked; if (!e.target.checked) { ui.cue = null; ui.cueMedia = null; } commit(); renderCue(); };
  window.addEventListener('beforeunload', () => { applyReflow(); saveNow(); saveSession(true); });

  renderAll();
  setInterval(tick, 250);
  // A dated backup every 10 minutes while the library is changing (kept: the latest 40).
  setInterval(() => { if (dirtySinceBackup) backupNow(); }, 10 * 60 * 1000);
  setTimeout(() => backupNow(true), 15000);
  setTimeout(() => checkMissingMedia(), 1500);
  setTimeout(() => autoUpdateTools(), 20000);
  startRemote();
  if (desktop && !data.settings.setupDone) setTimeout(runSetup, 700);
}

if (VIEW === 'control') bootControl(); else initOutputWindow();
