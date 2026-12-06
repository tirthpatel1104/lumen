'use strict';
/* Lumen Remote (runs on a phone or tablet): log in with the PIN, then either run the show from a simplified mobile
   Lumen — live preview, slide thumbnails, library, playlists, media, audio, props, messages, timers, presenters —
   or, at /stage, show the stage display full screen. State arrives as server-sent events; commands are posted back. */
const STAGE = location.pathname === '/stage';
const root = document.body;
let state = null, es = null;

// Pictures in slides and the media bin come from the server.
mediaURL = id => Promise.resolve('/api/media/' + encodeURIComponent(id));
mediaSrc = m => (m?.type === 'image' ? Promise.resolve('/api/media/' + encodeURIComponent(m.id)) : Promise.resolve(null));
if (STAGE) {
  // The stage display plays the audience screen's pictures and videos straight from Lumen's library.
  mediaSrc = m => Promise.resolve(m?.file ? '/api/lib/' + encodeURIComponent(m.file) : m?.id && (!m.type || m.type === 'image') ? '/api/media/' + encodeURIComponent(m.id) : null);
  // Videos are started at the right moment by the clock, so keep this device's clock in step with Lumen's computer.
  const realNow = Date.now.bind(Date); let offset = 0;
  Date.now = () => realNow() + offset;
  const sync = async () => {
    const t0 = realNow(); const r = await fetch('/api/time', { cache: 'no-store' }).then(x => x.json()).catch(() => null); const t1 = realNow();
    if (r?.now && t1 - t0 < 1500) offset = r.now - (t0 + t1) / 2;
  };
  sync(); setInterval(sync, 60000);
}

const post = (url, body, type = 'application/json') => fetch(url, { method: 'POST', headers: { 'Content-Type': type }, body, credentials: 'same-origin' });
const cmd = (c, extra = {}) => post('/api/cmd', JSON.stringify({ cmd: c, ...extra })).then(r => { if (r.status === 401) login(); });
const clearPage = () => [...root.children].forEach(n => n.id !== 'output-root' && n.tagName !== 'SCRIPT' && n.remove());

async function boot() {
  const r = await post('/api/cmd', '{}').catch(() => null);
  if (!r || r.status === 401) return login();
  connect();
}

// ---------- PIN (an on-screen number pad: phone keyboards don't always type into a box) ----------
function login(err = '') {
  es?.close();
  root.className = 'remote';
  clearPage();
  let digits = '';
  const show = h('div', { class: 'r-pin' });
  const msg = h('div', { class: 'r-err' }, err);
  const draw = () => { show.textContent = digits ? '●'.repeat(digits.length) : '— — — — — —'; show.classList.toggle('is-empty', !digits); };
  const go = async () => {
    if (digits.length < 4) { msg.textContent = 'Enter the PIN'; return; }
    msg.textContent = 'Connecting…';
    const r = await post('/api/login', 'pin=' + encodeURIComponent(digits), 'application/x-www-form-urlencoded').catch(() => null);
    if (r?.ok) { document.removeEventListener('keydown', onKey); return connect(); }
    msg.textContent = (await r?.json().catch(() => null))?.error || 'Couldn’t reach Lumen';
    digits = ''; draw();
  };
  const press = k => {
    if (k === 'del') digits = digits.slice(0, -1);
    else if (digits.length < 8) digits += k;
    msg.textContent = ''; draw();
    if (digits.length === 6) go(); // Lumen's PINs are 6 digits
  };
  const onKey = e => { if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); else if (e.key === 'Enter') go(); };
  document.addEventListener('keydown', onKey);
  const pad = h('div', { class: 'r-pad' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map(k =>
    k ? h('button', { class: 'r-key' + (k === 'del' ? ' del' : ''), type: 'button', onclick: () => press(k) }, k === 'del' ? '⌫' : k) : h('span')));
  draw();
  root.append(h('div', { class: 'r-wrap' }, h('div', { class: 'r-login' }, h('h1', {}, STAGE ? 'Lumen Stage Display' : 'Lumen Remote'),
    h('div', { class: 'hint-text', style: { textAlign: 'center' } }, 'Enter the PIN shown in Lumen › Settings › Remote'), show, pad,
    h('button', { class: 'r-btn primary', type: 'button', onclick: go }, 'Connect'), msg)));
}

