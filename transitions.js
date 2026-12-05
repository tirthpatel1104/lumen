'use strict';
/* Lumen transitions: PowerPoint's full set, rebuilt from PowerPoint's own exported video frame by frame.
   Each effect gets { layer, old (the outgoing slide node), node (the incoming one), ms, dir, opt } and animates them
   with Web Animations, so it runs on time even in hidden windows. Effects that break a slide into pieces (blinds,
   checkerboard, shred, honeycomb, page curl…) work on copies of the slide that are removed when the effect ends. */

try { CSS.registerProperty({ name: '--tp', syntax: '<number>', inherits: true, initialValue: '0' }); } catch {}

const TFX_EASE = 'cubic-bezier(.45,0,.55,1)';
const tfxRand = seed => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

// Shared helpers for one running transition.
function tfxContext(layer, old, node, tr) {
  const ms = tr.dur * 1000, cleanups = [];
  const ctx = {
    layer, old, node, ms, dir: tr.dir || null, opt: tr.opt || {},
    // Animate for the whole transition (or part of it), holding the end state until the transition finishes.
    A(el, frames, o = {}) { return el.animate(frames, { duration: ms, easing: TFX_EASE, fill: 'both', ...o, ...(o.from != null || o.to != null ? { delay: ms * (o.from || 0), duration: ms * ((o.to ?? 1) - (o.from || 0)) } : {}) }); },
    // A black backdrop under both slides (3D effects and "through black").
    black() { const b = h('div', { class: 'tfx-black', style: { position: 'absolute', inset: 0, background: '#000' } }); layer.prepend(b); cleanups.push(() => b.remove()); return b; },
    // 3D space for the layer.
    persp(p = 2400) { const prev = layer.style.perspective; layer.style.perspective = p + 'px'; cleanups.push(() => (layer.style.perspective = prev)); },
    // A soft-edged mask on el driven by --tp (0 → 1), e.g. a feathered wipe.
    mask(el, css, o = {}) {
      Object.assign(el.style, { maskImage: css, webkitMaskImage: css, maskRepeat: 'no-repeat', webkitMaskRepeat: 'no-repeat', ...(o.composite ? { maskComposite: o.composite, webkitMaskComposite: o.composite === 'intersect' ? 'source-in' : 'source-over' } : {}) });
      cleanups.push(() => Object.assign(el.style, { maskImage: '', webkitMaskImage: '', maskComposite: '', webkitMaskComposite: '' }));
      return this.A(el, [{ '--tp': 0 }, { '--tp': 1 }], { easing: o.easing || TFX_EASE });
    },
    // A sequence of masks drawn on a small canvas (random bars, dissolve…), switched frame by frame.
    maskSeq(el, draw, n = 40, w = 240, hh = Math.round(240 * H / W)) {
      const c = document.createElement('canvas'); c.width = w; c.height = hh;
      const g = c.getContext('2d'), frames = [];
      for (let i = 0; i <= n; i++) { g.clearRect(0, 0, w, hh); g.fillStyle = '#000'; draw(g, i / n, w, hh); const u = `url(${c.toDataURL()})`; frames.push({ maskImage: u, webkitMaskImage: u, offset: i / n }); }
      Object.assign(el.style, { maskSize: '100% 100%', webkitMaskSize: '100% 100%' });
      cleanups.push(() => Object.assign(el.style, { maskImage: '', webkitMaskImage: '', maskSize: '', webkitMaskSize: '' }));
      return this.A(el, frames, { easing: 'linear' });
    },
    // A copy of a slide shown only inside rect {x, y, w, h} (px), as its own element that can move in 3D.
    piece(src, r, o = {}) {
      const box = h('div', { class: 'tfx-piece', style: { position: 'absolute', left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', overflow: 'hidden', backfaceVisibility: o.back ? 'hidden' : '', transformOrigin: o.origin || '50% 50%' } });
      const c = src.cloneNode(true);
      c.getAnimations?.().forEach(a => a.cancel());
      Object.assign(c.style, { inset: 'auto', position: 'absolute', left: -r.x + 'px', top: -r.y + 'px', width: W + 'px', height: H + 'px', opacity: 1, visibility: 'visible', transform: 'none', maskImage: '', clipPath: '' });
      c.querySelectorAll('video').forEach(v => { v.muted = true; v.play?.().catch(() => {}); });
      if (o.clip) box.style.clipPath = o.clip;
      box.append(c);
      (o.parent || layer).append(box);
      cleanups.push(() => box.remove());
      return box;
    },
    hide(el) { const v = el.style.visibility; el.style.visibility = 'hidden'; cleanups.push(() => (el.style.visibility = v)); },
    // Splits a slide into its background (colour, background picture) and its content, so content can move alone.
    content(n) {
      const fg = h('div', { class: 'tfx-content', style: { position: 'absolute', inset: 0 } });
      const els = [...n.children].filter(c => c.classList.contains('el') && !/^bg:|master:/.test(c.dataset.mk || '') && !(c.offsetWidth >= W - 2 && c.offsetHeight >= H - 2 && c.classList.contains('el-image')));
      els.forEach(e => fg.append(e));
      n.append(fg);
      return fg;
    },
    bg(n) { return [...n.children].filter(c => !c.classList.contains('tfx-content')); },
    onEnd(fn) { cleanups.push(fn); },
    cleanup() { cleanups.splice(0).reverse().forEach(f => { try { f(); } catch {} }); },
  };
  return ctx;
}

// Direction helpers. PowerPoint names the way things travel: dir "l" = moving left (the new slide comes from the right).
const tfxVec = d => ({ l: [-1, 0], r: [1, 0], u: [0, -1], d: [0, 1], lu: [-1, -1], ru: [1, -1], ld: [-1, 1], rd: [1, 1] }[d] || [-1, 0]);
const tfxPct = (x, y) => `translate(${x * 100}%, ${y * 100}%)`;
// Gradient direction for a soft wipe travelling in direction d.
const tfxToward = d => ({ l: 'to left', r: 'to right', u: 'to top', d: 'to bottom', lu: 'to top left', ru: 'to top right', ld: 'to bottom left', rd: 'to bottom right' }[d] || 'to left');
const softWipe = (d, feather = 30) => `linear-gradient(${tfxToward(d)}, #000 calc(var(--tp) * ${100 + feather}% - ${feather}%), transparent calc(var(--tp) * ${100 + feather}%))`;

const TFX = {
  // ----- Subtle -----
  dissolve(c) {
    // Premiere's cross dissolve, exactly (crossDissolve in core.js): no matching, no offsets, nothing showing through.
    c.onEnd(crossDissolve(c.layer, c.old, c.node, c.ms));
  },
  'fade-black'(c) { c.black(); c.A(c.old, [{ opacity: 1 }, { opacity: 0 }], { to: 0.5, easing: 'linear' }); c.A(c.node, [{ opacity: 0 }, { opacity: 1 }], { from: 0.5, easing: 'linear' }); },
  'cut-black'(c) { c.black(); c.A(c.old, [{ opacity: 0 }, { opacity: 0 }], { to: 0.5 }); c.A(c.node, [{ opacity: 0 }, { opacity: 0, offset: 0.999 }, { opacity: 1 }], { to: 0.5, easing: 'linear' }); },
  push(c) {
    const [x, y] = tfxVec(c.dir || 'u');
    c.A(c.node, [{ transform: tfxPct(-x, -y) }, { transform: 'none' }]);
    c.A(c.old, [{ transform: 'none' }, { transform: tfxPct(x, y) }]);
  },
  wipe(c) { c.mask(c.node, softWipe(c.dir || 'l', 45)); },
  strips(c) { c.mask(c.node, softWipe(c.dir || 'ld', 45), { easing: 'linear' }); },
  split(c) {
    // Older Lumen slides saved Split as 'l' (vertical opening) or 'u' (horizontal opening).
    const legacy = /^[lrud]$/.test(c.dir || '');
    const vert = legacy ? /^[lr]$/.test(c.dir) : c.opt.orient === 'vert', inward = c.dir === 'in', f = 22;
    // Two soft wipes, one per half: from the centre line outwards (out) or from both edges inwards (in).
    const w = d => softWipe(d, f);
    const [a1, a2] = vert ? (inward ? ['r', 'l'] : ['l', 'r']) : (inward ? ['d', 'u'] : ['u', 'd']);
    Object.assign(c.node.style, vert ? { maskSize: '50% 100%', webkitMaskSize: '50% 100%', maskPosition: 'left, right', webkitMaskPosition: 'left, right' }
      : { maskSize: '100% 50%', webkitMaskSize: '100% 50%', maskPosition: 'top, bottom', webkitMaskPosition: 'top, bottom' });
    c.onEnd(() => Object.assign(c.node.style, { maskSize: '', webkitMaskSize: '', maskPosition: '', webkitMaskPosition: '' }));
    c.mask(c.node, `${w(a1)}, ${w(a2)}`);
  },
  reveal(c) {
    const [x, y] = tfxVec(c.dir || 'l');
    if (c.opt.thruBlk === '1') {
      c.black();
      c.mask(c.old, `linear-gradient(${tfxToward(c.dir || 'r')}, transparent calc(var(--tp) * 260% - 60%), #000 calc(var(--tp) * 260%))`, { easing: 'linear' });
      c.mask(c.node, `linear-gradient(${tfxToward(c.dir || 'r')}, #000 calc(var(--tp) * 260% - 160%), transparent calc(var(--tp) * 260% - 100%))`, { easing: 'linear' });
      return;
    }
    // The old slide slides a little and fades away, then the new one fades up in its place.
    c.A(c.old, [{ transform: 'none', opacity: 1 }, { transform: `translate(${x * 8}%, ${y * 8}%)`, opacity: 0 }], { to: 0.55 });
    c.A(c.node, [{ opacity: 0 }, { opacity: 1 }], { from: 0.4 });
  },
  'random-bars'(c) {
    const horz = c.dir !== 'vert', R = tfxRand(7), N = 160, order = [...Array(N).keys()].map(i => [R(), i]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    c.maskSeq(c.node, (g, p, w, hh) => { const k = Math.round(p * N); for (let i = 0; i < k; i++) { const j = order[i]; if (horz) g.fillRect(0, j * hh / N, w, hh / N + 0.5); else g.fillRect(j * w / N, 0, w / N + 0.5, hh); } }, 50);
  },
  'shape-circle'(c) { c.mask(c.node, `radial-gradient(circle at 50% 50%, #000 calc(var(--tp) * 85% - 10%), transparent calc(var(--tp) * 85%))`, { easing: 'cubic-bezier(.4,0,.9,1)' }); },
  'shape-diamond'(c) {
    const g = a => `linear-gradient(${a}deg, transparent calc(50% - var(--tp) * 62%), #000 calc(50% - var(--tp) * 62% + 6%), #000 calc(50% + var(--tp) * 62% - 6%), transparent calc(50% + var(--tp) * 62%))`;
    c.mask(c.node, `${g(60)}, ${g(-60)}`, { composite: 'intersect', easing: 'cubic-bezier(.4,0,.9,1)' });
  },
  'shape-plus'(c) {
    const g = d => `linear-gradient(${d}, transparent calc(50% - var(--tp) * 56%), #000 calc(50% - var(--tp) * 56% + 4%), #000 calc(50% + var(--tp) * 56% - 4%), transparent calc(50% + var(--tp) * 56%))`;
    c.mask(c.node, `${g('to right')}, ${g('to bottom')}`, { easing: 'linear' });
  },
  // PowerPoint's classic "Zoom": a box closing on the old slide (in) or opening on the new one (out).
  'shape-zoom'(c) {
    if (c.dir === 'in') { c.layer.append(c.old); c.A(c.old, [{ clipPath: 'inset(0% 0% 0% 0%)' }, { clipPath: 'inset(50% 50% 50% 50%)' }], { easing: 'cubic-bezier(0,0,.3,1)', to: 0.55 }); }
    else c.A(c.node, [{ clipPath: 'inset(50% 50% 50% 50%)' }, { clipPath: 'inset(0% 0% 0% 0%)' }], { easing: 'cubic-bezier(.7,0,1,1)', from: 0.4 });
  },
  cover(c) {
    const [x, y] = tfxVec(c.dir || 'l');
    c.node.style.filter = 'drop-shadow(0 12px 18px rgba(0,0,0,.55))'; c.onEnd(() => (c.node.style.filter = ''));
    c.A(c.node, [{ transform: tfxPct(-x, -y) }, { transform: 'none' }], { easing: 'cubic-bezier(.3,0,.45,1)' });
  },
  uncover(c) {
    const [x, y] = tfxVec(c.dir || 'l');
    c.layer.append(c.old);
    c.old.style.filter = 'drop-shadow(0 12px 18px rgba(0,0,0,.55))'; c.onEnd(() => (c.old.style.filter = ''));
    c.A(c.old, [{ transform: 'none' }, { transform: tfxPct(x, y) }], { easing: 'cubic-bezier(.3,0,.45,1)' });
  },
  flash(c) {
    const w = h('div', { style: { position: 'absolute', inset: 0, background: '#fff', pointerEvents: 'none' } });
    c.layer.append(w); c.onEnd(() => w.remove());
    c.A(w, [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.35 }, { opacity: 0 }], { easing: 'linear' });
    c.A(c.node, [{ opacity: 0 }, { opacity: 0, offset: 0.34 }, { opacity: 1, offset: 0.35 }, { opacity: 1 }], { easing: 'linear' });
  },
  // ----- Exciting -----
  pixels(c) {
    const cols = 96, rows = Math.round(cols * H / W), R = tfxRand(11), cells = [...Array(cols * rows).keys()].map(i => [R(), i]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    c.maskSeq(c.node, (g, p, w, hh) => { const k = Math.round(p * cells.length), cw = w / cols, ch = hh / rows; for (let i = 0; i < k; i++) { const j = cells[i]; g.fillRect((j % cols) * cw, Math.floor(j / cols) * ch, cw + 0.4, ch + 0.4); } }, 40, cols * 4, rows * 4);
  },
  clock(c) {
    const n = Math.max(1, +(c.opt.spokes || 1)), seg = 360 / n;
    c.mask(c.node, `repeating-conic-gradient(from 0deg at 50% 50%, #000 0deg calc(var(--tp) * ${seg + 12}deg - 12deg), transparent calc(var(--tp) * ${seg + 12}deg) ${seg}deg)`, { easing: 'linear' });
  },
  wedge(c) { c.mask(c.node, `conic-gradient(from 0deg at 50% 50%, #000 0deg calc(var(--tp) * 200deg - 20deg), transparent calc(var(--tp) * 200deg) calc(360deg - var(--tp) * 200deg), #000 calc(360deg - var(--tp) * 200deg + 20deg))`, { easing: 'linear' }); },
  ripple(c) {
    c.mask(c.node, `radial-gradient(circle at 50% 50%, #000 calc(var(--tp) * 80% - 12%), transparent calc(var(--tp) * 80%))`, { easing: 'linear' });
    c.A(c.node, [{ transform: 'scale(1.08)' }, { transform: 'scale(.97)', offset: 0.6 }, { transform: 'none' }]);
  },
  blinds(c) { flipTiles(c, c.dir === 'vert' ? 10 : 1, c.dir === 'vert' ? 1 : 8, c.dir === 'vert' ? 'Y' : 'X', (i, j, n, m) => (c.dir === 'vert' ? i / n : j / m) * 0.55); },
  checkerboard(c) {
    const R = tfxRand(5);
    flipTiles(c, 12, 7, 'Y', (i, j, n) => (c.dir === 'vert' ? j / 7 : i / n) * 0.5 + R() * 0.12);
  },
  comb(c) {
    const n = 12, vert = c.dir === 'vert';
    c.hide(c.old); c.hide(c.node);
    for (let k = 0; k < n; k++) {
      const r = vert ? { x: k * W / n, y: 0, w: W / n + 1, h: H } : { x: 0, y: k * H / n, w: W, h: H / n + 1 };
      const s = k % 2 ? 1 : -1, move = v => (vert ? `translateY(${v * H}px)` : `translateX(${v * W}px)`);
      c.A(c.piece(c.old, r), [{ transform: 'none' }, { transform: move(s) }]);
      c.A(c.piece(c.node, r), [{ transform: move(-s) }, { transform: 'none' }]);
    }
  },
  newsflash(c) { c.A(c.node, [{ transform: 'scale(0) rotate(-720deg)' }, { transform: 'none' }], { easing: 'ease-out' }); },
  honeycomb(c) { shatter(c, 'hex', 26, { spin: 0.3, fly: 0.5 }); },
  glitter(c) { glitterTiles(c); },
  vortex(c) { shatter(c, 'square', 70, { swirl: true }); },
  shred(c) { shredStrips(c); },
  fracture(c) { shatter(c, 'shard', 30, { burst: true }); },
  crush(c) { crumple(c, 'crush'); },
  prestige(c) { crumple(c, 'prestige'); },
  wind(c) { crumple(c, 'wind'); },
  curtains(c) { curtainFold(c); },
  'peel-off'(c) { peel(c, 'corner'); },
  'page-curl'(c) { peel(c, 'double'); },
  'page-curl-single'(c) { peel(c, 'single'); },
  airplane(c) { foldAway(c, 'airplane'); },
  origami(c) { foldAway(c, 'origami'); },
  'fall-over'(c) {
    c.persp(1600); c.layer.append(c.old); c.old.style.transformOrigin = '50% 100%'; c.onEnd(() => (c.old.style.transformOrigin = ''));
    c.A(c.old, [{ transform: 'none' }, { transform: 'rotateX(-12deg)', offset: 0.55 }, { transform: 'rotateX(-88deg)' }], { easing: 'ease-in' });
    c.A(c.old, [{ filter: 'brightness(1)' }, { filter: 'brightness(.55)' }], { easing: 'ease-in' });
  },
  drape(c) {
    c.persp(1800); c.node.style.transformOrigin = '50% 0%'; c.onEnd(() => (c.node.style.transformOrigin = ''));
    c.A(c.node, [{ transform: 'rotateX(80deg)', filter: 'brightness(.6)' }, { transform: 'rotateX(-6deg)', offset: 0.7, filter: 'brightness(.95)' }, { transform: 'none', filter: 'brightness(1)' }], { easing: 'ease-out' });
  },
  switch(c) {
    c.persp(2200); c.black(); c.layer.append(c.old);
    const s = c.dir === 'l' ? -1 : 1;
    c.A(c.old, [{ transform: 'none', zIndex: 2 }, { transform: `translateX(${s * 40}%) translateZ(-500px) rotateY(${s * 30}deg)`, zIndex: 2, offset: 0.5 }, { transform: `translateZ(-900px) rotateY(0deg)`, zIndex: 1 }]);
    c.A(c.node, [{ transform: 'translateZ(-900px)', zIndex: 1 }, { transform: `translateX(${-s * 40}%) translateZ(-500px) rotateY(${-s * 30}deg)`, zIndex: 1, offset: 0.5 }, { transform: 'none', zIndex: 3 }]);
  },
  flip(c) {
    c.persp(2600); c.black();
    const s = c.dir === 'l' ? -1 : 1;
    [c.old, c.node].forEach(n => { n.style.backfaceVisibility = 'hidden'; c.onEnd(() => (n.style.backfaceVisibility = '')); });
    c.A(c.old, [{ transform: 'none' }, { transform: `translateZ(-600px) rotateY(${s * 90}deg)`, offset: 0.5 }, { transform: `rotateY(${s * 180}deg)` }]);
    c.A(c.node, [{ transform: `rotateY(${-s * 180}deg)` }, { transform: `translateZ(-600px) rotateY(${-s * 90}deg)`, offset: 0.5 }, { transform: 'none' }]);
  },
  gallery(c) {
    c.persp(2000); c.black();
    const s = c.dir === 'r' ? 1 : -1;
    c.A(c.old, [{ transform: 'none' }, { transform: `translateX(${s * 30}%) translateZ(-500px) rotateY(${-s * 25}deg)`, offset: 0.35 }, { transform: `translateX(${s * 130}%) translateZ(-500px) rotateY(${-s * 25}deg)` }]);
    c.A(c.node, [{ transform: `translateX(${-s * 130}%) translateZ(-500px) rotateY(${-s * 25}deg)` }, { transform: `translateX(${-s * 30}%) translateZ(-500px) rotateY(${-s * 25}deg)`, offset: 0.65 }, { transform: 'none' }]);
  },
  cube(c) {
    c.persp(2600); c.black();
    const content = c.opt.isContent === '1';
    let o = c.old, n = c.node;
    if (content) { // Rotate: only the slide content turns as a cube; the backgrounds cross-fade.
      o = c.content(c.old); n = c.content(c.node);
      c.bg(c.node).forEach(b => c.A(b, [{ opacity: 0 }, { opacity: 1 }], { easing: 'linear' }));
    }
    const s = c.dir === 'r' ? 1 : -1, d = W / 2;
    c.A(o, [{ transform: `translateZ(-${d}px) rotateY(0deg) translateZ(${d}px)` }, { transform: `translateZ(-${d}px) rotateY(${s * 90}deg) translateZ(${d}px)` }]);
    c.A(n, [{ transform: `translateZ(-${d}px) rotateY(${-s * 90}deg) translateZ(${d}px)` }, { transform: `translateZ(-${d}px) rotateY(0deg) translateZ(${d}px)` }]);
  },
  doors(c) { doorsOpen(c, false); },
  window(c) { doorsOpen(c, true); },
  warp(c) { doorsOpen(c, false, true); },
  pan(c) { contentMove(c, 'pan'); },
  ferris(c) { contentMove(c, 'ferris'); },
  conveyor(c) { contentMove(c, 'conveyor'); },
  'fly-through'(c) { contentMove(c, 'fly'); },
};

// ----- Effect families -----
// Tiles that turn over in 3D, old face on the front and new face on the back.
function flipTiles(c, cols, rows, axis, delayOf) {
  c.persp(2400); c.black(); c.hide(c.old); c.hide(c.node);
  const tw = W / cols, th = H / rows, span = 0.45;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const r = { x: i * tw, y: j * th, w: tw + 0.5, h: th + 0.5 };
    const f = c.piece(c.old, r, { back: true }), b = c.piece(c.node, r, { back: true });
    const from = Math.min(1 - span, delayOf(i, j, cols, rows));
    c.A(f, [{ transform: `rotate${axis}(0deg)` }, { transform: `rotate${axis}(180deg)` }], { from, to: from + span });
    c.A(b, [{ transform: `rotate${axis}(-180deg)` }, { transform: `rotate${axis}(0deg)` }], { from, to: from + span });
  }
}
// Old pieces fly apart, then new pieces assemble (honeycomb, vortex, fracture).
function shatter(c, shape, count, o) {
  c.persp(1800); c.black(); c.hide(c.old); c.hide(c.node);
  const R = tfxRand(count * 13 + 1), cells = [];
  if (shape === 'hex') {
    const s = W / count, hgt = s * 0.866;
    for (let y = -1; y * hgt < H + hgt; y++) for (let x = -1; x * s * 1.5 < W + s; x++) {
      const cx = x * s * 1.5, cy = y * hgt * 2 + (x % 2 ? hgt : 0), r = s;
      const pts = [...Array(6)].map((_, k) => [cx + r * Math.cos(k * Math.PI / 3), cy + r * Math.sin(k * Math.PI / 3)]);
      cells.push({ box: { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r }, clip: `polygon(${pts.map(([px, py]) => `${px - cx + r}px ${py - cy + r}px`).join(',')})` });
    }
  } else if (shape === 'shard') {
    const cx = W * 0.45, cy = H * 0.55, n = count;
    for (let k = 0; k < n; k++) {
      const a1 = k / n * Math.PI * 2, a2 = (k + 1) / n * Math.PI * 2, rr = W * 1.2;
      for (const [r0, r1] of [[0, 0.35], [0.35, 1]]) {
        const pts = [[a1, r0], [a2, r0], [a2, r1], [a1, r1]].map(([a, f]) => [cx + Math.cos(a) * rr * f, cy + Math.sin(a) * rr * f]);
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), bx = Math.min(...xs), by = Math.min(...ys);
        cells.push({ box: { x: bx, y: by, w: Math.max(...xs) - bx + 1, h: Math.max(...ys) - by + 1 }, clip: `polygon(${pts.map(([px, py]) => `${px - bx}px ${py - by}px`).join(',')})` });
      }
    }
  } else {
    const s = W / count;
    for (let y = 0; y < H; y += s) for (let x = 0; x < W; x += s) cells.push({ box: { x, y, w: s + 0.5, h: s + 0.5 } });
  }
  for (const cell of cells) {
    const p1 = c.piece(c.old, cell.box, { clip: cell.clip }), p2 = c.piece(c.node, cell.box, { clip: cell.clip });
    const cx = cell.box.x + cell.box.w / 2, cy = cell.box.y + cell.box.h / 2;
    let out;
    if (o.swirl) { const t = R() * 0.3; out = { tf: `translate(${-W * (0.6 + R() * 0.6)}px, ${(cy - H / 2) * 0.6 + (R() - 0.5) * 300}px) rotate(${(R() - 0.5) * 540}deg) scale(${0.2 + R() * 0.4})`, from: (1 - cx / W) * 0.35 + t * 0.2 }; }
    else if (o.burst) { const dx = cx - W * 0.45, dy = cy - H * 0.55; out = { tf: `translate(${dx * 0.8}px, ${dy * 0.8 + 400 + R() * 300}px) translateZ(${R() * 600}px) rotate(${(R() - 0.5) * 120}deg)`, from: R() * 0.15 }; }
    else out = { tf: `translateZ(${600 + R() * 900}px) rotate(${(R() - 0.5) * 90}deg)`, from: R() * 0.25 };
    c.A(p1, [{ transform: 'none', opacity: 1 }, { transform: out.tf, opacity: 0 }], { from: out.from, to: Math.min(1, out.from + 0.45), easing: 'ease-in' });
    if (o.burst) { p2.remove(); continue; }
    const back = o.swirl ? `translate(${W * (0.6 + R() * 0.6)}px, ${(R() - 0.5) * 300}px) rotate(${(R() - 0.5) * 540}deg) scale(${0.2 + R() * 0.4})` : `translateZ(${-1200 - R() * 900}px) rotate(${(R() - 0.5) * 90}deg)`;
    const st = 0.5 + (o.swirl ? (1 - cx / W) * 0.25 : R() * 0.25);
    c.A(p2, [{ transform: back, opacity: 0 }, { transform: 'none', opacity: 1 }], { from: Math.min(st, 0.75), to: 1, easing: 'ease-out' });
  }
  if (o.burst) { c.node.style.visibility = ''; c.layer.insertBefore(c.node, c.layer.firstChild?.nextSibling || null); }
}
function glitterTiles(c) {
  c.persp(2400); c.black(); c.hide(c.old); c.hide(c.node);
  const s = W / 40, hgt = s * 0.866, R = tfxRand(3), fromLeft = c.dir !== 'r';
  for (let y = -1; y * hgt * 2 < H + hgt; y++) for (let x = -1; x * s * 1.5 < W + s; x++) {
    const cx = x * s * 1.5, cy = y * hgt * 2 + (x % 2 ? hgt : 0), r = s;
    const pts = [...Array(6)].map((_, k) => `${r + r * Math.cos(k * Math.PI / 3)}px ${r + r * Math.sin(k * Math.PI / 3)}px`).join(',');
    const box = { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r }, clip = `polygon(${pts})`;
    const f = c.piece(c.old, box, { clip, back: true }), b = c.piece(c.node, box, { clip, back: true });
    const from = Math.min(0.6, ((fromLeft ? cx : W - cx) / W) * 0.5 + R() * 0.1);
    c.A(f, [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }], { from, to: from + 0.4 });
    c.A(b, [{ transform: 'rotateY(-180deg)' }, { transform: 'rotateY(0deg)' }], { from, to: from + 0.4 });
  }
}
function shredStrips(c) {
  c.persp(1600); c.black(); c.hide(c.old); c.hide(c.node);
  const n = 32, R = tfxRand(9);
  for (let k = 0; k < n; k++) {
    const r = { x: k * W / n, y: 0, w: W / n + 1, h: H }, o = c.piece(c.old, r), nw = c.piece(c.node, r);
    const z = -300 - R() * 900, dy = (R() - 0.5) * 300;
    c.A(o, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${dy}px) translateZ(${z}px) rotateX(${(R() - 0.5) * 30}deg)`, opacity: 0 }], { from: R() * 0.15, to: 0.55, easing: 'ease-in' });
    c.A(nw, [{ transform: `translateY(${-dy}px) translateZ(${z}px) rotateX(${(R() - 0.5) * 30}deg)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { from: 0.45, to: 0.85 + R() * 0.15, easing: 'ease-out' });
  }
}
// The old slide as a sheet: crumpled into a ball (crush), folded up and away (prestige) or blown off (wind).
function crumple(c, kind) {
  c.persp(1800); c.layer.append(c.old); c.hide(c.old);
  const cols = 8, rows = 5, R = tfxRand(kind.length * 31), tw = W / cols, th = H / rows;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const r = { x: i * tw, y: j * th, w: tw + 1, h: th + 1 }, p = c.piece(c.old, r);
    const cx = r.x + tw / 2 - W / 2, cy = r.y + th / 2 - H / 2;
    let frames, o = {};
    if (kind === 'crush') {
      const k = 0.18, rz = (R() - 0.5) * 140;
      frames = [{ transform: 'none' }, { transform: `translate(${-cx * (1 - k) * 0.6}px, ${-cy * (1 - k) * 0.6}px) rotate(${rz * 0.4}deg) rotateX(${(R() - 0.5) * 50}deg) scale(.7)`, offset: 0.45 },
        { transform: `translate(${-cx * (1 - k)}px, ${-cy * (1 - k) + H * 0.55}px) rotate(${rz}deg) rotateY(${(R() - 0.5) * 160}deg) scale(${k})` }];
      o = { easing: 'ease-in' };
    } else if (kind === 'prestige') {
      const lift = (1 - j / rows);
      frames = [{ transform: 'none' }, { transform: `translateY(${-H * (0.9 + lift * 0.5)}px) rotateX(${60 + R() * 60}deg) rotateZ(${(R() - 0.5) * 30}deg)` }];
      o = { from: (rows - 1 - j) / rows * 0.25, to: 0.75, easing: 'ease-in' };
    } else {
      frames = [{ transform: 'none' }, { transform: `translate(${W * (1 + R() * 0.4)}px, ${H * (0.2 + R() * 0.5)}px) rotate(${R() * 50}deg) rotateY(${R() * 70}deg)` }];
      o = { from: (1 - i / cols) * 0.15 + (j / rows) * 0.2, to: 0.85, easing: 'ease-in' };
    }
    c.A(p, frames, o);
  }
}
function curtainFold(c) {
  c.persp(1600); c.layer.append(c.old); c.hide(c.old);
  const n = 16;
  for (let k = 0; k < n; k++) {
    const r = { x: k * W / n, y: 0, w: W / n + 1, h: H }, p = c.piece(c.old, r);
    const left = k < n / 2, d = left ? k / (n / 2) : (n - 1 - k) / (n / 2); // 0 at the outer edge, 1 in the middle
    const shift = (left ? -1 : 1) * W * (0.25 + d * 0.32);
    c.A(p, [{ transform: 'none', filter: 'brightness(1)' }, { transform: `translateX(${shift}px) rotateY(${(k % 2 ? 1 : -1) * 55}deg) scaleX(${0.45})`, filter: `brightness(${k % 2 ? 0.6 : 0.85})` }], { easing: 'ease-in-out' });
  }
}
// Page curls: the old page turns away round a moving fold (simulated with narrow strips).
function peel(c, kind) {
  c.persp(2200); c.layer.append(c.old); c.hide(c.old);
  const n = 24;
  for (let k = 0; k < n; k++) {
    const f = k / n, r = { x: f * W, y: 0, w: W / n + 1, h: H };
    const right = kind === 'single' ? 1 - f : kind === 'double' ? (f < 0.5 ? 0.5 - f : f - 0.5) * 2 : 1 - f;
    const p = c.piece(c.old, r, { back: true, origin: kind === 'double' && f < 0.5 ? `${(0.5 - f) * W / r.w * 100}% 50%` : `${-f * W / r.w * 100}% 50%` });
    const delay = kind === 'double' ? (1 - right) * 0.35 : (1 - f) * 0.4;
    const ang = kind === 'double' && f < 0.5 ? 180 : -180;
    c.A(p, [{ transform: 'rotateY(0deg)', filter: 'brightness(1)' }, { transform: `rotateY(${ang * 0.5}deg)`, filter: 'brightness(.75)', offset: 0.5 }, { transform: `rotateY(${ang}deg)`, filter: 'brightness(.6)' }], { from: delay, to: Math.min(1, delay + 0.6), easing: 'ease-in' });
    if (kind === 'corner') c.A(p, [{ clipPath: 'inset(0 0 0 0)' }, { clipPath: `inset(0 0 ${(1 - f) * 40}% 0)` }], { from: delay, to: Math.min(1, delay + 0.6) });
  }
}
// The old slide folds into a paper plane (or crane) and flies off.
function foldAway(c, kind) {
  c.persp(2000); c.layer.append(c.old);
  c.old.style.transformOrigin = '50% 50%'; c.onEnd(() => (c.old.style.transformOrigin = ''));
  const path = kind === 'airplane'
    ? [{ transform: 'none', clipPath: 'polygon(0% 0%,100% 0%,100% 100%,0% 100%)' }, { transform: 'rotateX(35deg) scale(.8)', clipPath: 'polygon(50% 0%,100% 100%,50% 85%,0% 100%)', offset: 0.35 },
      { transform: `translate(-${W * 0.3}px, ${H * 0.25}px) rotateZ(-25deg) rotateX(55deg) scale(.45)`, clipPath: 'polygon(50% 0%,70% 100%,50% 85%,30% 100%)', offset: 0.6 }, { transform: `translate(-${W * 0.75}px, ${H * 0.45}px) rotateZ(-30deg) rotateX(60deg) scale(.3)`, clipPath: 'polygon(50% 0%,70% 100%,50% 85%,30% 100%)', opacity: 0 }]
    : [{ transform: 'none', clipPath: 'polygon(0% 0%,100% 0%,100% 100%,0% 100%)' }, { transform: 'scale(.55) rotateY(30deg)', clipPath: 'polygon(20% 30%,60% 0%,55% 45%,100% 25%,70% 70%,40% 100%,45% 60%,0% 70%)', offset: 0.35 },
      { transform: `translate(${W * 0.25}px, ${H * 0.1}px) scale(.4) rotateY(40deg) rotateZ(10deg)`, clipPath: 'polygon(20% 30%,60% 0%,55% 45%,100% 25%,70% 70%,40% 100%,45% 60%,0% 70%)', offset: 0.7 }, { transform: `translate(${W * 0.6}px, -${H * 0.5}px) scale(.15) rotateZ(20deg)`, clipPath: 'polygon(20% 30%,60% 0%,55% 45%,100% 25%,70% 70%,40% 100%,45% 60%,0% 70%)', opacity: 0 }];
  c.A(c.old, path, { easing: 'ease-in-out' });
  c.old.style.filter = 'drop-shadow(0 20px 20px rgba(0,0,0,.45))'; c.onEnd(() => (c.old.style.filter = ''));
}
// Doors / Window / Warp: the old slide (or its content) opens as two doors while the new one comes forward.
function doorsOpen(c, contentOnly, warp) {
  c.persp(1800);
  if (!contentOnly) c.black();
  let src = c.old;
  if (contentOnly) { src = c.content(c.old); c.content(c.node); c.bg(c.old).forEach(b => c.A(b, [{ opacity: 1 }, { opacity: 0 }], { easing: 'linear' })); }
  c.layer.append(c.old); c.hide(src);
  const vert = c.dir !== 'horz';
  const halves = vert ? [{ x: 0, y: 0, w: W / 2, h: H, o: '0% 50%', a: 'rotateY(-95deg)' }, { x: W / 2, y: 0, w: W / 2, h: H, o: '100% 50%', a: 'rotateY(95deg)' }]
    : [{ x: 0, y: 0, w: W, h: H / 2, o: '50% 0%', a: 'rotateX(95deg)' }, { x: 0, y: H / 2, w: W, h: H / 2, o: '50% 100%', a: 'rotateX(-95deg)' }];
  for (const r of halves) {
    const p = c.piece(src, r, { origin: r.o });
    c.A(p, [{ transform: 'none', filter: 'brightness(1)' }, { transform: (warp ? 'translateZ(400px) ' : '') + r.a, filter: 'brightness(.5)' }], { easing: 'ease-in' });
  }
  const target = contentOnly ? c.node.querySelector('.tfx-content') : c.node;
  c.A(target, [{ transform: 'translateZ(-900px)', opacity: contentOnly ? 0 : 1 }, { transform: 'none', opacity: 1 }], { easing: 'ease-out' });
}
// Dynamic content: the backgrounds cross-fade while the content moves.
function contentMove(c, kind) {
  c.persp(2000);
  const o = c.content(c.old), n = c.content(c.node);
  c.bg(c.node).forEach(b => c.A(b, [{ opacity: 0 }, { opacity: 1 }], { easing: 'linear' }));
  c.layer.append(c.old); // old content stays on top of the incoming background while it leaves
  c.layer.append(c.node);
  c.bg(c.old).forEach(b => c.A(b, [{ opacity: 1 }, { opacity: 0 }], { easing: 'linear' }));
  const [x, y] = tfxVec(c.dir || (kind === 'pan' ? 'u' : 'l'));
  if (kind === 'pan') {
    c.A(o, [{ transform: 'none' }, { transform: `translate(${x * W}px, ${y * H}px)` }]);
    c.A(n, [{ transform: `translate(${-x * W}px, ${-y * H}px)` }, { transform: 'none' }]);
  } else if (kind === 'conveyor') {
    c.A(o, [{ transform: 'none' }, { transform: `translateX(${x * W * 1.1}px) translateZ(-300px) rotateY(${-x * 12}deg)` }]);
    c.A(n, [{ transform: `translateX(${-x * W * 1.1}px) translateZ(-300px) rotateY(${x * 12}deg)` }, { transform: 'none' }]);
  } else if (kind === 'ferris') {
    const s = x < 0 ? 1 : -1;
    o.style.transformOrigin = n.style.transformOrigin = '50% 260%';
    c.A(o, [{ transform: 'none' }, { transform: `rotate(${-s * 40}deg)` }]);
    c.A(n, [{ transform: `rotate(${s * 40}deg)` }, { transform: 'none' }]);
  } else {
    c.A(o, [{ transform: 'none', opacity: 1 }, { transform: 'scale(1.6)', opacity: 0 }], { to: 0.6 });
    c.A(n, [{ transform: 'scale(.4)', opacity: 0 }, { transform: 'none', opacity: 1 }], { from: 0.3 });
  }
}

// Runs a named transition between two slide nodes in a layer; returns false if Lumen has no such effect.
function runTransition(layer, old, node, tr, kill) {
  const fx = TFX[tr.type];
  if (!fx || !old || !node) return false;
  layer.append(node);
  const c = tfxContext(layer, old, node, tr);
  try { fx(c); } catch (e) { console.warn('transition', tr.type, e); }
  layer.animate([{}, {}], { duration: c.ms + 30 }).onfinish = () => {
    c.cleanup();
    [old, node].forEach(n => n.getAnimations().forEach(a => a.cancel()));
    $$('.tfx-content', node).forEach(fg => { [...fg.children].forEach(e => node.append(e)); fg.remove(); });
    kill(old);
  };
  return true;
}
