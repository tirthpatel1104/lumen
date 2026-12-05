'use strict';
/* Lumen: programs, project folders and backups.
   - Program file (.lumen): the whole library in one small file, to keep a copy or restore it.
   - Project folder: a program plus every media file it uses (Media/), optionally zipped, to hand to another
     operator. Can hold the whole library or one playlist (a "cue").
   - Backups: a dated copy every 10 minutes while things change (latest 40 kept). */

const envelope = (program, scope) => JSON.stringify({ format: 'lumen-program', version: 1, app: 'Lumen', savedAt: new Date().toISOString(), scope, program });
const today = () => new Date().toISOString().slice(0, 10);

async function backupNow(force = false) {
  if (!desktop || (!force && !dirtySinceBackup)) return;
  dirtySinceBackup = false;
  await lumen.saveBackup(envelope(data, 'library')).catch(() => {});
}

function projectMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, [
    { label: 'Save Program to File…   ⌘S', onClick: saveProgramFile },
    { label: 'Open Program or Project…   ⌘O', onClick: openProgramOrProject },
    '-',
    { label: 'Export Project Folder…   ⇧⌘E', onClick: exportProjectDialog },
    '-',
    { label: 'Restore from Backup…', onClick: openBackups },
    { label: 'Show Media Folder', disabled: !desktop, onClick: () => lumen.reveal('media') },
  ]);
}

// ---------- Program file ----------
async function saveProgramFile() {
  applyReflow();
  const text = envelope(data, 'library');
  if (!desktop) {
    h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: `Lumen Program ${today()}.lumen` }).click();
    return;
  }
  const r = await lumen.saveProgram(text, `Lumen Program ${today()}`).catch(e => toast('Could not save: ' + e.message));
  if (r) toast(`Saved ${r.path.split(/[\\/]/).pop()}`, { action: 'Show', onClick: () => lumen.reveal(r.folder) });
}

// ---------- Which media a program uses ----------
function mediaUse(prog) {
  const files = new Set(), embedded = new Set();
  const byId = new Map([...prog.media, ...prog.audio].map(m => [m.id, m]));
  const use = m => { if (!m) return; if (m.file) files.add(m.file); else if (!['color', 'camera', 'web'].includes(m.type)) embedded.add(m.id); };
  prog.media.forEach(use); prog.audio.forEach(use);
  const els = [...Object.values(prog.presentations).flatMap(p => p.slides.flatMap(s => s.elements)), ...prog.props.flatMap(p => p.elements)];
  for (const e of els) if (e.type === 'image' && e.mediaId) { const m = byId.get(e.mediaId); if (m?.file) files.add(m.file); else embedded.add(e.mediaId); }
  for (const e of els) if (e.type === 'video') { if (e.video?.file) files.add(e.video.file); else if (e.video?.id) embedded.add(e.video.id); if (e.poster) embedded.add(e.poster); }
  return { files: [...files], embedded: [...embedded] };
}
// One playlist and everything it needs.
function playlistProgram(pl, withAudio) {
  const presIds = new Set(pl.items.filter(i => i.type === 'pres').map(i => i.presId));
  const presentations = Object.fromEntries([...presIds].filter(id => data.presentations[id]).map(id => [id, data.presentations[id]]));
  const used = new Set(pl.items.filter(i => i.type === 'media').map(i => i.mediaId));
  for (const p of Object.values(presentations)) for (const s of p.slides) { if (s.mediaCue) used.add(s.mediaCue); s.elements.forEach(e => e.type === 'image' && e.mediaId && used.add(e.mediaId)); }
  return clone({ ...data, presentations, playlists: [pl], media: data.media.filter(m => used.has(m.id) || m.type === 'color'), audio: withAudio ? data.audio : [] });
}