function connect() {
  clearPage();
  if (STAGE) startStage(); else buildShell();
  es?.close();
  es = new EventSource('/api/events');
  es.onmessage = e => { state = JSON.parse(e.data); STAGE ? stageUpdate() : update(); dot('ok'); };
  es.onerror = () => { dot('bad'); post('/api/cmd', '{}').then(r => r.status === 401 && login('Lumen restarted — enter the PIN again')).catch(() => {}); };
}
const dot = c => { const d = document.querySelector('.r-dot'); if (d) d.className = 'r-dot ' + c; };

// ---------- Stage display ----------
let stageView = null;
function startStage() {
  root.className = 'view-stage';
  const host = h('div', { id: 'stage-root' });
  root.append(host);
  stageView = new StageView(h('div'));
  host.append(stageView.c.parentElement);
  tokenTimers = () => state?.stage?.timers || [];
  setInterval(tickTokens, 250);
  host.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {}));
  if (state) stageUpdate();
}
// The text parts, plus the small Audience picture (the live slide over its background) when it changes.
let miniKey = null;
function stageUpdate() {
  if (!stageView || !state) return;
  stageView.update(state.stage);
  // A live, muted copy of the Audience screen: slides, transitions, videos, props, messages.
  if (state.out) { (stageOut ||= new Output(stageView.miniScreen, { muted: true })).update(state.out); return; }
  const P = state.program || {}, k = JSON.stringify([P.slide, P.media, P.logo]);
  if (k === miniKey) return;
  miniKey = k;
  const s = stageView.miniScreen; s.innerHTML = '';
  const t = thumb(P.slide, P.media, 'st-mini-thumb'); s.append(t);
  if (P.logo) t.append(h('div', { class: 'r-logo-tag' }, 'LOGO'));
}
let stageOut = null;

// ---------- Remote: layout ----------
// Each part of the page is redrawn only when its own data changes, so slide thumbnails don't flicker while
// timers tick.
const TABS = [['slides', 'Slides'], ['library', 'Library'], ['media', 'Media'], ['audio', 'Audio'], ['more', 'More']];
let tab = localStorage.getItem('lumen.remoteTab') || 'slides', mediaFolder = '', fontsLoaded = false;
const parts = {}, keys = {};
function buildShell() {
  root.className = 'remote';
  for (const k of ['head', 'program', 'controls', 'tabs', 'body']) parts[k] = h('div', { class: 'rp-' + k });
  root.append(h('div', { class: 'r-wrap rp' }, parts.head, parts.program, parts.controls, parts.tabs, parts.body));
  update();
}
function section(name, key, render) {
  if (keys[name] === key) return;
  keys[name] = key;
  const el = parts[name];
  $$('.screen', el).forEach(s => RO.unobserve(s));
  el.innerHTML = '';
  render(el);
  fitScreens(el);
}
// Size every slide picture as soon as it's on the page, rather than waiting for the browser's resize notice
// (which iPhone Safari can deliver late for freshly drawn thumbnails, leaving them blank or the wrong size).
function fitScreens(el) {
  const fit = () => $$('.screen', el).forEach(n => { if (n._onResize && n.clientWidth) n._onResize({ width: n.clientWidth, height: n.clientHeight }); });
  fit(); requestAnimationFrame(fit);
}
function update() {
  const s = state || {};
  if (!fontsLoaded && s.fonts?.length) { loadWebFonts(s.fonts); fontsLoaded = true; }
  const L = s.live || {};
  section('head', JSON.stringify([L.label]), el => el.append(h('div', { class: 'r-head' }, h('span', { class: 'r-dot ok' }), h('div', { class: 'r-live' }, L.label || 'Connected'))));
  section('program', JSON.stringify([s.program, s.nextSlide, s.preview]), drawProgram);
  section('controls', JSON.stringify([L, s.preview]), drawControls);
  section('tabs', tab, el => el.append(h('div', { class: 'r-tabs' }, TABS.map(([k, l]) => h('button', { class: 'r-tab' + (k === tab ? ' on' : ''), onclick: () => { tab = k; localStorage.setItem('lumen.remoteTab', k); update(); } }, l)))));
  const bodyKey = tab + '|' + JSON.stringify(
    tab === 'slides' ? [s.pres?.id, s.pres?.name, (s.pres?.slides || []).map(x => x.slide?.id), s.livePres] : tab === 'library' ? [s.library, s.playlists, s.plId] : tab === 'media' ? [s.media, mediaFolder]
      : tab === 'audio' ? [s.audio] : [s.props, s.messages, (s.timers || []).map(t => [t.id, t.name, t.running]), s.presenters, s.stage?.stage?.msg]);
  section('body', bodyKey, ({ slides: drawSlides, library: drawLibrary, media: drawMedia, audio: drawAudio, more: drawMore })[tab]);
  if (tab === 'slides') syncSlides();
  // Timer values change every second: update them in place so nothing being typed is lost.
  for (const t of s.timers || []) { const n = parts.body.querySelector(`[data-tid="${t.id}"]`); if (n) { n.textContent = t.text; n.className = 'r-tval' + (t.neg ? ' neg' : t.running ? ' run' : ''); } }
}

