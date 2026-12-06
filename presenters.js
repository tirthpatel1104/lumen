'use strict';
/* Lumen: everything phones and tablets see over the venue Wi-Fi.
   - The operator remote (PIN): a simplified mobile Lumen with thumbnails — slides, library, playlists, media,
     audio, props, messages, timers and presenter messages.
   - Presenter links: one per speaker, usable once. That device sees only the speaker's own presentation
     (current and next slide, notes, the timer and any messages), and can't control anything. */

const newCode = () => {
  const taken = new Set([data.settings.remote?.pin, ...(data.presenters || []).map(p => p.code)]);
  for (;;) { const c = String(Math.floor(100000 + Math.random() * 900000)); if (!taken.has(c)) return c; }
};
const remoteCfg = () => (data.settings.remote ||= { on: false, port: 8790, pin: String(Math.floor(100000 + Math.random() * 900000)) });
let remoteStatusCache = null, presenterClients = {};

// ---------- What a slide needs to be drawn on a phone ----------
const slimSlide = s => s && { id: s.id, bg: s.bg || null, elements: s.elements, notes: s.notes || '' };
// Picture ids used by some slides → the library file holding each ('' = stored inside the presentation).
function pictureIndex(slides, extra = []) {
  const index = {}, files = new Map(data.media.map(m => [m.id, m.file || '']));
  for (const s of slides) for (const e of s?.elements || []) { if (e.type === 'image' && e.mediaId) index[e.mediaId] = files.get(e.mediaId) ?? ''; if (e.type === 'video' && e.poster) index[e.poster] = ''; }
  for (const m of extra) if (m?.type === 'image') index[m.id] = m.file || '';
  return index;
}
const timerText = t => (t ? { name: t.name, text: fmtDur(timerValue(t)), neg: timerValue(t) < 0, running: !!t.running } : null);