// ---------- Export project folder ----------
function exportProjectDialog() {
  if (!desktopOnly()) return;
  applyReflow();
  const scope = h('select', {}, h('option', { value: '' }, 'Entire library'), data.playlists.map(pl => h('option', { value: pl.id, selected: pl.id === ui.plId }, 'Playlist: ' + pl.name)));
  const name = h('input', { type: 'text' });
  const audioChk = h('input', { type: 'checkbox' }); audioChk.checked = true;
  const zipChk = h('input', { type: 'checkbox' }); zipChk.checked = true;
  const summary = h('div', { class: 'hint-text' });
  const progOf = () => { const pl = data.playlists.find(x => x.id === scope.value); return pl ? playlistProgram(pl, audioChk.checked) : clone(data); };
  const refresh = () => {
    const pl = data.playlists.find(x => x.id === scope.value);
    name.value = `${pl ? pl.name : 'Lumen Library'} ${today()}`;
    const prog = progOf(), use = mediaUse(prog);
    summary.textContent = `${Object.keys(prog.presentations).length} presentations · ${prog.playlists.length} playlist${prog.playlists.length === 1 ? '' : 's'} · ${use.files.length + use.embedded.length} media files will be copied into the folder.`;
  };
  scope.onchange = refresh; audioChk.onchange = refresh; refresh();
  const body = h('div', { class: 'form' },
    h('div', { class: 'irow' }, h('label', {}, 'What'), scope),
    h('div', { class: 'irow' }, h('label', {}, 'Folder name'), name),
    h('div', { class: 'irow' }, h('label', {}, ''), h('label', { class: 'bar-field chk' }, audioChk, 'Include the Audio bin')),
    h('div', { class: 'irow' }, h('label', {}, ''), h('label', { class: 'bar-field chk' }, zipChk, 'Also make a .zip to send')),
    summary,
    h('div', { class: 'hint-text' }, 'The folder holds program.lumen and a Media folder with every video, picture and audio file the program uses. Someone else opens it with File › Open Program or Project… and can play it straight away.'));
  const close = openModal('Export Project Folder', body, [
    { label: 'Cancel', onClick: () => close() },
    { label: 'Export…', primary: true, onClick: async () => {
      const prog = progOf(), use = mediaUse(prog);
      const blobs = [];
      for (const id of use.embedded) { const b = await DB.get(id); if (b) blobs.push({ id, type: b.type, buffer: await b.arrayBuffer() }); }
      close();
      const t = h('div', { class: 'toast' }, 'Exporting project…'); document.body.append(t);
      try {
        const r = await lumen.exportProject({ name: name.value.trim() || 'Lumen Project', program: envelope(prog, scope.value ? 'playlist' : 'library'), files: use.files, blobs, zip: zipChk.checked, decks: [...new Set(Object.values(prog.presentations || {}).map(x => x.htmlDeck?.id).filter(Boolean))] });
        t.remove();
        if (!r) return;
        const lines = [h('p', {}, `Exported to “${r.folder}”`), h('p', {}, `${use.files.length + blobs.length} media files · ${fmtBytes(r.bytes)}`)];
        if (r.zip) lines.push(h('p', {}, `Zip to send: “${r.zip.split(/[\\/]/).pop()}”`));
        if (r.missing.length) lines.push(h('p', { class: 'err' }, `${r.missing.length} file${r.missing.length > 1 ? 's were' : ' was'} missing from the library and not copied: ${r.missing.join(', ')}`));
        const c2 = openModal('Project Exported', h('div', {}, lines), [{ label: 'Done', onClick: () => c2() }, { label: 'Show in Folder', primary: true, onClick: () => { lumen.reveal(r.folder); c2(); } }]);
      } catch (e) { t.remove(); toast('Export failed: ' + e.message); }
    } },
  ], { wide: true });
}

