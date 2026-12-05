'use strict';
/* Lumen presenter page: a speaker's own view of their presentation, opened from a one-time link (/p#123456).
   Shows the slide on screen now, the next slide, notes, the clock and timer, and messages from the operator. */
const root = document.body;
let st = null, es = null, lastMsgKey = '', fontsLoaded = false;

// Pictures come from the server, which only hands out this speaker's own.
mediaURL = id => Promise.resolve('api/p/media/' + encodeURIComponent(id));

const clear = () => [...root.children].forEach(n => n.id !== 'output-root' && n.tagName !== 'SCRIPT' && n.remove());
function notice(title, text) {
  clear();
  root.append(h('div', { class: 'pz' }, h('div', { class: 'pz-center' }, h('h1', {}, title), h('p', {}, text))));
}

async function boot() {
  const code = (location.hash.match(/\d{6}/) || [])[0];
  if (code) {
    const r = await fetch('api/p/redeem', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'code=' + code, credentials: 'same-origin' }).catch(() => null);
    history.replaceState(null, '', location.pathname); // the code is spent (keeps /r/<room>/ when online); reloading uses this device's own key
    if (!r) return notice('Can’t reach Lumen', 'Make sure this device is on the same Wi-Fi as the presentation computer, then reload.');
    if (!r.ok) return notice('Link already used', (await r.json().catch(() => null))?.error || 'Ask the operator for a new link.');
  }
  connect();
}
// The live connection heals itself: a browser gives up for good if a reconnect lands on an error (a Wi-Fi blip, the
// phone locking, the online relay reconnecting), so the page checks it all the time and starts a new one if needed.
let lastMsg = 0, active = true;
const gone = () => { active = false; es?.close(); notice('This link isn’t active', 'The operator may have given you a new link, or removed this one. Ask them for a new link.'); };
function show(text) {
  lastMsg = Date.now();
  try { const v = JSON.parse(text); if (v) { st = v; draw(); } dot(true); } catch (err) { console.warn('presenter view', err); }
}
function connect() {
  if (!active) return;
  es?.close();
  lastMsg = Date.now();
  es = new EventSource('api/p/events');
  es.onmessage = e => show(e.data);
  es.addEventListener('ping', () => { lastMsg = Date.now(); dot(true); });
  es.onerror = () => {
    dot(false);
    fetch('api/p/ping').then(r => { if (r.status === 401) gone(); }).catch(() => {});
  };
}
// Ask for the current screen directly (after a tap, or when the page wakes up).
async function refresh() {
  const r = await fetch('api/p/state', { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
  if (r?.status === 401) return gone();
  if (r?.ok) show(await r.text());
}
setInterval(() => { if (active && (!es || es.readyState === 2 || Date.now() - lastMsg > 35000)) { connect(); refresh(); } }, 5000);
const wake = () => { if (active) { connect(); refresh(); } };
window.addEventListener('online', wake);
window.addEventListener('pageshow', e => e.persisted && wake());
const dot = ok => { const d = document.querySelector('.pz-dot'); if (d) d.className = 'pz-dot' + (ok ? '' : ' bad'); };

// While their own presentation isn't up: a small picture of what the audience sees now, so they know where things are.
function onScreenCard(os) {
  const thumb = h('div', { class: 'pz-screen pz-now-thumb' });
  if (os?.slide) { const c = makeScreen(thumb); c.append(slideNode(os.slide)); }
  else thumb.append(h('div', { class: 'pz-empty' }, os ? '' : '—'));
  if (os?.bg) thumb.style.background = os.bg;
  return h('div', { class: 'pz-now' }, thumb, h('div', { class: 'pz-now-text' }, h('small', {}, 'On screen now'), h('b', {}, os?.label || '—')));
}
function screen(slide, live) {
  const host = h('div', { class: 'pz-screen' + (live ? ' live' : '') });
  if (!slide) { host.append(h('div', { class: 'pz-empty' }, live === null ? 'End of presentation' : 'Not on screen')); return host; }
  const c = makeScreen(host);
  c.append(slideNode(slide));
  return host;
}

// The page has three parts, each redrawn only when its own data changes: the header (clock and timer tick every
// second), the messages, and the slides — so pictures never reload or flicker while the timer runs.
const parts = {}, keys = {};
function part(name, key, render) {
  if (keys[name] === key) return;
  keys[name] = key;
  const el = parts[name];
  $$('.screen', el).forEach(n => RO.unobserve(n));
  el.innerHTML = '';
  render(el);
}
function draw() {
  if (!st) return;
  if (!fontsLoaded && st.fonts?.length) { loadWebFonts(st.fonts); fontsLoaded = true; }
  if (!parts.wrap?.isConnected) {
    clear();
    for (const k of ['head', 'msgs', 'main', 'video', 'all', 'bar']) parts[k] = h('div');
    parts.wrap = h('div', { class: 'pz' }, parts.head, parts.msgs, parts.main, parts.video, parts.all, parts.bar);
    root.append(parts.wrap);
    for (const k in keys) delete keys[k];
  }
  const t = st.timer;
  part('head', JSON.stringify([st.name, st.presName, t]), el => el.append(h('div', { class: 'pz-head' }, h('span', { class: 'pz-dot' }),
    h('div', { class: 'pz-who' }, h('b', {}, st.name || 'Presenter'), h('span', {}, st.presName || '')),
    h('div', { class: 'pz-clock', 'data-tpl': '{clock}' }, fmtTokens('{clock}')),
    t ? h('div', { class: 'pz-timer' + (t.neg ? ' neg' : '') }, h('small', {}, t.name), t.text) : null)));
  const msgs = [st.message && { ...st.message, who: 'For you' }, st.all && { ...st.all, who: 'For all presenters' }].filter(Boolean).sort((a, b) => b.at - a.at);
  const mkey = msgs.map(m => m.at + m.text).join('|');
  const isNew = mkey && mkey !== lastMsgKey;
  lastMsgKey = mkey;
  part('msgs', mkey, el => { msgs.forEach(m => el.append(h('div', { class: 'pz-msg' + (isNew ? ' flash' : '') }, h('small', {}, m.who), m.text))); });
  if (isNew) navigator.vibrate?.([200, 100, 200]);
  part('main', JSON.stringify([st.missing, st.live, st.pos, st.total, st.nextPos, st.nextAnim, st.current, st.next, st.onScreen, laserOn && st.control]), el => {
    if (st.missing) { el.append(h('div', { class: 'pz-center' }, h('p', {}, 'The operator hasn’t chosen your presentation yet.'))); return; }
    const left = h('div', {},
      h('div', { class: 'pz-label' }, st.live ? h('span', { class: 'tag' }, 'Live') : h('span', { class: 'tag wait' }, 'Waiting'),
        st.live ? `Slide ${st.pos} of ${st.total}` : `Your presentation isn’t on screen yet · ${st.total} slides`),
      st.live ? laserScreen(screen(st.current, st.live)) : onScreenCard(st.onScreen),
      h('div', { class: 'pz-notes' }, (st.current || st.next)?.notes || ''));
    const right = h('div', {},
      h('div', { class: 'pz-label' }, st.live ? (st.nextAnim ? `Next · animation ${st.nextAnim.n} of ${st.nextAnim.of}` : st.next ? `Next · slide ${st.nextPos}` : 'Next') : 'First slide'),
      screen(st.next, st.next ? false : null));
    el.append(h('div', { class: 'pz-grid' }, left, right));
  });
  // Videos on the slide that's on screen: play / pause, restart and a scrub bar.
  part('video', JSON.stringify([st.control, (st.videos || []).map(v => [v.name, v.d])]), el => {
    if (!st.control || !st.videos?.length) return;
    st.videos.forEach((v, i) => {
      const pp = h('button', { class: 'pz-vbtn pz-vpp', onclick: () => send('video', { action: pp._playing ? 'pause' : 'play', i }) });
      const bar = h('input', { type: 'range', class: 'pz-vbar', min: '0', max: String(v.d || 0), step: '0.1' });
      bar.onchange = () => send('video', { action: 'seek', i, pos: +bar.value });
      el.append(h('div', { class: 'pz-video', 'data-i': String(i) },
        h('div', { class: 'pz-vname' }, '🎬 ', v.name),
        h('div', { class: 'pz-vrow' }, pp, h('button', { class: 'pz-vbtn', title: 'Restart', onclick: () => send('video', { action: 'restart', i }) }, '⟲'), bar, h('span', { class: 'pz-vtime' }, ''))));
    });
  });
  syncVideos();
  // Back / Next and the All slides button, fixed to the bottom of the screen.
  part('bar', JSON.stringify([st.missing, st.canControl, st.control, st.pos, st.total, showAll, laserOn]), el => {
    if (st.missing) return;
    const atStart = st.pos <= 1, atEnd = st.pos >= st.total;
    el.append(h('div', { class: 'pz-bar' },
      h('button', { class: 'pz-key all' + (showAll ? ' on' : ''), onclick: () => { showAll = !showAll; draw(); if (showAll) setTimeout(() => parts.all.scrollIntoView({ behavior: 'smooth' }), 50); } }, showAll ? 'Hide slides' : 'All slides'),
      st.canControl ? h('button', { class: 'pz-key laser' + (laserOn ? ' on' : ''), disabled: !st.control, onclick: () => { laserOn = !laserOn; if (!laserOn) send('laser', { on: false }); draw(); if (laserOn) setTimeout(() => $('.pz-screen.live')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); } }, laserOn ? '● Laser on' : 'Laser') : null,
      st.canControl ? h('button', { class: 'pz-key', disabled: !st.control || atStart, onclick: () => send('prev') }, '◀ Back') : null,
      st.canControl ? h('button', { class: 'pz-key next', disabled: !st.control || atEnd, onclick: () => send('next') }, 'Next ▶') : null),
      );
    if (st.canControl && !st.control) el.append(h('div', { class: 'pz-hint' }, 'You can change slides once your presentation is on screen.'));
    else if (laserOn) el.append(h('div', { class: 'pz-hint' }, 'Drag your finger on the slide above to point'));
  });
  // Every slide in their deck: tap one to jump to it.
  part('all', JSON.stringify([showAll, st.missing, (st.slides || []).map(x => x.slide?.id)]), el => {
    if (!showAll || st.missing) return;
    el.append(h('div', { class: 'pz-label' }, `All slides · ${st.total}`, st.control ? h('span', { class: 'pz-sub' }, 'tap one to show it') : null));
    const grid = h('div', { class: 'pz-all' });
    for (const sl of st.slides || []) grid.append(h('button', { class: 'pz-tile', 'data-seq': sl.seq, onclick: () => st.control && send('goto', sl.seq) }));
    el.append(grid);
  });
  if (showAll) syncAll();
}
let showAll = false, laserOn = false;
// Laser pointer: with Laser on, dragging a finger on the live slide moves a red dot on the big screen.
function laserScreen(host) {
  if (!laserOn || !st.control) return host;
  host.classList.add('laser-on');
  const dot = h('div', { class: 'pz-laser' }); host.append(dot);
  let last = 0, pending = null;
  const at = e => { const t = e.touches?.[0] || e, r = host.getBoundingClientRect(); return { x: (t.clientX - r.left) / r.width, y: (t.clientY - r.top) / r.height }; };
  const move = e => {
    e.preventDefault();
    const p = at(e); dot.style.left = p.x * 100 + '%'; dot.style.top = p.y * 100 + '%'; dot.style.opacity = 1;
    pending = p;
    const now = Date.now();
    if (now - last > 40) { last = now; send('laser', { on: true, ...pending }); pending = null; }
  };
  const end = () => { dot.style.opacity = 0; if (pending) send('laser', { on: true, ...pending }); pending = null; setTimeout(() => send('laser', { on: false }), 60); };
  host.addEventListener('touchstart', move, { passive: false });
  host.addEventListener('touchmove', move, { passive: false });
  host.addEventListener('touchend', end); host.addEventListener('touchcancel', end);
  host.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') { host._mouse = true; move(e); } });
  host.addEventListener('pointermove', e => { if (host._mouse) move(e); });
  host.addEventListener('pointerup', () => { if (host._mouse) { host._mouse = false; end(); } });
  return host;
}
// Video times follow the clock between updates from the laptop.
const fmtT = t => { t = Math.max(0, t || 0); return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };
function syncVideos() {
  (st?.videos || []).forEach((v, i) => {
    const row = parts.video?.querySelector(`.pz-video[data-i="${i}"]`); if (!row) return;
    const t = Math.min(v.d || Infinity, v.t + (v.paused ? 0 : (Date.now() - st.at) / 1000));
    const pp = row.querySelector('.pz-vpp'), bar = row.querySelector('.pz-vbar');
    pp._playing = !v.paused; pp.textContent = v.paused ? '▶ Play' : '❚❚ Pause';
    if (document.activeElement !== bar) bar.value = t;
    row.querySelector('.pz-vtime').textContent = `${fmtT(t)} / ${fmtT(v.d)}`;
  });
}
setInterval(syncVideos, 250);
// Fill each tile once (and again only if that slide changes); keep the "on screen" outline current.
function syncAll() {
  const tiles = parts.all.querySelectorAll('.pz-tile');
  (st.slides || []).forEach((sl, i) => {
    const t = tiles[i]; if (!t) return;
    const ck = JSON.stringify(sl.slide);
    if (t._ck !== ck) {
      $$('.screen', t).forEach(n => RO.unobserve(n));
      t.innerHTML = '';
      const host = h('div', { class: 'pz-thumb' }); const c = makeScreen(host); if (sl.slide) c.append(slideNode(sl.slide));
      t.append(host, h('span', { class: 'pz-num' }, String(sl.seq + 1)));
      t._ck = ck;
      requestAnimationFrame(() => host._onResize?.({ width: host.clientWidth, height: host.clientHeight }));
    }
    t.classList.toggle('live', st.live && sl.seq === st.pos - 1);
    t.classList.toggle('off', !!sl.disabled);
    t.disabled = !st.control;
  });
}
async function send(cmd, extra) {
  const body = typeof extra === 'object' ? { cmd, ...extra } : { cmd, seq: extra };
  const r = await fetch('api/p/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' }).catch(() => null);
  if (r?.status === 401) return gone();
  // Show the result of the tap straight away, even if the live connection has dropped.
  if (r?.ok && cmd !== 'laser') for (const ms of [500, 1000, 2000]) setTimeout(refresh, ms);
}

// Keep the phone awake while the presenter is following along.
async function keepAwake() { try { await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); wake(); } });
keepAwake();
setInterval(tickTokens, 1000);
boot();
