'use strict';
/* WebPresenter control window: data model, live engine, Show mode, library, playlists, bins. */

// ---------- Defaults ----------
const GROUP_COLORS = [['pre', '#e67e22'], ['verse', '#2f6fdb'], ['chorus', '#d6336c'], ['bridge', '#8e44ad'], ['intro', '#16a085'], ['outro', '#7f8c8d'], ['tag', '#c0392b'], ['ending', '#5d6d7e'], ['interlude', '#27ae60']];
const groupColorFor = n => (GROUP_COLORS.find(([k]) => n.toLowerCase().startsWith(k)) || [0, '#5a6b7d'])[1];
const FONTS = ['Poppins', 'Mukta Vaani', 'Hind Vadodara', 'Noto Sans Gujarati', 'Noto Sans', 'Helvetica Neue', 'Arial', 'Arial Black', 'Montserrat', 'Oswald', 'Bebas Neue', 'Lato', 'Playfair Display', 'Georgia', 'Times New Roman', 'Futura', 'Avenir Next', 'Gill Sans', 'Courier New'];

function baseTheme(over) {
  return { font: 'Helvetica Neue', size: 100, color: '#ffffff', bold: true, italic: false, uppercase: false, align: 'center', valign: 'middle', lineHeight: 1.2, shadow: true, outlineW: 0, outlineC: '#000000', fill: null, fillAlpha: 0.6, box: { x: 140, y: 120, w: 1640, h: 840 }, slideBg: null, ...over };
}
function textElFromTheme(text, th) {
  return { id: uid(), type: 'text', text, ...th.box, font: th.font, size: th.size, weight: th.weight || null, color: th.color, bold: th.bold, italic: th.italic, underline: false, uppercase: th.uppercase, align: th.align, valign: th.valign, lineHeight: th.lineHeight, shadow: th.shadow, outlineW: th.outlineW, outlineC: th.outlineC, fill: th.fill, fillAlpha: th.fillAlpha, opacity: 1, padding: 20, autofit: true, tracking: 0, radius: 0 };
}
// Theme "extras" are background elements (e.g. a bottom gradient) placed behind the text.
const themeExtras = th => (th.extras || []).map(e => ({ ...clone(e), id: uid(), fromTheme: true }));
function newSlide(text, th, groupId = null) {
  return { id: uid(), groupId, label: '', elements: [...themeExtras(th), textElFromTheme(text, th)], bg: th.slideBg || null, notes: '', disabled: false, autoAdvance: 0, mediaCue: null, transition: null };
}
// Lyric alpha: white text in the lower third over a black gradient rising from the bottom.
const ALPHA_THEME = {
  id: 'th-alpha', name: 'Lyric Alpha (Bottom Gradient)',
  ...baseTheme({ font: 'Noto Sans', size: 62, bold: true, lineHeight: 1.2, box: { x: 120, y: 870, w: 1680, h: 170 },
    extras: [{ type: 'shape', x: 0, y: 640, w: 1920, h: 440, fill: '#000000', fillAlpha: 0.85, gradient: true, radius: 0, opacity: 1 }] }),
};
// Kirtan alpha: the Gujarati line on top and its English transliteration beneath, over the bottom gradient.
// Themes with "roles" style each role's text box separately (role is stored on the element).
const KIRTAN_THEME = {
  id: 'th-kirtan', name: 'Kirtan Alpha (Gujarati + English)',
  ...baseTheme({ font: 'Mukta Vaani', weight: 600, size: 68, lineHeight: 1.25, valign: 'bottom', box: { x: 100, y: 794, w: 1720, h: 160 },
    extras: [{ type: 'shape', x: 0, y: 560, w: 1920, h: 520, fill: '#000000', fillAlpha: 0.9, gradient: true, radius: 0, opacity: 1 }] }),
  roles: {
    gu: { font: 'Mukta Vaani', weight: 600, size: 68, lineHeight: 1.25, valign: 'bottom', box: { x: 100, y: 794, w: 1720, h: 160 } },
    en: { font: 'Poppins', weight: 300, size: 44, lineHeight: 1.25, valign: 'top', bold: false, box: { x: 100, y: 932, w: 1720, h: 118 } },
  },
};
// A text element for one role of a theme; themes without that role stack the roles inside their single box.
function roleEl(text, th, role) {
  const r = th.roles?.[role];
  if (r) return { ...textElFromTheme(text, { ...th, ...r, box: r.box }), role };
  const b = th.box, top = role !== 'en';
  const box = top ? { x: b.x, y: b.y, w: b.w, h: Math.round(b.h * 0.6) } : { x: b.x, y: b.y + Math.round(b.h * 0.6), w: b.w, h: Math.round(b.h * 0.4) };
  return { ...textElFromTheme(text, { ...th, box, valign: top ? 'bottom' : 'top', ...(top ? {} : { size: Math.round(th.size * 0.62), weight: 300, bold: false }) }), role };
}
function parseLyrics(text) {
  const out = []; let cur = null, buf = [];
  const flush = () => { if (buf.length) { out.push({ group: cur, text: buf.join('\n') }); buf = []; } };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(/^\[(.+)\]$/) || line.match(/^((?:verse|chorus|bridge|pre-chorus|prechorus|intro|outro|tag|ending|interlude)\s*\d*)\s*:?$/i);
    if (m) { flush(); cur = m[1].trim(); continue; }
    if (!line) { flush(); continue; }
    buf.push(line);
  }
  flush();
  return out;
}
function buildSlides(text, th, groups, baseSlides = []) {
  const parsed = parseLyrics(text);
  const slides = parsed.map((s, i) => {
    let gid = null;
    if (s.group) {
      let g = groups.find(x => x.name.toLowerCase() === s.group.toLowerCase());
      if (!g) { g = { id: uid(), name: s.group, color: groupColorFor(s.group), hotkey: s.group[0].toLowerCase() }; groups.push(g); }
      gid = g.id;
    }
    const base = baseSlides[i] || baseSlides[baseSlides.length - 1];
    if (base) {
      const ns = clone(base); ns.id = base === baseSlides[i] ? base.id : uid(); ns.groupId = gid;
      ns.elements.forEach(e => (e.id = e.id || uid()));
      const t = ns.elements.find(e => e.type === 'text');
      if (t) ns.elements.filter(e => e === t || (t.splitOf && e.splitOf === t.splitOf)).forEach(e => (e.text = s.text)); else ns.elements.push(textElFromTheme(s.text, th));
      if (base !== baseSlides[i]) { ns.label = ''; ns.notes = ''; ns.mediaCue = null; ns.disabled = false; ns.builds = []; ns.elements.forEach(e => (e.id = uid())); }
      return ns;
    }
    return newSlide(s.text, th, gid);
  });
  return slides.length ? slides : [newSlide('', th)];
}
function makePres(name, text, th, category = 'Songs') {
  const groups = [];
  const slides = buildSlides(text, th, groups);
  return { id: uid(), name, category, groups, slides, arrangements: [], activeArr: null, loop: false, themeId: th.id };
}

function defaultData() {
  const themes = [
    { id: 'th-white', name: 'Classic White', ...baseTheme() },
    { id: 'th-lower', name: 'Lower Third', ...baseTheme({ font: 'Montserrat', size: 62, fill: '#000000', fillAlpha: 0.6, box: { x: 0, y: 790, w: 1920, h: 250 }, shadow: false }) },
    { id: 'th-caps', name: 'Bold Caps', ...baseTheme({ font: 'Oswald', size: 124, uppercase: true, lineHeight: 1.1 }) },
    { id: 'th-serif', name: 'Serif Gold', ...baseTheme({ font: 'Playfair Display', size: 96, color: '#f3d27a', italic: true, bold: false }) },
    { id: 'th-left', name: 'Clean Left', ...baseTheme({ font: 'Lato', size: 84, align: 'left', valign: 'bottom', box: { x: 140, y: 480, w: 1640, h: 480 } }) },
    { id: 'th-black', name: 'Black on White', ...baseTheme({ color: '#111111', shadow: false, slideBg: '#ffffff' }) },
    clone(ALPHA_THEME),
  ];
  const media = [{ id: 'm-black', name: 'Black', type: 'color', css: '#000' }];
  const presentations = {};
  return {
    version: 1, themes, presentations, media, audio: [],
    playlists: [{ id: uid(), name: 'Program', items: [
      { id: uid(), type: 'header', name: 'Before the Program' },
      { id: uid(), type: 'header', name: 'Kirtans' },
    ] }],
    props: [
      { id: uid(), name: 'Logo Bug', elements: [
        { id: uid(), type: 'shape', x: 1620, y: 40, w: 260, h: 84, fill: '#000000', fillAlpha: 0.5, radius: 14 },
        { ...textElFromTheme('YOUR LOGO', baseTheme({ font: 'Montserrat', size: 30, shadow: false })), x: 1620, y: 40, w: 260, h: 84, padding: 6, autofit: true } ] },
      { id: uid(), name: 'Speaker Lower Third', kind: 'l3', l3: { name: 'Speaker Name', title: 'Title', hold: 4, w: 820, accent: '#ffffff' }, elements: [] },
      { id: uid(), name: 'Corner Countdown', elements: [
        { ...textElFromTheme('{timer1}', baseTheme({ font: 'Oswald', size: 80 })), x: 1480, y: 900, w: 400, h: 140 } ] },
    ],
    messages: [
      { id: uid(), name: 'Parent Pager', text: 'Parent of child #{Number}, please come to the front desk' },
      { id: uid(), name: 'Countdown', text: 'Starting in {timer1}' },
      { id: uid(), name: 'Wi-Fi', text: 'Guest Wi-Fi: Network Name' },
    ],
    timers: [
      { id: uid(), name: 'Countdown', type: 'countdown', duration: 300, target: '10:00', running: false, startedAt: 0, elapsed: 0, overrun: true },
      { id: uid(), name: 'Talk', type: 'countup', duration: 0, target: '10:00', running: false, startedAt: 0, elapsed: 0 },
      { id: uid(), name: 'Program Start', type: 'totime', duration: 0, target: '10:00', running: false, startedAt: 0, elapsed: 0 },
    ],
    settings: { transition: 'dissolve', transDur: 0.7, stageLayout: 'current-next', stageTimer: null, defaultTheme: 'th-white', audioContinue: false, volume: 0.9 },
  };
}

// ---------- State, persistence, undo ----------
const STORE_KEY = 'webpresenter.v1';
let data;
let lastJSON = '';
const undoStack = [], redoStack = [];
let ui = { mode: 'show', presId: null, plId: null, plIdx: null, plOpen: {}, selSlide: 0, selEl: null, binTab: 'media', zoom: 210, filter: '' };
let live = { propStarts: {}, presId: null, seq: -1, slideId: null, slideOn: false, build: 0, plId: null, plIdx: null, mediaId: null, mediaStart: 0, props: [], message: null, audioId: null, stageMsg: '', stageMsgOn: false, stamp: 0, logo: false, mediaTake: 0, mediaPaused: false, mediaPausedPos: 0, overlayId: null, overlayStart: 0, overlayTake: 0 };
let autoTimer = null;
let preview, nextHost, stagePrev;
const audio = new Audio();

const desktop = !!window.lumen?.desktop;
async function loadData() {
  let j = null;
  if (desktop) j = await lumen.loadLibrary().catch(() => null);
  j ||= localStorage.getItem(STORE_KEY); // first run of the desktop library: carry over what the browser had
  try { data = j ? JSON.parse(j) : defaultData(); } catch { data = defaultData(); }
  // The first launch of this version tidies older libraries (see migrate), so keep the untouched copy as a backup.
  if (desktop && j && !data.noBible) await lumen.saveBackup(j).catch(() => {});
  migrate();
  lastJSON = JSON.stringify(data);
  tokenTimers = () => data.timers;
}
// Bring libraries saved by older versions up to date.
function migrate() {
  for (const t of [ALPHA_THEME, KIRTAN_THEME]) if (!data.themes.some(x => x.id === t.id)) data.themes.push(clone(t));
  // Kirtan alphas: the Gujarati line moved 24 px lower (closer to the English). Existing kirtan slides and the saved
  // theme follow, unless their Gujarati box was moved by hand.
  if (!data.settings.kirtanGuLower) {
    const kt = data.themes.find(x => x.id === 'th-kirtan');
    if (kt?.roles?.gu?.box?.y === 770) kt.roles.gu.box.y = 794;
    if (kt?.box?.y === 770) kt.box.y = 794;
    for (const p of Object.values(data.presentations)) for (const s of p.slides) for (const e of s.elements) if (e.role === 'gu' && e.y === 770 && e.h === 160) e.y = 794;
    data.settings.kirtanGuLower = true;
  }
  delete data.settings.stingers; delete data.settings.stingerId; // stingers were removed
  data.settings.output ||= { w: 1920, h: 1080 };
  if (!data.l3v1) {
    for (const pr of data.props) {
      const t = pr.elements?.find(e => e.type === 'text');
      if (pr.kind || pr.name !== 'Speaker Lower Third' || !t || pr.elements.length !== 3) continue;
      const [nm, ...rest] = String(t.text || '').split('\n');
      pr.kind = 'l3'; pr.l3 = { name: nm || 'Speaker Name', title: rest.join(' ') || 'Title', hold: 4, w: 820, accent: '#ffffff' }; pr.elements = [];
    }
    data.l3v1 = true;
  }
  if (!data.noBible) {
    const SAMPLE = /^(Amazing Grace|Holy, Holy, Holy|Doxology)$/, BIBLE = /\((KJV|WEB|ASV|BBE|YLT|DARBY)\)$/i;
    const gone = new Set(Object.values(data.presentations).filter(p => p.category === 'Bible' || BIBLE.test(p.name) || SAMPLE.test(p.name)).map(p => p.id));
    gone.forEach(id => delete data.presentations[id]);
    for (const pl of data.playlists) {
      pl.items = pl.items.filter(i => !gone.has(i.presId));
      if (pl.name === 'Sunday Service') pl.name = 'Program';
      pl.items.forEach(i => { if (i.type === 'header' && i.name === 'Worship') i.name = 'Kirtans'; if (i.type === 'header' && i.name === 'Pre-Service') i.name = 'Before the Program'; });
    }
    const fix = { 'GRACE CHURCH': 'YOUR LOGO', 'Speaker Name\nSenior Pastor': 'Speaker Name\nTitle' };
    data.props.forEach(pr => pr.elements.forEach(e => { if (fix[e.text]) e.text = fix[e.text]; }));
    data.messages.forEach(m => { m.text = m.text.replace('come to the nursery', 'come to the front desk').replace('GraceGuest', 'Network Name').replace(/^Service begins in/, 'Starting in'); if (m.name === 'Service Countdown') m.name = 'Countdown'; });
    data.timers.forEach(t => { if (t.name === 'Sermon') t.name = 'Talk'; if (t.name === 'Service Start') t.name = 'Program Start'; });
    data.noBible = true;
  }
  data.kirtanRecent ||= [];
  // The old auto-added dhun pack is gone: kirtans and dhuns are now searched for (Find Kirtan) and added on demand.
  if (data.packs) {
    const packIds = new Set(Object.values(data.presentations).filter(p => p.pack).map(p => p.id));
    for (const id of packIds) delete data.presentations[id];
    data.playlists = data.playlists.filter(pl => !pl.pack);
    data.playlists.forEach(pl => (pl.items = pl.items.filter(i => !packIds.has(i.presId))));
    delete data.packs;
  }
  try { localStorage.setItem(OUT_KEY, JSON.stringify(data.settings.output)); } catch {}
}