// ---------- Operator remote state ----------
function operatorState() {
  const p = curPres(), pl = data.playlists.find(x => x.id === ui.plId), payload = buildPayload();
  const lp = data.presentations[live.presId], ls = liveSlide();
  const nextS = payload.stage.next;
  const slides = p ? seqOf(p).map((si, seq) => {
    const s = p.slides[si], g = groupOf(p, s.groupId);
    return { seq, slide: slimSlide(s), label: s.label || g?.name || '', color: g?.color || '#3a3a3a', disabled: !!s.disabled,
      live: live.presId === p.id && live.slideId === s.id && live.slideOn, cued: ui.cue?.presId === p.id && ui.cue.seq === seq };
  }) : [];
  const mediaRow = m => ({ id: m.id, name: m.name, type: m.type, folder: m.folder || '', thumb: m.type === 'video' ? m.thumb || null : null, css: m.type === 'color' ? m.css : null,
    animate: !!m.animate, live: live.mediaId === m.id, missing: typeof missingMedia !== 'undefined' && missingMedia.has(m.id) });
  const st = {
    live: { label: $('#live-label')?.textContent || '', slide: !!payload.slide, media: !!payload.media, logo: !!payload.logo, props: payload.props.length > 0, messages: !!payload.message, audio: !!live.audioId && !audio.paused },
    program: { slide: ls && live.slideOn ? slimSlide(ls) : null, media: payload.media ? mediaRow(payload.media) : null, logo: !!payload.logo },
    nextSlide: slimSlide(nextS), preview: previewOn(), cue: ui.cue,
    pres: p && { id: p.id, name: p.name, slides },
    livePres: lp && lp.id !== p?.id ? { id: lp.id, name: lp.name } : null,
    library: Object.values(data.presentations).sort((a, b) => a.name.localeCompare(b.name)).map(x => ({ id: x.id, name: x.name, category: x.category || '', live: x.id === live.presId })),
    plId: ui.plId,
    playlists: data.playlists.map(x => ({ id: x.id, name: x.name, items: x.items.map((it, idx) => ({ idx, header: it.type === 'header', type: it.type,
      name: it.type === 'header' ? it.name : it.type === 'media' ? data.media.find(m => m.id === it.mediaId)?.name || 'Media' : data.presentations[it.presId]?.name || 'Missing',
      active: x.id === ui.plId && idx === ui.plIdx, live: it.type === 'pres' && it.presId === live.presId && x.id === live.plId && idx === live.plIdx })) })),
    media: data.media.map(mediaRow),
    audio: data.audio.map(a => ({ id: a.id, name: a.name, folder: a.folder || '', playing: live.audioId === a.id && !audio.paused })),
    props: data.props.map(x => ({ id: x.id, name: x.name, on: live.props.includes(x.id) })),
    messages: data.messages.map(m => ({ id: m.id, name: m.name, text: m.text, on: live.message?.id === m.id, fields: [...m.text.matchAll(/\{([^{}]+)\}/g)].map(x => x[1]).filter(k => !TOKEN_RE.test('{' + k + '}')) })),
    timers: data.timers.map(t => ({ id: t.id, ...timerText(t) })),
    presenters: (data.presenters || []).map(x => ({ id: x.id, name: x.name, presName: data.presentations[x.presId]?.name || '', connected: (presenterClients[x.id] || 0) > 0 })),
    // What the stage display needs (text only — no media).
    stage: { slide: ls && live.slideOn ? slimSlide(ls) : null, timers: payload.timers, output: payload.output,
      stage: { ...payload.stage, next: slimSlide(nextS) } },
    fonts: (() => { try { return JSON.parse(localStorage.getItem(FONT_KEY) || '[]'); } catch { return []; } })(),
    output: data.settings.output,
    // The Wi-Fi stage display draws a small live copy of the Audience screen from this. Cameras stay on this computer.
    out: data.settings.stageAudience === false ? null : (() => {
      const o = JSON.parse(JSON.stringify(payload)); delete o.stage; delete o.laser;
      if (o.media?.type === 'camera' || o.media?.type === 'web') o.media = null;
      if (o.overlay?.type === 'camera' || o.overlay?.type === 'web') o.overlay = null;
      return o;
    })(),
  };
  const index = pictureIndex([...(p?.slides || []), ls, nextS, ...data.props.map(x => ({ elements: x.elements }))], data.media);
  // Library files the stage display may stream (pictures and videos that are on the audience screen right now).
  if (st.out) JSON.stringify(st.out, (k, v) => { if (k === 'file' && typeof v === 'string') index['file:' + v] = v; return v; });
  for (const e of [...(ls?.elements || [])]) if (e.type === 'image' && e.mediaId && !(e.mediaId in index)) index[e.mediaId] = data.media.find(m => m.id === e.mediaId)?.file || '';
  return { st, index };
}

// What the audience is looking at right now (for speakers whose own presentation isn't up): a small picture and a name.
function onScreenNow() {
  if (live.logo) return { label: 'Logo', slide: null };
  const s = live.slideOn ? liveSlide() : null, p = data.presentations[live.presId];
  const media = live.mediaId ? data.media.find(m => m.id === live.mediaId) : null;
  if (s) {
    const where = p ? `${p.name} · slide ${live.seq + 1}` : 'A slide';
    return { label: where + (media ? ` · over ${media.name}` : ''), slide: s.html ? null : slimSlide(slideAtStep(s, live.build)), bg: media?.type === 'color' ? media.css : null };
  }
  if (media) return { label: (media.type === 'video' ? 'Video · ' : media.type === 'color' ? 'Background · ' : 'Picture · ') + media.name, slide: null, bg: media.type === 'color' ? media.css : null };
  return { label: 'Nothing (blank screen)', slide: null };
}

