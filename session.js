'use strict';
/* Lumen: pick up exactly where you left off, and Clear to Logo.
   The session (what's open, what's selected, what's live and where the video/audio were) is saved every few
   seconds and on quit; the desktop shell separately restores window sizes and reopens the Audience/Stage windows. */

const SESSION_KEY = 'lumen.session';
let sessionT = 0, sessionReady = false;

// Where the live video is right now, read from the control window's own preview copy of it.
function liveVideoTime() {
  const v = $('#preview .layer-media')?.lastElementChild?.querySelector('video');
  return v && isFinite(v.currentTime) ? v.currentTime : null;
}
function saveSession(now = false) {
  if (!sessionReady) return;
  if (!now) { if (!sessionT) sessionT = setTimeout(() => { sessionT = 0; saveSession(true); }, 600); return; }
  const s = {
    at: Date.now(),
    ui: { mode: ui.mode, presId: ui.presId, plId: ui.plId, plIdx: ui.plIdx, plOpen: ui.plOpen, selSlide: ui.selSlide, binTab: ui.binTab, zoom: ui.zoom,
      filter: ui.filter, editProp: ui.editProp || null, mediaFolder: ui.mediaFolder ?? null, audioFolder: ui.audioFolder ?? null, cue: ui.cue || null, scroll: $('#center-body')?.scrollTop || 0 },
    live: { presId: live.presId, seq: live.seq, slideId: live.slideId, slideOn: live.slideOn, build: live.build, plId: live.plId, plIdx: live.plIdx,
      mediaId: live.mediaId, mediaPos: live.mediaId ? liveVideoTime() : null, mediaPaused: !!live.mediaPaused,
      overlayId: live.overlayId || null,
      props: live.props, message: live.message, stageMsg: live.stageMsg, stageMsgOn: live.stageMsgOn, logo: live.logo },
    audio: live.audioId ? { id: live.audioId, time: audio.currentTime || 0, playing: !audio.paused } : null,
  };
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch {}
}

// Called once at start-up, after the library has loaded. Returns false when there's nothing to restore.
function restoreSession() {
  let s;
  try { s = JSON.parse(localStorage.getItem(SESSION_KEY)); } catch {}
  sessionReady = true;
  if (!s?.ui) return false;
  const u = s.ui, L = s.live || {};
  const p = data.presentations[u.presId];
  if (p) {
    ui.presId = p.id;
    ui.plId = data.playlists.some(x => x.id === u.plId) ? u.plId : null;
    ui.plIdx = ui.plId ? u.plIdx : null;
    ui.selSlide = clamp(u.selSlide || 0, 0, p.slides.length - 1);
  }
  if (['show', 'edit', 'reflow'].includes(u.mode)) ui.mode = u.mode;
  if (u.editProp && data.props.some(x => x.id === u.editProp)) ui.editProp = u.editProp; else if (ui.mode === 'edit' && !p) ui.mode = 'show';
  if (u.binTab) ui.binTab = u.binTab;
  if (u.zoom) ui.zoom = u.zoom;
  if (u.plOpen) ui.plOpen = u.plOpen;
  ui.mediaFolder = u.mediaFolder ?? null; ui.audioFolder = u.audioFolder ?? null;
  if (u.filter) { ui.filter = u.filter; $('#lib-search').value = u.filter; }
  if (u.cue && data.presentations[u.cue.presId]) ui.cue = u.cue;

  // What was live goes back on screen as it was.
  const lp = data.presentations[L.presId];
  const si = lp ? lp.slides.findIndex(x => x.id === L.slideId) : -1;
  if (si >= 0) {
    const k = seqOf(lp).indexOf(si);
    Object.assign(live, { presId: lp.id, seq: k >= 0 ? k : L.seq, slideId: L.slideId, slideOn: !!L.slideOn, build: L.build || 0, plId: L.plId, plIdx: L.plIdx });
    live.stamp++;
  }
  const m = data.media.find(x => x.id === L.mediaId);
  if (m) {
    live.mediaId = m.id; live.mediaTake++;
    const pos = m.type === 'video' && L.mediaPos != null ? L.mediaPos : null;
    live.mediaStart = pos != null ? startForPos(m, pos) : Date.now();
    // A paused video comes back paused on the same frame.
    live.mediaPaused = !!L.mediaPaused && pos != null; live.mediaPausedPos = pos ?? 0;
  }
  if (L.overlayId && data.media.some(x => x.id === L.overlayId)) { live.overlayId = L.overlayId; live.overlayStart = Date.now(); live.overlayTake++; }
  live.props = (L.props || []).filter(id => data.props.some(x => x.id === id && x.kind !== 'l3')); // a lower third has played out by now
  live.message = L.message || null;
  live.stageMsg = L.stageMsg || ''; live.stageMsgOn = !!L.stageMsgOn;
  live.logo = !!L.logo && !!data.settings.logo;
  const a = s.audio && data.audio.find(x => x.id === s.audio.id);
  if (a) resumeAudio(a, s.audio.time, s.audio.playing);
  setTimeout(() => { const b = $('#center-body'); if (b) b.scrollTop = u.scroll || 0; }, 120);
  return true;
}
async function resumeAudio(a, time, playing) {
  const u = await mediaSrc(a);
  if (!u) return;
  audio.src = u; audio.volume = data.settings.volume ?? 0.9;
  live.audioId = a.id;
  audio.addEventListener('loadedmetadata', () => { audio.currentTime = Math.min(time || 0, (audio.duration || 1) - 0.5); if (playing) playAudioEl(a); }, { once: true });
  renderTransport();
}
setInterval(() => saveSession(true), 3000);

