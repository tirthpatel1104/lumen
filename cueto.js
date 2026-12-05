'use strict';
/* Cue To: any slide, media item, audio track or playlist item can name what comes after it. When that item is the
   last thing put live, Next goes to its cue instead of the usual next slide (a slide's own builds play first; a
   playlist item's cue is used when its presentation ends). The Next Slide preview shows a slide cue.
   A cue is one of: { kind: 'slide', presId, seq } · { kind: 'pres', presId } · { kind: 'media', id } ·
   { kind: 'audio', id } · { kind: 'pl', plId, idx } · { kind: 'clear' } · { kind: 'logo' }. */

function cueLabel(t) {
  if (!t) return '';
  const pres = id => data.presentations[id];
  if (t.kind === 'slide') { const p = pres(t.presId); if (!p) return 'missing slide'; const s = p.slides[seqOf(p)[t.seq]]; return `${p.name} · ${t.seq + 1}. ${slideTitle(s)}`; }
  if (t.kind === 'pres') return pres(t.presId)?.name || 'missing presentation';
  if (t.kind === 'media') return data.media.find(m => m.id === t.id)?.name || 'missing media';
  if (t.kind === 'audio') return '♪ ' + (data.audio.find(a => a.id === t.id)?.name || 'missing audio');
  if (t.kind === 'pl') { const pl = data.playlists.find(x => x.id === t.plId), it = pl?.items[t.idx]; return it ? `${pl.name} › ${plItemName(it)}` : 'missing playlist item'; }
  if (t.kind === 'clear') return 'Clear All';
  if (t.kind === 'logo') return 'Logo';
  return '';
}
const slideTitle = s => (s?.label || (s?.elements || []).find(e => e.type === 'text')?.text?.split('\n')[0] || 'Slide').slice(0, 60);
const plItemName = it => (it.type === 'media' ? data.media.find(m => m.id === it.mediaId)?.name || 'Media' : it.type === 'header' ? it.name : data.presentations[it.presId]?.name || 'Presentation');
const cueValid = t => !!t && cueLabel(t) && !/^missing/.test(cueLabel(t));
// A small "↪ where it goes" tag, shown wherever something has a Cue To (full name on hover).
function cueTag(t, max = 26) {
  if (!cueValid(t)) return null;
  const l = cueLabel(t);
  return h('span', { class: 'cue-tag', title: 'Cue To: ' + l }, '↪ ' + (l.length > max ? l.slice(0, max - 1) + '…' : l));
}

// Do it: put the cue live.
function runCue(t) {
  if (t.kind === 'slide') { const p = data.presentations[t.presId]; if (!p) return; if (ui.presId !== p.id) openPres(p.id); goLive(p.id, clamp(t.seq, 0, seqOf(p).length - 1), { plId: null, plIdx: null }); }
  else if (t.kind === 'pres') { const p = data.presentations[t.presId]; if (!p) return; openPres(p.id); const f = nextSeqIndex(p, -1, 1); if (f >= 0) goLive(p.id, f, { plId: null, plIdx: null }); }
  else if (t.kind === 'media') { const m = data.media.find(x => x.id === t.id); if (!m) return; if (m.overlay) { if (live.overlayId !== m.id) toggleOverlay(m.id); } else setMedia(m.id); }
  else if (t.kind === 'audio') { if (data.audio.some(a => a.id === t.id)) playAudio(t.id); }
  else if (t.kind === 'pl') {
    const pl = data.playlists.find(x => x.id === t.plId), it = pl?.items[t.idx]; if (!it) return;
    if (it.type === 'media') { if (data.media.some(m => m.id === it.mediaId)) setMedia(it.mediaId); return; }
    const p = data.presentations[it.presId]; if (!p) return;
    openPres(p.id, pl.id, t.idx);
    const f = nextSeqIndex(p, -1, 1); if (f >= 0) goLive(p.id, f, { plId: pl.id, plIdx: t.idx });
  }
  else if (t.kind === 'clear') clearLayer('all');
  else if (t.kind === 'logo') { if (!live.logo) toggleLogo(); }
}

// The cue Next should follow right now, if any.
function activeCue() {
  const lt = live.lastTrigger;
  if (lt?.kind === 'media') { const m = data.media.find(x => x.id === lt.id); if (cueValid(m?.cueTo) && (live.mediaId === m.id || live.overlayId === m.id)) return m.cueTo; }
  if (lt?.kind === 'audio') { const a = data.audio.find(x => x.id === lt.id); if (cueValid(a?.cueTo)) return a.cueTo; }
  const s = liveSlide();
  if (s && live.slideOn && (!lt || lt.kind === 'slide') && live.build >= buildSteps(s) && cueValid(s.cueTo)) return s.cueTo;
  return null;
}
// A video with a Cue To reached its end in the live preview: go to the cue (if it's still the same take on air).
function mediaEnded(layer, id, take) {
  if (layer === 'media' ? live.mediaId !== id || live.mediaTake !== take : live.overlayId !== id || live.overlayTake !== take) return;
  const m = data.media.find(x => x.id === id);
  if (cueValid(m?.cueTo)) runCue(m.cueTo);
}
// A playlist item's cue, used when its presentation has run out of slides.
function playlistItemCue() {
  const pl = data.playlists.find(x => x.id === live.plId), it = pl?.items[live.plIdx];
  return cueValid(it?.cueTo) ? it.cueTo : null;
}