// ---------- Presenter state (only their own presentation) ----------
function presenterState(pr) {
  const p = data.presentations[pr.presId];
  const t = data.timers.find(x => x.id === data.settings.stageTimer) || data.timers.find(x => x.running);
  const base = { name: pr.name, message: pr.msg?.text ? pr.msg : null, all: data.presenterAll?.text ? data.presenterAll : null, timer: timerText(t),
    fonts: (() => { try { return JSON.parse(localStorage.getItem(FONT_KEY) || '[]'); } catch { return []; } })(), output: data.settings.output };
  if (!p) return { ...base, missing: true };
  const seq = seqOf(p), isLive = live.presId === p.id && live.slideOn;
  const ci = isLive ? live.seq : -1, cur = ci >= 0 ? p.slides[seq[ci]] : null;
  let ni = nextSeqIndex(p, ci, 1), nxt = ni >= 0 ? slideAtStep(p.slides[seq[ni]], 0) : null, nextAnim = null;
  // On their live slide: show it as it is now, and its next animation as "next" while there are any left.
  const steps = cur ? buildSteps(cur) : 0;
  if (cur && !cur.html && live.build < steps) { nxt = slideAtStep(cur, live.build + 1); nextAnim = { n: live.build + 1, of: steps }; }
  const canControl = pr.control !== false;
  // Videos on their live slide: where each one is, so the phone can show its controls and time.
  const videos = isLive && typeof liveSlideVideoList === 'function' ? liveSlideVideoList().map(v => ({ name: v.name, t: v.t, d: v.d, paused: v.paused, loop: v.loop })) : [];
  return { ...base, videos, at: Date.now(), presName: p.name, live: isLive, onScreen: isLive ? null : onScreenNow(), pos: ci >= 0 ? ci + 1 : 0, total: seq.length, current: slimSlide(cur && !cur.html ? slideAtStep(cur, live.build) : cur), next: slimSlide(nxt), nextPos: ni >= 0 ? ni + 1 : 0, nextAnim,
    canControl, control: canControl && isLive,
    // Every slide of their own deck, for the "All slides" view.
    slides: seq.map((si, i) => ({ seq: i, slide: slimSlide(p.slides[si]), disabled: !!p.slides[si].disabled })) };
}

// ---------- Presenters changing their own slides ----------
// Only while their presentation is the one on screen, only within it (Next stops at the last slide rather than
// moving on to the next speaker), and only if the operator hasn't switched it off for them.
let laserOff = 0;
function presenterCommand({ pid, cmd, seq, x, y, on, action, i, pos }) {
  const pr = (data.presenters || []).find(x => x.id === pid);
  const p = pr && data.presentations[pr.presId];
  if (!p || pr.control === false || live.presId !== p.id || !live.slideOn) return;
  // Laser pointer: a dot on the screen where the presenter's finger is; it goes if their finger lifts or stops.
  if (cmd === 'laser') {
    live.laser = on ? { x, y, at: Date.now() } : null;
    clearTimeout(laserOff); if (on) laserOff = setTimeout(() => { live.laser = null; broadcast(); }, 1500);
    return broadcast();
  }
  // Videos on their live slide, with the same controls as the Slide Video panel.
  if (cmd === 'video') {
    const list = liveSlideVideoList(); if (!list[i]) return;
    if (action === 'play') setSlideVideo(i, (b, now, lo, rep) => ({ playing: true, from: rep.d && rep.t >= rep.d - 0.15 && !rep.loop ? lo : now, startedAt: Date.now() }));
    else if (action === 'pause') setSlideVideo(i, (b, now) => ({ playing: false, pos: now }));
    else if (action === 'restart') setSlideVideo(i, (b, now, lo) => ({ playing: true, from: lo, startedAt: Date.now() }));
    else if (action === 'seek') setSlideVideo(i, (b, now, lo) => (b.playing ? { from: lo + pos, startedAt: Date.now() } : { pos: lo + pos }));
    return;
  }
  const ctx = { plId: live.plId, plIdx: live.plIdx };
  const ls = liveSlide();
  if (cmd === 'next') {
    if (ls && live.build < buildSteps(ls)) { live.build++; armAuto(ls); return broadcast(); }
    const i = nextSeqIndex(p, live.seq, 1);
    if (i >= 0) goLive(p.id, i, ctx);
  } else if (cmd === 'prev') {
    if (live.build > 0) { live.build--; armAuto(ls); return broadcast(); }
    const i = nextSeqIndex(p, live.seq, -1);
    if (i >= 0) goLive(p.id, i, { ...ctx, build: 'end' });
  } else if (cmd === 'goto') {
    const n = seqOf(p).length;
    if (seq >= 0 && seq < n && !p.slides[seqOf(p)[seq]].disabled) goLive(p.id, seq, ctx);
  }
}