// ---------- Clear to Logo ----------
function toggleLogo() {
  if (!data.settings.logo) return logoDialog(true);
  live.logo = !live.logo;
  if (live.logo) { live.slideOn = false; live.props = []; live.message = null; clearTimeout(autoTimer); }
  broadcast();
}
// Store an image the operator picked: in the desktop library when available, otherwise in browser storage.
async function storeImage(f) {
  if (desktop) {
    const src = lumen.pathForFile(f);
    return { file: src ? (await lumen.importMediaPath(src)).file : await lumen.writeMedia(f.name || 'logo.png', await f.arrayBuffer()) };
  }
  const id = uid(); await DB.put(id, f); return { id };
}
function logoDialog(showAfter = false) {
  const cur = data.settings.logo ? clone(data.settings.logo) : { bg: '#000000', scale: 40, transparent: false, fit: 'full' };
  cur.fit ||= 'custom'; // logos saved before Fit existed used a size
  const prevHost = h('div', { class: 'logo-prev' });
  const prev = new Output(prevHost, { muted: true });
  const draw = () => prev.update({ logo: cur.file || cur.id ? cur : null, props: [], timers: [], transition: { type: 'cut', dur: 0 } });
  const bg = h('input', { type: 'color' }); bg.value = cur.bg || '#000000';
  const tr = h('input', { type: 'checkbox' }); tr.checked = !!cur.transparent;
  const size = h('input', { type: 'range', min: '5', max: '100', step: '1' }); size.value = cur.scale || 40;
  const sizeVal = h('span', { class: 'rate-val' }, size.value + '%');
  const name = h('span', { class: 'hint-text' }, cur.name || 'No logo chosen yet');
  bg.oninput = () => { cur.bg = bg.value; draw(); };
  tr.onchange = () => { cur.transparent = tr.checked; draw(); };
  size.oninput = () => { cur.scale = +size.value; sizeVal.textContent = size.value + '%'; draw(); };
  const fit = h('select', {}, [['full', 'Full screen (show the whole image)'], ['fill', 'Fill the screen (crop the edges)'], ['custom', 'Custom size (a logo in the middle)']].map(([v, l]) => h('option', { value: v, selected: cur.fit === v }, l)));
  const sizeRow = h('div', { class: 'irow' }, h('label', {}, 'Size'), h('div', { class: 'inline' }, size, sizeVal));
  const showSize = () => { sizeRow.style.display = cur.fit === 'custom' ? '' : 'none'; };
  fit.onchange = () => { cur.fit = fit.value; showSize(); draw(); };
  showSize();
  const choose = () => pickFiles('image/*', async ([f]) => {
    if (!f) return;
    try {
      Object.assign(cur, { file: undefined, id: undefined }, await storeImage(f), { name: f.name }); name.textContent = f.name;
      // A big picture (e.g. a 1920 × 1080 slide) is meant to fill the screen; a small one is a logo in the middle.
      const bmp = await createImageBitmap(f).catch(() => null);
      if (bmp) { cur.fit = bmp.width >= 1000 || bmp.height >= 600 ? 'full' : 'custom'; if (cur.fit === 'custom') { cur.scale = Math.round(clamp(bmp.width / W * 100, 10, 60)); size.value = cur.scale; sizeVal.textContent = cur.scale + '%'; } fit.value = cur.fit; showSize(); bmp.close(); }
      draw();
    }
    catch (e) { toast('Could not use that image: ' + e.message); }
  });
  const body = h('div', { class: 'logo-pick' }, prevHost, h('div', { class: 'form' },
    h('div', { class: 'irow' }, h('label', {}, 'Logo'), h('div', { class: 'inline' }, h('button', { class: 'small-btn primary', onclick: choose }, 'Choose Image…'), name)),
    h('div', { class: 'irow' }, h('label', {}, 'Fit'), fit),
    sizeRow,
    h('div', { class: 'irow' }, h('label', {}, 'Background'), h('div', { class: 'inline' }, bg, h('label', { class: 'bar-field chk' }, tr, 'Transparent (keep the background video)'))),
    h('div', { class: 'hint-text' }, 'Clear to Logo (F7, or the Logo button under the preview) clears the lyrics, props and messages and shows this logo. Press it again, or send any slide, to go back. PNG with a transparent background works best.')));
  const close = openModal('Logo', body, [
    { label: 'Cancel', onClick: () => close() },
    data.settings.logo ? { label: 'Remove Logo', danger: true, onClick: () => { data.settings.logo = null; live.logo = false; commit(); broadcast(); close(); } } : null,
    { label: showAfter ? 'Save & Show Logo' : 'Save', primary: true, onClick: () => {
      if (!cur.file && !cur.id) return toast('Choose an image first');
      data.settings.logo = cur; commit(); close();
      if (showAfter) { live.logo = false; toggleLogo(); } else broadcast();
    } },
  ].filter(Boolean), { wide: true });
  requestAnimationFrame(draw);
}