// ---------- Open program / project ----------
function parseProgram(text) {
  const j = JSON.parse(text);
  const prog = j.format === 'lumen-program' ? j.program : j;
  if (!prog?.presentations || !prog?.themes) throw new Error('That isn’t a Lumen program');
  prog.media ||= []; prog.audio ||= []; prog.playlists ||= []; prog.props ||= []; prog.messages ||= []; prog.timers ||= [];
  prog.settings = { ...defaultData().settings, ...(prog.settings || {}) };
  return { prog, scope: j.scope || 'library' };
}
async function openProgramOrProject() {
  let res;
  if (desktop) { res = await lumen.openProject().catch(e => { toast('Could not open: ' + e.message); return null; }); if (!res) return; }
  else {
    const f = await new Promise(r => pickFiles('.lumen,.json', fs => r(fs[0])));
    if (!f) return;
    res = { program: await f.text(), renamed: {}, blobs: [], from: f.name };
  }
  let parsed;
  try { parsed = parseProgram(res.program); } catch (e) { return toast(e.message); }
  const { prog } = parsed;
  for (const m of [...prog.media, ...prog.audio]) if (m.file && res.renamed[m.file]) m.file = res.renamed[m.file];
  for (const b of res.blobs || []) { await DB.put(b.id, new Blob([b.buffer], { type: b.type })); urlCache.delete(b.id); }
  const n = Object.keys(prog.presentations).length;
  const desc = `“${res.from}” has ${n} presentation${n === 1 ? '' : 's'} and ${prog.playlists.length} playlist${prog.playlists.length === 1 ? '' : 's'}` + (res.copied ? `; ${res.copied} media files were copied into your library.` : '.');
  const close = openModal('Open Program', h('div', { class: 'form' }, h('p', {}, desc),
    h('p', { class: 'hint-text' }, 'Add it to your library, or replace your library with it. Either way a backup of your current library is saved first, and Undo works.')), [
    { label: 'Cancel', onClick: () => close() },
    { label: 'Replace My Library', danger: true, onClick: async () => { close(); await backupNow(true); data = prog; afterOpen(prog); } },
    { label: 'Add to My Library', primary: true, onClick: async () => { close(); await backupNow(true); mergeProgram(prog); afterOpen(prog); } },
  ]);
}
function mergeProgram(prog) {
  const has = (list, id) => list.some(x => x.id === id);
  for (const [id, p] of Object.entries(prog.presentations)) if (!data.presentations[id]) data.presentations[id] = p;
  for (const k of ['media', 'audio', 'themes', 'props', 'messages', 'timers']) for (const x of prog[k] || []) if (!has(data[k], x.id)) data[k].push(x);
  for (const pl of prog.playlists) {
    if (has(data.playlists, pl.id)) continue;
    if (data.playlists.some(x => x.name === pl.name)) pl.name += ' (opened)';
    data.playlists.push(pl);
  }
}
function afterOpen(prog) {
  live.presId = null; live.slideId = null; live.mediaId = null; live.props = []; live.message = null;
  migrate();
  const pl = data.playlists.find(x => x.id === prog.playlists[0]?.id), first = pl?.items.findIndex(i => i.type === 'pres');
  if (pl && first >= 0) { ui.presId = pl.items[first].presId; ui.plId = pl.id; ui.plIdx = first; ui.plOpen[pl.id] = true; }
  else ui.presId = Object.keys(prog.presentations)[0] || null;
  commit(); renderAll(); toast('Program opened');
  setTimeout(() => checkMissingMedia(), 300);
}

// ---------- Backups ----------
async function openBackups() {
  if (!desktopOnly()) return;
  const list = await lumen.listBackups().catch(() => []);
  const tb = h('table', { class: 'bin-table' }, h('tr', {}, h('th', { class: 'grow' }, 'Saved'), h('th', {}, 'Size'), h('th', {}, '')));
  for (const b of list) {
    tb.append(h('tr', {}, h('td', {}, new Date(b.time).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })), h('td', {}, fmtBytes(b.size)),
      h('td', {}, h('button', { class: 'small-btn', onclick: async () => {
        try {
          const { prog } = parseProgram(await lumen.readBackup(b.name));
          close(); await backupNow(true); data = prog; afterOpen(prog); toast('Library restored from ' + new Date(b.time).toLocaleString());
        } catch (e) { toast('Could not restore: ' + e.message); }
      } }, 'Restore'))));
  }
  const body = h('div', {}, list.length ? tb : h('div', { class: 'ks-empty' }, 'No backups yet — Lumen saves one every 10 minutes while you work.'),
    h('p', { class: 'hint-text' }, 'Restoring replaces the library with that copy. Your current library is backed up first, and Undo works.'));
  const close = openModal('Restore from Backup', body, [{ label: 'Show Folder', onClick: () => lumen.reveal('backups') }, { label: 'Close', primary: true, onClick: () => close() }], { wide: true });
}