let saveT;
let dirtySinceBackup = false;
function save() {
  dirtySinceBackup = true;
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const text = JSON.stringify(data);
    if (desktop) lumen.saveLibrary(text).catch(e => toast('Could not save the library: ' + e.message));
    else try { localStorage.setItem(STORE_KEY, text); } catch (e) { toast('Could not save: ' + e.message); }
  }, 200);
}
function saveNow() {
  clearTimeout(saveT);
  const text = JSON.stringify(data);
  if (desktop) lumen.saveLibrarySync(text); else try { localStorage.setItem(STORE_KEY, text); } catch {}
}
function commit() {
  const now = JSON.stringify(data);
  if (now !== lastJSON) { undoStack.push(lastJSON); if (undoStack.length > 150) undoStack.shift(); redoStack.length = 0; lastJSON = now; }
  save();
  if (typeof sendRemoteState === 'function') sendRemoteState(); // phones and presenter links show the change too
}
function undo() { if (!undoStack.length) return toast('Nothing to undo'); redoStack.push(lastJSON); lastJSON = undoStack.pop(); data = JSON.parse(lastJSON); afterHistory(); }
function redo() { if (!redoStack.length) return toast('Nothing to redo'); undoStack.push(lastJSON); lastJSON = redoStack.pop(); data = JSON.parse(lastJSON); afterHistory(); }
function afterHistory() {
  if (ui.presId && !data.presentations[ui.presId]) ui.presId = null;
  save(); renderAll(); broadcast();
}

// ---------- Helpers ----------
const curPres = () => data.presentations[ui.presId] || null;
const groupOf = (p, gid) => p?.groups.find(g => g.id === gid) || null;
const themeById = id => data.themes.find(t => t.id === id) || data.themes[0];
function seqOf(p) {
  const arr = p.arrangements.find(a => a.id === p.activeArr);
  if (!arr) return p.slides.map((s, i) => i);
  const out = [];
  for (const gid of arr.order) p.slides.forEach((s, i) => { if (s.groupId === gid) out.push(i); });
  return out;
}
function toast(msg, { action, onClick } = {}) {
  const t = h('div', { class: 'toast' }, msg, action ? h('button', { class: 'small-btn', onclick: () => { t.remove(); onClick(); } }, action) : null);
  document.body.append(t);
  setTimeout(() => t.remove(), action ? 6000 : 2600);
}
const inField = e => e.target.closest('input, textarea, select, [contenteditable=true]');

// ---------- Live engine ----------
function liveSlide() {
  const p = data.presentations[live.presId];
  if (!p) return null;
  return p.slides.find(s => s.id === live.slideId) || null;
}
function nextSeqIndex(p, from, dir) {
  const seq = seqOf(p);
  for (let i = from + dir; i >= 0 && i < seq.length; i += dir) if (!p.slides[seq[i]].disabled) return i;
  return -1;
}
function armAuto(s) { clearTimeout(autoTimer); if (s?.autoAdvance > 0) autoTimer = setTimeout(() => next({ direct: true }), s.autoAdvance * 1000); }

// ---------- Preview, then Take ----------
// With "Preview first" on, clicks and arrow keys only cue a slide (or media) in the Preview monitor;
// Take (Space / Enter / the Take button) sends it live and cues the slide after it.
let cuePreview = null;
const previewOn = () => !!data.settings.previewMode;
function setCue(presId, seq) { ui.cue = { presId, seq }; ui.cueMedia = null; renderCue(); }
function moveCue(dir) {
  const p = curPres(); if (!p) return;
  const base = ui.cue?.presId === p.id ? ui.cue.seq : live.presId === p.id ? live.seq : (dir > 0 ? -1 : seqOf(p).length);
  let i = nextSeqIndex(p, base, dir);
  if (i < 0 && p.loop) i = nextSeqIndex(p, dir > 0 ? -1 : seqOf(p).length, dir);
  if (i >= 0) setCue(p.id, i);
}
function take() {
  if (ui.cueMedia) { setMedia(ui.cueMedia); ui.cueMedia = null; }
  const c = ui.cue, p = c && data.presentations[c.presId];
  if (p) {
    goLive(p.id, c.seq, p.id === ui.presId ? {} : { plId: null, plIdx: null });
    let i = nextSeqIndex(p, c.seq, 1);
    if (i < 0 && p.loop) i = nextSeqIndex(p, -1, 1);
    ui.cue = i >= 0 ? { presId: p.id, seq: i } : null;
  }
  renderCue();
}
// Media clicked in the bin: cued in Preview mode, otherwise straight to the output.
function armOrSetMedia(id) {
  // Overlays (alpha videos) play on top of whatever is in the background, so they go straight to air.
  if (data.media.find(m => m.id === id)?.overlay) return toggleOverlay(id);
  if (previewOn()) { ui.cueMedia = id; renderCue(); } else setMedia(id);
}
function toggleOverlay(id, doBroadcast = true) {
  if (live.overlayId === id) live.overlayId = null;
  else { live.overlayId = id; live.overlayStart = Date.now(); live.overlayTake++; live.logo = false; live.lastTrigger = { kind: 'media', id }; }
  if (doBroadcast) broadcast();
}
function renderCue() {
  const wrap = $('#cue-wrap'); if (!wrap) return;
  wrap.hidden = !previewOn();
  $('#pv-mode').checked = previewOn();
  $$('.tile.cued').forEach(t => t.classList.remove('cued'));
  if (!previewOn()) return;
  const p = data.presentations[ui.cue?.presId], s = p && p.slides[seqOf(p)[ui.cue.seq]];
  if (s && ui.cue.presId === ui.presId) $(`.tile[data-sid="${s.id}"]`)?.classList.add('cued');
  cuePreview ||= new Output($('#cue-preview'), { muted: true });
  const mId = ui.cueMedia || s?.mediaCue || live.mediaId, m = data.media.find(x => x.id === mId);
  cuePreview.update({ slide: s || null, slideKey: s ? s.id + ':' + ui.cue.seq : '', media: m || null, mediaStart: m?.id === live.mediaId ? live.mediaStart : Date.now(), mediaTake: m?.id === live.mediaId ? live.mediaTake : 'cue',
    props: [], timers: data.timers, transition: { type: 'cut', dur: 0 } });
  $('#cue-label').textContent = s ? `${p.name} · ${ui.cue.seq + 1}/${seqOf(p).length}` : ui.cueMedia ? (m?.name || '') : 'Nothing cued';
}
function goLive(presId, seqIdx, { plId = ui.plId, plIdx = ui.plIdx, build = 0 } = {}) {
  const p = data.presentations[presId];
  if (!p) return;
  const seq = seqOf(p);
  if (seqIdx < 0 || seqIdx >= seq.length) return;
  const s = p.slides[seq[seqIdx]];
  live.presId = presId; live.seq = seqIdx; live.slideId = s.id; live.slideOn = true; live.stamp++; live.logo = false;
  live.build = build === 'end' ? buildSteps(s) : build;
  if (presId === ui.presId) { live.plId = plId; live.plIdx = plIdx; }
  if (s.mediaCue && s.mediaCue !== live.mediaId) setMedia(s.mediaCue, false);
  live.lastTrigger = { kind: 'slide' };
  armAuto(s);
  broadcast();
}
function next({ direct = false } = {}) {
  if (previewOn() && !direct) return moveCue(1);
  // Cue To: the live item says what comes next (a slide's builds play first).
  const ls0 = liveSlide();
  if (!(ls0 && live.slideOn && live.build < buildSteps(ls0) && (!live.lastTrigger || live.lastTrigger.kind === 'slide'))) { const cue = activeCue(); if (cue) return runCue(cue); }
  const p = data.presentations[live.presId];
  if (!p) { const cp = curPres(); if (cp) { const i = nextSeqIndex(cp, -1, 1); if (i >= 0) goLive(cp.id, i); } return; }
  // If the operator selected a different presentation, start it.
  if (ui.presId && ui.presId !== live.presId && curPres()) { const i = nextSeqIndex(curPres(), -1, 1); if (i >= 0) return goLive(ui.presId, i); }
  // Play the live slide's remaining builds before moving on, one click at a time.
  const ls = liveSlide();
  if (ls && live.slideOn && live.build < buildSteps(ls)) { live.build++; armAuto(ls); broadcast(); return; }
  const i = nextSeqIndex(p, live.seq, 1);
  if (i >= 0) return goLive(p.id, i);
  if (p.loop) { const f = nextSeqIndex(p, -1, 1); if (f >= 0) return goLive(p.id, f); }
  // The presentation has ended: its playlist item's Cue To, if it has one.
  const pc = playlistItemCue(); if (pc) return runCue(pc);
  const pl = data.playlists.find(x => x.id === live.plId);
  if (pl && live.plIdx != null) {
    for (let k = live.plIdx + 1; k < pl.items.length; k++) {
      const it = pl.items[k];
      if (it.type === 'pres' && data.presentations[it.presId]) {
        openPres(it.presId, pl.id, k);
        const f = nextSeqIndex(data.presentations[it.presId], -1, 1);
        if (f >= 0) goLive(it.presId, f, { plId: pl.id, plIdx: k });
        return;
      }
    }
  }
}
function prev() {
  if (previewOn()) return moveCue(-1);
  const p = data.presentations[live.presId];
  if (!p) return;
  if (live.slideOn && live.build > 0) { live.build--; armAuto(liveSlide()); broadcast(); return; }
  const i = nextSeqIndex(p, live.seq, -1);
  if (i >= 0) return goLive(p.id, i, { build: 'end' });
  if (p.loop) { const l = nextSeqIndex(p, seqOf(p).length, -1); if (l >= 0) goLive(p.id, l, { build: 'end' }); }
}
function setMedia(id, doBroadcast = true) {
  live.mediaId = id; live.mediaStart = Date.now(); live.mediaTake++; live.mediaPaused = false; live.logo = false;
  live.lastTrigger = { kind: 'media', id };
  if (doBroadcast) broadcast();
}
function clearLayer(l) {
  if (l === 'slide') { live.slideOn = false; clearTimeout(autoTimer); }
  if (l === 'media') { live.mediaId = null; live.overlayId = null; }
  if (l === 'overlay') live.overlayId = null;
  if (l === 'props') live.props = [];
  if (l === 'messages') live.message = null;
  if (l === 'audio') { if (live.audioId) stopAudio(); renderTransport(); }
  if (l === 'logo') live.logo = false;
  if (l === 'all') ['slide', 'media', 'props', 'messages', 'audio', 'logo'].forEach(clearLayer);
  broadcast();
}
// ---------- Audio: in/out points and fades ----------
// Fades run on a timer (not animation frames) so they finish even while the window is hidden.
let fadeTimer = 0, fadingOut = false;
const fadeIn = a => +(a?.fadeIn ?? data.settings.audioFadeIn ?? 0.5);
const fadeOut = a => +(a?.fadeOut ?? data.settings.audioFadeOut ?? 2);
const vol = () => data.settings.volume ?? 0.9;
function fadeTo(target, secs, then) {
  clearInterval(fadeTimer);
  const from = audio.volume, t0 = Date.now();
  if (!(secs > 0)) { audio.volume = clamp(target, 0, 1); then?.(); return; }
  fadeTimer = setInterval(() => {
    const k = Math.min(1, (Date.now() - t0) / (secs * 1000));
    audio.volume = clamp(from + (target - from) * k, 0, 1);
    if (k >= 1) { clearInterval(fadeTimer); then?.(); }
  }, 30);
}
function playAudioEl(a) {
  fadingOut = false;
  audio.volume = fadeIn(a) > 0 ? 0 : vol();
  audio.play().then(() => fadeTo(vol(), fadeIn(a))).catch(() => {});
}
async function playAudio(id) {
  const a = data.audio.find(x => x.id === id);
  const u = await mediaSrc(a || { id });
  if (!u) return toast('Audio file is missing');
  clearInterval(fadeTimer);
  audio.src = u;
  live.audioId = id;
  live.lastTrigger = { kind: 'audio', id };
  const [inPt] = trimOf(a);
  audio.addEventListener('loadedmetadata', () => { if (inPt) audio.currentTime = inPt; playAudioEl(a); }, { once: true });
  renderTransport(); broadcast();
}
function stopAudio({ fade = true } = {}) {
  const a = data.audio.find(x => x.id === live.audioId), secs = fade && !audio.paused ? fadeOut(a) : 0;
  live.audioId = null;
  fadingOut = true;
  fadeTo(0, secs, () => { audio.pause(); fadingOut = false; renderTransport(); broadcast(); });
}
function audioFinished() {
  const i = data.audio.findIndex(a => a.id === live.audioId);
  // Loop: straight back to the in point, without fading.
  const cur = data.audio[i];
  // Cue To: a track with a cue plays once, then goes to it by itself.
  if (cur && cueValid(cur.cueTo)) { audio.pause(); live.audioId = null; renderTransport(); runCue(cur.cueTo); broadcast(); return; }
  if (cur?.loop) { audio.currentTime = trimOf(cur)[0] || 0; audio.play().catch(() => {}); return; }
  if (data.settings.audioContinue && i >= 0 && i < data.audio.length - 1) playAudio(data.audio[i + 1].id);
  else { audio.pause(); live.audioId = null; renderTransport(); broadcast(); }
}
audio.addEventListener('ended', audioFinished);
// Out point and automatic fade-out before it.
audio.addEventListener('timeupdate', () => {
  const a = data.audio.find(x => x.id === live.audioId);
  if (!a || audio.paused) return;
  const [, outPt] = trimOf(a), end = outPt ?? audio.duration;
  if (!isFinite(end)) return;
  if ((!a.loop || a.cueTo) && !fadingOut && fadeOut(a) > 0 && end - audio.currentTime <= fadeOut(a)) { fadingOut = true; fadeTo(0, Math.max(0.1, end - audio.currentTime)); }
  if (a.loop && outPt == null && audio.duration - audio.currentTime < 0.08) { audioFinished(); return; } // loop just before the end, so there's no gap
  if (outPt && audio.currentTime >= outPt) audioFinished();
});
audio.addEventListener('timeupdate', () => updateTransportTime());