let remoteT = 0, lastOp = '', lastPres = '';
function sendRemoteState() {
  if (!desktop || !remoteCfg().on || remoteT) return;
  remoteT = setTimeout(() => {
    remoteT = 0;
    const { st, index } = operatorState();
    const text = JSON.stringify(st);
    if (text !== lastOp) { lastOp = text; lumen.remoteState(text, index); }
    const list = data.presenters || [];
    const states = {}, allow = {};
    for (const pr of list) {
      states[pr.id] = JSON.stringify(presenterState(pr));
      const p = data.presentations[pr.presId];
      const os = live.slideOn && live.presId !== pr.presId ? liveSlide() : null;
      allow[pr.id] = p ? pictureIndex(os ? [...p.slides, os] : p.slides) : {};
    }
    const msg = { grants: list.map(pr => ({ id: pr.id, gen: pr.gen, code: pr.code })), states, allow };
    const key = JSON.stringify(msg.grants) + JSON.stringify(states);
    if (key !== lastPres) { lastPres = key; lumen.remotePresenters(msg); }
  }, 120);
}
// Timers tick, so phones get a fresh state every second while any timer runs.
setInterval(() => { if (data?.timers?.some(t => t.running) || (typeof liveSlideVideoList === 'function' && liveSlideVideoList().some(v => !v.paused))) sendRemoteState(); }, 1000);

// ---------- Commands from the operator's phone ----------
function onRemoteCommand(c) {
  const p = curPres();
  switch (c.cmd) {
    case 'next': return next();
    case 'prev': return prev();
    case 'take': return previewOn() ? take() : next();
    case 'goto': if (p) { previewOn() ? setCue(p.id, c.seq) : goLive(p.id, c.seq); } return;
    case 'openPres': if (data.presentations[c.id]) openPres(c.id); return;
    case 'open': {
      const pl = data.playlists.find(x => x.id === (c.plId || ui.plId)), it = pl?.items[c.idx];
      if (it?.type === 'pres' && data.presentations[it.presId]) openPres(it.presId, pl.id, c.idx);
      else if (it?.type === 'media') armOrSetMedia(it.mediaId);
      return;
    }
    case 'clear': return ['all', 'slide', 'media', 'props', 'messages', 'audio'].includes(c.layer) && clearLayer(c.layer);
    case 'logo': return toggleLogo();
    case 'media': if (data.media.some(m => m.id === c.id)) setMedia(c.id); return;
    case 'audio': if (data.audio.some(a => a.id === c.id)) playAudio(c.id); return;
    case 'audioStop': return clearLayer('audio');
    case 'prop': if (data.props.some(x => x.id === c.id)) toggleProp(c.id); return;
    case 'message': {
      const m = data.messages.find(x => x.id === c.id); if (!m) return;
      if (live.message?.id === m.id) { live.message = null; return broadcast(); }
      // Fields like {Number} come from the phone as text ("Number=12; …"), otherwise they're left out.
      let text = m.text;
      const given = Object.fromEntries(String(c.text || '').split(';').map(x => x.split('=').map(y => y.trim())).filter(x => x[0]));
      text = text.replace(/\{([^{}]+)\}/g, (all, k) => (TOKEN_RE.test(all) ? all : given[k] ?? ''));
      live.message = { id: m.id, text }; return broadcast();
    }
    case 'timer': {
      const t = data.timers.find(x => x.id === c.id); if (!t) return;
      return c.action === 'reset' ? timerReset(t) : t.running ? timerStop(t) : timerStart(t);
    }
    case 'presenterMsg': return sendPresenterMessage(c.id, c.text);
    case 'stageMsg': live.stageMsg = c.text; live.stageMsgOn = c.on; return broadcast();
  }
}
function sendPresenterMessage(pid, text) {
  const m = text ? { text: String(text).slice(0, 300), at: Date.now() } : null;
  if (pid === 'all') data.presenterAll = m;
  else { const pr = (data.presenters || []).find(x => x.id === pid); if (!pr) return; pr.msg = m; }
  save(); sendRemoteState(); if ($('.presenters-modal')) drawPresenters();
}