// A slide drawn small, optionally over a media background.
function thumb(slide, media, cls = '') {
  const host = h('div', { class: 'r-thumb ' + cls });
  const c = makeScreen(host);
  if (media) c.append(mediaFill(media));
  if (slide) c.append(slideNode(slide));
  return host;
}
function mediaFill(m) {
  const d = h('div', { class: 'media-fill' });
  if (m.type === 'color') { d.style.background = m.css; if (m.animate) d.classList.add('animated'); }
  else if (m.thumb) d.append(h('img', { src: m.thumb, alt: '' }));
  else if (m.type === 'image') d.append(h('img', { src: '/api/media/' + encodeURIComponent(m.id), alt: '', loading: 'lazy' }));
  else d.append(h('div', { class: 'r-mtype' }, m.type === 'camera' ? 'Camera' : m.type === 'web' ? 'Web' : m.type === 'video' ? 'Video' : ''));
  return d;
}
function drawProgram(el) {
  const s = state || {}, P = s.program || {};
  const live = thumb(P.slide, P.media, 'program');
  if (P.logo) live.append(h('div', { class: 'r-logo-tag' }, 'LOGO'));
  if (!P.slide && !P.media && !P.logo) live.append(h('div', { class: 'r-black' }, 'Nothing on screen'));
  el.append(h('div', { class: 'r-monitors' },
    h('div', { class: 'r-mon big' }, h('div', { class: 'r-mlabel live' }, 'Live'), live),
    h('div', { class: 'r-mon' }, h('div', { class: 'r-mlabel' }, s.preview ? 'Cued' : 'Next'), thumb(s.nextSlide, null, 'next'))));
}
function drawControls(el) {
  const s = state || {}, L = s.live || {};
  const clearBtn = (label, layer, on) => h('button', { class: 'r-btn' + (on ? ' on' : ''), onclick: () => cmd(layer === 'logo' ? 'logo' : 'clear', { layer }) }, label);
  el.append(...[
    h('div', { class: 'r-nav' }, h('button', { class: 'r-btn', onclick: () => cmd('prev') }, '◀'),
      s.preview ? h('button', { class: 'r-btn take', onclick: () => cmd('take') }, 'TAKE') : h('button', { class: 'r-btn primary', onclick: () => cmd('next') }, 'NEXT ▶')),
    s.preview ? h('button', { class: 'r-btn r-cue', onclick: () => cmd('next') }, 'Cue next ▶') : null,
    h('div', { class: 'r-clear' }, clearBtn('Clear', 'all'), clearBtn('Slide', 'slide', L.slide), clearBtn('Media', 'media', L.media), clearBtn('Audio', 'audio', L.audio), clearBtn('Logo', 'logo', L.logo))].filter(Boolean));
}