function buildPayload() {
  const s = liveSlide();
  const p = data.presentations[live.presId];
  let nextS = null, nextLabel = '', curLabel = '';
  if (p && s) {
    let ni = nextSeqIndex(p, live.seq, 1);
    if (ni < 0 && p.loop) ni = nextSeqIndex(p, -1, 1);
    if (ni >= 0) { nextS = slideAtStep(p.slides[seqOf(p)[ni]], 0); nextLabel = groupOf(p, nextS.groupId)?.name || ''; }
    curLabel = groupOf(p, s.groupId)?.name || '';
    const cue = s.cueTo && cueValid(s.cueTo) ? s.cueTo : null;
    if (cue?.kind === 'slide' || cue?.kind === 'pres') {
      const cp = data.presentations[cue.presId];
      const k = cue.kind === 'slide' ? cue.seq : nextSeqIndex(cp, -1, 1);
      if (cp && k >= 0) { nextS = slideAtStep(cp.slides[seqOf(cp)[k]], 0); nextLabel = 'Cue: ' + cueLabel(cue); }
    } else if (cue) { nextS = null; nextLabel = 'Cue: ' + cueLabel(cue); }
    // Animations still to come on this slide: Next plays the next one, so that's what the preview shows.
    const steps = buildSteps(s);
    if (!s.html && live.slideOn && live.build < steps) { nextS = slideAtStep(s, live.build + 1); nextLabel = `Animation ${live.build + 1} of ${steps}`; }
  }
  return {
    slide: s && live.slideOn ? s : null,
    slideKey: live.slideId + ':' + live.stamp,
    buildStep: live.build,
    media: live.mediaId ? data.media.find(m => m.id === live.mediaId) || null : null,
    mediaStart: live.mediaStart, mediaTake: live.mediaTake, mediaPaused: live.mediaPaused, mediaPausedPos: live.mediaPausedPos,
    overlay: live.overlayId ? data.media.find(m => m.id === live.overlayId) || null : null, overlayStart: live.overlayStart, overlayTake: live.overlayTake,
    // Videos on the live slide — PowerPoint or HTML (Slide Video panel); only valid for the slide they were set on.
    slideVideo: live.slideVideo && live.slideVideo.slideId === live.slideId && live.slideVideo.stamp === live.stamp ? live.slideVideo : null,
    // Laser pointer from a presenter's phone.
    laser: live.laser || null,
    props: live.props.map(id => data.props.find(x => x.id === id)).filter(Boolean).map(pr => (pr.kind === 'l3' ? { ...pr, startedAt: live.propStarts?.[pr.id] || 0 } : pr)),
    message: live.message,
    timers: data.timers,
    transition: { type: data.settings.transition, dur: data.settings.transDur },
    output: data.settings.output,
    logo: live.logo && data.settings.logo ? data.settings.logo : null,
    test: !!live.testPattern,
    stage: { audience: data.settings.stageAudience !== false, layout: data.settings.stageLayout, timerId: data.settings.stageTimer, msg: live.stageMsgOn ? live.stageMsg : '', next: nextS, nextLabel, curLabel, notes: s?.notes || '', presName: p?.name || '' },
  };
}
let bcPending = false;
function broadcast() {
  if (bcPending) return;
  bcPending = true;
  queueMicrotask(() => {
    bcPending = false;
    const payload = buildPayload();
    preview.update(payload);
    if (stagePrev && stagePrev.c.isConnected) stagePrev.update(payload);
    bc.postMessage({ type: 'state', payload: JSON.parse(JSON.stringify(payload)) });
    renderLiveUI(payload);
    saveSession();
    sendRemoteState();
  });
}

// ---------- Generic UI: modal & context menu ----------
let modalStack = [];
function openModal(title, body, buttons = [], { wide = false, cls = '' } = {}) {
  const back = h('div', { class: 'modal-back' });
  const foot = h('div', { class: 'modal-foot' });
  const close = () => { back.remove(); modalStack = modalStack.filter(m => m !== entry); };
  buttons.forEach(b => foot.append(h('button', { class: 'small-btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''), onclick: b.onClick }, b.label)));
  back.append(h('div', { class: 'modal' + (wide ? ' wide' : '') + (cls ? ' ' + cls : '') }, h('div', { class: 'modal-head' }, title), h('div', { class: 'modal-body' }, body), buttons.length ? foot : null));
  back.addEventListener('mousedown', e => { if (e.target === back) (buttons[0]?.onClick || close)(); });
  document.body.append(back);
  const entry = { close, buttons };
  modalStack.push(entry);
  return close;
}
function ask(title, fields, okLabel = 'OK') {
  return new Promise(res => {
    const form = h('div', { class: 'form' }); const inputs = {};
    for (const f of fields) {
      let inp;
      if (f.type === 'textarea') { inp = h('textarea', { rows: f.rows || 10, placeholder: f.placeholder || '' }); inp.value = f.value || ''; }
      else if (f.type === 'select') { inp = h('select', {}, f.options.map(o => h('option', { value: o.value, selected: o.value === f.value }, o.label))); }
      else { inp = h('input', { type: f.type || 'text', placeholder: f.placeholder || '' }); inp.value = f.value ?? ''; }
      inputs[f.key] = inp;
      form.append(h('label', { class: 'field' }, h('span', {}, f.label), inp));
    }
    const close = openModal(title, form, [
      { label: 'Cancel', onClick: () => { close(); res(null); } },
      { label: okLabel, primary: true, onClick: () => { const o = {}; for (const k in inputs) o[k] = inputs[k].value; close(); res(o); } },
    ]);
    setTimeout(() => Object.values(inputs)[0]?.focus(), 30);
  });
}
function hideMenu() { $$('body > .ctx').forEach(m => m.remove()); }
function showMenu(x, y, items) {
  hideMenu();
  const build = (list, m) => {
    for (const it of list) {
      if (!it) continue;
      if (it === '-') { m.append(h('div', { class: 'ctx-sep' })); continue; }
      const row = h('div', { class: 'ctx-item' + (it.disabled ? ' disabled' : '') + (it.sub ? ' has-sub' : '') },
        h('span', { class: 'ctx-check' }, it.checked ? '✓' : ''),
        it.color ? h('span', { class: 'swatch', style: { background: it.color } }) : null,
        h('span', { class: 'ctx-label' }, it.label), it.sub ? h('span', { class: 'ctx-arrow' }, '›') : null);
      if (it.sub) { const sm = h('div', { class: 'ctx sub' }); build(it.sub, sm); row.append(sm); }
      else if (!it.disabled) row.addEventListener('click', () => { hideMenu(); it.onClick(); });
      m.append(row);
    }
  };
  const m = h('div', { class: 'ctx' }); build(items, m); document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 6) + 'px';
}
document.addEventListener('mousedown', e => { if (!e.target.closest('.ctx')) hideMenu(); });

// ---------- Rendering: top level ----------
function renderAll() {
  $$('#modes button').forEach(b => b.classList.toggle('active', b.dataset.mode === ui.mode));
  renderSidebar(); renderPresBar(); renderCenter(); renderBin(); renderTransport(); renderQuickTimers(); renderMediaTransport();
  broadcast();
}
function renderCenter() {
  $('#bin').classList.toggle('hidden', ui.mode !== 'show');
  if (ui.mode === 'edit') renderEditor();
  else if (ui.mode === 'reflow') renderReflow();
  else renderShow();
}
function setMode(m) {
  if (ui.mode === 'reflow' && m !== 'reflow') applyReflow();
  ui.mode = m; ui.selEl = null;
  if (m !== 'edit') ui.editProp = null;
  renderAll();
}
function openPres(id, plId = null, plIdx = null) {
  if (ui.mode === 'reflow') applyReflow();
  ui.presId = id; ui.plId = plId; ui.plIdx = plIdx; ui.selSlide = 0; ui.selEl = null;
  renderSidebar(); renderPresBar(); renderCenter();
}

// ---------- Sidebar ----------
function renderSidebar() {
  const lib = $('#lib-list'); lib.innerHTML = '';
  const f = ui.filter.toLowerCase();
  const list = Object.values(data.presentations).filter(p => !f || p.name.toLowerCase().includes(f) || p.slides.some(s => slideText(s).toLowerCase().includes(f))).sort((a, b) => a.name.localeCompare(b.name));
  for (const p of list) {
    const row = h('div', { class: 'row' + (ui.presId === p.id && !ui.plId ? ' active' : ''), draggable: 'true' }, icon('doc'), h('span', { class: 'name' }, p.name), live.presId === p.id ? h('span', { class: 'live-dot' }) : null);
    row.onclick = () => openPres(p.id);
    row.ondragstart = e => e.dataTransfer.setData('text/pres', p.id);
    row.oncontextmenu = e => { e.preventDefault(); presMenu(e, p); };
    lib.append(row);
  }
  if (!list.length) lib.append(h('div', { class: 'row', style: { color: 'var(--faint)' } }, f ? 'No matches' : 'No presentations'));

  const pll = $('#pl-list'); pll.innerHTML = '';
  for (const pl of data.playlists) {
    const open = ui.plOpen[pl.id] !== false;
    const row = h('div', { class: 'row' }, h('span', { class: 'caret' + (open ? ' open' : '') }, '▶'), icon('playlist'), h('span', { class: 'name' }, pl.name), h('span', { style: { color: 'var(--faint)' } }, String(pl.items.filter(i => i.type !== 'header').length)));
    row.onclick = () => { ui.plOpen[pl.id] = !open; renderSidebar(); };
    row.oncontextmenu = e => { e.preventDefault(); playlistMenu(e, pl); };
    dropTarget(row, e => {
      const pid = e.dataTransfer.getData('text/pres');
      if (pid) { pl.items.push({ id: uid(), type: 'pres', presId: pid }); commit(); renderSidebar(); }
    });
    pll.append(row);
    if (!open) continue;
    pl.items.forEach((it, idx) => {
      let r;
      if (it.type === 'header') r = h('div', { class: 'row indent header-item' }, h('span', { class: 'name' }, it.name));
      else if (it.type === 'media') { const m = data.media.find(x => x.id === it.mediaId); r = h('div', { class: 'row indent' + (live.mediaId === it.mediaId ? ' active' : '') }, icon('media'), h('span', { class: 'name' }, m?.name || 'Missing media'), it.cueTo ? cueTag(it.cueTo, 18) : null); r.onclick = () => m && setMedia(m.id); }
      else {
        const p = data.presentations[it.presId];
        r = h('div', { class: 'row indent' + (ui.plId === pl.id && ui.plIdx === idx ? ' active' : '') }, icon('doc'), h('span', { class: 'name' }, p ? p.name : 'Missing presentation'), it.cueTo ? cueTag(it.cueTo, 18) : null, p && live.presId === p.id && live.plIdx === idx ? h('span', { class: 'live-dot' }) : null);
        r.onclick = () => p && openPres(p.id, pl.id, idx);
      }
      r.draggable = true;
      r.ondragstart = e => e.dataTransfer.setData('text/plitem', pl.id + ':' + idx);
      r.oncontextmenu = e => { e.preventDefault(); showMenu(e.clientX, e.clientY, [
        it.type === 'header' ? { label: 'Rename Header…', onClick: async () => { const v = await ask('Rename Header', [{ key: 'n', label: 'Name', value: it.name }]); if (v) { it.name = v.n; commit(); renderSidebar(); } } } : null,
        it.type !== 'header' ? cueMenuItem(it, plItemName(it)) : null,
        { label: 'Remove from Playlist', onClick: () => { pl.items.splice(idx, 1); if (ui.plId === pl.id) ui.plIdx = null; commit(); renderSidebar(); } },
      ]); };
      dropTarget(r, e => {
        const pid = e.dataTransfer.getData('text/pres');
        const pli = e.dataTransfer.getData('text/plitem');
        const mid = e.dataTransfer.getData('text/media');
        if (pid) pl.items.splice(idx, 0, { id: uid(), type: 'pres', presId: pid });
        else if (mid) pl.items.splice(idx, 0, { id: uid(), type: 'media', mediaId: mid });
        else if (pli) {
          const [fromPl, fromIdx] = pli.split(':'); const src = data.playlists.find(x => x.id === fromPl);
          if (!src) return;
          const [moved] = src.items.splice(+fromIdx, 1);
          const to = src === pl && +fromIdx < idx ? idx - 1 : idx;
          pl.items.splice(to, 0, moved);
        } else return;
        ui.plIdx = null; commit(); renderSidebar();
      }, 'drop-before');
      pll.append(r);
    });
  }
}
function dropTarget(node, onDrop, cls = 'drop-target') {
  node.addEventListener('dragover', e => { e.preventDefault(); node.classList.add(cls); });
  node.addEventListener('dragleave', () => node.classList.remove(cls));
  node.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); node.classList.remove(cls); onDrop(e); });
}
function presMenu(e, p) {
  showMenu(e.clientX, e.clientY, [
    { label: 'Rename…', onClick: async () => { const v = await ask('Rename Presentation', [{ key: 'n', label: 'Name', value: p.name }]); if (v?.n) { p.name = v.n; commit(); renderAll(); } } },
    { label: 'Duplicate', onClick: () => { const c = clone(p); c.id = uid(); c.name += ' copy'; c.slides.forEach(s => (s.id = uid())); data.presentations[c.id] = c; commit(); renderSidebar(); } },
    p.source?.path ? { label: 'Refresh from PowerPoint', onClick: () => refreshFromPowerPoint(p) } : null,
    { label: 'Add to Playlist', sub: data.playlists.length ? data.playlists.map(pl => ({ label: pl.name, onClick: () => { pl.items.push({ id: uid(), type: 'pres', presId: p.id }); commit(); renderSidebar(); } })) : [{ label: 'No playlists', disabled: true }] },
    { label: 'Apply Theme', sub: data.themes.map(t => ({ label: t.name, onClick: () => { applyTheme(p, t); } })) },
    p.htmlDeck ? { label: 'Reload HTML Slides', onClick: () => importHtmlDeck(p.htmlDeck.src, p).catch(err => toast('Could not reload: ' + err.message + ' — is the file still at ' + p.htmlDeck.src + '?')) } : null,
    p.htmlDeck ? { label: 'Reload HTML Slides From…', onClick: async () => { const src = await lumen.pickDeck(); if (src) importHtmlDeck(src, p).catch(err => toast('Could not reload: ' + err.message)); } } : null,
    '-',
    { label: 'Delete', onClick: () => {
      delete data.presentations[p.id];
      // An HTML deck's files go too, unless another presentation (a duplicate) still uses them.
      if (p.htmlDeck && desktop && !Object.values(data.presentations).some(x => x.htmlDeck?.id === p.htmlDeck.id)) lumen.deleteDeck(p.htmlDeck.id);
      data.playlists.forEach(pl => (pl.items = pl.items.filter(i => i.presId !== p.id)));
      if (ui.presId === p.id) ui.presId = null;
      if (live.presId === p.id) { live.presId = null; live.slideId = null; }
      commit(); renderAll();
    } },
  ]);
}
function playlistMenu(e, pl) {
  showMenu(e.clientX, e.clientY, [
    { label: 'Rename…', onClick: async () => { const v = await ask('Rename Playlist', [{ key: 'n', label: 'Name', value: pl.name }]); if (v?.n) { pl.name = v.n; commit(); renderSidebar(); } } },
    { label: 'Add Header…', onClick: async () => { const v = await ask('New Header', [{ key: 'n', label: 'Header name', value: 'Section' }]); if (v?.n) { pl.items.push({ id: uid(), type: 'header', name: v.n }); commit(); renderSidebar(); } } },
    { label: 'Add Presentation', sub: Object.values(data.presentations).map(p => ({ label: p.name, onClick: () => { pl.items.push({ id: uid(), type: 'pres', presId: p.id }); commit(); renderSidebar(); } })) },
    '-',
    { label: 'Delete Playlist', onClick: () => { data.playlists = data.playlists.filter(x => x !== pl); if (ui.plId === pl.id) { ui.plId = null; ui.plIdx = null; } commit(); renderSidebar(); } },
  ]);
}
async function newPresentation() {
  const v = await ask('New Presentation', [
    { key: 'name', label: 'Name', value: 'Untitled' },
    { key: 'theme', label: 'Theme', type: 'select', value: data.settings.defaultTheme, options: data.themes.map(t => ({ value: t.id, label: t.name })) },
    { key: 'text', label: 'Lyrics / text — blank line = new slide, [Verse 1] = new group', type: 'textarea', rows: 12, placeholder: '[Verse 1]\nFirst line\nSecond line\n\nNext slide…\n\n[Chorus]\n…' },
  ], 'Create');
  if (!v) return;
  const p = makePres(v.name || 'Untitled', v.text, themeById(v.theme));
  data.presentations[p.id] = p; commit(); openPres(p.id);
}
function applyTheme(p, t) {
  p.themeId = t.id;
  for (const s of p.slides) {
    s.bg = t.slideBg || null;
    const rest = s.elements.filter(e => !e.fromTheme).map(e => e.type !== 'text' ? e : e.role ? { ...roleEl(e.text, t, e.role), id: e.id } : { ...textElFromTheme(e.text, t), id: e.id });
    s.elements = [...themeExtras(t), ...rest];
  }
  commit(); renderAll(); toast(`Applied “${t.name}” to ${p.name}`);
}