// ---------- Pictures for phones (main asks; only ids it has already checked are requested) ----------
async function answerMediaRequest({ rid, id }) {
  try {
    const m = data.media.find(x => x.id === id);
    if (m?.file) { const buf = await lumen.readMedia(m.file); return lumen.mediaReply(rid, 'image/' + (m.file.split('.').pop().toLowerCase().replace('jpg', 'jpeg')), buf); }
    const b = await DB.get(id);
    lumen.mediaReply(rid, b?.type || null, b ? await b.arrayBuffer() : null);
  } catch { lumen.mediaReply(rid, null, null); }
}

async function startRemote() {
  const r = remoteCfg();
  if (!desktop || !r.on) return null;
  try { remoteStatusCache = await lumen.remoteSet(true, r.port, r.pin); lastOp = lastPres = ''; sendRemoteState(); syncRelay(); return remoteStatusCache; }
  catch (e) { toast('Remote couldn’t start: ' + e.message); return null; }
}
if (desktop) {
  lumen.onRemoteCmd(c => { onRemoteCommand(c); sendRemoteState(); });
  lumen.onMediaRequest(answerMediaRequest);
  lumen.onPresenterClients(c => { presenterClients = c || {}; sendRemoteState(); if ($('.presenters-modal')) drawPresenters(); });
  lumen.onPresenterCmd(c => { presenterCommand(c); sendRemoteState(); });
  lumen.onPresenterRedeemed(({ pid, device }) => {
    const pr = (data.presenters || []).find(x => x.id === pid); if (!pr) return;
    pr.code = null; pr.device = device; pr.redeemedAt = Date.now();
    commit(); sendRemoteState();
    toast(`${pr.name} opened their link on ${/^[AEIOU]/.test(device) ? 'an' : 'a'} ${device}`);
    if ($('.presenters-modal')) drawPresenters();
  });
}

function remoteSettingsRow() {
  const r = remoteCfg();
  const on = h('input', { type: 'checkbox' }); on.checked = !!r.on;
  const info = h('div', { class: 'remote-info' });
  const drawInfo = st => {
    info.innerHTML = '';
    if (!st?.on) { info.append(h('span', { class: 'hint-text' }, 'Off')); return; }
    info.append(h('div', {}, 'PIN ', h('b', { class: 'pin' }, r.pin), h('button', { class: 'small-btn', onclick: async () => { r.pin = newCode(); commit(); drawInfo(await startRemote()); } }, 'New PIN')),
      connectionPanel(async () => drawInfo(await lumen.remoteStatus())),
      ...[preferredAddress(st)].filter(Boolean).map(a => h('div', { class: 'remote-url' }, h('code', {}, a), ' remote ', h('button', { class: 'small-btn', onclick: () => showQR('Phone remote', a, { sub: 'Scan to open the Lumen remote, then enter the PIN ' + r.pin + '.' }) }, 'QR'),
        ' · ', h('code', {}, a + '/stage'), ' stage display ', h('button', { class: 'small-btn', onclick: () => showQR('Stage display', a + '/stage', { sub: 'Scan on the device that will be the stage display, then enter the PIN ' + r.pin + '.' }) }, 'QR'))),
      h('div', { class: 'hint-text' }, `Open it on a phone or iPad on the same network. ${st.devices} device${st.devices === 1 ? '' : 's'} connected. Presenter links are made in the Presenters window. If macOS asks whether Lumen may accept incoming connections, choose Allow.`));
  };
  on.onchange = async () => { r.on = on.checked; commit(); drawInfo(on.checked ? await startRemote() : await lumen.remoteSet(false)); syncRelay(); };
  if (desktop) lumen.remoteStatus().then(drawInfo); else drawInfo(null);
  return h('div', {}, h('label', { class: 'bar-field chk' }, on, 'Allow phones and tablets on this Wi-Fi to control Lumen, show the stage display, and use presenter links'), info);
}