// ---------- Choosing a cue: everything in Lumen, searchable ----------
function pickCue(title, current, onPick) {
  const q = h('input', { type: 'search', placeholder: 'Search slides, presentations, media, audio, playlists…' });
  const list = h('div', { class: 'cue-list' });
  const open = new Set(current?.presId ? [current.presId] : []);
  const row = (label, sub, t, cls = '') => {
    const r = h('div', { class: 'cue-row ' + cls + (current && JSON.stringify(current) === JSON.stringify(t) ? ' on' : '') }, h('span', { class: 'cue-name' }, label), sub ? h('span', { class: 'cue-sub' }, sub) : null);
    r.onclick = () => { close(); onPick(t); };
    return r;
  };
  const head = text => h('div', { class: 'cue-head' }, text);
  const draw = () => {
    const f = fold(q.value.trim()), hit = s => !f || fold(s || '').includes(f);
    list.innerHTML = '';
    list.append(head('Other'), row('Clear All', 'clear slides, media, props and messages', { kind: 'clear' }));
    if (data.settings.logo) list.append(row('Logo', 'clear to logo', { kind: 'logo' }));
    const pres = Object.values(data.presentations).sort((a, b) => a.name.localeCompare(b.name));
    let any = false;
    for (const p of pres) {
      const seq = seqOf(p), slides = seq.map((si, k) => ({ k, s: p.slides[si] })).filter(x => hit(p.name) || hit(slideTitle(x.s)) || hit(x.s.elements?.map(e => e.text || '').join(' ')));
      if (!hit(p.name) && !slides.length) continue;
      if (!any) { list.append(head('Presentations')); any = true; }
      const expanded = open.has(p.id) || (f && !hit(p.name));
      const pr = row(p.name, `${seq.length} slide${seq.length === 1 ? '' : 's'} · start`, { kind: 'pres', presId: p.id }, 'pres');
      const tog = h('button', { class: 'cue-tog', title: 'Show its slides', onclick: e => { e.stopPropagation(); open.has(p.id) ? open.delete(p.id) : open.add(p.id); draw(); } }, expanded ? '▾' : '▸');
      pr.prepend(tog);
      list.append(pr);
      if (expanded) for (const x of slides.slice(0, 300)) list.append(row(`${x.k + 1}. ${slideTitle(x.s)}`, groupOf(p, x.s.groupId)?.name || '', { kind: 'slide', presId: p.id, seq: x.k }, 'slide'));
    }
    const media = data.media.filter(m => hit(m.name));
    if (media.length) { list.append(head('Media')); media.forEach(m => list.append(row(m.name, m.overlay ? 'overlay' : m.type, { kind: 'media', id: m.id }))); }
    const aud = data.audio.filter(a => hit(a.name));
    if (aud.length) { list.append(head('Audio')); aud.forEach(a => list.append(row(a.name, 'audio', { kind: 'audio', id: a.id }))); }
    for (const pl of data.playlists) {
      const items = pl.items.map((it, k) => ({ it, k })).filter(x => x.it.type !== 'header' && (hit(pl.name) || hit(plItemName(x.it))));
      if (!items.length) continue;
      list.append(head('Playlist · ' + pl.name));
      items.forEach(x => list.append(row(plItemName(x.it), x.it.type === 'media' ? 'media' : 'presentation', { kind: 'pl', plId: pl.id, idx: x.k })));
    }
    if (!list.querySelector('.cue-row:not(:first-of-type)') && f) list.append(h('div', { class: 'cue-empty' }, 'Nothing matches.'));
  };
  q.oninput = draw;
  const close = openModal(title, h('div', { class: 'cue-pick' }, q, list), [{ label: 'Cancel', onClick: () => close() }], { wide: true });
  draw();
  setTimeout(() => q.focus(), 30);
}
// The "Cue To" item for a right-click menu. obj is the slide / media item / audio track / playlist item that gets the cue.
function cueMenuItem(obj, what = 'this') {
  const plays = obj.type === 'video' || data.audio.includes(obj);
  const set = t => { obj.cueTo = t; commit(); renderAll(); broadcast(); toast(plays ? `${what[0].toUpperCase() + what.slice(1)} plays once, then goes to ${cueLabel(t)} by itself` : `After ${what}: ${cueLabel(t)}`); };
  return { label: obj.cueTo ? `Cue To: ${cueLabel(obj.cueTo)}` : 'Cue To…', sub: [
    { label: 'Choose…', onClick: () => pickCue(`Cue To — what comes after ${what}`, obj.cueTo, set) },
    obj.cueTo ? { label: 'Remove Cue (back to normal)', onClick: () => { delete obj.cueTo; commit(); renderAll(); broadcast(); } } : null,
  ] };
}