// ---------- Presentation bar ----------
function renderPresBar() {
  const p = curPres();
  $('#pres-title').innerHTML = '';
  $('#pres-bar').style.visibility = p ? 'visible' : 'hidden';
  if (!p) return;
  const pl = data.playlists.find(x => x.id === ui.plId);
  $('#pres-title').append(p.name);
  if (pl) $('#pres-title').append(h('small', {}, 'in ' + pl.name));
  const sel = $('#arr-sel'); sel.innerHTML = '';
  sel.append(h('option', { value: '' }, 'Master'));
  p.arrangements.forEach(a => sel.append(h('option', { value: a.id, selected: a.id === p.activeArr }, a.name)));
  $('#pres-loop').checked = !!p.loop;
  $('#zoom').value = ui.zoom;
  // Refresh from PowerPoint: shown for imported decks; lit up when the file has been saved since.
  const rb = $('#pres-refresh');
  rb.hidden = !(desktop && p.source?.path);
  rb.classList.remove('changed'); rb.textContent = '↻ Refresh from PowerPoint';
  rb.onclick = () => refreshFromPowerPoint(p);
  if (!rb.hidden) lumen.sourceStat(p.source.path).then(st => {
    if (curPres() !== p) return;
    if (!st) { rb.textContent = '↻ PowerPoint file not found'; return; }
    if (st.mtime > (p.source.mtime || 0) + 1000) { rb.classList.add('changed'); rb.textContent = '↻ Changed in PowerPoint — Refresh'; }
  }).catch(() => {});
}

// ---------- Show mode grid ----------
// Slides with a video on them (PowerPoint videos, or HTML slides whose page has a <video>).
const slideHasVideo = s => !!s && (s.elements?.some(e => e.type === 'video') || (s.html?.videos || 0) > 0);
function slideTile(p, si, seqIdx, { compact = false } = {}) {
  const s = p.slides[si], g = groupOf(p, s.groupId);
  const tile = h('div', { class: 'tile' + (s.disabled ? ' disabled' : '') + (ui.selSlide === si ? ' selected' : ''), 'data-si': si, 'data-seq': seqIdx, 'data-sid': s.id, draggable: 'true' });
  const th = h('div', { class: 'thumb' });
  const c = makeScreen(th);
  if (s.mediaCue) { const m = data.media.find(x => x.id === s.mediaCue); if (m) c.append(mediaNode(m, { play: false })); }
  c.append(slideNode(s));
  // Hover over a slide with a video: scrub through that video, in its place on the slide.
  const vEl = s.elements?.find(e => e.type === 'video' && e.video?.file);
  if (vEl) {
    const box = [...c.querySelectorAll('.el')].find(n => n._el === vEl);
    if (box) hoverScrub(th, () => mediaSrc({ file: vEl.video.file }), { into: box, fit: 'fill', range: d => [vEl.trimSt || 0, vEl.trimEnd || d] });
  }
  const badges = [];
  if (s.mediaCue) badges.push(h('span', { class: 'badge', title: 'Media cue' }, '▣'));
  if (s.autoAdvance) badges.push(h('span', { class: 'badge', title: 'Auto-advance' }, +s.autoAdvance.toFixed(1) + 's'));
  if (s.elements?.some(e => e.type === 'video' && e.loop)) badges.push(h('span', { class: 'badge', title: 'The video on this slide loops' }, '⟳'));
  if (s.builds?.length) badges.push(h('span', { class: 'badge', title: `${s.builds.length} animation${s.builds.length > 1 ? 's' : ''} over ${buildSteps(s)} click${buildSteps(s) === 1 ? '' : 's'}` }, '✦' + (buildSteps(s) || '')));
  if (s.cueTo && cueValid(s.cueTo)) badges.push(cueTag(s.cueTo, 22));
  if (s.transition && s.transition !== 'dissolve') badges.push(h('span', { class: 'badge', title: 'Transition: ' + (TRANSITIONS.find(t => t[0] === s.transition)?.[1] || s.transition) }, '⇄'));
  tile.append(th, h('span', { class: 'live-tag' }, 'LIVE'), h('div', { class: 'tile-label', style: { background: g ? g.color : '#3a3a3a' } },
    h('span', { class: 'num' }, String(seqIdx + 1)), slideHasVideo(s) ? h('span', { class: 'vid-tag', title: 'This slide has a video', html: I.video }) : null,
    h('span', { class: 'gname' }, s.label || (g ? g.name : '')), compact ? null : badges));
  return tile;
}
function renderShow() {
  const body = $('#center-body'); clearNode(body);
  const p = curPres();
  if (!p) { body.append(h('div', { class: 'empty' }, 'Select a presentation from the Library or a Playlist,\nor press ⌘N to create one.')); return; }
  const grid = h('div', { class: 'slide-grid' });
  grid.style.setProperty('--tile', ui.zoom + 'px');
  seqOf(p).forEach((si, i) => grid.append(slideTile(p, si, i)));
  const add = h('div', { class: 'add-tile', title: 'Add slide' }, '+');
  add.onclick = () => { const t = themeById(p.themeId); p.slides.push(newSlide('', t)); commit(); ui.selSlide = p.slides.length - 1; ui.mode = 'edit'; renderAll(); };
  grid.append(add);
  grid.addEventListener('click', e => {
    const t = e.target.closest('.tile'); if (!t) return;
    ui.selSlide = +t.dataset.si;
    if (previewOn()) { setCue(p.id, +t.dataset.seq); return; }
    if (ui.presId !== live.presId || live.plIdx !== ui.plIdx) { live.plId = ui.plId; live.plIdx = ui.plIdx; }
    goLive(p.id, +t.dataset.seq);
    $$('.tile.selected', grid).forEach(x => x.classList.remove('selected')); t.classList.add('selected');
  });
  grid.addEventListener('dblclick', e => { const t = e.target.closest('.tile'); if (t) { ui.selSlide = +t.dataset.si; setMode('edit'); } });
  grid.addEventListener('contextmenu', e => { const t = e.target.closest('.tile'); if (!t) return; e.preventDefault(); slideMenu(e, p, +t.dataset.si); });
  grid.addEventListener('dragstart', e => { const t = e.target.closest('.tile'); if (t) e.dataTransfer.setData('text/slide', t.dataset.si); });
  grid.addEventListener('dragover', e => {
    const t = e.target.closest('.tile'); if (!t) return; e.preventDefault();
    $$('.drop-before,.media-over', grid).forEach(x => x.classList.remove('drop-before', 'media-over'));
    t.classList.add(e.dataTransfer.types.includes('text/media') ? 'media-over' : 'drop-before');
  });
  grid.addEventListener('dragleave', e => { if (!grid.contains(e.relatedTarget)) $$('.drop-before,.media-over', grid).forEach(x => x.classList.remove('drop-before', 'media-over')); });
  grid.addEventListener('drop', e => {
    const t = e.target.closest('.tile'); if (!t) return; e.preventDefault();
    const to = +t.dataset.si, mid = e.dataTransfer.getData('text/media'), from = e.dataTransfer.getData('text/slide');
    if (mid) p.slides[to].mediaCue = mid;
    else if (from !== '') {
      if (p.activeArr) { toast('Switch to the Master arrangement to reorder slides'); renderShow(); return; }
      const [m] = p.slides.splice(+from, 1); p.slides.splice(+from < to ? to - 1 : to, 0, m);
    }
    commit(); renderShow();
  });
  body.append(grid);
  markLive();
  renderCue();
}
function slideMenu(e, p, si) {
  const s = p.slides[si];
  showMenu(e.clientX, e.clientY, [
    cueMenuItem(s, 'this slide'),
    '-',
    { label: 'Group', sub: [
      ...p.groups.map(g => ({ label: g.name, color: g.color, checked: s.groupId === g.id, onClick: () => { s.groupId = g.id; commit(); renderCenter(); } })),
      '-',
      { label: 'New Group…', onClick: async () => {
        const v = await ask('New Group', [{ key: 'n', label: 'Name', value: 'Chorus' }, { key: 'c', label: 'Color', type: 'color', value: '#d6336c' }, { key: 'k', label: 'Hotkey (one letter)', value: 'c' }]);
        if (!v?.n) return;
        const g = { id: uid(), name: v.n, color: v.c, hotkey: (v.k || v.n[0]).toLowerCase()[0] }; p.groups.push(g); s.groupId = g.id; commit(); renderCenter();
      } },
      { label: 'Remove from Group', disabled: !s.groupId, onClick: () => { s.groupId = null; commit(); renderCenter(); } },
      { label: 'Edit Groups…', onClick: () => editGroups(p) },
    ] },
    { label: 'Media Cue', sub: [
      { label: 'None', checked: !s.mediaCue, onClick: () => { s.mediaCue = null; commit(); renderCenter(); } },
      ...data.media.map(m => ({ label: m.name, checked: s.mediaCue === m.id, onClick: () => { s.mediaCue = m.id; commit(); renderCenter(); } })),
    ] },
    { label: 'Auto-Advance', sub: [0, 3, 5, 8, 10, 15, 30].map(n => ({ label: n ? n + ' seconds' : 'Off', checked: (s.autoAdvance || 0) === n, onClick: () => { s.autoAdvance = n; commit(); renderCenter(); } })) },
    { label: 'Transition', sub: [[null, 'Use Default'], ...TRANSITIONS].map(([t, l]) => ({ label: l, checked: (s.transition || null) === t, onClick: () => { s.transition = t; commit(); renderCenter(); } })) },
    s.builds?.length ? { label: `Remove ${s.builds.length} Animation${s.builds.length > 1 ? 's' : ''}`, onClick: () => { s.builds = []; commit(); renderCenter(); broadcast(); } } : null,
    '-',
    { label: 'Edit Slide', onClick: () => { ui.selSlide = si; setMode('edit'); } },
    { label: 'Label…', onClick: async () => { const v = await ask('Slide Label', [{ key: 'l', label: 'Label (shown instead of group name)', value: s.label }]); if (v) { s.label = v.l; commit(); renderCenter(); } } },
    { label: 'Insert New Slide After', onClick: () => { p.slides.splice(si + 1, 0, newSlide('', themeById(p.themeId), s.groupId)); commit(); renderCenter(); } },
    { label: 'Duplicate', onClick: () => duplicateSlide(p, si) },
    { label: s.disabled ? 'Enable Slide' : 'Disable Slide', onClick: () => { s.disabled = !s.disabled; commit(); renderCenter(); } },
    '-',
    { label: 'Delete Slide', onClick: () => deleteSlide(p, si) },
  ]);
}
// New element ids for a copied slide, with its builds pointed at the copies.
function reidSlide(c) {
  const map = {};
  c.elements.forEach(e => { const n = uid(); map[e.id] = n; e.id = n; });
  (c.builds || []).forEach(b => { b.id = uid(); b.els = b.els.map(id => map[id]).filter(Boolean); });
}
function duplicateSlide(p, si) {
  const c = clone(p.slides[si]); c.id = uid(); reidSlide(c);
  p.slides.splice(si + 1, 0, c); ui.selSlide = si + 1; commit(); renderCenter();
}
function deleteSlide(p, si) {
  if (p.slides.length <= 1) return toast('A presentation needs at least one slide');
  const [s] = p.slides.splice(si, 1);
  if (live.slideId === s.id) { live.slideOn = false; }
  ui.selSlide = Math.min(si, p.slides.length - 1); commit(); renderCenter(); broadcast();
}
function editGroups(p) {
  const body = h('div', { class: 'form' });
  const draw = () => {
    body.innerHTML = '';
    p.groups.forEach((g, i) => {
      const n = h('input', { type: 'text' }); n.value = g.name; n.oninput = () => (g.name = n.value);
      const c = h('input', { type: 'color' }); c.value = g.color; c.oninput = () => (g.color = c.value);
      const k = h('input', { type: 'text', maxlength: '1', style: { width: '36px', textAlign: 'center' } }); k.value = g.hotkey || ''; k.oninput = () => (g.hotkey = k.value.toLowerCase());
      const del = h('button', { class: 'icon-btn', title: 'Delete group', html: I.trash, onclick: () => { p.groups.splice(i, 1); p.slides.forEach(s => s.groupId === g.id && (s.groupId = null)); p.arrangements.forEach(a => (a.order = a.order.filter(x => x !== g.id))); draw(); } });
      body.append(h('div', { class: 'irow' }, c, n, k, del));
    });
    body.append(h('div', { style: { color: 'var(--faint)' } }, 'Color · Name · Hotkey. Press a group’s hotkey in Show mode to jump to it.'));
  };
  draw();
  const close = openModal('Groups — ' + p.name, body, [{ label: 'Done', primary: true, onClick: () => { close(); commit(); renderAll(); } }]);
}
function markLive() {
  $$('.tile').forEach(t => t.classList.toggle('live', ui.presId === live.presId && t.dataset.sid === live.slideId && live.slideOn));
}

