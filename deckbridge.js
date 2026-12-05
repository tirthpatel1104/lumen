/* Lumen deck bridge: runs inside an imported HTML slide deck (added by Lumen when it serves the deck).
   It finds the slides and their build steps, shows the slide and step Lumen asks for, and reports what it found.
   Three kinds of deck work:
     1. reveal.js decks (driven through Reveal's own API, so its transitions and fragments play as designed);
     2. decks that define window.LumenDeck = { count, steps(i), go(i, step, info), title(i), notes(i) } themselves;
     3. plain HTML: each slide is a <section class="slide"> (or [data-lumen-slide]); build steps are elements with
        data-step="1", "2"… (or class "fragment"). Lumen shows one slide at a time and fades between them, unless
        the page has <meta name="lumen-slides" content="manual"> — then it only sets classes and the deck animates.
   Lumen talks to it with postMessage only: { lumen: 'go', index, step, muted } in, { lumen: 'ready', info } out. */
(() => {
  'use strict';
  if (window.__lumenDeck) return;
  const params = new URLSearchParams(location.search);
  const CAPTURE = params.get('lumen') === 'capture';
  const D = { ready: false, mode: 'dom', index: -1, step: 0 };
  window.__lumenDeck = D;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frames = (n = 2) => new Promise(r => { const f = k => (k ? requestAnimationFrame(() => f(k - 1)) : r()); f(n); });
  const text = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  let slides = [], stepEls = [], muted = true, manual = false;

  // ---------- Finding slides ----------
  function domSlides() {
    let list = [...document.querySelectorAll('[data-lumen-slide]')];
    if (!list.length) list = [...document.querySelectorAll('section.slide, div.slide, article.slide, .slide, section[data-slide]')];
    if (!list.length) list = [...document.querySelectorAll('body > section, body > main > section, .slides > section')];
    // Slides inside slides don't count separately.
    return list.filter(el => !list.some(o => o !== el && o.contains(el)));
  }
  function stepsOf(slide) {
    const els = [...slide.querySelectorAll('[data-step], [data-lumen-step], .fragment, .step')].filter(e => e.closest('.lumen-slide') === slide);
    let auto = 0;
    const withOrder = els.map(e => {
      const v = e.dataset.step ?? e.dataset.lumenStep ?? e.dataset.fragmentIndex;
      const n = v != null && v !== '' && !isNaN(+v) ? +v : null;
      return { e, n };
    });
    // Elements without a number take the next number in page order.
    const used = new Set(withOrder.filter(x => x.n != null).map(x => x.n));
    for (const x of withOrder) if (x.n == null) { do auto++; while (used.has(auto)); x.n = auto; used.add(auto); }
    const orders = [...new Set(withOrder.map(x => x.n))].sort((a, b) => a - b);
    return withOrder.map(x => ({ e: x.e, rank: orders.indexOf(x.n) + 1 }));
  }
  const notesOf = el => el.dataset.notes || text(el.querySelector('aside.notes, .notes, .speaker-notes, [data-notes-for]'));
  const titleOf = (el, i) => el.dataset.title || text(el.querySelector('h1, h2, h3, [data-title]')) || `Slide ${i + 1}`;

  // ---------- Plain HTML decks ----------
  function setupDom() {
    slides = domSlides();
    manual = document.querySelector('meta[name="lumen-slides"]')?.content === 'manual' || document.body.dataset.lumen === 'manual';
    slides.forEach(s => s.classList.add('lumen-slide'));
    stepEls = slides.map(stepsOf);
    stepEls.flat().forEach(x => x.e.classList.add('lumen-step'));
    if (!manual) {
      const st = document.createElement('style');
      st.id = 'lumen-deck-style';
      st.textContent = `
        html, body { margin: 0 !important; width: 100% !important; height: 100% !important; overflow: hidden !important; }
        html body .lumen-slide { position: absolute; inset: 0; margin: 0; box-sizing: border-box; }
        html body .lumen-slide:not(.lumen-active):not(.lumen-leaving) { display: none !important; }
        html body .lumen-slide.lumen-active { z-index: 2; animation: lumen-in var(--lumen-fade, .6s) ease both; }
        html body .lumen-slide.lumen-leaving { z-index: 1; animation: lumen-out var(--lumen-fade, .6s) ease both; pointer-events: none; }
        html.lumen-instant body .lumen-slide, html.lumen-instant .lumen-step { animation-duration: 0s !important; transition: none !important; }
        @keyframes lumen-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes lumen-out { from { opacity: 1 } to { opacity: 0 } }
        .lumen-step { transition: opacity .5s ease, transform .5s ease, visibility .5s; }
        .lumen-step:not(.lumen-shown) { opacity: 0 !important; visibility: hidden; }
        .lumen-slide aside.notes, .lumen-slide .speaker-notes { display: none !important; }`;
      document.head.append(st);
    }
  }
  function goDom(i, step, instant) {
    const prev = D.index, el = slides[i]; if (!el) return;
    if (instant) document.documentElement.classList.add('lumen-instant');
    if (i !== prev) {
      slides.forEach((s, k) => {
        s.classList.toggle('lumen-active', k === i);
        s.classList.toggle('active', k === i);
        s.classList.toggle('lumen-past', k < i); s.classList.toggle('lumen-future', k > i);
        s.classList.remove('lumen-leaving');
        s.setAttribute('aria-hidden', k === i ? 'false' : 'true');
      });
      const old = slides[prev];
      if (old && !instant && !manual) {
        old.classList.add('lumen-leaving');
        const fade = parseFloat(getComputedStyle(old).getPropertyValue('--lumen-fade')) || 0.6;
        clearTimeout(old._lumenT); old._lumenT = setTimeout(() => old.classList.remove('lumen-leaving'), fade * 1000 + 50);
      }
      // Videos: play the new slide's autoplay videos from the start, pause the others.
      slides.forEach((s, k) => s.querySelectorAll('video, audio').forEach(v => { v.muted = muted; if (k === i) { if (v.autoplay || v.dataset.lumenPlay != null) { v.currentTime = 0; v.play().catch(() => {}); } } else v.pause(); }));
    }
    (stepEls[i] || []).forEach(x => { const on = x.rank <= step; x.e.classList.toggle('lumen-shown', on); x.e.classList.toggle('visible', on); x.e.classList.toggle('current-step', x.rank === step); });
    if (instant) requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('lumen-instant')));
    announce(i, step, prev);
  }

  // ---------- reveal.js ----------
  function setupReveal() {
    const R = window.Reveal;
    try { R.configure({ controls: false, progress: false, keyboard: false, hash: false, history: false, overview: false, touch: false, help: false, autoSlide: 0, slideNumber: false, embedded: false }); } catch {}
    slides = R.getSlides();
    stepEls = slides.map(s => {
      const fr = [...s.querySelectorAll('.fragment')];
      const n = new Set(fr.map((f, k) => f.dataset.fragmentIndex ?? 'a' + k)).size;
      return Array.from({ length: n }, (_, k) => ({ rank: k + 1 }));
    });
  }
  function goReveal(i, step) {
    const R = window.Reveal, el = slides[i]; if (!el) return;
    const ix = R.getIndices(el), prev = D.index;
    R.slide(ix.h, ix.v || 0, step - 1);
    announce(i, step, prev);
  }

  // ---------- Decks with their own controller ----------
  const api = () => window.LumenDeck;
  function setupApi() {
    const L = api();
    const n = typeof L.count === 'function' ? L.count() : +L.count || 0;
    slides = Array.from({ length: n }, (_, i) => i);
    stepEls = slides.map(i => Array.from({ length: typeof L.steps === 'function' ? +L.steps(i) || 0 : 0 }, (_, k) => ({ rank: k + 1 })));
  }

  // ---------- The deck's own controls ----------
  // Many decks come with their own navigation: arrow buttons, a "← → navigate · F fullscreen" hint, a slide counter,
  // a progress bar. Lumen drives the slides, so these are hidden. Only things outside the slides are touched, and
  // only if they look like controls (buttons, inputs, control-ish names, keyboard hints, "3 / 12" counters).
  // Add data-lumen-keep to anything that must stay.
  const CHROME_NAME = /(^|[\s_-])(controls?|ctrls?|nav|navbar|navigation|toolbar|tool-bar|progress|progressbar|progress-bar|hint|hints|help|counter|pager|pagination|slide-?num(ber)?|page-?num(ber)?|keys|shortcuts?|hud|menu|buttons?|btns?|deck-ui|ui-bar|presenter-ui|fullscreen)([\s_-]|$)/i;
  const CHROME_TEXT = /(navigate|full ?screen|arrow keys|press [a-z]|←|→|↑|↓|\besc\b|\bspace\b|overview|^\s*\d{1,3}\s*(\/|of)\s*\d{1,3}\s*$)/i;
  function looksLikeChrome(el) {
    if (el.dataset?.lumenKeep != null || el.closest?.('[data-lumen-keep]')) return false;
    if (el.closest('.lumen-slide') || el.querySelector('.lumen-slide')) return false;
    if (/^(SCRIPT|STYLE|LINK|META|TEMPLATE|NOSCRIPT)$/.test(el.tagName)) return false;
    const name = (el.id || '') + ' ' + (el.getAttribute('class') || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('role') || '');
    if (CHROME_NAME.test(name)) return true;
    if (el.matches('button, [role=button], input, select, progress, nav, menu')) return true;
    // In decks with their own controller the slide content sits outside any marked slide, so only names and hints count there.
    if (D.mode !== 'api' && el.querySelector('button, [role=button], input, select, progress')) return true;
    const t = (el.textContent || '').trim();
    return t.length > 0 && t.length < 160 && CHROME_TEXT.test(t);
  }
  let chromeStyle = null;
  function hideChrome() {
    if (!chromeStyle) {
      chromeStyle = document.createElement('style');
      chromeStyle.textContent = '.lumen-chrome { display: none !important; } html, body, * { cursor: none !important; }';
      document.head.append(chromeStyle);
    }
    // Look at the top-level pieces outside the slides (and one level into wrappers that hold the slides).
    const tops = [...document.body.children];
    for (const el of [...tops]) if (el.querySelector('.lumen-slide') && !el.classList.contains('lumen-slide')) tops.push(...el.children);
    for (const el of tops) if (!el.classList.contains('lumen-chrome') && looksLikeChrome(el)) el.classList.add('lumen-chrome');
  }
  let chromeT = 0;
  const watchChrome = () => new MutationObserver(() => { clearTimeout(chromeT); chromeT = setTimeout(hideChrome, 50); }).observe(document.body, { childList: true, subtree: true });

  function announce(i, step, prev) {
    D.index = i; D.step = step;
    const detail = { index: i, step, previous: prev, slide: D.mode === 'dom' ? slides[i] : null };
    document.dispatchEvent(new CustomEvent('lumen:slide', { detail }));
    try { window.onLumenSlide?.(detail); } catch {}
  }
  D.go = (i, step = 0, opts = {}) => {
    i = Math.max(0, Math.min(slides.length - 1, i | 0)); step = Math.max(0, step | 0);
    if (D.mode === 'reveal') goReveal(i, step);
    else if (D.mode === 'api') { const prev = D.index; api().go(i, step, { instant: !!opts.instant, previous: prev }); announce(i, step, prev); }
    else goDom(i, step, !!opts.instant);
  };
  D.info = () => ({
    mode: D.mode, title: document.title || '',
    slides: slides.map((s, i) => D.mode === 'api'
      ? { steps: stepEls[i].length, title: api().title?.(i) || `Slide ${i + 1}`, notes: api().notes?.(i) || '' }
      : { steps: stepEls[i].length, title: titleOf(s, i), notes: notesOf(s), videos: s.querySelectorAll ? s.querySelectorAll('video').length : 0 }),
  });
  // Show a slide fully built and wait until its animations have settled (for Lumen's thumbnails).
  D.capture = async i => {
    D.go(i, stepEls[i]?.length || 0, { instant: D.mode === 'dom' && !manual });
    await frames(3);
    await document.fonts?.ready;
    const imgs = D.mode === 'dom' ? [...(slides[i]?.querySelectorAll('img') || [])] : [...document.images];
    await Promise.race([Promise.all(imgs.map(im => (im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })))), sleep(4000)]);
    const t0 = performance.now();
    await sleep(500);
    while (performance.now() - t0 < 5000) {
      const busy = document.getAnimations().some(a => a.playState === 'running' && isFinite(a.effect?.getComputedTiming?.().endTime));
      if (!busy) break;
      await sleep(100);
    }
    await frames(2);
    return true;
  };

  async function start() {
    if (document.readyState !== 'complete') await new Promise(r => addEventListener('load', r, { once: true }));
    await sleep(150);
    if (window.Reveal && typeof window.Reveal.getSlides === 'function') {
      for (let t = 0; t < 50 && !(window.Reveal.isReady?.()); t++) await sleep(100);
      D.mode = 'reveal'; setupReveal();
    } else if (window.LumenDeck && typeof window.LumenDeck.go === 'function') { D.mode = 'api'; setupApi(); }
    else { D.mode = 'dom'; setupDom(); }
    if (D.mode !== 'reveal' && document.querySelector('meta[name="lumen-keep-ui"]') == null) { hideChrome(); watchChrome(); }
    if (!CAPTURE && D.mode === 'dom') D.go(0, 0, { instant: true });
    D.ready = true;
    if (window.parent !== window) window.parent.postMessage({ lumen: 'ready', info: D.info() }, '*');
  }

  // ---------- Videos on slides, controlled from Lumen's Slide Video panel ----------
  // The state comes from Lumen ({ slide, i, playing, from, startedAt, pos, loop }), so every screen showing the deck
  // plays the same video at the same moment. The window that reports back (Lumen's own preview) sends each video's
  // time, length and state a few times a second for the panel.
  const videosOf = i => (D.mode === 'api' || !slides[i] || typeof slides[i] === 'number' ? [] : [...slides[i].querySelectorAll('video')]);
  function applyVideo(st) {
    if (!st || st.slide !== D.index) return;
    const v = videosOf(D.index)[st.i]; if (!v) return;
    const rate = st.rate || 1;
    v.loop = !!st.loop;
    if (v.playbackRate !== rate) v.defaultPlaybackRate = v.playbackRate = rate;
    if (st.playing) {
      const want = (st.from || 0) + Math.max(0, (Date.now() - st.startedAt) / 1000) * rate;
      const t = v.duration && !v.loop ? Math.min(want, v.duration) : v.duration ? want % v.duration : want;
      if (Math.abs(v.currentTime - t) > 0.25) v.currentTime = t;
      v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
    } else { v.pause(); if (Math.abs(v.currentTime - (st.pos || 0)) > 0.05) v.currentTime = st.pos || 0; }
  }
  let reportT = 0;
  function report() {
    if (window.parent === window || !D.ready) return;
    const list = videosOf(D.index).map((v, k) => ({ t: v.currentTime || 0, d: isFinite(v.duration) ? v.duration : 0, paused: v.paused, loop: v.loop, ended: v.ended, rate: v.playbackRate || 1,
      name: v.dataset.title || v.getAttribute('title') || decodeURIComponent((v.currentSrc || v.src || '').split('/').pop().split('?')[0]) || `Video ${k + 1}` }));
    window.parent.postMessage({ lumen: 'videos', slide: D.index, list }, '*');
  }
  addEventListener('message', e => {
    if (e.source !== window.parent || !e.data || e.data.lumen !== 'video') return;
    if (e.data.report && !reportT) reportT = setInterval(report, 250);
    if (D.ready) applyVideo(e.data.state);
  });

  addEventListener('message', e => {
    if (e.source !== window.parent || !e.data || e.data.lumen !== 'go') return;
    const run = () => {
      if (typeof e.data.muted === 'boolean') { muted = e.data.muted; document.querySelectorAll('video, audio').forEach(v => (v.muted = muted)); }
      D.go(e.data.index, e.data.step, { instant: !!e.data.instant });
    };
    if (D.ready) run(); else { const w = setInterval(() => { if (D.ready) { clearInterval(w); run(); } }, 50); }
  });
  // Links inside a deck never take the screen somewhere else.
  addEventListener('click', e => { const a = e.target.closest?.('a[href]'); if (a && !a.getAttribute('href').startsWith('#')) e.preventDefault(); }, true);
  start();
})();