// ---------- Presenters window ----------
let presentersBody = null;
async function openPresenters() {
  if (!desktopOnly()) return;
  data.presenters ||= [];
  presentersBody = h('div', { class: 'presenters' });
  const close = openModal('Presenters', presentersBody, [
    { label: 'Copy All Links', onClick: () => copyLinks(data.presenters) },
    { label: 'Done', primary: true, onClick: () => { presentersBody = null; close(); } },
  ], { wide: true, cls: 'presenters-modal' });
  remoteStatusCache = await lumen.remoteStatus();
  drawPresenters();
}
const linkFor = pr => (preferredAddress() && pr.code ? `${preferredAddress()}/p#${pr.code}` : '');
function copyLinks(list) {
  const lines = list.filter(pr => pr.code).map(pr => `${pr.name} (${data.presentations[pr.presId]?.name || 'no presentation'}): ${linkFor(pr)}`);
  if (!lines.length) return toast('No unused links to copy — press New Link for anyone who needs one');
  navigator.clipboard?.writeText(lines.join('\n'));
  toast(`Copied ${lines.length} link${lines.length > 1 ? 's' : ''}`);
}
// Every unused presenter link as a QR code, on one screen (to show on a laptop or screenshot and send).
function showAllQR(list) {
  const grid = h('div', { class: 'qr-grid' }, list.map(pr => h('div', { class: 'qr-card' }, h('b', {}, pr.name), h('span', { class: 'hint-text' }, data.presentations[pr.presId]?.name || ''), qrSvg(linkFor(pr), 200), h('code', {}, linkFor(pr)))));
  const close = openModal('Presenter QR Codes', grid, [{ label: 'Done', primary: true, onClick: () => close() }], { wide: true });
}
function drawPresenters() {
  const body = presentersBody; if (!body) return;
  body.innerHTML = '';
  const st = remoteStatusCache;
  if (!st?.on) {
    body.append(h('div', { class: 'yt-missing' }, 'Presenter links work over this Wi-Fi through Lumen’s remote server, which is off.',
      h('button', { class: 'small-btn primary', onclick: async () => { remoteCfg().on = true; commit(); remoteStatusCache = await startRemote(); drawPresenters(); } }, 'Turn On')));
  }
  // How phones reach Lumen: the venue's Wi-Fi, or Lumen's own.
  if (st?.on) body.append(h('div', { class: 'pr-conn' }, connectionPanel(() => drawPresenters())));

  const all = h('input', { type: 'text', placeholder: 'Message every presenter — e.g. “5 minutes to go”' });
  all.value = data.presenterAll?.text || '';
  body.append(h('div', { class: 'irow pr-all' }, h('label', {}, 'To everyone'), all,
    h('button', { class: 'small-btn primary', onclick: () => sendPresenterMessage('all', all.value.trim()) }, 'Send'),
    h('button', { class: 'small-btn', onclick: () => { all.value = ''; sendPresenterMessage('all', ''); } }, 'Clear')));

  const pres = Object.values(data.presentations).sort((a, b) => a.name.localeCompare(b.name));
  const list = h('div', { class: 'pr-list' });
  for (const pr of data.presenters) {
    const n = h('input', { type: 'text', class: 'pr-name' }); n.value = pr.name;
    n.onchange = () => { pr.name = n.value.trim() || pr.name; commit(); sendRemoteState(); };
    const sel = h('select', {}, h('option', { value: '' }, 'Choose their presentation…'), pres.map(p => h('option', { value: p.id, selected: p.id === pr.presId }, p.name)));
    sel.onchange = () => { pr.presId = sel.value || null; commit(); sendRemoteState(); };
    const connected = (presenterClients[pr.id] || 0) > 0;
    const status = pr.code ? h('span', { class: 'pr-status wait' }, 'Link not opened yet')
      : connected ? h('span', { class: 'pr-status ok' }, `● Connected · ${pr.device || 'device'}`)
      : h('span', { class: 'pr-status off' }, `Link used on ${pr.device || 'a device'} · not connected now`);
    const link = linkFor(pr);
    const msg = h('input', { type: 'text', placeholder: 'Message just for ' + pr.name });
    msg.value = pr.msg?.text || '';
    const sendMsg = () => sendPresenterMessage(pr.id, msg.value.trim());
    msg.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); sendMsg(); } };
    list.append(h('div', { class: 'pr-card' },
      h('div', { class: 'pr-top' }, n, sel, h('label', { class: 'bar-field chk', title: 'Let them use Next, Back and the slide grid on their phone while their presentation is on screen' },
        (() => { const c = h('input', { type: 'checkbox' }); c.checked = pr.control !== false; c.onchange = () => { pr.control = c.checked; commit(); sendRemoteState(); }; return c; })(), 'Can change slides'), status),
      pr.code ? h('div', { class: 'pr-link' }, h('span', { class: 'hint-text' }, 'Code'), h('b', { class: 'pin' }, pr.code),
        link ? h('code', {}, link) : h('span', { class: 'hint-text' }, netMode() === 'online' ? 'connecting to the Lumen website… (needs internet)' : 'join a Wi-Fi network to get the link'),
        link ? h('button', { class: 'small-btn', onclick: () => { navigator.clipboard?.writeText(link); toast('Link copied — send it to ' + pr.name); } }, 'Copy Link') : null,
        link ? h('button', { class: 'small-btn', onclick: () => showQR(pr.name + ' — presenter link', link, { sub: `${pr.name} scans this with their phone camera${netMode() === 'online' ? ' (any Wi-Fi or mobile data)' : ' (on the same Wi-Fi as this computer)'}. It works once.` }) }, 'QR Code') : null)
        : h('div', { class: 'pr-link' }, h('span', { class: 'hint-text' }, 'Their link has been used. Need it on another device?'),
          h('button', { class: 'small-btn', onclick: () => { pr.code = newCode(); pr.gen = (pr.gen || 0) + 1; pr.device = null; commit(); sendRemoteState(); drawPresenters(); } }, 'New Link')),
      h('div', { class: 'pr-msg' }, msg, h('button', { class: 'small-btn', onclick: sendMsg }, 'Send'), pr.msg?.text ? h('button', { class: 'small-btn', onclick: () => { msg.value = ''; sendPresenterMessage(pr.id, ''); } }, 'Clear') : null,
        h('span', { class: 'spacer' }),
        pr.code ? h('button', { class: 'small-btn', title: 'Make a new code (the old link stops working)', onclick: () => { pr.code = newCode(); pr.gen = (pr.gen || 0) + 1; commit(); sendRemoteState(); drawPresenters(); } }, 'New Code') : null,
        h('button', { class: 'small-btn danger', onclick: () => { data.presenters = data.presenters.filter(x => x !== pr); commit(); sendRemoteState(); drawPresenters(); } }, 'Remove'))));
  }
  if (!data.presenters.length) list.append(h('div', { class: 'ks-empty' }, 'Add each speaker, choose their presentation, then send them their link. Each link works once: the first phone, tablet or laptop that opens it keeps it.'));
  const unused = data.presenters.filter(pr => pr.code && linkFor(pr));
  if (unused.length > 1) body.append(h('button', { class: 'small-btn pr-allqr', onclick: () => showAllQR(unused) }, `Show All QR Codes (${unused.length})`));
  body.append(list, h('button', { class: 'small-btn primary pr-add', onclick: () => {
    data.presenters.push({ id: uid(), name: 'Speaker ' + (data.presenters.length + 1), presId: ui.presId || null, code: newCode(), gen: 1 });
    commit(); sendRemoteState(); drawPresenters();
    setTimeout(() => { const ins = $$('.pr-name', body); ins[ins.length - 1]?.select(); }, 30);
  } }, '+ Add Presenter'));
}
