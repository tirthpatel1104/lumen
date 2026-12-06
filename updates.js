'use strict';
/* "An update is available": Lumen asks the Lumen website for the newest version when it opens and every few hours.
   If there's a newer one, everyone sees what's new and a Download button for their kind of Mac (Apple Silicon or
   Intel). They can choose Later (asked again next time Lumen opens) or Skip This Version. Nothing is sent but the
   question; offline, it just tries again later. Publishing an update = editing LumenSite/src/update.json. */

// 1.10.0 is newer than 1.9.2: compare number by number.
function newerVersion(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0), pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

let updateShownFor = null; // once per launch per version, so it doesn't nag during a show
async function checkForUpdate({ manual = false } = {}) {
  if (!desktop || !lumen.checkUpdate) return;
  const u = await lumen.checkUpdate().catch(() => null);
  if (!u) { if (manual) toast('Couldn’t check for updates — is this computer online?'); return; }
  if (!u.latest || !newerVersion(u.latest, u.current)) { if (manual) toast(`You have the newest Lumen (${u.current})`); return; }
  if (!manual && (data.settings.skipVersion === u.latest || updateShownFor === u.latest)) return;
  updateShownFor = u.latest;
  const what = h('ul', { class: 'upd-notes' }, (u.notes.length ? u.notes : ['Improvements and fixes.']).map(n => h('li', {}, n)));
  const body = h('div', { class: 'upd' },
    h('div', { class: 'upd-head' }, h('div', { class: 'upd-orb' }), h('div', {},
      h('div', { class: 'upd-title' }, `Lumen ${u.latest} is available`),
      h('div', { class: 'hint-text' }, `You have ${u.current}${u.date ? ' · released ' + u.date : ''}`))),
    h('div', { class: 'upd-what' }, 'What’s new'), what,
    h('div', { class: 'hint-text' }, 'Update Now downloads it, replaces this version and restarts Lumen — about a minute. Your presentations, playlists and settings stay as they are.'));
  // Lumen updates itself where it can (installed in Applications / Program Files); otherwise it opens the download.
  const can = await lumen.canSelfUpdate?.().catch(() => false);
  const prog = h('div', { class: 'yt-progress', hidden: true }, h('div', { class: 'yt-bar' }, h('i')), h('div', { class: 'yt-ptext' }));
  body.append(prog);
  let busy = false;
  const update = async () => {
    if (busy) return;
    if (!can) { if (u.url) window.open(u.url, '_blank'); close(); return; }
    busy = true; prog.hidden = false;
    $$('.modal-foot button', back).forEach(b => (b.disabled = true));
    const bar = $('i', prog), txt = $('.yt-ptext', prog);
    lumen.onUpdateProgress(m => {
      if (m.stage === 'download') { bar.style.width = Math.round((m.pct || 0) * 100) + '%'; txt.textContent = `Downloading Lumen ${u.latest}… ${Math.round((m.pct || 0) * 100)}%`; }
      else if (m.stage === 'unpack') txt.textContent = 'Getting it ready…';
    });
    try {
      await lumen.prepareUpdate();
      bar.style.width = '100%'; txt.textContent = 'Restarting Lumen with the new version…';
      setTimeout(() => lumen.installUpdate(), 600);
    } catch (e) {
      busy = false; $$('.modal-foot button', back).forEach(b => (b.disabled = false));
      txt.textContent = 'Couldn’t update: ' + String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') + ' — you can try again, or download it.';
      bar.style.width = '0%';
    }
  };
  const close = openModal('Update available', body, [
    { label: 'Skip This Version', onClick: () => { data.settings.skipVersion = u.latest; save(); close(); } },
    { label: 'Later', onClick: () => close() },
    { label: can ? 'Update Now' : 'Download', primary: true, onClick: update },
  ]);
  const back = body.closest('.modal-back');
}
// A moment after Lumen opens (so it never gets in the way of starting up), then every 6 hours.
if (typeof desktop !== 'undefined' && desktop) {
  setTimeout(() => checkForUpdate(), 8000);
  setInterval(() => checkForUpdate(), 6 * 3600e3);
}
