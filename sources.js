'use strict';
/* WebPresenter: live video sources (cameras, capture cards, VDO.Ninja / web pages) and the live media controls. */

const field = (label, inp) => h('label', { class: 'field' }, h('span', {}, label), inp);

// Device labels are only exposed once the page has camera permission, so ask once and close the stream again.
async function listDevices() {
  let devs = await navigator.mediaDevices.enumerateDevices();
  if (!devs.some(d => d.kind === 'videoinput' && d.label)) {
    const s = await navigator.mediaDevices.getUserMedia({ video: true });
    s.getTracks().forEach(t => t.stop());
    devs = await navigator.mediaDevices.enumerateDevices();
  }
  return { cams: devs.filter(d => d.kind === 'videoinput'), mics: devs.filter(d => d.kind === 'audioinput') };
}

async function addCameraSource(existing = null) {
  if (!navigator.mediaDevices?.getUserMedia) return toast('Cameras need the page opened from http://localhost or https');
  let devs;
  try { devs = await listDevices(); } catch (e) { return toast(e.name === 'NotAllowedError' ? 'Camera access is blocked — allow it from the address bar' : 'No camera found'); }
  if (!devs.cams.length) return toast('No camera found — connect one and try again');
  const m = existing ? clone(existing) : { id: uid(), name: '', type: 'camera', deviceId: devs.cams[0].deviceId, audio: false, audioId: '', mirror: false, fit: 'cover' };
  const name = h('input', { type: 'text', placeholder: 'e.g. Pulpit Camera' }); name.value = m.name;
  const cam = h('select', {}, devs.cams.map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === m.deviceId }, d.label || 'Camera ' + (i + 1))));
  const mic = h('select', {}, h('option', { value: '' }, 'No audio'), devs.mics.map((d, i) => h('option', { value: d.deviceId, selected: m.audio && d.deviceId === m.audioId }, d.label || 'Microphone ' + (i + 1))));
  const mirror = h('input', { type: 'checkbox' }); mirror.checked = !!m.mirror;
  const fit = h('select', {}, [['cover', 'Fill the screen (crop edges)'], ['contain', 'Fit inside (letterbox)'], ['fill', 'Stretch']].map(([v, l]) => h('option', { value: v, selected: (m.fit || 'cover') === v }, l)));
  const prevBox = h('div', { class: 'cam-preview' });
  let shown = null;
  const refresh = () => {
    shown?._dispose?.(); prevBox.innerHTML = '';
    shown = mediaNode({ ...m, deviceId: cam.value, audio: false, mirror: mirror.checked, fit: fit.value }, { muted: true });
    prevBox.append(shown);
  };
  [cam, mirror, fit].forEach(x => (x.onchange = refresh));
  refresh();
  const body = h('div', { class: 'form' }, prevBox, field('Name', name), field('Camera or capture card', cam), field('Audio (plays from the Audience window)', mic),
    field('Picture', fit), h('label', { class: 'field chk' }, mirror, h('span', {}, 'Mirror the image')),
    h('div', { class: 'hint-block' }, 'HDMI capture cards (Blackmagic, Elgato, USB capture dongles) show up here as cameras. To send OBS, start OBS → Virtual Camera and pick “OBS Virtual Camera”.'));
  const finish = ok => {
    shown?._dispose?.(); close();
    if (!ok) return;
    const label = cam.selectedOptions[0]?.textContent || 'Camera';
    Object.assign(m, { deviceId: cam.value, deviceLabel: label, audio: !!mic.value, audioId: mic.value, mirror: mirror.checked, fit: fit.value, name: name.value.trim() || label });
    if (existing) Object.assign(existing, m); else data.media.push(m);
    commit(); renderBin(); renderMediaTransport(); broadcast();
    if (!existing) toast(`Added “${m.name}” — click it in the Media bin to put it live`);
  };
  const close = openModal(existing ? 'Edit Live Camera' : 'Add Live Camera', body, [{ label: 'Cancel', onClick: () => finish(false) }, { label: existing ? 'Save' : 'Add Camera', primary: true, onClick: () => finish(true) }]);
}