// ---------- Right panel live UI ----------
let lastLiveKey = '';
function renderLiveUI(payload) {
  markLive();
  const lk = live.presId + ':' + live.plIdx + ':' + live.mediaId + ':' + live.overlayId;
  if (lk !== lastLiveKey) { lastLiveKey = lk; renderSidebar(); renderMediaTransport(); }
  const act = { logo: !!payload.logo, slide: !!payload.slide, media: !!payload.media || !!payload.overlay, props: payload.props.length > 0, messages: !!payload.message, audio: !!live.audioId && !audio.paused };
  $$('.layers button').forEach(b => b.classList.toggle('active', !!act[b.dataset.layer]));
  const p = data.presentations[live.presId];
  const s = liveSlide();
  const lbl = $('#live-label'); lbl.innerHTML = '';
  if (p && s) lbl.append(h('b', {}, p.name), ` · ${live.seq + 1}/${seqOf(p).length}` + (payload.stage.curLabel ? ' · ' + payload.stage.curLabel : '') + (buildSteps(s) ? ` · build ${live.build}/${buildSteps(s)}` : ''));
  else lbl.textContent = 'Nothing live';
  // While the live slide has animations left, this box shows the next one (as PowerPoint's presenter view does).
  const anim = /^Animation \d/.test(payload.stage.nextLabel || '');
  $('#next-title').textContent = anim ? 'Next Animation · ' + payload.stage.nextLabel.replace('Animation ', '') : 'Next Slide';
  nextHost.innerHTML = '';
  const c = makeScreen(nextHost);
  if (payload.stage.next) c.append(slideNode(payload.stage.next));
  $('#live-notes').textContent = s?.notes || '';
  if (ui.binTab === 'media' || ui.binTab === 'props' || ui.binTab === 'messages' || ui.binTab === 'audio') markBinLive();
}

// ---------- Bin ----------
function renderBin() {
  $$('#bin-tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.binTab));
  const body = $('#bin-body'); clearNode(body);
  ({ media: binMedia, audio: binAudio, props: binProps, messages: binMessages, timers: binTimers, stage: binStage })[ui.binTab](body);
}
function pickFiles(accept, cb) {
  const fi = $('#file-input'); fi.accept = accept; fi.value = '';
  fi.onchange = () => cb([...fi.files]);
  fi.click();
}
async function importFiles(files, { folder = undefined, folderKind = undefined } = {}) {
  // The folder that's open in the bin (or the one dropped onto) is where new files of that kind go.
  if (folder === undefined) { folderKind = ui.binTab === 'audio' ? 'audio' : 'media'; folder = folderKind === 'audio' ? ui.audioFolder : ui.mediaFolder; }
  files = await importAny(files, { psdMode: 'media' });
  let n = 0;
  const toPrepare = [];
  for (const f of files) {
    const kind = f.type.startsWith('video') || VIDEO_EXT.test(f.name) ? 'video' : f.type.startsWith('image') ? 'image' : f.type.startsWith('audio') ? 'audio' : null;
    if (!kind) continue;
    const id = uid(), name = f.name.replace(/\.[^.]+$/, '');
    let file = null;
    try {
      const src = desktop && lumen.pathForFile(f);
      if (src) file = (await lumen.importMediaPath(src)).file;
      else if (desktop) file = await lumen.writeMedia(f.name || name + '.' + (f.type.split('/')[1] || 'bin'), await f.arrayBuffer());
      else await DB.put(id, f);
    } catch (e) { toast('Could not store ' + f.name + ': ' + e.message); continue; }
    const rec = file ? { id, name, file } : { id, name };
    if (folder && (kind === 'audio') === (folderKind === 'audio')) rec.folder = folder;
    if (kind === 'audio') data.audio.push(rec); else { const m = { ...rec, type: kind, loop: false }; data.media.push(m); if (kind === 'video') toPrepare.push(m); }
    n++;
  }
  if (n) { commit(); renderBin(); toast(`Imported ${n} file${n > 1 ? 's' : ''}`); }
  for (const m of toPrepare) prepareVideo(m);
}
// Video files: alpha (transparent) videos become overlays, and formats the player can't decode (ProRes, DNxHR,
// QuickTime Animation, PNG-in-MOV, HAP…) are converted once: WebM VP9 with alpha, or H.264 for opaque video.
const converting = new Map(); // media id → percent done
const convertJobs = new Map(); // job → media id
const VIDEO_EXT = /\.(mov|mp4|m4v|webm|mkv|mxf|avi|qt)$/i;
async function prepareVideo(m) {
  if (!desktop || !m.file) return;
  let info;
  try { info = await lumen.probeMedia(m.file); } catch { return; }
  if (!info?.tools) {
    if (/\.(mov|mxf|avi|mkv|qt)$/i.test(m.file)) toast(`To play ProRes and alpha videos, Lumen needs its free video tools (ffmpeg)`, { action: 'Install', onClick: () => { const close = openModal('Video Tools', toolsInstallBox(() => { close(); prepareVideo(m); }), [{ label: 'Close', onClick: () => close() }]); } });
    return;
  }
  if (!info.video) return;
  if (info.alpha) { m.alpha = true; m.overlay = true; }
  if (info.duration) m.dur = info.duration;
  commit(); renderBin();
  if (info.playable) { if (info.alpha) toast(`${m.name} has transparency — it plays over the background video`); return; }
  const job = uid();
  converting.set(m.id, 0); convertJobs.set(job, m.id); renderBin();
  const what = info.alpha ? 'transparent video' : (info.codec || 'video').toUpperCase();
  toast(`Converting ${m.name} (${what}) so it plays smoothly…`);
  try {
    const r = await lumen.convertMedia(m.file, info.alpha, job);
    m.file = r.file; delete m.thumb;
    toast(info.alpha ? `${m.name} is ready — click it to play it over the background` : `${m.name} is ready`);
  } catch (e) { toast('Could not convert ' + m.name + ': ' + e.message); }
  finally { converting.delete(m.id); convertJobs.delete(job); commit(); renderBin(); broadcast(); }
}
if (desktop) lumen.onConvertProgress(({ job, pct }) => {
  const id = convertJobs.get(job); if (id == null) return;
  converting.set(id, pct);
  const k = $(`#bin-body .media-item[data-id="${CSS.escape(id)}"] .kind`); if (k) k.textContent = `converting ${Math.round(pct)}%`;
});
function binDropZone(body) {
  body.ondragover = e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); body.classList.add('bin-drop'); } };
  body.ondragleave = () => body.classList.remove('bin-drop');
  body.ondrop = e => { if (!e.dataTransfer.files.length) return; e.preventDefault(); body.classList.remove('bin-drop'); importFiles([...e.dataTransfer.files]); };
}
// ---------- Bin folders & search (shared by the Media and Audio bins) ----------
const fmtClock = x => isFinite(x) ? `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}` : '';
function binFolders(kind) {
  const key = kind === 'audio' ? 'audioFolders' : 'mediaFolders', list = kind === 'audio' ? data.audio : data.media;
  data[key] ||= [];
  for (const m of list) if (m.folder && !data[key].includes(m.folder)) data[key].push(m.folder);
  return data[key];
}
function folderBar(kind, body) {
  const fk = kind === 'audio' ? 'audioFolder' : 'mediaFolder', sk = kind === 'audio' ? 'audioSearch' : 'mediaSearch';
  const folders = binFolders(kind);
  const bar = h('div', { class: 'bin-folders' });
  const chip = (val, label, n) => {
    const b = h('button', { class: 'folder-chip' + ((ui[fk] ?? null) === val ? ' on' : '') }, label, n != null ? h('span', {}, String(n)) : null);
    b.onclick = () => { ui[fk] = val; renderBin(); };
    if (val) {
      b.oncontextmenu = e => { e.preventDefault(); showMenu(e.clientX, e.clientY, [
        { label: 'Rename Folder…', onClick: async () => { const v = await ask('Rename Folder', [{ key: 'n', label: 'Name', value: val }]); if (!v?.n || v.n === val) return; (kind === 'audio' ? data.audio : data.media).forEach(m => m.folder === val && (m.folder = v.n)); folders[folders.indexOf(val)] = v.n; if (ui[fk] === val) ui[fk] = v.n; commit(); renderBin(); } },
        { label: 'Delete Folder (keeps its items)', onClick: () => { (kind === 'audio' ? data.audio : data.media).forEach(m => m.folder === val && delete m.folder); folders.splice(folders.indexOf(val), 1); if (ui[fk] === val) ui[fk] = null; commit(); renderBin(); } },
      ]); };
      dropTarget(b, e => { if (e.dataTransfer.files?.length) return importFiles([...e.dataTransfer.files], { folder: val, folderKind: kind });
        const id = e.dataTransfer.getData('text/media') || e.dataTransfer.getData('text/audio'); const m = [...data.media, ...data.audio].find(x => x.id === id); if (m) { m.folder = val; commit(); renderBin(); } });
    }
    return b;
  };
  const list = kind === 'audio' ? data.audio : data.media;
  bar.append(chip(null, 'All', list.length));
  folders.forEach(f => bar.append(chip(f, f, list.filter(m => m.folder === f).length)));
  bar.append(h('button', { class: 'folder-chip add', title: 'New folder', onclick: async () => { const v = await ask('New Folder', [{ key: 'n', label: 'Folder name', value: '' }]); if (v?.n && !folders.includes(v.n)) { folders.push(v.n); ui[fk] = v.n; commit(); renderBin(); } } }, '+ Folder'));
  const q = h('input', { type: 'search', class: 'bin-search', placeholder: 'Search ' + (kind === 'audio' ? 'audio' : 'media') });
  q.value = ui[sk] || '';
  q.oninput = () => { ui[sk] = q.value; const pos = q.selectionStart; renderBin(); const n = $('#bin-body .bin-search'); n?.focus(); n?.setSelectionRange(pos, pos); };
  bar.append(h('span', { class: 'spacer' }), q);
  return bar;
}
function binItems(kind) {
  const fk = kind === 'audio' ? 'audioFolder' : 'mediaFolder', sk = kind === 'audio' ? 'audioSearch' : 'mediaSearch';
  const f = fold(ui[sk] || '');
  return (kind === 'audio' ? data.audio : data.media).filter(m => (!ui[fk] || m.folder === ui[fk]) && (!f || fold(m.name).includes(f)));
}
const moveMenu = (kind, m) => ({ label: 'Move to Folder', sub: [
  { label: 'No folder', checked: !m.folder, onClick: () => { delete m.folder; commit(); renderBin(); } },
  ...binFolders(kind).map(f => ({ label: f, checked: m.folder === f, onClick: () => { m.folder = f; commit(); renderBin(); } })),
  '-', { label: 'New Folder…', onClick: async () => { const v = await ask('New Folder', [{ key: 'n', label: 'Folder name', value: '' }]); if (v?.n) { const fs = binFolders(kind); if (!fs.includes(v.n)) fs.push(v.n); m.folder = v.n; commit(); renderBin(); } } },
] });

// A still frame for each video (taken once, at its in point or a second in), plus its length.
const thumbQueue = new Set();
// Hover-scrub, like DaVinci Resolve: moving the pointer across a video's thumbnail shows that moment of the clip
// (left edge = its in point, right edge = its out point). A muted video is loaded only while the pointer is over it.
function hoverScrub(host, getSrc, { into = host, range = d => [0, d], fit = 'cover' } = {}) {
  let v = null, bar = null, want = null, seeking = false, loading = false, inside = false;
  const go = () => {
    if (!v || !(v.duration > 0) || seeking || want == null) return;
    const [a, b] = range(v.duration), t = a + want * Math.max(0, b - a);
    want = null; seeking = true;
    v.currentTime = Math.max(0, Math.min(v.duration - 0.04, t));
  };
  const start = async () => {
    if (v || loading) return;
    loading = true;
    const u = await getSrc().catch(() => null);
    loading = false;
    if (!u || !inside || v) return;
    v = h('video', { class: 'scrub-video', playsinline: true, preload: 'auto', style: { objectFit: fit } });
    v.muted = true; v.src = u;
    v.addEventListener('loadedmetadata', go);
    v.addEventListener('seeked', () => { seeking = false; v?.classList.add('on'); go(); });
    bar = h('div', { class: 'scrub-bar' });
    into.append(v); host.append(bar);
  };
  host.addEventListener('mousemove', e => {
    const r = host.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    inside = true; want = f; start(); go();
    if (bar) bar.style.left = (f * 100) + '%';
  });
  host.addEventListener('mouseleave', () => {
    inside = false;
    if (v) { v.removeAttribute('src'); v.load(); v.remove(); }
    bar?.remove(); v = bar = null; want = null; seeking = false;
  });
}
async function makeVideoThumb(m) {
  if (thumbQueue.has(m.id) || missingMedia.has(m.id)) return;
  thumbQueue.add(m.id);
  try {
    const u = await mediaSrc(m); if (!u) return;
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = u;
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = rej; setTimeout(rej, 15000); });
    // Alpha overlays often start empty (a lower third animating in), so take their still from the middle.
    v.currentTime = m.overlay ? v.duration / 2 : Math.min(trimOf(m)[0] || 1, Math.max(0, v.duration - 0.1));
    await new Promise((res, rej) => { v.onseeked = res; setTimeout(rej, 15000); });
    const c = document.createElement('canvas'); c.width = 320; c.height = Math.round(320 * (v.videoHeight / v.videoWidth || 9 / 16));
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    m.thumb = m.overlay ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.72); m.dur = v.duration;
    v.removeAttribute('src'); v.load();
    save();
    const img = $(`#bin-body .media-item[data-id="${m.id}"] .mthumb`);
    if (img) { img.querySelector('.media-fill')?.replaceWith(h('div', { class: 'media-fill' }, h('img', { src: m.thumb, alt: '' }))); }
  } catch {} finally { thumbQueue.delete(m.id); }
}