// ---------- Tabs ----------
function drawSlides(el) {
  const s = state || {};
  if (!s.pres) { el.append(h('div', { class: 'r-empty' }, 'No presentation open — pick one in Library.')); return; }
  el.append(h('div', { class: 'r-sec' }, s.pres.name));
  if (s.livePres) el.append(h('button', { class: 'r-chip', onclick: () => cmd('openPres', { id: s.livePres.id }) }, '● Live: ' + s.livePres.name + ' — open'));
  const grid = h('div', { class: 'r-grid' });
  // Empty tiles; syncSlides draws each picture once and keeps the live/cued outlines current.
  for (const sl of s.pres.slides) grid.append(h('button', { class: 'r-tile', 'data-seq': sl.seq, onclick: () => cmd('goto', { seq: sl.seq }) }));
  el.append(grid);
  lastLiveSeq = undefined;
}
// Moving to another slide only moves the outline. A tile's picture is redrawn only when that slide itself changes.
let lastLiveSeq;
function syncSlides() {
  const s = state || {};
  if (!s.pres) return;
  const tiles = parts.body.querySelectorAll('.r-tile[data-seq]');
  s.pres.slides.forEach((sl, i) => {
    const t = tiles[i]; if (!t) return;
    const ck = JSON.stringify([sl.slide, sl.label, sl.color]);
    if (t._ck !== ck) {
      $$('.screen', t).forEach(n => RO.unobserve(n));
      t.innerHTML = '';
      t.append(thumb(sl.slide, null), h('div', { class: 'r-tlabel', style: { background: sl.color } }, h('b', {}, String(sl.seq + 1)), h('span', {}, sl.label)));
      t._ck = ck;
      fitScreens(t);
    }
    t.classList.toggle('live', !!sl.live); t.classList.toggle('cued', !!sl.cued); t.classList.toggle('off', !!sl.disabled);
  });
  const liveSeq = s.pres.slides.find(x => x.live)?.seq ?? null;
  if (liveSeq !== lastLiveSeq) { lastLiveSeq = liveSeq; parts.body.querySelector('.r-tile.live')?.scrollIntoView({ block: 'nearest' }); }
}
function drawLibrary(el) {
  const s = state || {};
  for (const pl of s.playlists || []) {
    el.append(h('div', { class: 'r-sec' }, 'Playlist · ' + pl.name));
    const list = h('div', { class: 'r-list' });
    pl.items.forEach(it => list.append(it.header ? h('div', { class: 'r-item hdr' }, it.name)
      : h('button', { class: 'r-item' + (it.active ? ' active' : '') + (it.live ? ' live' : ''), onclick: () => { cmd('open', { plId: pl.id, idx: it.idx }); if (it.type === 'pres') { tab = 'slides'; localStorage.setItem('lumen.remoteTab', tab); } } },
        h('span', {}, (it.type === 'media' ? '▣ ' : '') + it.name))));
    if (!pl.items.length) list.append(h('div', { class: 'r-empty' }, 'Empty playlist'));
    el.append(list);
  }
  el.append(h('div', { class: 'r-sec' }, 'All presentations'));
  const list = h('div', { class: 'r-list' });
  for (const p of s.library || []) list.append(h('button', { class: 'r-item' + (p.live ? ' live' : ''), onclick: () => { cmd('openPres', { id: p.id }); tab = 'slides'; localStorage.setItem('lumen.remoteTab', tab); } },
    h('span', {}, p.name), p.category ? h('span', { class: 'g' }, p.category) : null));
  el.append(list);
}
function drawMedia(el) {
  const s = state || {};
  const folders = [...new Set((s.media || []).map(m => m.folder).filter(Boolean))];
  if (folders.length) el.append(h('div', { class: 'r-chips' }, ['', ...folders].map(f => h('button', { class: 'r-chip' + (f === mediaFolder ? ' on' : ''), onclick: () => { mediaFolder = f; update(); } }, f || 'All'))));
  const grid = h('div', { class: 'r-grid media' });
  for (const m of (s.media || []).filter(m => !mediaFolder || m.folder === mediaFolder)) {
    const host = h('div', { class: 'r-thumb' }); const c = makeScreen(host); c.append(mediaFill(m));
    grid.append(h('button', { class: 'r-tile' + (m.live ? ' live media' : '') + (m.missing ? ' off' : ''), onclick: () => cmd('media', { id: m.id }) }, host, h('div', { class: 'r-tlabel plain' }, h('span', {}, m.name))));
  }
  el.append(grid);
  if (!(s.media || []).length) el.append(h('div', { class: 'r-empty' }, 'The media bin is empty'));
}
function drawAudio(el) {
  const s = state || {};
  const list = h('div', { class: 'r-list' });
  for (const a of s.audio || []) list.append(h('button', { class: 'r-item' + (a.playing ? ' live' : ''), onclick: () => cmd(a.playing ? 'audioStop' : 'audio', { id: a.id }) },
    h('span', { class: 'n' }, a.playing ? '■' : '▶'), h('span', {}, a.name), a.folder ? h('span', { class: 'g' }, a.folder) : null));
  if (!(s.audio || []).length) list.append(h('div', { class: 'r-empty' }, 'No audio yet'));
  el.append(list);
}
function drawMore(el) {
  const s = state || {};
  if ((s.props || []).length) {
    el.append(h('div', { class: 'r-sec' }, 'Props'));
    el.append(h('div', { class: 'r-chips' }, s.props.map(p => h('button', { class: 'r-chip big' + (p.on ? ' on' : ''), onclick: () => cmd('prop', { id: p.id }) }, p.name))));
  }
  if ((s.messages || []).length) {
    el.append(h('div', { class: 'r-sec' }, 'Messages'));
    const list = h('div', { class: 'r-list' });
    for (const m of s.messages) {
      const inputs = m.fields.map(f => h('input', { type: 'text', placeholder: f, class: 'r-field' }));
      list.append(h('div', { class: 'r-item col' + (m.on ? ' live' : '') }, h('div', { class: 'r-row' }, h('b', {}, m.name), h('span', { class: 'g' }, m.text)),
        h('div', { class: 'r-row' }, ...inputs, h('button', { class: 'r-btn small' + (m.on ? ' on' : ''), onclick: () => cmd('message', { id: m.id, text: m.fields.map((f, i) => `${f}=${inputs[i].value}`).join(';') }) }, m.on ? 'Hide' : 'Show'))));
    }
    el.append(list);
  }
  if ((s.timers || []).length) {
    el.append(h('div', { class: 'r-sec' }, 'Timers'));
    const list = h('div', { class: 'r-list' });
    for (const t of s.timers) list.append(h('div', { class: 'r-item' }, h('span', {}, t.name), h('b', { class: 'r-tval' + (t.neg ? ' neg' : t.running ? ' run' : ''), 'data-tid': t.id }, t.text),
      h('button', { class: 'r-btn small', onclick: () => cmd('timer', { id: t.id }) }, t.running ? 'Stop' : 'Start'), h('button', { class: 'r-btn small', onclick: () => cmd('timer', { id: t.id, action: 'reset' }) }, 'Reset')));
    el.append(list);
  }
  el.append(h('div', { class: 'r-sec' }, 'Presenters'));
  const all = h('input', { type: 'text', placeholder: 'Message to every presenter', class: 'r-field' });
  el.append(h('div', { class: 'r-msg' }, all, h('button', { class: 'r-btn small', onclick: () => cmd('presenterMsg', { id: 'all', text: all.value }) }, 'Send')));
  const plist = h('div', { class: 'r-list' });
  for (const p of s.presenters || []) {
    const inp = h('input', { type: 'text', placeholder: 'Message to ' + p.name, class: 'r-field' });
    plist.append(h('div', { class: 'r-item col' }, h('div', { class: 'r-row' }, h('b', {}, p.name), h('span', { class: 'g' }, (p.connected ? '● ' : '○ ') + (p.presName || ''))),
      h('div', { class: 'r-row' }, inp, h('button', { class: 'r-btn small', onclick: () => cmd('presenterMsg', { id: p.id, text: inp.value }) }, 'Send'))));
  }
  if (!(s.presenters || []).length) plist.append(h('div', { class: 'r-empty' }, 'Add presenters in Lumen › Presenters'));
  el.append(plist);
  const msg = h('input', { type: 'text', placeholder: 'Message to the stage display', class: 'r-field' });
  msg.value = s.stage?.stage?.msg || '';
  el.append(h('div', { class: 'r-sec' }, 'Stage message'),
    h('div', { class: 'r-msg' }, msg, h('button', { class: 'r-btn small', onclick: () => cmd('stageMsg', { text: msg.value, on: !!msg.value }) }, 'Show'),
      h('button', { class: 'r-btn small', onclick: () => cmd('stageMsg', { text: '', on: false }) }, 'Hide')),
    h('div', { class: 'r-links' }, h('a', { href: '/stage' }, 'Open the stage display on this device')));
}

boot();
