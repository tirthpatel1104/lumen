'use strict';
/* Slide Video panel: controls for videos on the live slide (PowerPoint or HTML slides). */

// ---------- Slide Video panel ----------
// Shown under Media while the live slide (from a PowerPoint or HTML slides) has a video on it, with the same controls
// as Media bin videos: play/pause, scrub with time, speed, restart and loop. The preview reports where each video is;
// the buttons change Lumen's live state, which every screen follows.
let slideVideos = null, svIndex = 0, svShape = '';
function initSlideVideoPanel() {
  addEventListener('message', e => {
    const dn = preview?.layers?.slide?.lastElementChild;
    if (!dn?._iframe || e.source !== dn._iframe.contentWindow || e.data?.lumen !== 'videos') return;
    slideVideos = e.data;
  });
  setInterval(updateSlideVideoPanel, 250);
}
// Where the live slide's videos are right now, as seen in the preview.
function liveSlideVideoList() {
  const s = liveSlide();
  if (!s || !live.slideOn) return [];
  if (s.html) return slideVideos && slideVideos.slide === s.html.index ? slideVideos.list : [];
  const node = preview?.layers?.slide?.lastElementChild;
  return $$('.el-video', node || document.createElement('div')).map((d, k) => {
    const v = d._v, el = d._el || {};
    const lo = el.trimSt || 0, hi = el.trimEnd || (v && isFinite(v.duration) ? v.duration : 0);
    return { t: v ? Math.max(0, v.currentTime - lo) : 0, d: Math.max(0, hi - lo), paused: !v || v.paused, loop: v ? !!v._loop : !!el.loop, rate: v?.playbackRate || 1, name: el.name || `Video ${k + 1}`, lo };
  });
}
function curSlideVideoState(i) {
  const cur = live.slideVideo;
  return cur && cur.slideId === live.slideId && cur.stamp === live.stamp && cur.i === i ? cur : null;
}
// Change the live state of video i; times here are from the video's start (its trimmed start for PowerPoint).
function setSlideVideo(i, change) {
  const list = liveSlideVideoList(), rep = list[i]; if (!rep) return;
  const s = liveSlide(), lo = rep.lo || 0;
  const base = curSlideVideoState(i) || { slideId: live.slideId, stamp: live.stamp, slide: s?.html?.index ?? null, i, playing: !rep.paused, from: lo + rep.t, startedAt: Date.now(), pos: lo + rep.t, loop: !!rep.loop, rate: rep.rate || 1 };
  const now = lo + rep.t;
  live.slideVideo = { ...base, ...change(base, now, lo, rep) };
  broadcast();
  updateSlideVideoPanel(true);
}
function updateSlideVideoPanel(force) {
  const sec = $('#sv-section'), box = $('#slide-video'); if (!sec || !box) return;
  const list = liveSlideVideoList();
  if (!list.length) { if (!sec.hidden) { sec.hidden = true; box.innerHTML = ''; svShape = ''; } return; }
  sec.hidden = false;
  svIndex = Math.min(svIndex, list.length - 1);
  const shape = live.slideId + ':' + live.stamp + ':' + list.length;
  if (shape !== svShape || force === true && !box.querySelector('.scrub')) { svShape = shape; drawSlideVideoPanel(list); }
  // Keep the controls following the video.
  const v = list[svIndex], st = curSlideVideoState(svIndex);
  const scrub = $('.scrub', box), t = $('.scrub-time', box), pp = $('.sv-pp', box);
  if (scrub && document.activeElement !== scrub && v.d) scrub.value = clamp(v.t / v.d, 0, 1) * 1000;
  if (t) t.textContent = `${fmtClock(v.t)} / ${fmtClock(v.d)}`;
  const playing = !v.paused;
  if (pp && pp._playing !== playing) { pp._playing = playing; pp.innerHTML = playing ? I.pause : I.play; }
  const rate = st?.rate || v.rate || 1;
  const rv = $('.rate-val', box), rr = $('.rate-range', box);
  if (rv) rv.textContent = fmtRate(rate);
  if (rr && document.activeElement !== rr) rr.value = rate;
  $$('[data-rate]', box).forEach(b => b.classList.toggle('on', +b.dataset.rate === rate));
  const loop = $('.sv-loop', box); if (loop && document.activeElement !== loop) loop.checked = st ? !!st.loop : !!v.loop;
}
function drawSlideVideoPanel(list) {
  const box = $('#slide-video'); box.innerHTML = '';
  const v = list[svIndex];
  const pick = list.length > 1 ? h('select', { class: 'sv-pick', onchange: e => { svIndex = +e.target.value; drawSlideVideoPanel(liveSlideVideoList()); } },
    list.map((x, k) => h('option', { value: k, selected: k === svIndex }, `${k + 1}. ${x.name}`))) : null;
  box.append(h('div', { class: 'a-top' }, icon('media'), h('span', { class: 'a-name' }, v.name), h('span', { class: 'a-time' }, liveSlide()?.html ? 'HTML slide' : 'PowerPoint')), pick || '');
  const pp = h('button', { class: 'icon-btn sv-pp', title: 'Pause / play the slide video', html: v.paused ? I.play : I.pause });
  // Play/pause by what's really happening; Play at the end of a video starts it again.
  pp.onclick = () => setSlideVideo(svIndex, (b, now, lo, rep) => {
    const atEnd = rep.d && rep.t >= rep.d - 0.15 && !rep.loop;
    return b.playing && !rep.paused ? { playing: false, pos: now } : { playing: true, from: atEnd ? lo : now, startedAt: Date.now() };
  });
  const scrub = h('input', { type: 'range', class: 'scrub', min: '0', max: '1000', value: '0' });
  scrub.oninput = () => { const x = liveSlideVideoList()[svIndex]; if (!x?.d) return; const at = (x.lo || 0) + (scrub.value / 1000) * x.d; setSlideVideo(svIndex, b => (b.playing ? { from: at, startedAt: Date.now() } : { pos: at })); };
  const r = h('input', { type: 'range', class: 'rate-range', min: '0.25', max: '2', step: '0.05', title: 'Playback speed' }); r.value = v.rate || 1;
  const setR = x => setSlideVideo(svIndex, (b, now) => ({ rate: x, ...(b.playing ? { from: now, startedAt: Date.now() } : {}) }));
  r.onchange = () => setR(+r.value);
  const loop = h('input', { type: 'checkbox', class: 'sv-loop' }); loop.checked = !!v.loop;
  loop.onchange = () => setSlideVideo(svIndex, () => ({ loop: loop.checked }));
  box.append(
    h('div', { class: 'scrub-row' }, pp, scrub, h('span', { class: 'a-time scrub-time' }, '')),
    h('div', { class: 'rate-row' }, h('span', { class: 'rate-lbl' }, 'Speed'), r, h('span', { class: 'rate-val' }, fmtRate(v.rate || 1))),
    h('div', { class: 'toggle-group rate-presets' }, [0.5, 0.75, 1, 1.25, 1.5, 2].map(x => h('button', { 'data-rate': x, onclick: () => setR(x) }, x + '×'))),
    h('div', { class: 'mt-actions' }, h('button', { class: 'small-btn', onclick: () => setSlideVideo(svIndex, (b, now, lo) => ({ playing: true, from: lo, startedAt: Date.now() })) }, 'Restart'), h('label', { class: 'bar-field chk' }, loop, 'Loop')));
}
