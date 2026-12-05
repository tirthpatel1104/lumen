'use strict';
/* Lumen: Find Kirtan (anirdesh.com, looked up and fetched only when the operator asks) and
   Download from YouTube (the user's own yt-dlp + ffmpeg, run by the desktop app). */

function desktopOnly() {
  if (desktop) return true;
  toast('This needs the Lumen desktop app');
  return false;
}
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ---------- Kirtans ----------
const ANIRDESH_PAGE = (part, no) => `https://www.anirdesh.com/kirtan/index.php?lang=gu&part=${part}&no=${no}`;
const lineText = n => (n?.textContent || '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
// "…Bolo 1", "… ૩", "…॥ ૨ ॥" → drop the verse number at the end of a line.
const stripVerseNo = s => s.replace(/\s*[॥|]?\s*[0-9૦-૯]{1,3}\s*[॥|]?\s*$/, '').trimEnd();

function parseKirtanPage(html) {
  const d = new DOMParser().parseFromString(html, 'text/html');
  const lines = sel => [...d.querySelectorAll(sel)].map(lineText);
  const gu = lines('#kirtan_gu .k_line_gu'), en = lines('#kirtan_en .k_line_en');
  return {
    titleGu: lineText(d.querySelector('#title_gu')), titleEn: lineText(d.querySelector('#title_en')),
    gu: gu.length ? gu : lines('.k_line_gu'), en: en.length ? en : lines('.k_line_en'),
    info: lineText(d.querySelector('#kirtan-info_en')),
  };
}
// The "Various Dhun" page holds several dhuns, each a div.kirtan with an id ending in _gu / _en.
function parseDhunPage(html) {
  const d = new DOMParser().parseFromString(html, 'text/html');
  return [...d.querySelectorAll('.kirtan h2[id$="_en"]')].map(hEn => {
    const key = hEn.id.slice(0, -3), hGu = d.getElementById(key + '_gu');
    const block = n => n?.closest('.kirtan');
    return {
      key, titleEn: lineText(hEn), titleGu: lineText(hGu),
      en: [...(block(hEn)?.querySelectorAll('.k_line_en') || [])].map(lineText),
      gu: [...(block(hGu)?.querySelectorAll('.k_line_gu') || [])].map(lineText),
    };
  }).filter(k => k.en.length || k.gu.length);
}
let dhunCache = null;
async function dhunList(force = false) {
  if (force) dhunCache = null;
  // Online: the live page (and a saved copy for later). Offline: the saved copy.
  dhunCache ||= lumen.anirdesh('dhoon.php').then(parseDhunPage)
    .then(d => { lumen.kirtanCachePut([{ key: 'dhuns', value: d }]).catch(() => {}); return d; })
    .catch(async e => { const saved = await lumen.kirtanCacheGet('dhuns').catch(() => null); if (saved) return saved; dhunCache = null; throw e; });
  return dhunCache;
}

// ---------- Kirtans without internet ----------
if (desktop && VIEW === 'control') setTimeout(() => { (catalogueFresh() ? Promise.resolve() : loadCatalogue().catch(() => {})).then(() => syncKirtans()).catch(() => {}); }, 20000);
// Every kirtan's words are saved on this computer (compressed, ~1–2 MB in all) as soon as there's internet, and new
// ones are added whenever the list is refreshed, so lyrics come up instantly with no Wi-Fi.
const kirtanSync = { running: false, done: 0, total: 0, saved: null, listeners: new Set() };
const syncNote = () => kirtanSync.listeners.forEach(f => f());
async function savedKirtanKeys() { if (!kirtanSync.saved) kirtanSync.saved = new Set(await lumen.kirtanCacheKeys().catch(() => [])); return kirtanSync.saved; }
async function syncKirtans() {
  if (kirtanSync.running || !catalogue?.items?.length || !desktop) return;
  const have = await savedKirtanKeys();
  const todo = catalogue.items.filter(it => !have.has(it.key));
  if (!todo.length) return;
  kirtanSync.running = true; kirtanSync.done = 0; kirtanSync.total = todo.length; syncNote();
  let batch = [], failures = 0;
  const flush = async () => { if (batch.length) { const b = batch; batch = []; await lumen.kirtanCachePut(b).catch(() => {}); } };
  const worker = async () => {
    for (let it; (it = todo.shift());) {
      try {
        const k = parseKirtanPage(await lumen.anirdesh(`index.php?lang=gu&part=${+it.part}&no=${+it.no}`));
        if (k.gu.length || k.en.length) { batch.push({ key: it.key, value: { titleGu: k.titleGu, titleEn: k.titleEn || it.titleEn, gu: k.gu, en: k.en, info: k.info } }); have.add(it.key); }
        failures = 0;
      } catch { if (++failures > 12) { todo.length = 0; break; } } // offline: stop and try again next time
      kirtanSync.done++; if (batch.length >= 25) await flush();
      if (kirtanSync.done % 10 === 0) syncNote();
    }
  };
  try { await Promise.all([worker(), worker(), worker()]); await flush(); }
  finally { kirtanSync.running = false; syncNote(); }
}
async function searchKirtans(q, what, beg) {
  let text;
  try { text = await lumen.anirdesh('search.php', { q, what, type: 'keyword', beg: String(beg) }); }
  catch (e) { return offlineLyricSearch(q, beg); }
  let rows;
  try { rows = JSON.parse(text); } catch { throw new Error('Unexpected answer from anirdesh.com'); }
  if (rows?.error === true || rows?.error === 'true') return { rows: [], total: 0 };
  rows = Array.isArray(rows) ? rows : Object.values(rows || {}).filter(r => r && r.part);
  return { rows: rows.map(r => ({ kind: 'kirtan', key: `${r.part}-${r.no}`, part: r.part, no: r.no, titleEn: r.title })), total: +(rows[0]?.total || rows.length) };
}
// Offline: search the saved words of every kirtan on this computer.
let savedAll = null;
async function offlineLyricSearch(q, beg) {
  savedAll ||= await lumen.kirtanCacheAll().catch(() => ({}));
  const words = fold(q).split(' ').filter(Boolean);
  const hits = [];
  for (const [key, k] of Object.entries(savedAll)) {
    if (key === 'dhuns' || !k) continue;
    const text = fold([k.titleEn, ...(k.en || [])].join(' ') + ' ' + [k.titleGu, ...(k.gu || [])].join(' '));
    if (words.every(w => text.includes(w))) { const [part, no] = key.split('-'); hits.push({ kind: 'kirtan', key, part, no, titleEn: k.titleEn }); }
  }
  return { rows: hits.slice(beg, beg + 50), total: hits.length, offline: true };
}
// ---------- The full catalogue (titles only) ----------
// anirdesh.com lists every kirtan under its first letter (A, B, Bh, Ch …, about 2,500 in all). Lumen downloads
// those title lists once a week so title search is instant and complete, and A–Z browsing works like the site.
const CATALOGUE_KEY = 'lumen.kirtanCatalogue';
let catalogue = null, catalogueLoading = null;
try { catalogue = JSON.parse(localStorage.getItem(CATALOGUE_KEY)); } catch {}
const catalogueFresh = () => catalogue?.items?.length && Date.now() - catalogue.at < 7 * 864e5;
async function loadCatalogue(onProgress = () => {}, force = false) {
  if (!force && catalogueFresh()) return catalogue;
  catalogueLoading ||= (async () => {
    const js = await lumen.anirdesh('data.js');
    const m = js.match(/alphas\.en\s*=\s*(\[.*?\]);/s);
    if (!m) throw new Error('Could not read the kirtan index');
    const letters = JSON.parse(m[1]).map(x => ({ alpha: x.alpha, count: +x.count || 0 }));
    const expected = letters.reduce((a, x) => a + x.count, 0), items = [];
    let done = 0;
    const queue = [...letters];
    const worker = async () => {
      for (let L; (L = queue.shift());) {
        const rows = JSON.parse(await lumen.anirdesh('getAlpha-Kirtan-List.php', { part: '', lang: 'en', alpha: L.alpha, order: 'Title' }));
        for (const r of rows) items.push({ kind: 'kirtan', key: `${r.part}-${r.no}`, part: r.part, no: r.no, titleEn: r.title, alpha: L.alpha });
        done += rows.length; onProgress(done, expected);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    const order = new Map(letters.map((l, i) => [l.alpha, i]));
    items.sort((a, b) => order.get(a.alpha) - order.get(b.alpha) || a.titleEn.localeCompare(b.titleEn));
    catalogue = { at: Date.now(), letters, items };
    try { localStorage.setItem(CATALOGUE_KEY, JSON.stringify(catalogue)); } catch {}
    return catalogue;
  })().finally(() => { catalogueLoading = null; });
  return catalogueLoading;
}
// Every word of the query must appear in the title (accents ignored); titles that start with it come first.
function searchCatalogue(q) {
  const f = fold(q), words = f.split(' ').filter(Boolean);
  if (!words.length || !catalogue) return [];
  const hits = catalogue.items.filter(it => { const t = it._f ||= fold(it.titleEn); return words.every(w => t.includes(w)); });
  return hits.sort((a, b) => (b._f.startsWith(f) - a._f.startsWith(f)) || (b._f.includes(' ' + words[0]) - a._f.includes(' ' + words[0])));
}

async function loadKirtan(item) {
  if (item.kind === 'dhun') return { ...item, source: 'https://www.anirdesh.com/kirtan/dhoon.php' };
  // The saved copy first (instant, and works offline); otherwise the website, saving it for next time.
  const saved = await lumen.kirtanCacheGet(item.key).catch(() => null);
  if (saved && (saved.gu?.length || saved.en?.length)) return { ...item, ...saved, titleEn: saved.titleEn || item.titleEn, source: ANIRDESH_PAGE(item.part, item.no) };
  let html;
  try { html = await lumen.anirdesh(`index.php?lang=gu&part=${+item.part}&no=${+item.no}`); }
  catch (e) { throw new Error('No internet, and this kirtan isn’t saved on this computer yet'); }
  const k = parseKirtanPage(html);
  if (k.gu.length || k.en.length) { lumen.kirtanCachePut([{ key: item.key, value: { titleGu: k.titleGu, titleEn: k.titleEn || item.titleEn, gu: k.gu, en: k.en, info: k.info } }]).catch(() => {}); kirtanSync.saved?.add(item.key); }
  if (!k.gu.length && !k.en.length) throw new Error('No lyrics found on that page');
  return { ...item, ...k, titleEn: k.titleEn || item.titleEn, source: ANIRDESH_PAGE(item.part, item.no) };
}

// Pair Gujarati lines with English lines. Most kirtans match line for line, but some split a long Gujarati line
// into two English lines (or the reverse), so when the counts differ the lines are aligned by length: each step
// takes 1–3 lines from one side and 1 from the other (or 1:1), choosing the alignment whose lengths agree best.
// A trailing comma marks an English line that continues, which favours joining it with the next.
function alignLines(gu, en) {
  if (gu.length === en.length || !gu.length || !en.length) {
    const n = Math.max(gu.length, en.length);
    return Array.from({ length: n }, (_, i) => [gu[i] || '', en[i] || '']);
  }
  const gl = gu.map(s => s.length || 1), el = en.map(s => s.length || 1);
  const ratio = gl.reduce((a, b) => a + b, 0) / el.reduce((a, b) => a + b, 0);
  const moves = [[1, 1, 0], [1, 2, 0.15], [2, 1, 0.15], [1, 3, 0.45], [3, 1, 0.45]];
  const G = gu.length, E = en.length, INF = 1e9;
  const cost = Array.from({ length: G + 1 }, () => new Float64Array(E + 1).fill(INF)), from = Array.from({ length: G + 1 }, () => new Array(E + 1));
  cost[0][0] = 0;
  const sum = (a, i, k) => { let t = 0; for (let j = i; j < i + k; j++) t += a[j]; return t; };
  for (let i = 0; i <= G; i++) for (let j = 0; j <= E; j++) {
    if (cost[i][j] >= INF) continue;
    for (const [dg, de, pen] of moves) {
      if (i + dg > G || j + de > E) continue;
      const a = sum(gl, i, dg), b = sum(el, j, de) * ratio;
      let c = cost[i][j] + ((a - b) / Math.max(a, b)) ** 2 + pen;
      if (de > 1) for (let k = j; k < j + de - 1; k++) c += /,\s*$/.test(en[k]) ? -0.05 : 0.1; // joining after a comma is natural
      if (dg > 1) for (let k = i; k < i + dg - 1; k++) c += /,\s*$/.test(gu[k]) ? -0.05 : 0.1;
      if (c < cost[i + dg][j + de]) { cost[i + dg][j + de] = c; from[i + dg][j + de] = [dg, de]; }
    }
  }
  const pairs = [];
  for (let i = G, j = E; i > 0 || j > 0;) {
    const [dg, de] = from[i][j];
    pairs.unshift([gu.slice(i - dg, i).join(' '), en.slice(j - de, j).join(' ')]);
    i -= dg; j -= de;
  }
  return pairs;
}

// Gujarati line on top, English beneath; one slide per line (or two lines per slide).
function kirtanPresentation(k, { perSlide = 1, titleSlide = false } = {}) {
  const strip = data.settings.kirtanStripNumbers !== false;
  const clean = l => (strip ? stripVerseNo(l) : l).trim();
  let th = themeById(data.settings.kirtanTheme || KIRTAN_THEME.id);
  if (perSlide > 1 && th.roles) {
    // Room for two lines of each language.
    th = clone(th);
    th.roles.gu.box = { ...th.roles.gu.box, y: 600, h: 330 };
    th.roles.en.box = { ...th.roles.en.box, y: 935, h: 125 };
    (th.extras || []).forEach(e => { if (e.gradient) { e.y = 380; e.h = 700; } });
  }
  const gu = k.gu.map(clean).filter(Boolean), en = k.en.map(clean).filter(Boolean);
  const pairs = alignLines(gu, en);
  const slides = [];
  const slide = (g, e) => { const s = newSlide('', th); s.elements = [...themeExtras(th), roleEl(g, th, 'gu'), roleEl(e, th, 'en')]; return s; };
  if (titleSlide) { const s = slide(k.titleGu || '', k.titleEn || ''); s.label = 'Title'; slides.push(s); }
  for (let i = 0; i < pairs.length; i += perSlide) {
    const part = pairs.slice(i, i + perSlide);
    slides.push(slide(part.map(p => p[0]).filter(Boolean).join('\n'), part.map(p => p[1]).filter(Boolean).join('\n')));
  }
  return {
    id: uid(), name: k.titleEn || k.titleGu || 'Kirtan', category: k.kind === 'dhun' ? 'Dhun' : 'Kirtan', source: k.source,
    kirtan: { key: k.key, kind: k.kind, titleGu: k.titleGu || '' }, notes: k.info || '',
    groups: [], arrangements: [], activeArr: null, loop: k.kind === 'dhun', themeId: th.id,
    slides: (slides.length ? slides : [newSlide('', th)]).map((s, i) => (i === 0 && data.settings.kirtanBg && data.media.some(m => m.id === data.settings.kirtanBg) ? { ...s, mediaCue: data.settings.kirtanBg } : s)),
  };
}

function openKirtanSearch() {
  if (!desktopOnly()) return;
  const q = h('input', { type: 'search', placeholder: 'Search all kirtans and dhuns — e.g. “Swāmī”, “Ghanshyam”, “Bolo”' });
  const what = h('select', {}, h('option', { value: 'title' }, 'Title'), h('option', { value: 'lyrics' }, 'Lyrics'));
  const list = h('div', { class: 'ks-results' });
  const letterBar = h('div', { class: 'ks-letters' });
  const pane = h('div', { class: 'ks-preview' }, h('div', { class: 'ks-empty' }, 'Pick a kirtan to preview it here.'));
  const status = h('div', { class: 'ks-status' });
  // rows: what the list shows · shown: how many are rendered (more appear on scroll) · total/beg: lyric search paging
  let seq = 0, state = { rows: [], total: 0, beg: 0, mode: 'recent' }, shown = 0, letter = null, sel = null, loaded = null, dhuns = [];
  const PAGE = 150;

  const inLibrary = item => Object.values(data.presentations).find(p => p.kirtan?.key === item.key && p.kirtan?.kind === item.kind);
  const row = item => {
    const have = inLibrary(item);
    const r = h('div', { class: 'ks-row' + (sel?.key === item.key && sel?.kind === item.kind ? ' active' : '') },
      h('span', { class: 'ks-title' }, item.titleEn || item.titleGu),
      item.kind === 'dhun' ? h('span', { class: 'ks-tag' }, 'Dhun') : h('span', { class: 'ks-no' }, `${item.part}-${item.no}`),
      have ? h('span', { class: 'ks-tag have', title: 'Already in your library' }, '✓') : null);
    r.onclick = () => preview(item);
    r.ondblclick = () => preview(item).then(() => add(true));
    return r;
  };
  const dhunItem = d => ({ kind: 'dhun', key: d.key, titleEn: d.titleEn, titleGu: d.titleGu, gu: d.gu, en: d.en });
  const head = text => h('div', { class: 'ks-head' }, text);
  const drawList = () => {
    list.innerHTML = ''; shown = 0;
    if (state.mode === 'recent') {
      const recent = data.kirtanRecent || [];
      list.append(head(catalogue ? `${catalogue.items.length.toLocaleString()} kirtans · type to search, or pick a letter above` : 'Type to search, or pick a letter above'));
      if (recent.length) { list.append(head('Recently added')); recent.forEach(it => list.append(row(it))); }
      if (dhuns.length) { list.append(head('Various Dhuns')); dhuns.forEach(d => list.append(row(dhunItem(d)))); }
      return;
    }
    const label = state.mode === 'letter' ? `${state.rows.length} kirtans starting with “${letter}”`
      : state.mode === 'lyrics' ? `${state.total} kirtans with these words in the lyrics`
      : `${state.rows.length} kirtan${state.rows.length === 1 ? '' : 's'} match`;
    list.append(head(state.rows.length ? label : 'No kirtans found'));
    more();
  };
  // Render the next slice of rows; for lyric search, fetch the next page from the site when the list runs out.
  function more() {
    list.querySelector('.ks-more')?.remove();
    state.rows.slice(shown, shown + PAGE).forEach(it => list.append(row(it)));
    shown = Math.min(state.rows.length, shown + PAGE);
    if (shown < state.rows.length || (state.mode === 'lyrics' && state.rows.length < state.total))
      list.append(h('button', { class: 'small-btn ks-more', onclick: () => (shown < state.rows.length ? more() : runLyrics(true)) }, 'Show more'));
  }
  list.addEventListener('scroll', () => {
    if (list.scrollTop + list.clientHeight < list.scrollHeight - 200 || !list.querySelector('.ks-more') || state.busy) return;
    shown < state.rows.length ? more() : state.mode === 'lyrics' && runLyrics(true);
  });
  function run() {
    const text = q.value.trim();
    if (text) { letter = null; drawLetters(); }
    if (!text) { state = letter ? { rows: catalogue.items.filter(i => i.alpha === letter), mode: 'letter' } : { rows: [], mode: 'recent' }; status.textContent = ''; return drawList(); }
    if (what.value === 'lyrics') return runLyrics(false);
    const f = fold(text);
    const dh = dhuns.filter(d => fold(d.titleEn + ' ' + d.titleGu).includes(f)).map(dhunItem);
    state = { rows: [...dh, ...searchCatalogue(text)], mode: 'title' };
    status.textContent = catalogue ? '' : 'The kirtan list is still loading…';
    drawList();
  }
  async function runLyrics(next) {
    const text = q.value.trim(), my = ++seq;
    if (text.length < 3) { state = { rows: [], total: 0, beg: 0, mode: 'lyrics' }; status.textContent = 'anirdesh.com needs at least 3 letters to search lyrics'; return drawList(); }
    state.busy = true; status.textContent = 'Searching lyrics on anirdesh.com…';
    try {
      const beg = next ? state.beg + 10 : 0;
      const res = await searchKirtans(text, 'lyrics', beg);
      if (my !== seq) return;
      const f = fold(text);
      const dh = next ? [] : dhuns.filter(d => fold(d.en.join(' ') + ' ' + d.gu.join(' ')).includes(f)).map(dhunItem);
      if (next) { state.rows.push(...res.rows); state.beg = beg; state.busy = false; status.textContent = ''; return more(); }
      state = { rows: [...dh, ...res.rows], total: res.total + dh.length, beg: 0, mode: 'lyrics' };
      status.textContent = '';
    } catch (e) { if (my === seq) status.textContent = 'Search failed: ' + e.message; }
    state.busy = false;
    drawList();
  }
  function drawLetters() {
    letterBar.innerHTML = '';
    for (const L of catalogue?.letters || []) {
      letterBar.append(h('button', { class: 'ks-letter' + (L.alpha === letter ? ' on' : ''), title: `${L.count} kirtans`, onclick: () => {
        letter = letter === L.alpha ? null : L.alpha; q.value = ''; drawLetters(); run(); list.scrollTop = 0;
      } }, L.alpha));
    }
  }
  let t;
  q.oninput = () => { clearTimeout(t); t = setTimeout(run, what.value === 'lyrics' ? 450 : 120); };
  what.onchange = () => { q.placeholder = what.value === 'lyrics' ? 'Words from the lyrics (at least 3 letters)' : 'Search all kirtans and dhuns — e.g. “Swāmī”, “Ghanshyam”, “Bolo”'; run(); };
  q.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); clearTimeout(t); run(); } };
  dhunList().then(d => { dhuns = d; if (state.mode === 'recent') drawList(); }).catch(() => {});
  if (!catalogueFresh()) status.textContent = 'Loading the list of every kirtan on anirdesh.com…';
  loadCatalogue((done, total) => { if (!catalogue) status.textContent = `Loading the list of every kirtan on anirdesh.com… ${done.toLocaleString()} / ${total.toLocaleString()}`; })
    .then(() => { status.textContent = ''; drawLetters(); run(); syncKirtans(); })
    .catch(e => { status.textContent = catalogue ? '' : 'Could not load the kirtan list (' + e.message + '). Lyrics search still works.'; drawLetters(); });

  // How many kirtans are saved on this computer (they work without internet).
  const offlineLine = h('div', { class: 'ks-offline' });
  const drawOffline = async () => {
    if (!offlineLine.isConnected && offlineLine._drawn) return kirtanSync.listeners.delete(drawOffline);
    offlineLine._drawn = true;
    const have = (await savedKirtanKeys()).size, total = catalogue?.items?.length || 0;
    const size = await lumen.kirtanCacheSize().catch(() => 0);
    offlineLine.textContent = kirtanSync.running
      ? `Saving kirtans for use without internet… ${kirtanSync.done.toLocaleString()} / ${kirtanSync.total.toLocaleString()}`
      : total ? (have - (have > total ? 1 : 0) >= total ? `✓ All ${total.toLocaleString()} kirtans saved for use without internet (${(size / 1e6).toFixed(1)} MB)` : `${Math.min(have, total).toLocaleString()} of ${total.toLocaleString()} kirtans saved for use without internet — the rest save when there’s internet`) : '';
  };
  kirtanSync.listeners.add(drawOffline); setTimeout(drawOffline, 50);
  // Refresh: download the list again now, to pick up kirtans added to anirdesh.com since the last time.
  const refreshBtn = h('button', { class: 'small-btn', title: 'Get the newest kirtans from anirdesh.com' }, '↻ Refresh');
  refreshBtn.onclick = async () => {
    const before = new Set((catalogue?.items || []).map(x => x.key));
    refreshBtn.disabled = true; refreshBtn.textContent = 'Refreshing…';
    status.textContent = 'Getting the newest list from anirdesh.com…';
    try {
      await loadCatalogue((done, total) => { status.textContent = `Getting the newest list from anirdesh.com… ${done.toLocaleString()} / ${total.toLocaleString()}`; }, true);
      dhuns = await dhunList().catch(() => dhuns);
      const fresh = catalogue.items.filter(x => !before.has(x.key));
      status.textContent = before.size ? (fresh.length ? `${fresh.length} new kirtan${fresh.length === 1 ? '' : 's'} added: ${fresh.slice(0, 5).map(x => x.titleEn).join(', ')}${fresh.length > 5 ? '…' : ''}` : `Up to date — ${catalogue.items.length.toLocaleString()} kirtans`) : '';
      drawLetters(); run();
      syncKirtans(); // save the new ones for offline use
    } catch (e) { status.textContent = 'Could not refresh (no internet?): ' + e.message; }
    finally { refreshBtn.disabled = false; refreshBtn.textContent = '↻ Refresh'; }
  };
  const per = h('select', {}, h('option', { value: '1' }, '1 line per slide'), h('option', { value: '2' }, '2 lines per slide'));
  per.value = String(data.settings.kirtanPerSlide || 1);
  const titleChk = h('input', { type: 'checkbox' }); titleChk.checked = !!data.settings.kirtanTitleSlide;
  const plSel = h('select', {}, h('option', { value: '' }, 'Library only'), data.playlists.map(pl => h('option', { value: pl.id, selected: pl.id === (ui.plId || data.settings.kirtanPlaylist) }, 'Add to “' + pl.name + '”')));

  async function preview(item) {
    sel = item; loaded = null; drawList();
    pane.innerHTML = ''; pane.append(h('div', { class: 'ks-empty' }, 'Loading…'));
    try {
      const k = await loadKirtan(item);
      if (sel !== item) return;
      loaded = k;
      const pairs = alignLines(k.gu.filter(Boolean), k.en.filter(Boolean));
      const lines = h('div', { class: 'ks-lines' });
      pairs.forEach(([g, e]) => lines.append(h('div', { class: 'ks-pair' }, h('div', { class: 'ks-gu' }, g), h('div', { class: 'ks-en' }, e))));
      pane.innerHTML = '';
      pane.append(h('div', { class: 'ks-ptitle' }, h('div', { class: 'ks-gu' }, k.titleGu), h('div', { class: 'ks-en' }, k.titleEn)),
        h('div', { class: 'ks-meta' }, `${pairs.length} lines`, k.info ? ' · ' + k.info : '', k.gu.length !== k.en.length && k.gu.length && k.en.length ? ` · English lines were matched to the Gujarati by length (${k.en.length} → ${k.gu.length})` : ''),
        lines);
    } catch (e) { if (sel === item) { pane.innerHTML = ''; pane.append(h('div', { class: 'ks-empty' }, 'Could not load: ' + e.message)); } }
  }
  function add(goLiveNow) {
    if (!loaded) return toast('Pick a kirtan first');
    data.settings.kirtanPerSlide = +per.value; data.settings.kirtanTitleSlide = titleChk.checked; data.settings.kirtanPlaylist = plSel.value || null;
    const p = kirtanPresentation(loaded, { perSlide: +per.value, titleSlide: titleChk.checked });
    data.presentations[p.id] = p;
    const pl = data.playlists.find(x => x.id === plSel.value);
    let plIdx = null;
    if (pl) { pl.items.push({ id: uid(), type: 'pres', presId: p.id }); plIdx = pl.items.length - 1; }
    const recentItem = { kind: loaded.kind, key: loaded.key, part: loaded.part, no: loaded.no, titleEn: loaded.titleEn, titleGu: loaded.titleGu, ...(loaded.kind === 'dhun' ? { gu: loaded.gu, en: loaded.en } : {}) };
    data.kirtanRecent = [recentItem, ...(data.kirtanRecent || []).filter(r => !(r.key === recentItem.key && r.kind === recentItem.kind))].slice(0, 15);
    commit(); close();
    openPres(p.id, pl?.id || null, plIdx);
    if (goLiveNow) goLive(p.id, 0);
    toast(`Added “${p.name}” — ${p.slides.length} slides`);
  }
  const body = h('div', { class: 'kirtan-search' },
    h('div', { class: 'ks-left' }, h('div', { class: 'ks-bar' }, q, what, refreshBtn), letterBar, status, list, offlineLine),
    h('div', { class: 'ks-right' }, pane, h('div', { class: 'ks-opts' }, per, h('label', { class: 'bar-field chk' }, titleChk, 'Title slide'), plSel)));
  const close = openModal('Find Kirtan — anirdesh.com', body, [
    { label: 'Close', onClick: () => close() },
    { label: 'Add', onClick: () => add(false) },
    { label: 'Add & Show', primary: true, onClick: () => add(true) },
  ], { wide: true, cls: 'modal-xl' });
  drawLetters(); drawList();
  setTimeout(() => q.focus(), 30);
}