// ---------- Unused media files ----------
async function cleanUpMedia() {
  if (!desktopOnly()) return;
  if (!confirm('Delete media files in Lumen’s library folder that are no longer in your Media or Audio bin? This can’t be undone.')) return;
  // Files referenced by earlier states (Undo) count as used too, so undoing never brings back a missing file.
  const keep = new Set(mediaUse(data).files);
  for (const snap of undoStack) { try { const d = JSON.parse(snap); mediaUse(d).files.forEach(f => keep.add(f)); } catch {} }
  const r = await lumen.pruneMedia([...keep]).catch(e => toast('Clean up failed: ' + e.message));
  if (r) toast(r.files ? `Removed ${r.files} unused file${r.files > 1 ? 's' : ''} (${fmtBytes(r.bytes)})` : 'No unused files');
}

// ---------- Missing media & relinking ----------
// Media whose file isn't in this computer's library (or whose browser-stored copy is gone) shows a "Missing" badge
// in the bins, and Relink finds it again: pick each file, or let Lumen search a folder for all of them at once.
const missingMedia = new Set();
const linkable = m => m && !['color', 'camera', 'web'].includes(m.type);
async function checkMissingMedia({ announce = true } = {}) {
  missingMedia.clear();
  const items = [...data.media, ...data.audio].filter(linkable);
  const byFile = items.filter(m => m.file);
  if (desktop && byFile.length) {
    const gone = new Set(await lumen.missingMedia(byFile.map(m => m.file)).catch(() => []));
    byFile.forEach(m => gone.has(m.file) && missingMedia.add(m.id));
  }
  for (const m of items.filter(m => !m.file)) if (!(await DB.get(m.id))) missingMedia.add(m.id);
  if (ui.mode === 'show' && ['media', 'audio'].includes(ui.binTab)) renderBin();
  if (announce && missingMedia.size) toast(`${missingMedia.size} media file${missingMedia.size > 1 ? 's are' : ' is'} missing`, { action: 'Relink…', onClick: relinkDialog });
  return missingMedia.size;
}
function relinkDialog() {
  const items = () => [...data.media, ...data.audio].filter(m => missingMedia.has(m.id));
  const body = h('div', { class: 'form' });
  const relinked = (m, file) => { m.file = file; missingMedia.delete(m.id); urlCache.delete(m.id); };
  const draw = () => {
    body.innerHTML = '';
    const list = items();
    if (!list.length) { body.append(h('div', { class: 'ks-empty' }, 'Every media file is in place.')); return; }
    body.append(h('p', { class: 'hint-text' }, 'These files aren’t on this computer. Locate each one, or search a folder (e.g. the project’s Media folder or an external drive) to find them all by name.'));
    const tb = h('table', { class: 'bin-table' }, h('tr', {}, h('th', { class: 'grow' }, 'Name'), h('th', {}, 'File'), h('th', {}, '')));
    for (const m of list) {
      const isAudio = data.audio.includes(m);
      tb.append(h('tr', {}, h('td', {}, m.name), h('td', { class: 'hint-text' }, m.file || '(stored in the old browser library)'),
        h('td', {}, h('button', { class: 'small-btn', onclick: () => pickFiles(isAudio ? 'audio/*' : m.type === 'image' ? 'image/*' : 'video/*', async ([f]) => {
          if (!f) return;
          try { const r = await storeImage(f); if (r.file) relinked(m, r.file); else { await DB.put(m.id, f); missingMedia.delete(m.id); urlCache.delete(m.id); } commit(); draw(); renderBin(); broadcast(); }
          catch (e) { toast('Could not use that file: ' + e.message); }
        }) }, 'Locate…'))));
    }
    body.append(tb);
  };
  draw();
  const close = openModal('Relink Missing Media', body, [
    { label: 'Search a Folder…', onClick: async () => {
      if (!desktopOnly()) return;
      const names = items().filter(m => m.file).map(m => m.file);
      if (!names.length) return toast('Use Locate… for these');
      const r = await lumen.findMediaIn(names).catch(e => toast('Search failed: ' + e.message));
      if (!r) return;
      let n = 0;
      for (const m of items()) if (m.file && r.found[m.file]) { relinked(m, r.found[m.file]); n++; }
      if (n) commit();
      toast(n ? `Relinked ${n} file${n > 1 ? 's' : ''}` : `None of the missing files were found (${r.searched} files searched)`);
      draw(); renderBin(); broadcast();
    } },
    { label: 'Done', primary: true, onClick: () => close() },
  ], { wide: true });
}
