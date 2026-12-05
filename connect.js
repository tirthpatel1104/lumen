'use strict';
/* How phones reach Lumen, and QR codes for joining.
   Two ways to connect, chosen in Settings › Remote and in the Presenters window:
   - Same Wi-Fi: the laptop and the phones join the venue's Wi-Fi (as before).
   - Lumen's own Wi-Fi: for venues with no Wi-Fi. The Mac makes its own Wi-Fi network with macOS Internet Sharing
     (no internet needed); phones join it. Links and QR codes then use the Mac's address on that network.
   Every link (presenter links, the phone remote, the stage display) can also be shown as a QR code. */

// 'wifi': phones on the same Wi-Fi as this Mac. 'online': phones reach Lumen through the Lumen website (relay.js),
// from any network or mobile data. (Older Lumen had 'lumen' — the Mac's own Wi-Fi — which newer macOS can't do.)
const netMode = () => (remoteCfg().net === 'online' ? 'online' : 'wifi');
let relayStatusCache = null;
// The address phones should use for the chosen way of connecting.
function preferredAddress(st = remoteStatusCache) {
  if (netMode() === 'online') return relayStatusCache?.connected ? relayStatusCache.base : null;
  const list = (st?.addresses || []).filter(a => !/^https?:\/\/169\.254\./.test(a));
  return list[0] || null;
}
// Keep the online link running whenever presenter links are on and Online is chosen.
async function syncRelay() {
  if (!desktop || !lumen.relaySet) return;
  relayStatusCache = await lumen.relaySet(remoteCfg().on && netMode() === 'online').catch(() => null);
}
if (desktop && lumen.onRelayChanged) lumen.onRelayChanged(st => {
  const was = !!relayStatusCache?.connected;
  relayStatusCache = st;
  if (was !== !!st?.connected) { sendRemoteState?.(); if ($('.presenters-modal')) drawPresenters(); }
});

// ---------- QR codes ----------
function qrSvg(text, size = 240) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), cell = Math.max(2, Math.floor(size / (n + 8)));
  const el = h('div', { class: 'qr-code', html: q.createSvgTag({ cellSize: cell, margin: cell * 4, scalable: true }) });
  return el;
}
// Joining a Wi-Fi network by scanning (phone cameras understand this format).
const wifiQRText = (ssid, pass) => `WIFI:T:${pass ? 'WPA' : 'nopass'};S:${ssid.replace(/([\\;,:"])/g, '\\$1')};P:${(pass || '').replace(/([\\;,:"])/g, '\\$1')};;`;
function showQR(title, text, { sub = '', copy = true } = {}) {
  const body = h('div', { class: 'qr-show' }, qrSvg(text, 320), h('code', { class: 'qr-text' }, text), sub ? h('div', { class: 'hint-text' }, sub) : null);
  const close = openModal(title, body, [
    copy ? { label: 'Copy Link', onClick: () => { navigator.clipboard?.writeText(text); toast('Copied'); } } : null,
    { label: 'Done', primary: true, onClick: () => close() },
  ].filter(Boolean));
}

// ---------- Choosing how phones connect ----------
function connectionPanel(onChange) {
  const r = remoteCfg();
  const box = h('div', { class: 'conn-panel' });
  const draw = async () => {
    const st = desktop ? await lumen.remoteStatus().catch(() => null) : null;
    if (st) remoteStatusCache = st;
    if (desktop && lumen.relayStatus) relayStatusCache = await lumen.relayStatus().catch(() => relayStatusCache);
    box.innerHTML = '';
    const pick = net => async () => { r.net = net; commit(); await syncRelay(); draw(); onChange?.(); };
    const seg = h('div', { class: 'toggle-group conn-seg' },
      h('button', { class: netMode() === 'wifi' ? 'on' : '', onclick: pick('wifi') }, 'Same Wi-Fi'),
      h('button', { class: netMode() === 'online' ? 'on' : '', onclick: pick('online') }, 'Online (any network or mobile data)'));
    box.append(h('div', { class: 'irow' }, h('label', {}, 'Phones connect by'), seg));
    const addr = preferredAddress(st);
    if (netMode() === 'wifi') {
      box.append(h('div', { class: 'hint-text' }, addr
        ? `Phones join the same Wi-Fi as this computer, then open their link or scan its QR code. This computer is at ${addr.replace(/^https?:\/\//, '')}.`
        : 'This computer isn’t on a Wi-Fi network. Join the venue Wi-Fi — or choose Online if this computer and the phones have internet.'));
    } else {
      const rs = relayStatusCache;
      box.append(
        h('div', { class: 'conn-status ' + (rs?.connected ? 'ok' : 'wait') }, rs?.connected ? '● Online — speakers can open their links on any Wi-Fi or mobile data' : '○ Connecting to the Lumen website… (this computer needs internet)'),
        h('div', { class: 'hint-text' }, 'Links go through the Lumen website, so phones don’t need to be on the same Wi-Fi. Your links are private to this computer — no one else can use them. Speakers’ slides pass through securely and aren’t stored.'));
    }
    box.append(h('div', { class: 'hint-text conn-noweb' }, h('b', {}, 'No Wi-Fi and no phone signal at the venue? '), 'Bring a small travel router (or use a phone’s hotspot), connect this computer and the phones to it, and choose Same Wi-Fi. It works without internet.'));
    clearInterval(box._t);
    if (netMode() === 'online' && !relayStatusCache?.connected) box._t = setInterval(() => { if (!box.isConnected) return clearInterval(box._t); if (relayStatusCache?.connected) { clearInterval(box._t); draw(); onChange?.(); } }, 1500);
  };
  draw();
  return box;
}