// ---------- YouTube ----------
const ytJobs = new Map(); // job id → progress listener
if (desktop) lumen.onYtProgress(msg => ytJobs.get(msg.job)?.(msg));
const fmtTime = s => { s = Math.round(s || 0); const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60; return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0'); };
const fmtBytes = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB';

async function openYouTube(preset) {
  if (!desktopOnly()) return;
  // Several links at once (one per line), videos or whole playlists. A playlist goes into its own bin folder.
  const links = h('textarea', { rows: 3, class: 'yt-links', placeholder: 'Paste YouTube links — one or many (one per line). Videos or playlists.' });
  const fetchBtn = h('button', { class: 'small-btn' }, 'Look Up');
  const refreshBtn = h('button', { class: 'small-btn', title: 'Update the YouTube downloader to the newest version (fixes videos that won’t look up or download), then look the links up again' }, '↻ Refresh');
  refreshBtn.onclick = async () => {
    refreshBtn.disabled = true; refreshBtn.textContent = 'Updating…';
    try {
      const t = await lumen.ytCheck().catch(() => null);
      if (!t?.ytdlp) { toast('Install the YouTube tools first'); return; }
      // Lumen's own copy updates itself; a copy installed elsewhere is replaced by Lumen's own, newest one.
      if (!t.managed) { const r = await lumen.installYtDlp(); toast(`Downloader updated to ${r?.version || 'the newest version'}`); }
      else { const r = await lumen.updateTools(); toast(r?.changed ? `Downloader updated to ${r.version}` : `Downloader is up to date (${r?.version || ''})`); }
      items.filter(it => it.error).forEach(it => { items.splice(items.indexOf(it), 1); it.el.remove(); });
      await lookUp();
    } catch (e) { toast('Could not update (no internet?): ' + e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    finally { refreshBtn.disabled = false; refreshBtn.textContent = '↻ Refresh'; }
  };
  const listEl = h('div', { class: 'yt-list' });
  const kindSeg = h('div', { class: 'toggle-group yt-kind' });
  const quality = h('select', {});
  const name = h('input', { type: 'text', placeholder: 'Name in the bin' });
  const nameRow = h('div', { class: 'irow' }, h('label', {}, 'Name'), name);
  const goLiveChk = h('input', { type: 'checkbox' });
  const liveRow = h('div', { class: 'irow' }, h('label', {}, ''), h('label', { class: 'bar-field chk' }, goLiveChk, 'Put it live when it finishes'));
  const overall = h('div', { class: 'yt-ptext yt-overall' });
  let kind = (typeof preset === 'string' ? preset : null) || data.settings.ytKind || 'video', running = false, stop = false;
  const items = []; // { url, meta, whole, el, error, done }
  const active = new Set(); // job ids downloading now

  const single = () => { const ok = items.filter(it => it.meta && !it.error); return ok.length === 1 && !ok[0].meta.playlist && !ok[0].whole ? ok[0] : null; };
  const setKind = k => { kind = k; $$('button', kindSeg).forEach(b => b.classList.toggle('on', b.dataset.k === k)); fillQuality(); drawAll(); };
  ['video', 'audio'].forEach(k => kindSeg.append(h('button', { 'data-k': k, onclick: () => setKind(k) }, k === 'video' ? 'Video file' : 'Audio file')));
  function fillQuality() {
    const keep = quality.value;
    quality.innerHTML = '';
    if (kind === 'audio') {
      [['mp3-320', 'MP3 · 320 kbps (best)'], ['mp3-192', 'MP3 · 192 kbps'], ['mp3-128', 'MP3 · 128 kbps (smallest)'], ['m4a', 'M4A · AAC'], ['wav', 'WAV · uncompressed']]
        .forEach(([v, l]) => quality.append(h('option', { value: v }, l)));
      quality.value = data.settings.ytAudioQ || 'mp3-320';
    } else {
      const meta = single()?.meta; // with one video, offer only the sizes it actually has
      const avail = meta?.heights?.length ? meta.heights : [2160, 1440, 1080, 720, 480, 360];
      const label = hh => ({ 4320: '8K', 2160: '4K', 1440: '1440p', 1080: '1080p HD', 720: '720p', 480: '480p', 360: '360p', 240: '240p', 144: '144p' }[hh] || hh + 'p');
      quality.append(h('option', { value: 'best' }, 'Best available' + (meta?.heights?.[0] ? ` (${label(meta.heights[0])})` : '')));
      [4320, 2160, 1440, 1080, 720, 480, 360].filter(x => avail.some(a => a >= x) || !meta).forEach(x => quality.append(h('option', { value: String(x) }, `Up to ${label(x)}`)));
      const want = keep && [...quality.options].some(o => o.value === keep) ? keep : data.settings.ytVideoQ || '1080';
      quality.value = [...quality.options].some(o => o.value === want) ? want : 'best';
    }
  }
  const folderName = it => it.meta.title.slice(0, 60).trim();
  // One row per link: picture, title, what it'll do, and its own progress.
  function drawItem(it) {
    const m = it.meta, row = it.el;
    row.innerHTML = '';
    if (!m) { row.append(h('div', { class: 'yt-thumb' }), h('div', { class: 'yt-main' }, h('div', { class: 'yt-title' }, it.url), h('div', { class: it.error ? 'yt-sub err' : 'yt-sub' }, it.error || 'Looking up…'))); }
    else {
      const sub = m.playlist
        ? `Playlist · ${m.entries.length} video${m.entries.length === 1 ? '' : 's'}${m.uploader ? ' · ' + m.uploader : ''} · goes into the folder “${folderName(it)}”`
        : [m.uploader, m.duration ? fmtTime(m.duration) : '', m.heights?.[0] ? 'up to ' + m.heights[0] + 'p' : ''].filter(Boolean).join(' · ');
      const main = h('div', { class: 'yt-main' }, h('div', { class: 'yt-title' }, (m.playlist ? '☰ ' : '') + m.title), h('div', { class: 'yt-sub' }, sub));
      // A video opened from inside a playlist: just that video, or the whole playlist.
      if (!m.playlist && m.list && !it.done && !it.busy) {
        const c = h('input', { type: 'checkbox' }); c.checked = !!it.whole;
        c.onchange = async () => { it.whole = c.checked; if (it.whole) await expand(it); drawItem(it); refreshForm(); };
        main.append(h('label', { class: 'bar-field chk yt-whole' }, c, 'Download the whole playlist this video is in'));
      }
      main.append(it.prog ||= h('div', { class: 'yt-progress', hidden: true }, h('div', { class: 'yt-bar' }, h('i')), h('div', { class: 'yt-ptext' })));
      row.append(m.thumbnail ? h('img', { class: 'yt-thumb', src: m.thumbnail, alt: '' }) : h('div', { class: 'yt-thumb' }), main);
    }
    if (!it.busy) row.append(h('button', { class: 'icon-btn yt-remove', title: 'Remove from the list', onclick: () => { items.splice(items.indexOf(it), 1); row.remove(); refreshForm(); } }, '×'));
  }
  const drawAll = () => items.forEach(drawItem);
  // The playlist a watch?v=…&list=… link belongs to.
  async function expand(it) {
    if (it.plMeta) return;
    it.el.classList.add('loading');
    try { it.plMeta = await lumen.ytInfo(it.url, { playlist: true }); }
    catch (e) { it.whole = false; toast('Couldn’t open that playlist: ' + cleanErr(e)); }
    it.el.classList.remove('loading');
  }
  const cleanErr = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  function refreshForm() {
    const one = single();
    nameRow.hidden = liveRow.hidden = !one;
    if (one && !name.dataset.touched) name.value = one.meta.title;
    fillQuality();
    const n = items.filter(it => it.meta && !it.error && !it.done).length;
    dlBtnEl() && (dlBtnEl().textContent = n > 1 ? `Download All (${n})` : 'Download');
  }
  name.oninput = () => { name.dataset.touched = '1'; };
  async function lookUp() {
    const urls = [...new Set(links.value.split(/[\s,]+/).map(u => u.trim()).filter(u => /^https?:\/\//i.test(u)))];
    const fresh = urls.filter(u => !items.some(it => it.url === u));
    links.value = '';
    await Promise.all(fresh.map(async url => {
      const it = { url, el: h('div', { class: 'yt-item' }) };
      items.push(it); listEl.append(it.el); drawItem(it);
      try {
        it.meta = await lumen.ytInfo(url);
        if (it.meta.live) throw new Error('Live streams can’t be downloaded');
      } catch (e) { it.meta = null; it.error = cleanErr(e) + ' — if it plays on YouTube, press ↻ Refresh to update the downloader.'; }
      drawItem(it); refreshForm();
    }));
  }
  fetchBtn.onclick = lookUp;
  links.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !links.value.includes('\n') && !e.shiftKey)) { e.preventDefault(); e.stopPropagation(); lookUp(); } };
  links.addEventListener('paste', () => setTimeout(lookUp, 30));

  // Downloads one video into the bin (optionally into a folder); resolves with its bin record, or null.
  async function fetchOne(url, id, title, folder, onProg) {
    const jobId = uid();
    active.add(jobId);
    ytJobs.set(jobId, onProg);
    try {
      const res = await lumen.ytDownload({ url, kind, quality: quality.value, job: jobId, id });
      const rec = { id: uid(), name: title, file: res.file, source: { youtube: url }, ...(folder ? { folder } : {}) };
      if (kind === 'audio') data.audio.push(rec); else data.media.push({ ...rec, type: 'video', loop: false });
      commit();
      if (ui.mode === 'show') renderBin();
      return { rec, size: res.size };
    } finally { ytJobs.delete(jobId); active.delete(jobId); }
  }
  const progText = (m, prefix = '') => m.stage === 'process' ? prefix + (kind === 'audio' ? 'Converting audio…' : 'Combining video and audio…')
    : `${prefix}${kind === 'video' ? (m.part > 1 ? 'Audio' : 'Video') + ' · ' : ''}${m.pct.toFixed(1)}%` + (m.speed && m.speed !== 'N/A' ? ` · ${m.speed}` : '') + (m.eta && m.eta !== 'N/A' ? ` · ${m.eta} left` : '');
  async function download() {
    if (running) return;
    if (links.value.trim()) await lookUp();
    const todo = items.filter(it => it.meta && !it.error && !it.done);
    if (!todo.length) return;
    data.settings.ytKind = kind;
    if (kind === 'audio') data.settings.ytAudioQ = quality.value; else data.settings.ytVideoQ = quality.value;
    save();
    running = true; stop = false; setBusy(true);
    const one = single(), binKey = kind === 'audio' ? 'audio' : 'media';
    // Every video to fetch, with where it goes. A playlist makes (or reuses) a folder named after it.
    const tasks = [];
    for (const it of todo) {
      const pl = it.meta.playlist ? it.meta : it.whole ? it.plMeta : null;
      it.busy = true; it.errorMsg = null; drawItem(it);
      if (pl) {
        const folder = pl.title.slice(0, 60).trim() || 'YouTube playlist', fs = binFolders(binKey);
        if (!fs.includes(folder)) fs.push(folder);
        const have = new Set((kind === 'audio' ? data.audio : data.media).filter(m => m.folder === folder).map(m => /[?&]v=([\w-]+)/.exec(m.source?.youtube || '')?.[1]));
        const list = pl.entries.filter(e => !have.has(e.id)); // already in that folder: skipped
        it.pl = { folder, total: pl.entries.length, left: list.length, ok: pl.entries.length - list.length, failed: 0 };
        if (!list.length) { it.done = true; it.busy = false; setRow(it, 100, `All ${pl.entries.length} are already in the “${folder}” folder`); continue; }
        list.forEach(e => tasks.push({ it, url: e.url, id: e.id, title: e.title, folder }));
      } else tasks.push({ it, url: it.url, id: it.meta.id, title: one ? name.value.trim() || it.meta.title : it.meta.title, folder: binKey === 'audio' ? ui.audioFolder : ui.mediaFolder });
    }
    if (!tasks.length) { running = false; setBusy(false); drawAll(); refreshForm(); toast('Nothing new to download — those videos are already in the bin'); return; }
    let done = 0, failed = 0, bytes = 0, lastRec = null;
    const total = tasks.length;
    const showOverall = () => { overall.textContent = total > 1 ? `${done + failed} of ${total} done${failed ? ` · ${failed} failed` : ''}` : ''; };
    showOverall();
    // Two at a time: faster than one, and YouTube doesn't slow it down.
    const worker = async () => {
      while (tasks.length && !stop) {
        const t = tasks.shift(), it = t.it, pl = it.pl;
        const pre = pl ? `${pl.ok + pl.failed + 1} of ${pl.total} · ${t.title.slice(0, 40)} · ` : '';
        try {
          const r = await fetchOne(t.url, t.id, t.title, t.folder, m => setRow(it, m.stage === 'process' ? 100 : pl ? ((pl.ok + pl.failed) + m.pct / 100) / pl.total * 100 : m.pct, progText(m, pre)));
          done++; bytes += r.size || 0; lastRec = r.rec;
          if (pl) pl.ok++;
        } catch (e) {
          if (stop || cleanErr(e) === 'Cancelled') break;
          failed++; if (pl) pl.failed++;
          if (!pl) { it.errorMsg = cleanErr(e); }
        }
        if (pl) { if (--pl.left <= 0) finishRow(it); } else finishRow(it);
        showOverall();
      }
    };
    const finishRow = it => {
      it.busy = false;
      if (it.pl) { it.done = !it.pl.failed; setRow(it, 100, `${it.pl.ok} of ${it.pl.total} in the “${it.pl.folder}” folder${it.pl.failed ? ` · ${it.pl.failed} couldn’t be downloaded` : ''}`); }
      else if (it.errorMsg) setRow(it, 0, 'Failed: ' + it.errorMsg);
      else { it.done = true; setRow(it, 100, 'Downloaded'); }
    };
    await Promise.all([worker(), worker()]);
    running = false; setBusy(false);
    items.forEach(it => { if (it.busy) { it.busy = false; setRow(it, 0, 'Cancelled'); } drawItem(it); });
    refreshForm();
    if (stop) { toast(`Stopped — ${done} downloaded`); return; }
    ui.binTab = kind === 'audio' ? 'audio' : 'media';
    if (ui.mode === 'show') renderBin();
    if (one && lastRec && goLiveChk.checked) kind === 'audio' ? playAudio(lastRec.id) : setMedia(lastRec.id);
    toast(total === 1 && done === 1 ? `Downloaded “${lastRec.name}” (${fmtBytes(bytes)}) to the ${kind === 'audio' ? 'Audio' : 'Media'} bin`
      : `Downloaded ${done} of ${total} (${fmtBytes(bytes)}) to the ${kind === 'audio' ? 'Audio' : 'Media'} bin${failed ? ` · ${failed} failed` : ''}`);
    if (!failed && $('.yt-modal')?.isConnected) close();
  }
  function setRow(it, pct, text) {
    if (!it.prog) return;
    it.prog.hidden = false;
    $('i', it.prog).style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('.yt-ptext', it.prog).textContent = text;
  }
  const dlBtnEl = () => $$('.modal-foot .small-btn', back).find(b => /^Download/.test(b.textContent));
  const setBusy = on => { $$('.modal-foot .small-btn', back).forEach(b => { if (/^Download/.test(b.textContent)) b.disabled = on; if (b.textContent === 'Cancel Downloads') b.hidden = !on; }); };

  const tooling = h('div', { class: 'yt-tools' });
  const body = h('div', { class: 'form yt-modal' },
    tooling,
    h('div', { class: 'irow yt-linkrow' }, h('label', {}, 'YouTube links'), links, h('div', { class: 'yt-linkbtns' }, fetchBtn, refreshBtn)),
    listEl,
    h('div', { class: 'irow' }, h('label', {}, 'Download as'), kindSeg),
    h('div', { class: 'irow' }, h('label', {}, 'Quality'), quality),
    nameRow, liveRow, overall,
    h('div', { class: 'hint-text' }, 'Paste several links to download them together. A playlist link downloads every video in it into its own folder in the bin (videos already in that folder are skipped). Only download videos you have the rights to use. You can close this window — downloads keep going.'));
  const close = openModal('Download from YouTube', body, [
    { label: 'Close', onClick: () => close() },
    { label: 'Cancel Downloads', danger: true, onClick: () => { stop = true; active.forEach(j => lumen.ytCancel(j)); } },
    { label: 'Download', primary: true, onClick: download },
  ], { wide: true });
  const back = body.closest('.modal-back');
  setKind(kind); setBusy(false); refreshForm();
  setTimeout(() => links.focus(), 30);
  const tools = await lumen.ytCheck().catch(() => null);
  if (!tools?.ytdlp || !tools?.ffmpeg) tooling.append(toolsInstallBox(() => { tooling.innerHTML = ''; toast('YouTube downloads are ready'); }));
}


// ---------- yt-dlp + ffmpeg: install in one click, keep yt-dlp current ----------
const toolsListeners = new Set();
if (desktop) lumen.onToolsProgress(m => toolsListeners.forEach(f => f(m)));
function toolsInstallBox(onDone) {
  const bar = h('div', { class: 'yt-bar' }, h('i')), txt = h('div', { class: 'yt-ptext' });
  const prog = h('div', { class: 'yt-progress', hidden: true }, bar, txt);
  const btn = h('button', { class: 'small-btn primary' }, 'Install Now');
  const box = h('div', { class: 'yt-missing' },
    h('div', {}, 'YouTube downloads need two free tools, yt-dlp and ffmpeg. Lumen can install its own copy now (about 100 MB, nothing else on the computer changes).'),
    btn, prog);
  const label = { 'yt-dlp': 'Downloading yt-dlp', deno: 'Downloading the JavaScript engine YouTube needs', ffmpeg: 'Downloading ffmpeg', ffprobe: 'Downloading ffprobe', check: 'Checking they run' };
  btn.onclick = async () => {
    btn.disabled = true; prog.hidden = false;
    const on = m => { $('i', bar).style.width = Math.round((m.pct || 0) * 100) + '%'; txt.textContent = `${label[m.step] || m.step}… ${Math.round((m.pct || 0) * 100)}%`; };
    toolsListeners.add(on);
    try { await lumen.installTools(); onDone?.(); }
    catch (e) { txt.textContent = 'Install failed: ' + e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); btn.disabled = false; btn.textContent = 'Try Again'; }
    finally { toolsListeners.delete(on); }
  };
  return box;
}
// Called at start-up: Lumen's own yt-dlp updates itself once a week, quietly.
async function autoUpdateTools() {
  if (!desktop) return;
  const t = await lumen.ytCheck().catch(() => null);
  if (!t?.managed || Date.now() - (t.updated || 0) < 7 * 864e5) return;
  const r = await lumen.updateTools().catch(() => null);
  if (r?.changed) toast(`yt-dlp updated to ${r.version}`);
}
async function toolsSettingsRow() {
  const status = h('span', { class: 'hint-text' }, 'Checking…');
  const row = h('div', { class: 'inline' }, status);
  if (!desktop) { status.textContent = 'Needs the desktop app'; return row; }
  const t = await lumen.ytCheck().catch(() => null);
  if (!t?.ytdlp || !t?.ffmpeg) { status.textContent = ''; row.append(toolsInstallBox(() => { status.textContent = 'Installed'; })); return row; }
  status.textContent = `yt-dlp ${t.version || ''} · ${t.managed ? 'Lumen’s own copy' : 'installed on this computer'}`;
  row.append(h('button', { class: 'small-btn', onclick: async e => {
    if (!t.managed) return toast('This yt-dlp was installed outside Lumen — update it there (e.g. brew upgrade yt-dlp)');
    e.target.disabled = true; e.target.textContent = 'Updating…';
    const r = await lumen.updateTools().catch(err => ({ message: err.message }));
    e.target.disabled = false; e.target.textContent = 'Update yt-dlp';
    status.textContent = r?.version ? `yt-dlp ${r.version} · ${r.changed ? 'updated just now' : 'already up to date'}` : 'Update failed: ' + (r?.message || '');
  } }, 'Update yt-dlp'));
  return row;
}