function binMedia(body) {
  binDropZone(body);
  body.append(h('div', { class: 'bin-toolbar' },
    h('button', { class: 'small-btn', onclick: () => pickFiles('image/*,video/*,.mov,.mxf,.mkv,.webm,.avi,.psd,.pptx', importFiles) }, '+ Import Media'),
    h('button', { class: 'small-btn', onclick: () => openYouTube() }, icon('youtube'), ' YouTube'),
    h('button', { class: 'small-btn', onclick: () => addCameraSource() }, icon('camera'), ' Live Camera'),
    h('button', { class: 'small-btn', onclick: () => addWebSource() }, icon('web'), ' Web Source'),
    h('button', { class: 'small-btn', onclick: async () => {
      const v = await ask('New Color / Gradient', [{ key: 'n', label: 'Name', value: 'Solid' }, { key: 'c', label: 'Color', type: 'color', value: '#1d3557' }, { key: 'css', label: 'Or CSS background (gradient)', placeholder: 'linear-gradient(135deg,#000,#333)' }]);
      if (v) { data.media.push({ id: uid(), name: v.n || 'Color', type: 'color', css: v.css.trim() || v.c, folder: ui.mediaFolder || undefined }); commit(); renderBin(); }
    } }, '+ Color'),
    missingMedia.size ? h('button', { class: 'small-btn danger', onclick: relinkDialog }, `Relink ${missingMedia.size} Missing…`) : null),
    folderBar('media', body));
  const grid = h('div', { class: 'media-grid' });
  const items = binItems('media');
  for (const m of items) {
    const miss = missingMedia.has(m.id);
    const [inPt, outPt] = trimOf(m);
    const conv = converting.get(m.id);
    const kind = conv != null ? `converting ${Math.round(conv)}%` : miss ? 'missing' : m.overlay && m.type === 'video' ? ['alpha', m.dur ? fmtClock((outPt ?? m.dur) - inPt) : ''].filter(Boolean).join(' · ') : m.type === 'color' ? (m.animate ? 'motion' : 'color') : m.type === 'camera' ? 'live camera' : m.type === 'web' ? 'web source'
      : m.type === 'video' ? [inPt || outPt ? 'trimmed' : 'video', m.mute ? 'muted' : '', rateOf(m) !== 1 ? fmtRate(m.rate) : '', m.dur ? fmtClock((outPt ?? m.dur) - inPt) : ''].filter(Boolean).join(' · ') : m.type;
    // Cameras (and VDO.Ninja feeds) show what they're capturing right now; videos show a still frame.
    const liveThumb = ui.mode === 'show' && (m.type === 'camera' || (m.type === 'web' && isNinjaURL(m.url)));
    const visual = m.type === 'video' && m.thumb ? h('div', { class: 'media-fill' }, h('img', { src: m.thumb, alt: '' })) : mediaNode(m, { play: liveThumb, muted: true });
    const th = h('div', { class: 'mthumb' + (liveThumb ? ' live-thumb' : '') + (miss ? ' missing' : '') + (m.overlay ? ' alpha-thumb' : '') }, visual, h('span', { class: 'kind' + (m.type === 'camera' || m.type === 'web' ? ' live-src' : '') + (miss ? ' miss' : '') + (m.overlay ? ' alpha' : '') + (conv != null ? ' conv' : '') }, kind));
    const it = h('div', { class: 'media-item', 'data-id': m.id, draggable: 'true' }, th, h('div', { class: 'mname' }, m.name), m.cueTo ? cueTag(m.cueTo, 24) : null);
    if (m.type === 'video' && !m.thumb && !miss && conv == null) makeVideoThumb(m);
    if (m.type === 'video' && m.loop !== false && !m.cueTo) th.append(h('span', { class: 'loop-tag', title: 'This video loops (right-click › Loop to turn it off)' }, '⟳ Loop'));
    if (m.type === 'video' && !miss && conv == null) hoverScrub(th, () => mediaSrc(m), { range: d => { const [a, b] = trimOf(m); return [a || 0, b ?? d]; }, fit: m.fit === 'contain' ? 'contain' : 'cover' });
    it.onclick = () => (conv != null ? toast('Still converting ' + m.name + '…') : miss ? relinkDialog() : armOrSetMedia(m.id));
    it.ondragstart = e => e.dataTransfer.setData('text/media', m.id);
    it.oncontextmenu = e => { e.preventDefault(); showMenu(e.clientX, e.clientY, [
      { label: 'Rename…', onClick: async () => { const v = await ask('Rename', [{ key: 'n', label: 'Name', value: m.name }]); if (v?.n) { m.name = v.n; commit(); renderBin(); } } },
      !miss ? cueMenuItem(m, m.name) : null,
      moveMenu('media', m),
      m.type === 'video' || m.type === 'image' ? { label: 'Play Over Background (Overlay)', checked: !!m.overlay, onClick: () => { m.overlay = !m.overlay; if (!m.overlay && live.overlayId === m.id) live.overlayId = null; if (m.overlay && live.mediaId === m.id) live.mediaId = null; commit(); renderBin(); broadcast(); } } : null,
      m.type === 'video' ? { label: 'Trim (In / Out Points)…', onClick: () => trimDialog(m) } : null,
      m.type === 'camera' ? { label: 'Camera Settings…', onClick: () => addCameraSource(m) } : null,
      m.type === 'web' ? { label: 'Edit URL…', onClick: () => addWebSource(m) } : null,
      m.type === 'video' ? speedMenu(m) : null,
      m.type === 'video' ? { label: 'Mute Sound', checked: !!m.mute, onClick: () => { m.mute = !m.mute; commit(); renderBin(); broadcast(); toast(m.mute ? `“${m.name}” will play with no sound` : `“${m.name}” plays with sound again`); } } : null,
      m.type === 'video' ? { label: m.cueTo ? 'Loop (off — plays once for its Cue To)' : 'Loop', checked: m.loop !== false && !m.cueTo, onClick: () => { m.loop = m.loop === false; commit(); broadcast(); } } : null,
      m.type !== 'color' && m.type !== 'web' ? { label: 'Fit', sub: [['', 'Default (fill if it’s the screen’s shape, otherwise show it all)'], ['cover', 'Fill (crop)'], ['contain', 'Fit (letterbox)'], ['fill', 'Stretch']].filter(([v]) => m.type === 'camera' ? v : true).map(([v, l]) => ({ label: l, checked: (m.fit || '') === v, onClick: () => { m.fit = v; commit(); renderBin(); broadcast(); } })) } : null,
      m.type === 'color' ? { label: 'Animate', checked: !!m.animate, onClick: () => { m.animate = !m.animate; commit(); renderBin(); broadcast(); } } : null,
      miss ? { label: 'Relink…', onClick: relinkDialog } : null,
      { label: 'Add to Playlist', sub: data.playlists.map(pl => ({ label: pl.name, onClick: () => { pl.items.push({ id: uid(), type: 'media', mediaId: m.id }); commit(); renderSidebar(); } })) },
      '-',
      { label: 'Delete', onClick: () => {
        data.media = data.media.filter(x => x !== m);
        Object.values(data.presentations).forEach(p => p.slides.forEach(s => s.mediaCue === m.id && (s.mediaCue = null)));
        if (live.mediaId === m.id) live.mediaId = null;
        if (live.overlayId === m.id) live.overlayId = null;
        if (!m.file && m.type !== 'color' && m.type !== 'camera' && m.type !== 'web') DB.del(m.id);
        commit(); renderAll();
      } },
    ]); };
    grid.append(it);
  }
  body.append(grid);
  if (!items.length) body.append(h('div', { class: 'empty', style: { position: 'static', padding: '30px' } }, data.media.length ? 'Nothing matches.' : 'No media yet — import, drop files here, or download from YouTube.'));
  markBinLive();
}