function addWebSource(existing = null) {
  const name = h('input', { type: 'text', placeholder: 'e.g. Phone Camera' }); name.value = existing?.name || '';
  const url = h('input', { type: 'text', placeholder: 'https://vdo.ninja/?view=yourStreamID' }); url.value = existing?.url || '';
  const help = h('div', { class: 'ninja-help' });
  const gen = h('button', { class: 'small-btn', onclick: () => {
    const id = 'wp' + Math.random().toString(36).slice(2, 10);
    const push = `https://vdo.ninja/?push=${id}`;
    url.value = `https://vdo.ninja/?view=${id}`;
    if (!name.value.trim()) name.value = 'Phone Camera';
    help.innerHTML = '';
    const pushI = h('input', { type: 'text', readonly: true }); pushI.value = push;
    help.append(h('div', {}, 'Open this link on the phone or laptop with the camera and press Start. Keep that page open while you present.'),
      h('div', { class: 'irow' }, pushI, h('button', { class: 'small-btn', onclick: () => navigator.clipboard.writeText(push).then(() => toast('Link copied'), () => pushI.select()) }, 'Copy')));
  } }, 'Make a new phone-camera link');
  const body = h('div', { class: 'form' }, field('Name', name), field('VDO.Ninja / OBS.Ninja view link, or any web page that allows embedding', url),
    h('div', { class: 'irow' }, gen), help,
    h('div', { class: 'hint-block' }, 'In VDO.Ninja, use the “view” link (…?view=ID), not the push link. Lumen hides the VDO.Ninja controls automatically. Audio plays from this window; the Audience window stays silent.'));
  const finish = ok => {
    if (!ok) return close();
    let u = url.value.trim();
    if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u;
    try { new URL(u); } catch { return toast('That doesn’t look like a web address'); }
    close();
    if (/[?&]push=/i.test(u) && !/[?&]view=/i.test(u)) toast('That looks like a push link — the camera device opens that one; use the view link here');
    const n = name.value.trim() || (() => { try { return new URL(u).hostname; } catch { return 'Web Source'; } })();
    if (existing) Object.assign(existing, { name: n, url: u }); else data.media.push({ id: uid(), name: n, type: 'web', url: u, fit: 'cover' });
    commit(); renderBin(); renderMediaTransport(); broadcast();
  };
  const close = openModal(existing ? 'Edit Web Source' : 'Add Web Source', body, [{ label: 'Cancel', onClick: () => finish(false) }, { label: existing ? 'Save' : 'Add Source', primary: true, onClick: () => finish(true) }]);
  setTimeout(() => (existing ? url : name).focus(), 30);
}

// ---------- Playback speed ----------
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const fmtRate = r => (Math.round(rateOf({ rate: r }) * 100) / 100) + '×';
function setRate(m, r, { save: doCommit = true } = {}) {
  m.rate = Math.round(clamp(r, 0.25, 4) * 100) / 100;
  if (doCommit) commit();
  broadcast();
  syncRateUI(m);
  if (ui.binTab === 'media' && ui.mode === 'show' && doCommit) renderBin();
}
function nudgeLiveRate(delta) {
  const m = data.media.find(x => x.id === live.mediaId);
  if (m?.type !== 'video') return toast('No video is live');
  setRate(m, delta ? rateOf(m) + delta : 1);
  toast('Video speed ' + fmtRate(m.rate));
}
function speedMenu(m) {
  return { label: 'Playback Speed', sub: SPEEDS.map(r => ({ label: r === 1 ? 'Normal (1×)' : r + '×', checked: rateOf(m) === r, onClick: () => setRate(m, r) })) };
}