// ---------- Trim: in/out points for a video or audio file ----------
function trimDialog(m) {
  const isAudio = data.audio.includes(m);
  const el = h(isAudio ? 'audio' : 'video', { controls: true, preload: 'auto', class: 'trim-media' });
  mediaSrc(m).then(u => u && (el.src = u));
  const inI = h('input', { type: 'number', min: '0', step: '0.1' }), outI = h('input', { type: 'number', min: '0', step: '0.1', placeholder: 'end' });
  inI.value = m.in ? (+m.in).toFixed(1) : '0'; outI.value = m.out ? (+m.out).toFixed(1) : '';
  const now = h('span', { class: 'a-time' }, '0:00');
  el.ontimeupdate = () => {
    now.textContent = fmtClock(el.currentTime) + '.' + Math.floor((el.currentTime % 1) * 10);
    const o = +outI.value; if (o && el.currentTime >= o) { el.pause(); el.currentTime = o; }
  };
  const fi = h('input', { type: 'number', min: '0', max: '30', step: '0.5', placeholder: String(data.settings.audioFadeIn ?? 0.5) });
  const fo = h('input', { type: 'number', min: '0', max: '30', step: '0.5', placeholder: String(data.settings.audioFadeOut ?? 2) });
  fi.value = m.fadeIn ?? ''; fo.value = m.fadeOut ?? '';
  const body = h('div', { class: 'form trim' }, el,
    h('div', { class: 'irow' }, h('label', {}, 'Playhead'), h('div', { class: 'inline' }, now,
      h('button', { class: 'small-btn', onclick: () => { inI.value = el.currentTime.toFixed(1); } }, 'Set In Here'),
      h('button', { class: 'small-btn', onclick: () => { outI.value = el.currentTime.toFixed(1); } }, 'Set Out Here'),
      h('button', { class: 'small-btn', onclick: () => { el.currentTime = +inI.value || 0; el.play(); } }, 'Play from In'))),
    h('div', { class: 'irow' }, h('label', {}, 'In (s)'), inI),
    h('div', { class: 'irow' }, h('label', {}, 'Out (s)'), outI),
    isAudio ? h('div', { class: 'irow' }, h('label', {}, 'Fades (s)'), h('div', { class: 'inline' }, h('span', { class: 'hint-text' }, 'In'), fi, h('span', { class: 'hint-text' }, 'Out'), fo)) : null,
    h('div', { class: 'hint-text' }, isAudio ? 'The track plays from In to Out, fading in and out. Leave fades blank to use the Audio bin’s defaults.' : 'The video plays (and loops) between In and Out.'));
  const close = openModal('Trim — ' + m.name, body, [
    { label: 'Clear Points', onClick: () => { inI.value = '0'; outI.value = ''; } },
    { label: 'Cancel', onClick: () => { el.pause(); close(); } },
    { label: 'Save', primary: true, onClick: () => {
      const a = Math.max(0, +inI.value || 0), b = +outI.value || 0;
      if (b && b <= a) return toast('Out must be after In');
      m.in = a || undefined; m.out = b || undefined;
      if (isAudio) { m.fadeIn = fi.value === '' ? undefined : +fi.value; m.fadeOut = fo.value === '' ? undefined : +fo.value; }
      if (!isAudio) delete m.thumb; // retake the still at the new in point
      el.pause(); close(); commit(); renderBin(); broadcast();
    } },
  ], { wide: true });
}
function markBinLive() {
  $$('#bin-body .media-grid .media-item').forEach(n => n.classList.toggle('live', n.dataset.id === live.mediaId || n.dataset.id === live.overlayId));
  $$('#bin-body .prop-grid .media-item').forEach(n => n.classList.toggle('live', live.props.includes(n.dataset.id)));
  $$('#bin-body tr[data-aid]').forEach(n => n.classList.toggle('live', n.dataset.aid === live.audioId));
  $$('#bin-body [data-msg]').forEach(b => { const on = live.message?.id === b.dataset.msg; b.textContent = on ? 'Hide' : 'Show'; b.classList.toggle('on', on); });
}
function binAudio(body) {
  binDropZone(body);
  const cont = h('input', { type: 'checkbox' }); cont.checked = !!data.settings.audioContinue;
  cont.onchange = () => { data.settings.audioContinue = cont.checked; commit(); };
  const fi = h('input', { type: 'number', min: '0', max: '30', step: '0.5', class: 'num-sm', title: 'Default fade-in (seconds)' }); fi.value = data.settings.audioFadeIn ?? 0.5;
  const fo = h('input', { type: 'number', min: '0', max: '30', step: '0.5', class: 'num-sm', title: 'Default fade-out (seconds)' }); fo.value = data.settings.audioFadeOut ?? 2;
  fi.onchange = () => { data.settings.audioFadeIn = clamp(+fi.value || 0, 0, 30); commit(); };
  fo.onchange = () => { data.settings.audioFadeOut = clamp(+fo.value || 0, 0, 30); commit(); };
  body.append(h('div', { class: 'bin-toolbar' },
    h('button', { class: 'small-btn', onclick: () => pickFiles('audio/*', importFiles) }, '+ Import Audio'),
    h('button', { class: 'small-btn', onclick: () => openYouTube('audio') }, icon('youtube'), ' YouTube'),
    h('label', { class: 'bar-field chk' }, cont, 'Play next automatically'),
    h('label', { class: 'bar-field' }, 'Fade in', fi, 's'), h('label', { class: 'bar-field' }, 'out', fo, 's'),
    missingMedia.size ? h('button', { class: 'small-btn danger', onclick: relinkDialog }, `Relink ${missingMedia.size} Missing…`) : null),
    folderBar('audio', body));
  const tb = h('table', { class: 'bin-table' }, h('tr', {}, h('th', {}, '#'), h('th', { class: 'grow' }, 'Name'), h('th', {}, 'Length'), h('th', {}, 'Folder'), h('th', {}, '')));
  const items = binItems('audio');
  items.forEach((a, i) => {
    const miss = missingMedia.has(a.id), [inPt, outPt] = trimOf(a);
    const tr = h('tr', { class: 'clickable' + (miss ? ' missing' : ''), 'data-aid': a.id, draggable: 'true' }, h('td', {}, String(i + 1)),
      h('td', {}, a.name, miss ? h('span', { class: 'ks-tag miss' }, 'Missing') : null, inPt || outPt ? h('span', { class: 'ks-tag' }, 'Trimmed') : null, a.loop ? h('span', { class: 'ks-tag' }, 'Loop') : null, a.cueTo ? cueTag(a.cueTo, 30) : null),
      h('td', { class: 'hint-text' }, a.dur ? fmtClock((outPt ?? a.dur) - inPt) : ''), h('td', { class: 'hint-text' }, a.folder || ''),
      h('td', {}, h('button', { class: 'icon-btn', html: I.trash, title: 'Delete', onclick: e => { e.stopPropagation(); if (live.audioId === a.id) clearLayer('audio'); data.audio.splice(data.audio.indexOf(a), 1); if (!a.file) DB.del(a.id); commit(); renderBin(); } })));
    tr.onclick = () => (miss ? relinkDialog() : playAudio(a.id));
    tr.ondragstart = e => e.dataTransfer.setData('text/audio', a.id);
    tr.oncontextmenu = e => { e.preventDefault(); showMenu(e.clientX, e.clientY, [
      { label: 'Rename…', onClick: async () => { const v = await ask('Rename', [{ key: 'n', label: 'Name', value: a.name }]); if (v?.n) { a.name = v.n; commit(); renderBin(); } } },
      { label: 'Loop', checked: !!a.loop, onClick: () => { a.loop = !a.loop; commit(); renderBin(); if (live.audioId === a.id) renderTransport(); } },
      cueMenuItem(a, a.name),
      moveMenu('audio', a),
      { label: 'Trim & Fades…', onClick: () => trimDialog(a) },
      miss ? { label: 'Relink…', onClick: relinkDialog } : null,
    ]); };
    if (!a.dur && !miss) mediaSrc(a).then(u => { if (!u) return; const t = new Audio(); t.preload = 'metadata'; t.src = u; t.onloadedmetadata = () => { a.dur = t.duration; save(); const c = tr.children[2]; if (c) c.textContent = fmtClock((trimOf(a)[1] ?? a.dur) - trimOf(a)[0]); }; });
    tb.append(tr);
  });
  body.append(tb);
  if (!items.length) body.append(h('div', { class: 'empty', style: { position: 'static', padding: '30px' } }, data.audio.length ? 'Nothing matches.' : 'No audio yet — import, drop audio files here, or download from YouTube.'));
  markBinLive();
}
function toggleProp(id) {
  const on = !live.props.includes(id);
  live.props = on ? [...live.props, id] : live.props.filter(x => x !== id);
  live.propStarts ||= {};
  if (on) {
    // The animated lower third plays in, holds, plays out — then switches itself off.
    const st = live.propStarts[id] = Date.now(), pr = data.props.find(x => x.id === id), total = pr?.kind === 'l3' ? l3Total(pr.l3 || {}) : 0;
    if (total) setTimeout(() => { if (live.propStarts[id] === st && live.props.includes(id)) { live.props = live.props.filter(x => x !== id); broadcast(); markBinLive(); } }, total * 1000 + 100);
  }
  broadcast();
}
// ---------- Colour picker (like Photoshop's): a saturation/brightness field, a rainbow hue strip, and exact values ----------
const hsvToRgb = (hh, ss, vv) => { const f = n => { const k = (n + hh / 60) % 6; return Math.round(255 * (vv - vv * ss * Math.max(0, Math.min(k, 4 - k, 1)))); }; return [f(5), f(3), f(1)]; };
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hh = 0;
  if (d) hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(hh * 60 + 360) % 360, mx ? d / mx : 0, mx];
}
const rgbToHex = (r, g, b) => '#' + [r, g, b].map(x => x.toString(16).padStart(2, '0')).join('');
const hexToRgb = x => { const m = hexOk(x); return m ? [1, 3, 5].map(i => parseInt(m.slice(i, i + 2), 16)) : null; };
// A picker for one colour at a time: setHex() to show another colour, onChange(hex) while it's moved.
function colourPicker(onChange) {
  let H = 0, S = 0, V = 0, before = '#000000';
  const field = h('div', { class: 'cp-field' }, h('div', { class: 'cp-white' }), h('div', { class: 'cp-black' }), h('div', { class: 'cp-dot' }));
  const hue = h('div', { class: 'cp-hue' }, h('div', { class: 'cp-hue-mark' }));
  const now = h('div', { class: 'cp-now' }), was = h('div', { class: 'cp-was', title: 'Click to go back to this colour' });
  const num = (max, unit) => { const i = h('input', { type: 'number', min: 0, max, step: 1 }); return [i, h('span', { class: 'cp-unit' }, unit)]; };
  const [iH, uH] = num(360, '°'), [iS, uS] = num(100, '%'), [iB, uB] = num(100, '%'), [iR] = num(255, ''), [iG] = num(255, ''), [iBl] = num(255, '');
  const iHex = h('input', { type: 'text', class: 'cp-hex', maxlength: 7, spellcheck: 'false' });
  const row = (lbl, inp, unit) => h('label', { class: 'cp-row' }, h('span', {}, lbl), inp, unit || h('span', { class: 'cp-unit' }));
  const values = h('div', { class: 'cp-values' },
    h('div', { class: 'cp-swatches' }, h('div', { class: 'cp-sw-lbl' }, 'new'), now, was, h('div', { class: 'cp-sw-lbl' }, 'current')),
    h('div', { class: 'cp-cols' },
      h('div', {}, row('H', iH, uH), row('S', iS, uS), row('B', iB, uB)),
      h('div', {}, row('R', iR), row('G', iG), row('B', iBl))),
    h('label', { class: 'cp-row cp-hexrow' }, h('span', {}, '#'), iHex));
  const hex = () => rgbToHex(...hsvToRgb(H, S, V));
  const draw = (skip) => {
    const [r, g, b] = hsvToRgb(H, S, V), x = hex();
    field.style.background = `hsl(${H}, 100%, 50%)`;
    Object.assign($('.cp-dot', field).style, { left: S * 100 + '%', top: (1 - V) * 100 + '%', borderColor: V > 0.6 && S < 0.4 ? '#000' : '#fff' });
    $('.cp-hue-mark', hue).style.top = (1 - H / 360) * 100 + '%';
    now.style.background = x;
    if (skip !== 'hsb') { iH.value = Math.round(H); iS.value = Math.round(S * 100); iB.value = Math.round(V * 100); }
    if (skip !== 'rgb') { iR.value = r; iG.value = g; iBl.value = b; }
    if (skip !== 'hex') iHex.value = x.slice(1);
  };
  const changed = skip => { draw(skip); onChange?.(hex()); };
  const drag = (el, fn) => el.addEventListener('pointerdown', e => {
    e.preventDefault(); el.setPointerCapture(e.pointerId);
    const move = ev => { const r = el.getBoundingClientRect(); fn(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))); changed(); };
    move(e); el.onpointermove = move; el.onpointerup = () => (el.onpointermove = null);
  });
  drag(field, (x, y) => { S = x; V = 1 - y; });
  drag(hue, (x, y) => { H = Math.min(359.9, (1 - y) * 360); });
  const clamp01 = (v, m) => Math.min(m, Math.max(0, +v || 0));
  [iH, iS, iB].forEach(i => (i.oninput = () => { H = clamp01(iH.value, 360) % 360; S = clamp01(iS.value, 100) / 100; V = clamp01(iB.value, 100) / 100; changed('hsb'); }));
  [iR, iG, iBl].forEach(i => (i.oninput = () => { [H, S, V] = rgbToHsv(clamp01(iR.value, 255), clamp01(iG.value, 255), clamp01(iBl.value, 255)); changed('rgb'); }));
  iHex.oninput = () => { const c = hexToRgb(iHex.value); if (c) { [H, S, V] = rgbToHsv(...c); changed('hex'); } };
  iHex.onblur = () => draw();
  was.onclick = () => { setHex(before); onChange?.(before); };
  const setHex = x => { const c = hexToRgb(x) || [0, 0, 0]; [H, S, V] = rgbToHsv(...c); before = rgbToHex(...c); was.style.background = before; draw(); };
  return { el: h('div', { class: 'cp' }, field, hue, values), setHex, get hex() { return hex(); } };
}
// Colours of the animated lower third: the line and the corner gradient, chosen with the picker.
function colourL3(pr) {
  const l = pr.l3 ||= {};
  const orig = { accent: hexOk(l.accent) || '#ffffff', glow: hexOk(l.glow) || '#000000' };
  const cur = { ...orig };
  let which = 'glow';
  const showLive = () => { if (live.props.includes(pr.id)) { live.propStarts[pr.id] = Date.now() - L3_IN * 1000; broadcast(); } }; // new colours without replaying the entrance
  const apply = () => { l.accent = cur.accent; l.glow = cur.glow; showLive(); };
  const picker = colourPicker(x => { cur[which] = x; tabs.forEach(t => t.dataset.k === which && ($('.cp-tab-sw', t).style.background = x)); apply(); });
  const tab = (k, label) => { const t = h('button', { class: 'cp-tab', 'data-k': k, onclick: () => select(k) }, h('span', { class: 'cp-tab-sw', style: { background: cur[k] } }), label); return t; };
  const tabs = [tab('glow', 'Corner gradient'), tab('accent', 'Line')];
  const select = k => { which = k; tabs.forEach(t => t.classList.toggle('on', t.dataset.k === k)); picker.setHex(cur[k]); };
  const body = h('div', { class: 'cp-wrap' }, h('div', { class: 'cp-tabs' }, tabs), picker.el,
    h('div', { class: 'hint-text' }, live.props.includes(pr.id) ? 'The lower third on screen changes as you go.' : 'Switch the lower third on to see the colours on screen as you choose them.'));
  select('glow');
  const close = openModal('Lower Third Colours', body, [
    { label: 'Cancel', onClick: () => { Object.assign(cur, orig); apply(); close(); } },
    { label: 'OK', primary: true, onClick: () => { apply(); commit(); renderBin(); close(); } },
  ], { cls: 'cp-modal' });
}
async function editL3(pr) {
  const l = pr.l3 ||= {};
  const v = await ask('Lower Third', [
    { key: 'name', label: 'Name', value: l.name ?? '' }, { key: 'title', label: 'Title', value: l.title ?? '' },
    { key: 'hold', label: 'Stays on for (seconds, 0 = until you click it off)', type: 'number', value: l.hold ?? 4 },
    { key: 'pname', label: 'Prop name (in the list)', value: pr.name }]);
  if (!v) return;
  Object.assign(l, { name: v.name, title: v.title, hold: Math.max(0, Math.min(600, parseFloat(v.hold) || 0)) });
  pr.name = v.pname || pr.name;
  commit(); renderBin();
  if (live.props.includes(pr.id)) broadcast();
}
function binProps(body) {
  body.append(h('div', { class: 'bin-toolbar' }, h('button', { class: 'small-btn', onclick: newProp }, '+ New Prop'), h('span', { class: 'hint' }, 'Click to toggle a prop on/off · right-click to edit')));
  const grid = h('div', { class: 'prop-grid' });
  for (const pr of data.props) {
    const th = h('div', { class: 'mthumb' }); const c = makeScreen(th);
    c.append(h('div', { class: 'media-fill', style: { background: 'linear-gradient(135deg,#2a2a2a,#151515)' } }));
    renderProp(c, pr, { still: true });
    const it = h('div', { class: 'media-item', 'data-id': pr.id }, th, h('div', { class: 'mname' }, pr.name));
    it.onclick = () => toggleProp(pr.id);
    it.oncontextmenu = e => { e.preventDefault(); showMenu(e.clientX, e.clientY, [
      { label: pr.kind === 'l3' ? 'Edit Name & Title…' : 'Edit Prop', onClick: () => (pr.kind === 'l3' ? editL3(pr) : editProp(pr)) },
      pr.kind === 'l3' ? { label: 'Colours…', onClick: () => colourL3(pr) } : null,
      { label: 'Rename…', onClick: async () => { const v = await ask('Rename Prop', [{ key: 'n', label: 'Name', value: pr.name }]); if (v?.n) { pr.name = v.n; commit(); renderBin(); } } },
      { label: 'Duplicate', onClick: () => { const c2 = clone(pr); c2.id = uid(); c2.name += ' copy'; data.props.push(c2); commit(); renderBin(); } },
      '-',
      { label: 'Delete', onClick: () => { data.props = data.props.filter(x => x !== pr); live.props = live.props.filter(x => x !== pr.id); commit(); renderBin(); broadcast(); } },
    ]); };
    grid.append(it);
  }
  body.append(grid);
  markBinLive();
}
async function newProp() {
  const v = await ask('New Prop', [{ key: 'n', label: 'Name', value: 'Prop' }, { key: 't', label: 'Text', value: 'Your text' }, { key: 's', label: 'Style', type: 'select', value: 'l3', options: [{ value: 'l3', label: 'Animated lower third — name & title' }, { value: 'lower', label: 'Lower third (box)' }, { value: 'bug', label: 'Corner bug' }, { value: 'banner', label: 'Top banner' }] }]);
  if (!v) return;
  if (v.s === 'l3') {
    const pr = { id: uid(), name: v.n || 'Lower Third', kind: 'l3', l3: { name: v.t || 'Speaker Name', title: 'Title', hold: 4, w: 820, accent: '#ffffff' }, elements: [] };
    data.props.push(pr); commit(); renderBin(); return editL3(pr);
  }
  const T = baseTheme({ font: 'Montserrat', shadow: false });
  const geo = { lower: [90, 850, 900, 140, 48, 'left'], bug: [1600, 40, 280, 90, 30, 'center'], banner: [0, 0, 1920, 120, 48, 'center'] }[v.s];
  const [x, y, w, hh, size, align] = geo;
  data.props.push({ id: uid(), name: v.n || 'Prop', elements: [
    { id: uid(), type: 'shape', x, y, w, h: hh, fill: '#000000', fillAlpha: 0.7, radius: v.s === 'banner' ? 0 : 10 },
    { ...textElFromTheme(v.t, { ...T, size, align }), x: x + 20, y, w: w - 40, h: hh, padding: 8 } ] });
  commit(); renderBin();
}
async function showMessage(m) {
  if (live.message?.id === m.id) { live.message = null; return broadcast(); }
  const custom = [...new Set([...m.text.matchAll(/\{([^{}]+)\}/g)].map(x => x[1]).filter(k => !TOKEN_RE.test('{' + k + '}')))];
  let text = m.text;
  if (custom.length) {
    const v = await ask('Show “' + m.name + '”', custom.map(k => ({ key: k, label: k, value: m.last?.[k] || '' })), 'Show');
    if (!v) return;
    m.last = v; save();
    for (const k of custom) text = text.split('{' + k + '}').join(v[k]);
  }
  live.message = { id: m.id, text }; broadcast();
}
function binMessages(body) {
  body.append(h('div', { class: 'bin-toolbar' }, h('button', { class: 'small-btn', onclick: () => { data.messages.push({ id: uid(), name: 'New Message', text: 'Message text' }); commit(); renderBin(); } }, '+ New Message'),
    h('span', { class: 'hint' }, 'Tokens: {clock} {date} {timer1} {timer:Name} · any other {Field} is asked for when shown')));
  const tb = h('table', { class: 'bin-table' }, h('tr', {}, h('th', {}, 'Name'), h('th', { class: 'grow' }, 'Text'), h('th', {}, ''), h('th', {}, '')));
  data.messages.forEach((m, i) => {
    const n = h('input', { type: 'text' }); n.value = m.name; n.onchange = () => { m.name = n.value; commit(); };
    const t = h('input', { type: 'text' }); t.value = m.text; t.onchange = () => { m.text = t.value; commit(); };
    tb.append(h('tr', {}, h('td', { style: { width: '170px' } }, n), h('td', {}, t),
      h('td', {}, h('button', { class: 'small-btn', 'data-msg': m.id, onclick: () => showMessage(m) }, 'Show')),
      h('td', {}, h('button', { class: 'icon-btn', html: I.trash, onclick: () => { if (live.message?.id === m.id) live.message = null; data.messages.splice(i, 1); commit(); renderBin(); broadcast(); } }))));
  });
  body.append(tb);
  markBinLive();
}
function timerStart(t) { if (t.running) return; t.running = true; t.startedAt = Date.now(); save(); broadcast(); renderTimersUI(); }
function timerStop(t) { if (!t.running) return; t.elapsed += (Date.now() - t.startedAt) / 1000; t.running = false; save(); broadcast(); renderTimersUI(); }
function timerReset(t) { t.elapsed = 0; t.startedAt = Date.now(); save(); broadcast(); renderTimersUI(); }
function binTimers(body) {
  body.append(h('div', { class: 'bin-toolbar' }, h('button', { class: 'small-btn', onclick: () => { data.timers.push({ id: uid(), name: 'Timer ' + (data.timers.length + 1), type: 'countdown', duration: 600, target: '10:00', running: false, startedAt: 0, elapsed: 0, overrun: true }); commit(); renderBin(); renderQuickTimers(); } }, '+ New Timer'),
    h('span', { class: 'hint' }, 'Use {timer1}, {timer2}… or {timer:Name} in any slide, prop or message')));
  const tb = h('table', { class: 'bin-table' }, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Name'), h('th', {}, 'Type'), h('th', {}, 'Setting'), h('th', {}, 'Value'), h('th', {}, ''), h('th', {}, '')));
  data.timers.forEach((t, i) => {
    const n = h('input', { type: 'text' }); n.value = t.name; n.onchange = () => { t.name = n.value; commit(); renderQuickTimers(); };
    const ty = h('select', {}, [['countdown', 'Countdown'], ['countup', 'Elapsed'], ['totime', 'Countdown to time']].map(([v, l]) => h('option', { value: v, selected: t.type === v }, l)));
    ty.onchange = () => { t.type = ty.value; commit(); renderBin(); };
    let setting;
    if (t.type === 'countdown') { setting = h('input', { type: 'text', title: 'MM:SS or H:MM:SS' }); setting.value = fmtDur(t.duration); setting.onchange = () => { const parts = setting.value.split(':').map(Number).reverse(); t.duration = (parts[0] || 0) + (parts[1] || 0) * 60 + (parts[2] || 0) * 3600; commit(); broadcast(); }; }
    else if (t.type === 'totime') { setting = h('input', { type: 'time' }); setting.value = t.target; setting.onchange = () => { t.target = setting.value; commit(); broadcast(); }; }
    else setting = h('span', { style: { color: 'var(--faint)' } }, '—');
    tb.append(h('tr', {}, h('td', {}, String(i + 1)), h('td', {}, n), h('td', {}, ty), h('td', { style: { width: '110px' } }, setting),
      h('td', {}, h('span', { class: 'tval', 'data-timer': t.id }, fmtDur(timerValue(t)))),
      h('td', {}, h('span', { class: 'inline', style: { display: 'flex', gap: '4px' } },
        h('button', { class: 'icon-btn', title: t.running ? 'Stop' : 'Start', html: t.running ? I.pause : I.play, onclick: () => (t.running ? timerStop(t) : timerStart(t)) }),
        h('button', { class: 'icon-btn', title: 'Reset', html: I.reset, onclick: () => timerReset(t) }))),
      h('td', {}, h('button', { class: 'icon-btn', html: I.trash, onclick: () => { data.timers.splice(i, 1); commit(); renderBin(); renderQuickTimers(); } }))));
  });
  body.append(tb);
}
function binStage(body) {
  const lay = h('select', {}, [['current-next', 'Current / Next'], ['current-next-notes', 'Current / Next / Notes'], ['lyrics', 'Current Slide Only'], ['clock', 'Clock']].map(([v, l]) => h('option', { value: v, selected: data.settings.stageLayout === v }, l)));
  lay.onchange = () => { data.settings.stageLayout = lay.value; commit(); broadcast(); };
  const tm = h('select', {}, h('option', { value: '' }, 'First running timer'), data.timers.map(t => h('option', { value: t.id, selected: data.settings.stageTimer === t.id }, t.name)));
  tm.onchange = () => { data.settings.stageTimer = tm.value || null; commit(); broadcast(); };
  const msg = h('input', { type: 'text', placeholder: 'e.g. 5 minutes left' }); msg.value = live.stageMsg;
  const showBtn = h('button', { class: 'small-btn' + (live.stageMsgOn ? ' on' : '') }, live.stageMsgOn ? 'Hide Message' : 'Show Message');
  showBtn.onclick = () => { live.stageMsg = msg.value; live.stageMsgOn = !live.stageMsgOn; broadcast(); renderBin(); };
  msg.onkeydown = e => { if (e.key === 'Enter') { live.stageMsg = msg.value; live.stageMsgOn = true; broadcast(); renderBin(); } };
  const prevHost = h('div', { class: 'stage-prev' });
  body.append(h('div', { class: 'stage-tab' }, h('div', { class: 'form' },
    h('div', { class: 'irow' }, h('label', {}, 'Layout'), lay),
    h('div', { class: 'irow' }, h('label', {}, 'Timer'), tm),
    h('div', { class: 'irow' }, h('label', {}, 'Message'), msg, showBtn),
    h('div', { class: 'irow' }, h('label', {}, 'Audience'), (() => { const c = h('input', { type: 'checkbox' }); c.checked = data.settings.stageAudience !== false;
      c.onchange = () => { data.settings.stageAudience = c.checked; commit(); broadcast(); renderBin(); };
      return h('label', { class: 'bar-field chk' }, c, 'Show a small picture of the Audience screen'); })()),
    h('div', {}, h('button', { class: 'small-btn primary', onclick: () => openWin('stage') }, 'Open Stage Display Window'))), prevHost));
  stagePrev = new StageView(prevHost);
  broadcast();
}

// ---------- Right panel: audio transport & timers ----------
function renderTransport() {
  const box = $('#audio-transport'); box.innerHTML = '';
  const a = data.audio.find(x => x.id === live.audioId);
  const play = h('button', { class: 'icon-btn', html: audio.paused ? I.play : I.pause, title: 'Play/Pause', onclick: () => { if (!a) return; if (audio.paused) playAudioEl(a); else fadeTo(0, 0.3, () => audio.pause()); setTimeout(renderTransport, 400); broadcast(); } });
  const stop = h('button', { class: 'icon-btn', html: I.stop, title: 'Stop', onclick: () => clearLayer('audio') });
  const seek = h('input', { type: 'range', min: '0', max: '1000', value: '0', id: 'a-seek' });
  seek.oninput = () => { if (audio.duration) audio.currentTime = (seek.value / 1000) * audio.duration; };
  const vol = h('input', { type: 'range', min: '0', max: '1', step: '0.01' }); vol.value = data.settings.volume ?? 0.9;
  const loop = h('input', { type: 'checkbox', disabled: !a }); loop.checked = !!a?.loop;
  loop.onchange = () => { if (!a) return; a.loop = loop.checked; commit(); if (ui.binTab === 'audio') renderBin(); };
  vol.oninput = () => { audio.volume = +vol.value; data.settings.volume = +vol.value; save(); };
  box.append(h('div', { class: 'audio-ui' }, h('div', { class: 'a-top' }, play, stop, h('span', { class: 'a-name' }, a ? a.name : 'No audio playing'), h('span', { class: 'a-time', id: 'a-time' }, '0:00')), seek, h('div', { class: 'a-vol' }, icon('audio'), vol, h('label', { class: 'bar-field chk a-loop', title: 'Play this track over and over' }, loop, 'Loop'))));
  updateTransportTime();
}
function updateTransportTime() {
  const t = $('#a-time'), s = $('#a-seek'); if (!t) return;
  const f = x => isFinite(x) ? `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}` : '0:00';
  t.textContent = live.audioId ? `${f(audio.currentTime)} / ${f(audio.duration)}` : '';
  if (audio.duration && document.activeElement !== s) s.value = (audio.currentTime / audio.duration) * 1000;
}
audio.addEventListener('play', () => { renderTransport(); broadcast(); });
audio.addEventListener('pause', () => { renderTransport(); broadcast(); });
function renderQuickTimers() {
  const box = $('#quick-timers'); box.innerHTML = '';
  data.timers.forEach(t => box.append(h('div', { class: 'qt-row' }, h('span', { class: 'n' }, t.name),
    h('span', { class: 'v', 'data-timer': t.id }, fmtDur(timerValue(t))),
    h('button', { class: 'icon-btn', html: t.running ? I.pause : I.play, onclick: () => (t.running ? timerStop(t) : timerStart(t)) }),
    h('button', { class: 'icon-btn', html: I.reset, onclick: () => timerReset(t) }))));
  if (!data.timers.length) box.append(h('div', { style: { color: 'var(--faint)' } }, 'No timers'));
}
function renderTimersUI() { renderQuickTimers(); if (ui.binTab === 'timers' && ui.mode === 'show') renderBin(); }
function tickTimers() {
  $$('[data-timer]').forEach(n => {
    const t = data.timers.find(x => x.id === n.dataset.timer); if (!t) return;
    const v = timerValue(t); n.textContent = fmtDur(v);
    n.classList.toggle('neg', v < 0); n.classList.toggle('run', !!t.running && v >= 0);
  });
}

// ---------- Windows ----------
// Audience / Stage Out: tick every screen it should be on — two audience screens, two stage monitors, any mix.
// Any screen other than this one is filled completely (full screen); this screen gets a window. Lumen reopens
// them all next time.
async function screenMenu(kind, btn) {
  if (!desktop) return openWin(kind);
  const [screens, open] = await Promise.all([lumen.screens().catch(() => []), lumen.windowsState().catch(() => null)]);
  const what = kind === 'stage' ? 'Stage' : 'Audience';
  const on = open?.displays?.[kind] || [];
  const here = screens.find(s => s.control), others = screens.filter(s => !s.control);
  const toggle = (id, isOn) => (isOn ? lumen.closeWindow(kind, id) : lumen.openWindow(kind, id));
  const items = [
    ...others.map((s, i) => { const isOn = on.includes(s.id); return { label: `${s.label || 'Screen ' + (i + 2)} — ${s.width} × ${s.height} · full screen`, checked: isOn, onClick: () => toggle(s.id, isOn) }; }),
    others.length ? null : { label: 'No other screen — plug in the projector or TV', disabled: true },
    '-',
    here ? (() => { const isOn = on.includes(here.id) || on.includes(null); return { label: 'This screen — in a window', checked: isOn, onClick: () => toggle(on.includes(null) ? null : here.id, isOn) }; })() : null,
    on.length ? '-' : null,
    on.length ? { label: on.length > 1 ? `Close All ${what} Screens` : `Close ${what}`, onClick: () => lumen.closeWindow(kind) } : null,
  ];
  const r = btn.getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, items);
}
function openWin(kind) {
  if (desktop) return lumen.openWindow(kind === 'stage' ? 'stage' : 'output', null);
  const w = window.open(location.pathname + '?view=' + (kind === 'stage' ? 'stage' : 'output'), 'wp-' + kind, 'width=960,height=560');
  if (!w) toast('Pop-up blocked — allow pop-ups for this page');
}
bc.onmessage = e => {
  if (e.data?.type === 'hello') { bcPending = false; broadcast(); }
  if (e.data?.type === 'key') handleKey({ key: e.data.key, shiftKey: e.data.shift, preventDefault() {}, target: document.body });
};

// ---------- Keyboard ----------
function handleKey(e) {
  const mod = e.metaKey || e.ctrlKey;
  if (modalStack.length) {
    const top = modalStack[modalStack.length - 1];
    if (e.key === 'Escape') { e.preventDefault(); (top.buttons[0]?.onClick || top.close)(); }
    else if (e.key === 'Enter' && !e.target.closest?.('textarea')) { const p = top.buttons.find(b => b.primary); if (p) { e.preventDefault(); p.onClick(); } }
    return;
  }
  if (mod && e.key.toLowerCase() === 'z') { if (inField(e) && ui.mode !== 'edit') return; e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && ['1', '2', '3'].includes(e.key)) { e.preventDefault(); setMode(['show', 'edit', 'reflow'][+e.key - 1]); return; }
  if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newPresentation(); return; }
  // The desktop app's File menu owns these shortcuts; the browser build handles them here.
  if (mod && !desktop) {
    const k = e.key.toLowerCase(), cmd = e.shiftKey ? { e: exportProjectDialog, y: openYouTube }[k] : { k: openKirtanSearch, s: saveProgramFile, o: openProgramOrProject }[k];
    if (cmd) { e.preventDefault(); cmd(); return; }
  }
  if (e.key === 'F7') { e.preventDefault(); toggleLogo(); return; }
  const fk = { F1: 'all', F2: 'slide', F3: 'media', F4: 'props', F5: 'messages', F6: 'audio' }[e.key];
  if (fk) { e.preventDefault(); clearLayer(fk); return; }
  if (inField(e)) return;
  if (!mod && (e.key === '[' || e.key === ']' || e.key === '\\')) { e.preventDefault(); nudgeLiveRate(e.key === '[' ? -0.25 : e.key === ']' ? 0.25 : 0); return; }
  if (ui.mode === 'edit') return editorKey(e);
  if (ui.mode !== 'show') return;
  if (previewOn() && (e.key === ' ' || e.key === 'Enter') && !e.shiftKey) { e.preventDefault(); take(); return; }
  if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey)) { e.preventDefault(); next(); return; }
  if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey)) { e.preventDefault(); prev(); return; }
  if (mod && e.key.toLowerCase() === 'd') { const p = curPres(); if (p) { e.preventDefault(); duplicateSlide(p, ui.selSlide); } return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && curPres()) { e.preventDefault(); deleteSlide(curPres(), ui.selSlide); return; }
  if (!mod && /^[a-z]$/i.test(e.key)) {
    const p = curPres();
    if (!p) return;
    const seq = seqOf(p), k = e.key.toLowerCase();
    const start = live.presId === p.id ? live.seq : -1;
    // Jump to the start of the next occurrence of a group with this hotkey (wrapping).
    const isStart = i => { const s = p.slides[seq[i]]; return i === 0 || p.slides[seq[i - 1]].groupId !== s.groupId; };
    for (let n = 1; n <= seq.length; n++) {
      const i = (start + n + seq.length) % seq.length, s = p.slides[seq[i]];
      if (groupOf(p, s.groupId)?.hotkey === k && !s.disabled && isStart(i)) { goLive(p.id, i); return; }
    }
  }
}
document.addEventListener('keydown', e => { if (VIEW === 'control') handleKey(e); });

// ---------- Ticker ----------
function tick() { tickTokens(); tickTimers(); updateScrub(); }