// ---------- Right panel: live media controls ----------
function syncRateUI(m) {
  const box = $('#media-transport'); if (!box || live.mediaId !== m.id) return;
  const r = $('.rate-range', box), v = $('.rate-val', box);
  if (r && document.activeElement !== r) r.value = rateOf(m);
  if (v) v.textContent = fmtRate(m.rate);
  $$('[data-rate]', box).forEach(b => b.classList.toggle('on', +b.dataset.rate === rateOf(m)));
}
function renderMediaTransport() {
  const box = $('#media-transport'); if (!box) return;
  box.innerHTML = '';
  const m = data.media.find(x => x.id === live.mediaId);
  if (!m) { box.append(h('div', { class: 'mt-empty' }, 'No media live')); return; }
  const kind = { camera: 'Live camera', web: 'Web source', video: 'Video', image: 'Image', color: m.animate ? 'Motion' : 'Color' }[m.type];
  box.append(h('div', { class: 'a-top' }, icon(m.type === 'camera' ? 'camera' : m.type === 'web' ? 'web' : 'media'), h('span', { class: 'a-name' }, m.name), h('span', { class: 'a-time' }, kind)));
  if (m.type === 'video') {
    const r = h('input', { type: 'range', class: 'rate-range', min: '0.25', max: '2', step: '0.05', title: 'Playback speed ( [ and ] keys )' });
    r.value = rateOf(m);
    r.oninput = () => setRate(m, +r.value, { save: false });
    r.onchange = () => commit();
    const loop = h('input', { type: 'checkbox' }); loop.checked = m.loop !== false;
    loop.onchange = () => { m.loop = loop.checked; commit(); broadcast(); };
    // Scrub bar: drag to move every output to that point; pause holds them all on one frame.
    const scrub = h('input', { type: 'range', class: 'scrub', min: '0', max: '1000', value: '0' });
    const tlabel = h('span', { class: 'a-time scrub-time' }, '');
    const pp = h('button', { class: 'icon-btn', title: 'Pause / play the live video', html: live.mediaPaused ? I.play : I.pause });
    pp.onclick = () => { setVideoPaused(!live.mediaPaused); pp.innerHTML = live.mediaPaused ? I.play : I.pause; };
    scrub.oninput = () => { const v = liveVideoEl(); if (v?.duration) seekLiveVideo(trimSpan(m, v).a + (scrub.value / 1000) * trimSpan(m, v).len); };
    box.append(
      h('div', { class: 'scrub-row' }, pp, scrub, tlabel),
      h('div', { class: 'rate-row' }, h('span', { class: 'rate-lbl' }, 'Speed'), r, h('span', { class: 'rate-val' }, fmtRate(m.rate))),
      h('div', { class: 'toggle-group rate-presets' }, [0.5, 0.75, 1, 1.25, 1.5, 2].map(x => h('button', { 'data-rate': x, onclick: () => setRate(m, x) }, x + '×'))),
      h('div', { class: 'mt-actions' }, h('button', { class: 'small-btn', onclick: () => setMedia(m.id) }, 'Restart'), h('label', { class: 'bar-field chk' }, loop, 'Loop')));
    syncRateUI(m);
  } else if (m.type === 'camera') {
    const mir = h('input', { type: 'checkbox' }); mir.checked = !!m.mirror;
    mir.onchange = () => { m.mirror = mir.checked; commit(); broadcast(); };
    box.append(h('div', { class: 'mt-actions' }, h('label', { class: 'bar-field chk' }, mir, 'Mirror'), h('button', { class: 'small-btn', onclick: () => addCameraSource(m) }, 'Settings…')));
  } else if (m.type === 'web') {
    box.append(h('div', { class: 'mt-actions' }, h('button', { class: 'small-btn', onclick: () => setMedia(m.id), title: 'Reconnect if the feed froze' }, 'Reload'), h('button', { class: 'small-btn', onclick: () => addWebSource(m) }, 'Edit…')));
  }
}

// ---------- Live video: pause and scrub ----------
const liveVideoEl = () => $('#preview .layer-media')?.lastElementChild?.querySelector('video') || null;
const trimSpan = (m, v) => { const [a, b] = trimOf(m), end = Math.min(b ?? v.duration, v.duration || Infinity); return { a, end, len: Math.max(0.1, end - a) }; };
function seekLiveVideo(pos) {
  const m = data.media.find(x => x.id === live.mediaId); if (m?.type !== 'video') return;
  if (live.mediaPaused) live.mediaPausedPos = pos; else live.mediaStart = startForPos(m, pos);
  broadcast();
}
function setVideoPaused(paused) {
  const m = data.media.find(x => x.id === live.mediaId), v = liveVideoEl();
  if (m?.type !== 'video') return;
  const pos = v ? v.currentTime : trimOf(m)[0];
  if (paused) { live.mediaPaused = true; live.mediaPausedPos = pos; }
  else { live.mediaPaused = false; live.mediaStart = startForPos(m, live.mediaPausedPos ?? pos); }
  broadcast();
}
// Keeps the scrub bar following the video (called by the control window's ticker).
function updateScrub() {
  const s = $('#media-transport .scrub'), t = $('#media-transport .scrub-time'), v = liveVideoEl();
  const m = data.media.find(x => x.id === live.mediaId);
  if (!s || !v || !m || !v.duration) return;
  const { a, end, len } = trimSpan(m, v);
  if (document.activeElement !== s) s.value = clamp((v.currentTime - a) / len, 0, 1) * 1000;
  t.textContent = `${fmtClock(v.currentTime - a)} / ${fmtClock(end - a)}`;
}
