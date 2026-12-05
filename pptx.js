'use strict';
/* Lumen PowerPoint importer: rebuilds .pptx slides as Lumen slides, as close to PowerPoint's own rendering as a browser allows. */

// Rebuilds each slide from its DrawingML: theme, master and layout artwork; solid, gradient and picture backgrounds;
// text with every run's own font, weight, size, colour and effects, paragraph spacing, indents and bullets; pictures
// with crops, recolouring, rounded corners and shadows; preset and freeform shapes; lines; tables; SmartArt;
// transitions (Morph included), animations, hidden slides and speaker notes.
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const kid = (el, n) => (el ? [...el.children].find(c => c.localName === n) || null : null);
const kidsOf = (el, n) => (el ? [...el.children].filter(c => c.localName === n) : []);
const at = (el, ...names) => names.reduce((e, n) => kid(e, n), el);
const num = (v, d = 0) => (v == null || v === '' ? d : +v);
function resolvePart(dir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir ? dir.split('/') : [];
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
  return parts.join('/');
}
const PRESET_COLORS = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080', orange: 'FFA500' };
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hh / 6, s, l];
}
function hslToRgb(hh, s, l) {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = t => { t = (t + 1) % 1; return 255 * (t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p); };
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)];
}
function applyColorMods(hex, node) {
  let [r, g, b] = (hex.match(/[0-9a-f]{2}/gi) || ['00', '00', '00']).map(x => parseInt(x, 16));
  let alpha = 1;
  for (const m of node.children) {
    const v = num(m.getAttribute('val')) / 100000;
    if (m.localName === 'alpha') alpha = v;
    else if (m.localName === 'tint') [r, g, b] = [r, g, b].map(c => c + (255 - c) * (1 - v));
    else if (m.localName === 'shade') [r, g, b] = [r, g, b].map(c => c * v);
    else if (m.localName === 'alphaMod') alpha *= v;
    else if (m.localName === 'alphaOff') alpha = clamp(alpha + v, 0, 1);
    else if (/^(lumMod|lumOff|satMod|satOff|hueMod|hueOff)$/.test(m.localName)) {
      let [hh, s, l] = rgbToHsl(r, g, b);
      if (m.localName === 'lumMod') l *= v; else if (m.localName === 'lumOff') l += v;
      else if (m.localName === 'satMod') s *= v; else if (m.localName === 'satOff') s += v;
      else if (m.localName === 'hueMod') hh *= v; else hh += num(m.getAttribute('val')) / 60000 / 360;
      [r, g, b] = hslToRgb(((hh % 1) + 1) % 1, clamp(s, 0, 1), clamp(l, 0, 1));
    }
    else if (m.localName === 'gray') { const y = 0.299 * r + 0.587 * g + 0.114 * b; r = g = b = y; }
    else if (m.localName === 'inv') [r, g, b] = [255 - r, 255 - g, 255 - b];
  }
  return { hex: '#' + [r, g, b].map(c => Math.round(clamp(c, 0, 255)).toString(16).padStart(2, '0')).join(''), alpha };
}
// The colour inside a fill or style reference. "phClr" (used by theme styles) means the colour given by the
// shape's style reference, passed in as ph.
function colorOf(parent, ctx, ph) {
  const c = parent && [...parent.children].find(x => /Clr$/.test(x.localName));
  if (!c) return null;
  let hex;
  if (c.localName === 'srgbClr') hex = c.getAttribute('val');
  else if (c.localName === 'scrgbClr') hex = ['r', 'g', 'b'].map(k => Math.round(255 * clamp(num(c.getAttribute(k)) / 1e5, 0, 1) ** (1 / 2.2)).toString(16).padStart(2, '0')).join('');
  else if (c.localName === 'sysClr') hex = c.getAttribute('lastClr') || (c.getAttribute('val') === 'window' ? 'FFFFFF' : '000000');
  else if (c.localName === 'prstClr') hex = PRESET_COLORS[c.getAttribute('val')] || '000000';
  else if (c.localName === 'schemeClr') {
    let k = c.getAttribute('val');
    if (k === 'phClr' && ph) { const o = applyColorMods(ph.hex.slice(1), c); o.alpha *= ph.alpha ?? 1; return o; }
    if (k === 'phClr') k = 'tx1';
    k = ctx.clrMap[k] || k; hex = ctx.theme.colors[k] || '000000';
  } else return null;
  return applyColorMods(hex, c);
}
const cssColor = c => (!c ? null : c.alpha < 1 ? hexA(c.hex, c.alpha) : c.hex);
// Gradient fill → { type: linear|radial, ang (degrees, 0 = left to right), cx, cy, stops: [[0..1, css colour]] }
function gradOf(gf, ctx, ph) {
  const stops = kidsOf(at(gf, 'gsLst'), 'gs').map(gs => [num(gs.getAttribute('pos')) / 1e5, colorOf(gs, ctx, ph)]).filter(x => x[1]).sort((a, b) => a[0] - b[0]);
  const path = kid(gf, 'path');
  const g = { stops: stops.map(([p, c]) => [p, cssColor(c)]), first: stops[0]?.[1] || null };
  if (path) {
    const r = kid(path, 'fillToRect');
    Object.assign(g, { type: 'radial', cx: (num(r?.getAttribute('l')) / 1e3 + 100 - num(r?.getAttribute('r')) / 1e3) / 2, cy: (num(r?.getAttribute('t')) / 1e3 + 100 - num(r?.getAttribute('b')) / 1e3) / 2 });
  } else Object.assign(g, { type: 'linear', ang: num(kid(gf, 'lin')?.getAttribute('ang')) / 60000 });
  return g;
}
// A fill element → undefined (not given: inherit), null (no fill), a colour {hex, alpha}, {grad, hex, alpha} or {blip}.
function fillNode(f, ctx, ph) {
  switch (f?.localName) {
    case 'noFill': return null;
    case 'solidFill': return colorOf(f, ctx, ph);
    case 'gradFill': { const g = gradOf(f, ctx, ph); return g.stops.length ? { grad: g, hex: g.first.hex, alpha: g.first.alpha } : null; }
    case 'pattFill': return colorOf(kid(f, 'fgClr'), ctx, ph);
    case 'blipFill': return { blip: f };
    default: return undefined;
  }
}
const FILL_RE = /^(noFill|solidFill|gradFill|pattFill|blipFill|grpFill)$/;
const fillOf = (parent, ctx, ph) => fillNode(parent && [...parent.children].find(c => FILL_RE.test(c.localName)), ctx, ph);
// A theme style reference (fillRef, lnRef, effectRef, bgRef) → the referenced entry and its placeholder colour.
function styleRef(ref, list, ctx) {
  const idx = num(ref?.getAttribute('idx'));
  if (!ref || !idx) return null;
  const node = list?.[(idx >= 1000 ? idx - 1001 : idx - 1)] || null;
  return node ? { node, ph: colorOf(ref, ctx) } : null;
}
// Outer shadow → CSS. DrawingML blur is a radius; CSS takes roughly half of it as its blur.
function shadowOf(effectLst, ctx, s, ph) {
  const sh = kid(effectLst, 'outerShdw');
  if (!sh) return null;
  const c = colorOf(sh, ctx, ph) || { hex: '#000000', alpha: 0.4 };
  const d = num(sh.getAttribute('dist')) * s, a = num(sh.getAttribute('dir')) / 60000 * Math.PI / 180;
  const r = v => Math.round(v * 10) / 10;
  return { dx: r(d * Math.cos(a)), dy: r(d * Math.sin(a)), blur: r(num(sh.getAttribute('blurRad')) * s / 2), color: hexA(c.hex, c.alpha) };
}
const dropCss = sh => (sh ? `drop-shadow(${sh.dx}px ${sh.dy}px ${sh.blur}px ${sh.color})` : null);

// ---------- Shape geometry ----------
// Preset shapes PowerPoint draws often, as SVG paths in the shape's own box (w × h px). Adjust values come from avLst.
function presetPath(prst, w, h, av) {
  const ss = Math.min(w, h), A = (n, d) => (av[n] ?? d) / 1e5;
  const poly = pts => 'M' + pts.map(([x, y]) => `${Math.round(x * 100) / 100} ${Math.round(y * 100) / 100}`).join(' L') + ' Z';
  switch (prst) {
    case 'triangle': return poly([[w * A('adj', 50000), 0], [w, h], [0, h]]);
    case 'rtTriangle': return poly([[0, 0], [w, h], [0, h]]);
    case 'diamond': return poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
    case 'parallelogram': { const x = ss * A('adj', 25000); return poly([[x, 0], [w, 0], [w - x, h], [0, h]]); }
    case 'trapezoid': { const x = ss * A('adj', 25000); return poly([[x, 0], [w - x, 0], [w, h], [0, h]]); }
    case 'pentagon': return poly([[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]);
    case 'hexagon': { const x = ss * A('adj', 25000); return poly([[x, 0], [w - x, 0], [w, h / 2], [w - x, h], [x, h], [0, h / 2]]); }
    case 'octagon': { const x = ss * A('adj', 29289); return poly([[x, 0], [w - x, 0], [w, x], [w, h - x], [w - x, h], [x, h], [0, h - x], [0, x]]); }
    case 'homePlate': { const x = w - ss * A('adj', 50000); return poly([[0, 0], [x, 0], [w, h / 2], [x, h], [0, h]]); }
    case 'chevron': { const x = ss * A('adj', 50000); return poly([[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h], [x, h / 2]]); }
    case 'plus': { const x = ss * A('adj', 25000); return poly([[x, 0], [w - x, 0], [w - x, x], [w, x], [w, h - x], [w - x, h - x], [w - x, h], [x, h], [x, h - x], [0, h - x], [0, x], [x, x]]); }
    case 'rightArrow': case 'leftArrow': case 'upArrow': case 'downArrow': {
      const vert = prst === 'upArrow' || prst === 'downArrow';
      const L = vert ? h : w, T = vert ? w : h, a1 = A('adj1', 50000), hd = Math.min(ss * A('adj2', 50000), L);
      const y0 = T * (1 - a1) / 2, y1 = T - y0;
      let pts = [[0, y0], [L - hd, y0], [L - hd, 0], [L, T / 2], [L - hd, T], [L - hd, y1], [0, y1]];
      if (prst === 'leftArrow' || prst === 'upArrow') pts = pts.map(([x, y]) => [L - x, y]);
      if (vert) pts = pts.map(([x, y]) => [y, x]);
      return poly(pts);
    }
    case 'snip1Rect': { const x = ss * A('adj', 16667); return poly([[0, 0], [w - x, 0], [w, x], [w, h], [0, h]]); }
    case 'snip2SameRect': { const x = ss * A('adj1', 16667); return poly([[x, 0], [w - x, 0], [w, x], [w, h], [0, h], [0, x]]); }
    case 'round1Rect': case 'round2SameRect': case 'round2DiagRect': {
      const r1 = ss * A(prst === 'round1Rect' ? 'adj' : 'adj1', 16667), r2 = prst === 'round1Rect' ? 0 : ss * A('adj2', prst === 'round2DiagRect' ? 0 : 0);
      const [tl, tr, br, bl] = prst === 'round1Rect' ? [0, r1, 0, 0] : prst === 'round2SameRect' ? [r1, r1, r2, r2] : [r1, r2, r1, r2];
      return `M${tl} 0 H${w - tr} A${tr} ${tr} 0 0 1 ${w} ${tr} V${h - br} A${br} ${br} 0 0 1 ${w - br} ${h} H${bl} A${bl} ${bl} 0 0 1 0 ${h - bl} V${tl} A${tl} ${tl} 0 0 1 ${tl} 0 Z`;
    }
    case 'star5': {
      const pts = [];
      for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.38 : 0.5, a = -Math.PI / 2 + i * Math.PI / 5; pts.push([w / 2 + Math.cos(a) * r * w, h / 2 + Math.sin(a) * r * h * 1.05 + h * 0.025]); }
      return poly(pts);
    }
    case 'donut': { const t = ss * A('adj', 25000), rx = w / 2, ry = h / 2, ix = rx - t, iy = ry - t;
      return `M0 ${ry} A${rx} ${ry} 0 1 1 ${w} ${ry} A${rx} ${ry} 0 1 1 0 ${ry} Z M${t} ${ry} A${ix} ${iy} 0 1 0 ${w - t} ${ry} A${ix} ${iy} 0 1 0 ${t} ${ry} Z`; }
    case 'frame': { const t = ss * A('adj1', 12500); return `M0 0 H${w} V${h} H0 Z M${t} ${t} V${h - t} H${w - t} V${t} Z`; }
    case 'curvedConnector2': return `M0 0 Q${w} 0 ${w} ${h}`;
    case 'curvedConnector3': { const x = w * A('adj1', 50000); return `M0 0 C${x} 0 ${x} ${h} ${w} ${h}`; }
    case 'bentConnector2': return `M0 0 H${w} V${h}`;
    case 'bentConnector3': { const x = w * A('adj1', 50000); return `M0 0 H${x} V${h} H${w}`; }
    case 'line': case 'straightConnector1': return `M0 0 L${w} ${h}`;
    default: return null;
  }
}
// Freeform shapes (custGeom) → an SVG path, or null if it uses formulas we don't evaluate.
function custPath(cg, w, h) {
  let d = '', ok = true;
  for (const pth of kidsOf(at(cg, 'pathLst'), 'path')) {
    const pw = num(pth.getAttribute('w')) || w, phh = num(pth.getAttribute('h')) || h, fx = w / pw, fy = h / phh;
    let cx = 0, cy = 0;
    const pt = n => { const x = n.getAttribute('x'), y = n.getAttribute('y'); if (!/^-?\d+(\.\d+)?$/.test(x) || !/^-?\d+(\.\d+)?$/.test(y)) ok = false; return [+x * fx, +y * fy]; };
    const f = v => Math.round(v * 100) / 100;
    for (const c of pth.children) {
      const pts = kidsOf(c, 'pt').map(pt);
      if (c.localName === 'moveTo') { [cx, cy] = pts[0]; d += `M${f(cx)} ${f(cy)} `; }
      else if (c.localName === 'lnTo') { [cx, cy] = pts[0]; d += `L${f(cx)} ${f(cy)} `; }
      else if (c.localName === 'cubicBezTo' && pts.length === 3) { d += 'C' + pts.map(p => `${f(p[0])} ${f(p[1])}`).join(' ') + ' '; [cx, cy] = pts[2]; }
      else if (c.localName === 'quadBezTo' && pts.length === 2) { d += 'Q' + pts.map(p => `${f(p[0])} ${f(p[1])}`).join(' ') + ' '; [cx, cy] = pts[1]; }
      else if (c.localName === 'arcTo') {
        const wR = num(c.getAttribute('wR')) * fx, hR = num(c.getAttribute('hR')) * fy, st = num(c.getAttribute('stAng')) / 60000 * Math.PI / 180, sw = num(c.getAttribute('swAng')) / 60000 * Math.PI / 180;
        const ox = cx - wR * Math.cos(st), oy = cy - hR * Math.sin(st);
        cx = ox + wR * Math.cos(st + sw); cy = oy + hR * Math.sin(st + sw);
        d += `A${f(wR)} ${f(hR)} 0 ${Math.abs(sw) > Math.PI ? 1 : 0} ${sw > 0 ? 1 : 0} ${f(cx)} ${f(cy)} `;
      } else if (c.localName === 'close') d += 'Z ';
    }
  }
  return ok && d ? d.trim() : null;
}
// The outline of a shape: { kind: rect | round (r px) | ellipse | path (d) }.
function geomOf(spPr, w, h) {
  const cg = kid(spPr, 'custGeom');
  if (cg) { const d = custPath(cg, w, h); return d ? { kind: 'path', d } : { kind: 'rect' }; }
  const pg = kid(spPr, 'prstGeom'), prst = pg?.getAttribute('prst') || 'rect';
  const av = {};
  for (const gd of kidsOf(kid(pg, 'avLst'), 'gd')) { const m = /val\s+(-?\d+)/.exec(gd.getAttribute('fmla') || ''); if (m) av[gd.getAttribute('name')] = +m[1]; }
  if (prst === 'rect' || prst === 'flowChartProcess') return { kind: 'rect' };
  if (prst === 'roundRect' || prst === 'flowChartAlternateProcess') return { kind: 'round', r: Math.min(w, h) * (av.adj ?? 16667) / 1e5 };
  if (prst === 'ellipse' || prst === 'flowChartConnector') return { kind: 'ellipse' };
  const d = presetPath(prst, w, h, av);
  return d ? { kind: 'path', d, open: /Connector|^line$/.test(prst) } : { kind: 'rect' };
}
// Pictures: crop, then recolour (duotone or greyscale) as PowerPoint does.
async function recolorBlob(blob, rc) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
  const im = g.getImageData(0, 0, c.width, c.height), px = im.data;
  const rgb = hex => hex.match(/[0-9a-f]{2}/gi).map(x => parseInt(x, 16));
  const [a, b] = rc.duotone ? rc.duotone.map(rgb) : [[0, 0, 0], [255, 255, 255]];
  for (let i = 0; i < px.length; i += 4) {
    const y = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
    px[i] = a[0] + (b[0] - a[0]) * y; px[i + 1] = a[1] + (b[1] - a[1]) * y; px[i + 2] = a[2] + (b[2] - a[2]) * y;
  }
  g.putImageData(im, 0, 0);
  return canvasBlob(c);
}
async function cropBlob(blob, srcRect) {
  const l = num(srcRect.getAttribute('l')) / 1e5, t = num(srcRect.getAttribute('t')) / 1e5, r = num(srcRect.getAttribute('r')) / 1e5, b = num(srcRect.getAttribute('b')) / 1e5;
  if (!(l || t || r || b)) return blob;
  const bmp = await createImageBitmap(blob);
  const sx = bmp.width * l, sy = bmp.height * t, sw = bmp.width * (1 - l - r), sh = bmp.height * (1 - t - b);
  if (sw <= 0 || sh <= 0) return blob;
  const c = document.createElement('canvas'); c.width = Math.round(sw); c.height = Math.round(sh);
  c.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return canvasBlob(c);
}

// PowerPoint transitions → Lumen transitions of the same name. Every PowerPoint transition has its own Lumen
// version (see TRANSITION_FX in core.js); its direction and options come across as they are.
const PPT_TRANSITIONS = {
  fade: 'dissolve', cut: 'cut', push: 'push', wipe: 'wipe', split: 'split', reveal: 'reveal', randomBar: 'random-bars',
  circle: 'shape-circle', diamond: 'shape-diamond', plus: 'shape-plus', zoom: 'shape-zoom', cover: 'cover', pull: 'uncover', flash: 'flash',
  dissolve: 'pixels', checker: 'checkerboard', blinds: 'blinds', wheel: 'clock', wheelReverse: 'clock', wedge: 'wedge', ripple: 'ripple',
  honeycomb: 'honeycomb', glitter: 'glitter', vortex: 'vortex', shred: 'shred', switch: 'switch', flip: 'flip', gallery: 'gallery',
  prism: 'cube', doors: 'doors', comb: 'comb', newsflash: 'newsflash', pan: 'pan', ferris: 'ferris', conveyor: 'conveyor', window: 'window',
  flythrough: 'fly-through', warp: 'warp', strips: 'strips', random: 'dissolve', morph: 'morph',
  // p15:prstTrans prst="…"
  curtains: 'curtains', wind: 'wind', prestige: 'prestige', fracture: 'fracture', crush: 'crush', peelOff: 'peel-off', pageCurlDouble: 'page-curl',
  pageCurlSingle: 'page-curl-single', airplane: 'airplane', origami: 'origami', fallOver: 'fall-over', drape: 'drape',
};
const fxName = x => (x.localName === 'prstTrans' ? x.getAttribute('prst') : x.localName);
function pptTransition(sld) {
  let tr = null;
  for (const c of sld.children) {
    if (c.localName === 'transition') tr = c;
    else if (c.localName === 'AlternateContent') {
      // Newer effects sit in mc:Choice with a plainer mc:Fallback; take the first one we can show.
      const cands = [...kidsOf(c, 'Choice'), ...kidsOf(c, 'Fallback')].map(x => kid(x, 'transition')).filter(Boolean);
      tr = cands.find(t => [...t.children].some(x => PPT_TRANSITIONS[fxName(x)])) || cands[0] || tr;
    }
  }
  if (!tr) return {};
  const out = {};
  if (tr.getAttribute('advTm') != null) out.autoAdvance = Math.round(num(tr.getAttribute('advTm')) / 100) / 10;
  const fx = [...tr.children].find(x => PPT_TRANSITIONS[fxName(x)]);
  if (!fx) return out;
  let type = PPT_TRANSITIONS[fxName(fx)];
  if (fx.getAttribute('thruBlk') === '1' && (type === 'dissolve' || type === 'cut')) type = type === 'cut' ? 'cut-black' : 'fade-black';
  out.transition = type;
  const durAttr = [...tr.attributes].find(a => a.localName === 'dur');
  out.transitionDur = type === 'cut' ? 0 : durAttr ? num(durAttr.value) / 1000 : ({ fast: 0.5, med: 0.75, slow: 1 }[tr.getAttribute('spd')] ?? 0.7);
  // Direction and options exactly as PowerPoint saves them (dir="lu", orient="horz", pattern="hexagon", invX="1", …).
  const opt = {};
  for (const a of fx.attributes) if (a.localName !== 'prst') opt[a.localName] = a.value;
  if (opt.dir) out.transitionDir = opt.dir;
  delete opt.dir;
  if (Object.keys(opt).length) out.transitionOpt = opt;
  return out;
}

// Names for the common PowerPoint animation presets, by presetClass and presetID.
const PPT_FX_NAMES = {
  entr: { 1: 'Appear', 2: 'Fly In', 3: 'Blinds', 4: 'Box', 6: 'Circle', 9: 'Dissolve In', 10: 'Fade', 12: 'Peek In', 16: 'Split', 17: 'Stretch', 21: 'Wheel', 22: 'Wipe', 23: 'Zoom', 26: 'Bounce', 31: 'Grow & Turn', 37: 'Rise Up', 42: 'Float In', 47: 'Float Down', 53: 'Zoom', 55: 'Swivel' },
  exit: { 1: 'Disappear', 2: 'Fly Out', 10: 'Fade', 16: 'Split', 21: 'Wheel', 22: 'Wipe', 23: 'Zoom', 42: 'Float Out', 47: 'Float Down', 53: 'Shrink & Turn' },
  emph: { 6: 'Grow/Shrink', 8: 'Spin', 26: 'Pulse', 27: 'Teeter', 32: 'Teeter', 35: 'Blink' },
};
// Reads one effect from its actual behaviours (fade filter, wipe filter, position, scale, rotation),
// which is sturdier than trusting preset numbers.
function pptEffect(e) {
  const cls = e.getAttribute('presetClass');
  const kind = { entr: 'in', exit: 'out', emph: 'emph' }[cls];
  if (!kind) return null; // motion paths, media and OLE verbs
  const tgt = e.getElementsByTagNameNS('*', 'spTgt')[0];
  if (!tgt) return null;
  const pRg = tgt.getElementsByTagNameNS('*', 'pRg')[0];
  const ms = v => (v == null || v === '' || v === 'indefinite' ? 0 : +v);
  let durMs = 0;
  for (const c of e.getElementsByTagNameNS('*', 'cTn')) {
    const d = ms(c.getAttribute('dur'));
    if (d) durMs = Math.max(durMs, ms(kid(kid(c, 'stCondLst'), 'cond')?.getAttribute('delay')) + d * Math.max(1, num(c.getAttribute('repeatCount'), 1000) / 1000));
  }
  const fx = {};
  for (const ae of e.getElementsByTagNameNS('*', 'animEffect')) {
    const f = ae.getAttribute('filter') || '';
    let m;
    if ((m = f.match(/^wipe\((\w+)\)/))) fx.clip = 'wipe:' + ({ down: 'd', up: 'u', left: 'l', right: 'r' }[m[1]] || 'r');
    else if ((m = f.match(/^barn\((?:in|out)(Vertical|Horizontal)\)/))) fx.clip = m[1] === 'Vertical' ? 'split:h' : 'split:v';
    else if (/^(circle|diamond|plus|box|wheel|wedge)/.test(f)) fx.clip = 'iris';
    else fx.opacity = 0; // fade, dissolve, blinds, strips, checkerboard, random bars
  }
  for (const a of e.getElementsByTagNameNS('*', 'anim')) {
    const attr = a.getElementsByTagNameNS('*', 'attrName')[0]?.textContent || '';
    const vals = [...a.getElementsByTagNameNS('*', 'tav')].map(t => { const v = kid(t, 'val'); return kid(v, 'strVal')?.getAttribute('val') ?? kid(v, 'fltVal')?.getAttribute('val') ?? ''; });
    const off = vals.map(v => v.match(/#ppt_[xy]\s*([+-])\s*([\d.]+)/)).find(Boolean);
    if (attr === 'ppt_x' || attr === 'ppt_y') {
      const x = attr === 'ppt_x';
      if (vals.some(v => /^0\s*-/.test(v))) fx.from = x ? 'l' : 't';
      else if (vals.some(v => /^1\s*\+/.test(v))) fx.from = x ? 'r' : 'b';
      else if (off) fx[x ? 'dx' : 'dy'] = (off[1] === '-' ? -1 : 1) * +off[2] * (x ? W : H);
    } else if (attr === 'ppt_w' || attr === 'ppt_h') {
      const v = vals.find(v => v && !/^#ppt_[wh]$/.test(v));
      if (v != null) fx.scale = /^0(\.0*)?$/.test(v) ? 0.01 : +(v.match(/\*\s*([\d.]+)/)?.[1] ?? fx.scale ?? 0.01);
    } else if (attr === 'style.rotation') {
      const nums = vals.map(Number).filter(n => !isNaN(n));
      if (nums.length > 1) fx.rot = kind === 'out' ? nums[nums.length - 1] - nums[0] : nums[0] - nums[nums.length - 1];
    } else if (attr === 'style.opacity') fx.opacity = 0;
  }
  for (const sc of e.getElementsByTagNameNS('*', 'animScale')) {
    const by = kid(sc, 'by'), from = kid(sc, 'from');
    if (by) fx.scale = num(by.getAttribute('x'), 1e5) / 1e5;
    else if (from) fx.scale = Math.max(0.01, num(from.getAttribute('x'), 1e5) / 1e5);
  }
  for (const r of e.getElementsByTagNameNS('*', 'animRot')) fx.rot = num(r.getAttribute('by')) / 60000;
  const visual = Object.keys(fx).length > 0;
  if (kind === 'emph' && !fx.rot && !fx.scale) fx.scale = 1.12; // colour and transparency emphasis become a pulse
  const id = num(e.getAttribute('presetID'));
  const name = PPT_FX_NAMES[cls]?.[id] || (kind === 'emph' ? (fx.rot ? 'Spin' : 'Pulse') : fx.from ? 'Fly' : fx.clip ? 'Wipe' : fx.scale != null ? 'Zoom' : visual ? 'Fade' : kind === 'in' ? 'Appear' : 'Disappear');
  return { id: uid(), kind, fx, name: name + (kind === 'out' && !/out|disappear|shrink/i.test(name) ? ' Out' : ''),
    dur: kind !== 'emph' && !visual ? 0 : Math.round((durMs || 500)) / 1000, _spid: tgt.getAttribute('spid'), _pRg: pRg ? [num(pRg.getAttribute('st')), num(pRg.getAttribute('end') ?? pRg.getAttribute('en'))] : null };
}

// Turns a slide's main animation sequence into builds. Each "On Click" group is one more click; "With/After
// Previous" groups at the start play as the slide appears. Paragraph-by-paragraph builds split the text box
// into copies that each show only their own lines.
function pptBuilds(sld, spMap, elements) {
  const res = { builds: [], skipped: 0 };
  const main = [...(kid(sld, 'timing')?.getElementsByTagNameNS('*', 'cTn') || [])].find(c => c.getAttribute('nodeType') === 'mainSeq');
  if (!main) return res;
  const condDelay = ctn => { const v = kid(kid(ctn, 'stCondLst'), 'cond')?.getAttribute('delay'); return v && v !== 'indefinite' ? +v : 0; };
  const raw = [];
  let step = 0, prevStart = 0, prevEnd = 0;
  for (const grp of kidsOf(kid(main, 'childTnLst'), 'par')) {
    const gctn = kid(grp, 'cTn');
    const effects = [...grp.getElementsByTagNameNS('*', 'cTn')].filter(c => c.getAttribute('presetClass'));
    if (!effects.length) continue;
    const t = effects[0].getAttribute('nodeType');
    const base = t === 'clickEffect' ? (step++, 0) : t === 'withEffect' ? prevStart : prevEnd;
    let end = base;
    for (const e of effects) {
      let off = 0;
      for (let n = e; n && n !== gctn; n = n.parentElement) if (n.localName === 'cTn') off += condDelay(n);
      if (e.getAttribute('presetClass') === 'mediacall') continue; // video play/pause: see slideVideoInfo
      const b = pptEffect(e);
      if (!b) { res.skipped++; continue; }
      b.step = step; b.delay = (base + off) / 1000;
      end = Math.max(end, base + off + b.dur * 1000);
      raw.push(b);
    }
    prevStart = base; prevEnd = end;
  }
  // Split text boxes that build paragraph by paragraph.
  const byId = new Map(elements.map(e => [e.id, e]));
  const textOf = spid => (spMap[spid] || []).map(id => byId.get(id)).find(e => e?.type === 'text' && e._paras);
  const splits = new Map(); // original text element id → { ranges: Map(key → clone id), all: [clone ids] }
  for (const b of raw.filter(x => x._pRg)) {
    const t = textOf(b._spid);
    if (!t) continue;
    if (!splits.has(t.id)) splits.set(t.id, { t, keys: new Map() });
    splits.get(t.id).keys.set(b._pRg.join('-'), null);
  }
  for (const [tid, sp] of splits) {
    const t = sp.t, used = new Set(), clones = [];
    for (const key of sp.keys.keys()) {
      const [st, en] = key.split('-').map(Number);
      const lines = [];
      for (let p = st; p <= en; p++) { const r = t._paras[p]; if (r) for (let l = r[0]; l <= r[1]; l++) { lines.push(l); used.add(l); } }
      const c = { ...clone({ ...t, _paras: undefined }), id: uid(), lines, splitOf: tid };
      sp.keys.set(key, c.id); clones.push(c);
    }
    const total = t.text.split('\n').length, rest = [...Array(total).keys()].filter(l => !used.has(l));
    if (rest.length) clones.unshift({ ...clone({ ...t, _paras: undefined }), id: uid(), lines: rest, splitOf: tid });
    sp.all = clones.map(c => c.id);
    elements.splice(elements.indexOf(t), 1, ...clones);
  }
  const expand = id => splits.get(id)?.all || [id];
  for (const b of raw) {
    let els;
    if (b._pRg) {
      const t = textOf(b._spid), sp = t && splits.get(t.id);
      els = sp ? [sp.keys.get(b._pRg.join('-'))] : [];
    } else els = (spMap[b._spid] || []).flatMap(expand);
    delete b._spid; delete b._pRg;
    if (els.length) res.builds.push({ ...b, els }); else res.skipped++;
  }
  return res;
}

const AUTONUM = {
  arabic: n => String(n), alphaLc: n => 'abcdefghijklmnopqrstuvwxyz'[(n - 1) % 26], alphaUc: n => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[(n - 1) % 26],
  romanLc: n => roman(n).toLowerCase(), romanUc: n => roman(n),
};
function roman(n) { let o = ''; for (const [v, r] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]) while (n >= v) { o += r; n -= v; } return o; }
function autoNum(type, n) {
  const m = /^(arabic|alphaLc|alphaUc|romanLc|romanUc)(.*)$/.exec(type || 'arabicPeriod') || [, 'arabic', 'Period'];
  const v = AUTONUM[m[1]](n);
  return m[2] === 'ParenBoth' ? `(${v})` : m[2] === 'ParenR' ? v + ')' : m[2] === 'Plain' ? v : m[2] === 'Minus' ? '- ' + v + ' -' : v + '.';
}
const COMPLEX_SCRIPT = /[֐-ࣿऀ-෿฀-໿က-႟]/;

// PowerPoint's settings for each video on a slide (by shape id): plays automatically (a "play" with or after the
// previous step before any click), loop, volume, hidden when not playing.
function slideVideoInfo(sld) {
  const out = {};
  const timing = kid(sld, 'timing'); if (!timing) return out;
  for (const mn of timing.getElementsByTagNameNS('*', 'cMediaNode')) {
    const spid = mn.getElementsByTagNameNS('*', 'spTgt')[0]?.getAttribute('spid'); if (!spid) continue;
    const ctn = kid(mn, 'cTn');
    out[spid] = { vol: num(mn.getAttribute('vol'), 1e5) / 1e5, mute: mn.getAttribute('mute') === '1', loop: ctn?.getAttribute('repeatCount') === 'indefinite', hide: ctn?.getAttribute('display') === '0' };
  }
  const main = [...timing.getElementsByTagNameNS('*', 'cTn')].find(c => c.getAttribute('nodeType') === 'mainSeq');
  let clicked = false;
  for (const e of main ? main.getElementsByTagNameNS('*', 'cTn') : []) {
    const t = e.getAttribute('nodeType');
    if (t === 'clickEffect') clicked = true;
    if (e.getAttribute('presetClass') !== 'mediacall') continue;
    const cmd = e.getElementsByTagNameNS('*', 'cmd')[0];
    if (!/^playFrom/.test(cmd?.getAttribute('cmd') || '')) continue;
    const spid = cmd.getElementsByTagNameNS('*', 'spTgt')[0]?.getAttribute('spid');
    if (spid) { (out[spid] ||= {}).auto = !clicked && t !== 'clickEffect'; }
  }
  return out;
}

async function importPptx(file, opts = {}) {
  const b = busy('Opening ' + file.name + '…');
  try {
    await loadScript('vendor/jszip.min.js');
    const zip = await JSZip.loadAsync(file);
    const parsed = new Map();
    const xml = async p => {
      if (!parsed.has(p)) parsed.set(p, (async () => { const f = zip.file(p); return f ? new DOMParser().parseFromString(await f.async('text'), 'application/xml') : null; })());
      return parsed.get(p);
    };
    const rels = async part => {
      const dir = part.slice(0, part.lastIndexOf('/')), nm = part.slice(part.lastIndexOf('/') + 1);
      const d = await xml(`${dir}/_rels/${nm}.rels`), out = {};
      if (d) for (const r of d.getElementsByTagName('Relationship')) out[r.getAttribute('Id')] = { target: r.getAttribute('TargetMode') === 'External' ? null : resolvePart(dir, r.getAttribute('Target')), type: r.getAttribute('Type') || '' };
      return out;
    };
    const relOfType = (rs, suffix) => Object.values(rs).find(r => r.type.endsWith(suffix) && r.target)?.target || null;

    const presDoc = await xml('ppt/presentation.xml');
    if (!presDoc) throw new Error('not a PowerPoint file');
    const pres = presDoc.documentElement, presRels = await rels('ppt/presentation.xml');
    const sz = kid(pres, 'sldSz');
    const cx = num(sz?.getAttribute('cx'), 12192000), cy = num(sz?.getAttribute('cy'), 6858000);
    const s = Math.min(W / cx, H / cy), offX = (W - cx * s) / 2, offY = (H - cy * s) / 2;
    const pxPerPt = 12700 * s;
    const defaultTextStyle = kid(pres, 'defaultTextStyle');
    const slideParts = kidsOf(kid(pres, 'sldIdLst'), 'sldId').map(n => presRels[n.getAttributeNS(NS_R, 'id')]?.target).filter(Boolean);
    if (!slideParts.length) throw new Error('the file has no slides');
    const tableStyles = (await xml('ppt/tableStyles.xml'))?.documentElement;

    const themes = new Map();
    const loadTheme = async part => {
      if (!themes.has(part)) {
        const d = await xml(part), colors = {}, root = d?.documentElement;
        const scheme = root && at(root, 'themeElements', 'clrScheme');
        for (const c of scheme ? scheme.children : []) { const f = c.firstElementChild; colors[c.localName] = (f && (f.getAttribute('lastClr') || f.getAttribute('val'))) || '000000'; }
        const fs = root && at(root, 'themeElements', 'fontScheme');
        const fontSet = f => ({ latin: at(f, 'latin')?.getAttribute('typeface') || '', ea: at(f, 'ea')?.getAttribute('typeface') || '', cs: at(f, 'cs')?.getAttribute('typeface') || '',
          scripts: Object.fromEntries(kidsOf(f, 'font').map(x => [x.getAttribute('script'), x.getAttribute('typeface')])) });
        const fmt = root && at(root, 'themeElements', 'fmtScheme');
        const list = n => [...(kid(fmt, n)?.children || [])];
        themes.set(part, { colors, mj: fontSet(kid(fs, 'majorFont')), mn: fontSet(kid(fs, 'minorFont')),
          fills: list('fillStyleLst'), lns: list('lnStyleLst'), effects: list('effectStyleLst').map(e => kid(e, 'effectLst')), bgFills: list('bgFillStyleLst') });
      }
      return themes.get(part);
    };
    // Videos inside the file: saved into Lumen's media library (or browser storage) once each.
    const videoRefs = new Map();
    const newVideos = []; // { ref } objects that may need converting after import
    const storeVideo = async part => {
      if (videoRefs.has(part)) return videoRefs.get(part);
      const f = zip.file(part); if (!f) return null;
      const buf = await f.async('arraybuffer'), name = part.split('/').pop();
      let ref;
      if (desktop) ref = { file: await lumen.writeMedia(baseName(file) + ' - ' + name, buf) };
      else { const id = uid(); await DB.put(id, new Blob([buf], { type: 'video/' + (name.split('.').pop() || 'mp4') })); ref = { id }; }
      videoRefs.set(part, ref); newVideos.push(ref);
      return ref;
    };
    let onlineVideos = 0;
    const blobIds = new Map(); // zip path (+crop, recolour) → stored media id, so shared artwork is stored once
    let skipped = 0, charts = 0, unsupportedFx = 0;
    const storePic = async (part, { srcRect = null, recolor = null } = {}) => {
      const key = part + (srcRect ? new XMLSerializer().serializeToString(srcRect) : '') + (recolor ? JSON.stringify(recolor) : '');
      if (blobIds.has(key)) return blobIds.get(key);
      const f = zip.file(part); const ext = part.split('.').pop().toLowerCase();
      const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff' }[ext];
      if (!f || !mime) { blobIds.set(key, null); return null; }
      let blob = new Blob([await f.async('arraybuffer')], { type: mime });
      if (srcRect && mime !== 'image/svg+xml') blob = await cropBlob(blob, srcRect).catch(() => blob);
      if (recolor && mime !== 'image/svg+xml') blob = await recolorBlob(blob, recolor).catch(() => blob);
      const id = await storeBlob(blob); blobIds.set(key, id); return id;
    };
    // A picture fill: the image (preferring the sharp SVG Office keeps beside the PNG), its crop, recolouring and transparency.
    const picOf = async (blipFill, rs, ctx) => {
      const blip = kid(blipFill, 'blip');
      if (!blip) return null;
      const svg = [...blip.getElementsByTagNameNS('*', 'svgBlip')][0];
      const target = (svg && rs[svg.getAttributeNS(NS_R, 'embed')]?.target) || rs[blip.getAttributeNS(NS_R, 'embed')]?.target;
      if (!target) return null;
      const duo = kid(blip, 'duotone');
      const recolor = duo ? { duotone: [...duo.children].map(c => colorOf({ children: [c] }, ctx)?.hex.slice(1) || '000000').slice(0, 2) } : kid(blip, 'grayscl') ? { duotone: ['000000', 'ffffff'] } : null;
      const id = await storePic(target, { srcRect: kid(blipFill, 'srcRect'), recolor: recolor?.duotone?.length === 2 ? recolor : null });
      const amt = kid(blip, 'alphaModFix')?.getAttribute('amt');
      return id ? { id, opacity: amt != null ? num(amt) / 1e5 : 1, tile: !!kid(blipFill, 'tile') } : null;
    };

    const phOf = sp => { const nv = sp.firstElementChild, ph = at(nv, 'nvPr', 'ph'); return ph ? { type: ph.getAttribute('type') || 'body', idx: ph.getAttribute('idx') } : null; };
    const sameType = (a, b) => a === b || (/title/i.test(a) && /title/i.test(b));
    const findPh = (tree, ph, byIdx) => {
      if (!tree || !ph) return null;
      const all = [...tree.getElementsByTagNameNS('*', 'sp')].map(sp => [sp, phOf(sp)]).filter(([, p]) => p);
      return (byIdx && ph.idx != null && all.find(([, p]) => p.idx === ph.idx)?.[0])
        || all.find(([, p]) => sameType(p.type, ph.type))?.[0]
        || (byIdx ? null : all.find(([, p]) => p.type === 'body' && !/title|dt|ftr|sldNum/.test(ph.type))?.[0]) || null;
    };

    const slides = [];
    for (const [si, part] of slideParts.entries()) {
      b.set(`Importing slide ${si + 1} of ${slideParts.length}…`);
      await nextFrame();
      const sld = (await xml(part))?.documentElement; if (!sld) continue;
      const sRels = await rels(part);
      const layoutPart = relOfType(sRels, '/slideLayout');
      const layout = layoutPart ? (await xml(layoutPart))?.documentElement : null, lRels = layoutPart ? await rels(layoutPart) : {};
      const masterPart = relOfType(lRels, '/slideMaster');
      const master = masterPart ? (await xml(masterPart))?.documentElement : null, mRels = masterPart ? await rels(masterPart) : {};
      const themePart = relOfType(mRels, '/theme');
      const theme = themePart ? await loadTheme(themePart) : { colors: {}, mj: { latin: 'Calibri Light', scripts: {} }, mn: { latin: 'Calibri', scripts: {} }, fills: [], lns: [], effects: [], bgFills: [] };
      const clrMap = {};
      for (const a of kid(master, 'clrMap')?.attributes || []) clrMap[a.name] = a.value;
      const ovr = at(sld, 'clrMapOvr', 'overrideClrMapping');
      if (ovr) for (const a of ovr.attributes) clrMap[a.name] = a.value;
      const ctx = { theme, clrMap };
      const txStyles = kid(master, 'txStyles');
      const trees = { slide: at(sld, 'cSld', 'spTree'), layout: at(layout, 'cSld', 'spTree'), master: at(master, 'cSld', 'spTree') };
      const elements = [];
      const slide = blankSlide(elements, { disabled: sld.getAttribute('show') === '0' });
      const slideBox = { x: Math.round(offX), y: Math.round(offY), w: Math.round(cx * s), h: Math.round(cy * s) };
      let lastBgGrad = null;

      // Background: the first of slide → layout → master that defines one.
      for (const [doc, rs] of [[sld, sRels], [layout, lRels], [master, mRels]]) {
        const bg = at(doc, 'cSld', 'bg'); if (!bg) continue;
        const bgPr = kid(bg, 'bgPr'), ref = kid(bg, 'bgRef');
        const r = ref ? styleRef(ref, num(ref.getAttribute('idx')) >= 1000 ? theme.bgFills : theme.fills, ctx) : null;
        const f = bgPr ? fillOf(bgPr, ctx) : r ? fillNode(r.node, ctx, r.ph) : null;
        if (f?.blip) {
          const pic = await picOf(f.blip, bgPr ? rs : {}, ctx);
          if (pic) { elements.push(imageEl(slideBox, pic.id, { fit: pic.tile ? 'cover' : 'fill', opacity: pic.opacity, morphKey: 'bg:picture' })); slide.bg = '#000000'; }
          else slide.bg = '#ffffff';
        } else if (f?.grad) { slide.bg = gradCss(f.grad); lastBgGrad = f.grad; }
        else slide.bg = f ? (f.alpha < 1 ? hexA(f.hex, f.alpha) : f.hex) : '#ffffff';
        break;
      }
      if (!slide.bg) slide.bg = '#' + (theme.colors[clrMap.bg1 || 'lt1'] || 'FFFFFF');
      // A slide that doesn't fill the screen (4:3 on 16:9) shows black bars around it, as in PowerPoint's slide show.
      if (offX > 1 || offY > 1) {
        if (slide.bg !== '#000000' || !elements.length) elements.unshift({ id: uid(), type: 'shape', ...slideBox, fill: slide.bg.startsWith('#') ? slide.bg.slice(0, 7) : '#ffffff', fillAlpha: 1, radius: 0, opacity: 1, morphKey: 'bg:fill',
          ...(slide.bg.startsWith('#') ? {} : { grad: lastBgGrad }) });
        slide.bg = '#000000';
      }

      // Fonts: "+mn-lt" etc. name the theme's fonts; complex scripts (Gujarati, Hindi…) use the theme's font for that script.
      const themeFont = tf => {
        const m = /^\+(mn|mj)-(lt|ea|cs)$/.exec(tf || ''); if (!m) return tf;
        const set = theme[m[1]]; return set[{ lt: 'latin', ea: 'ea', cs: 'cs' }[m[2]]] || set.latin;
      };
      const toBox = (T, xfrm) => {
        const off = kid(xfrm, 'off'), ext = kid(xfrm, 'ext');
        const x = T.tx + num(off?.getAttribute('x')) * T.sx, y = T.ty + num(off?.getAttribute('y')) * T.sy;
        const w = num(ext?.getAttribute('cx')) * T.sx, hh = num(ext?.getAttribute('cy')) * T.sy;
        return { x: offX + x * s, y: offY + y * s, w: w * s, h: hh * s, rot: num(xfrm.getAttribute('rot')) / 60000, flipH: xfrm.getAttribute('flipH') === '1', flipV: xfrm.getAttribute('flipV') === '1' };
      };

      // ----- Text -----
      // Formatting is looked up in order: the run, the paragraph, the shape's list styles, its layout and master
      // placeholders, the shape's theme font reference, then the master's text styles and the presentation default.
      const readText = (txBody, { early = [], late = [], fontRef = null, bodySrc = [] } = {}) => {
        const bodyPrs = [kid(txBody, 'bodyPr'), ...bodySrc].filter(Boolean);
        const bodyAttr = n => { for (const bp of bodyPrs) { const v = bp.getAttribute(n); if (v != null) return v; } return null; };
        const autofit = bodyPrs.map(bp => kid(bp, 'normAutofit')).find(Boolean);
        const scale = num(autofit?.getAttribute('fontScale'), 1e5) / 1e5, lnRed = num(autofit?.getAttribute('lnSpcReduction')) / 1e5;
        const paras = [], counters = {};
        for (const p of kidsOf(txBody, 'p')) {
          const pPr = kid(p, 'pPr'), lvl = num(pPr?.getAttribute('lvl'));
          const eL = early.map(L => kid(L, `lvl${lvl + 1}pPr`)).filter(Boolean), lL = late.map(L => kid(L, `lvl${lvl + 1}pPr`)).filter(Boolean);
          const pChain = [pPr, ...eL, ...lL].filter(Boolean);
          const pa = n => { for (const c of pChain) { const v = c.getAttribute(n); if (v != null) return v; } return null; };
          const pk = (...ns) => { for (const c of pChain) { const v = [...c.children].find(x => ns.includes(x.localName)); if (v) return v; } return null; };
          const runStyle = (rPr, t) => {
            // The paragraph's own default (Keynote saves all formatting there) counts too, as PowerPoint draws it.
            const ch = [rPr, pPr && kid(pPr, 'defRPr'), ...eL.map(x => kid(x, 'defRPr'))].filter(Boolean), late2 = lL.map(x => kid(x, 'defRPr')).filter(Boolean);
            const all = [...ch, 'FR', ...late2];
            const ra = n => { for (const c of all) { if (c === 'FR') continue; const v = c.getAttribute(n); if (v != null) return v; } return null; };
            const rk = n => { for (const c of all) { if (c === 'FR') continue; const v = kid(c, n); if (v) return v; } return null; };
            let color = null, font = null, csFont = null;
            for (const c of all) {
              if (c === 'FR') { if (fontRef?.color) { color = fontRef.color; break; } continue; }
              const f = [...c.children].find(x => /^(solidFill|gradFill|noFill)$/.test(x.localName));
              if (f) { const v = fillNode(f, ctx, fontRef?.color); color = v === null ? { hex: '#000000', alpha: 0 } : v; break; }
            }
            for (const c of all) {
              if (c === 'FR') { if (fontRef?.font) { font = fontRef.font; break; } continue; }
              const v = kid(c, 'latin')?.getAttribute('typeface'); if (v) { font = v; break; }
            }
            for (const c of all) { if (c === 'FR') continue; const v = kid(c, 'cs')?.getAttribute('typeface') || kid(c, 'ea')?.getAttribute('typeface'); if (v) { csFont = v; break; } }
            font = themeFont(font) || theme.mn.latin || 'Calibri';
            csFont = themeFont(csFont) || null;
            if (COMPLEX_SCRIPT.test(t) && !csFont) { const sc = /[઀-૿]/.test(t) ? 'Gujr' : /[ऀ-ॿ]/.test(t) ? 'Deva' : null; csFont = sc && (theme.mn.scripts[sc] || null); }
            const px = num(ra('sz'), 1800) / 100 * pxPerPt * scale;
            const yes = v => v === '1' || v === 'true';
            const eff = rk('effectLst'), sh = eff && shadowOf(eff, ctx, s);
            const ln = rk('ln'), lnc = ln && !kid(ln, 'noFill') && colorOf(kid(ln, 'solidFill'), ctx);
            const hl = rk('highlight');
            const r = { t, f: font, px };
            if (csFont && csFont !== font) r.f2 = csFont;
            if (yes(ra('b'))) r.b = true;
            if (yes(ra('i'))) r.i = true;
            const u = ra('u'); if (u && u !== 'none') r.u = true;
            const st = ra('strike'); if (st && st !== 'noStrike') r.st = true;
            const cap = ra('cap'); if (cap && cap !== 'none') r.cap = cap;
            const spc = num(ra('spc')); if (spc) r.spPx = spc / 100 * pxPerPt * scale;
            const bl = num(ra('baseline')); if (bl) r.bl = bl / 1000;
            if (color) r.c = cssColor(color.grad ? color.grad.first : color) || undefined, r.hex = (color.grad ? color.grad.first : color)?.hex;
            if (hl) r.hl = cssColor(colorOf(hl, ctx));
            if (sh) r.sh = `${sh.dx}px ${sh.dy}px ${sh.blur * 2}px ${sh.color}`;
            if (lnc && num(ln.getAttribute('w'))) r.ol = `${Math.max(0.5, num(ln.getAttribute('w')) * s)}px ${lnc.hex}`;
            return r;
          };
          const runs = [];
          for (const r of p.children) {
            if (r.localName === 'r' || r.localName === 'fld') {
              // Fields: the slide number is filled in (PowerPoint saves a placeholder such as ‹#›).
              let t = kid(r, 't')?.textContent || '';
              if (r.localName === 'fld' && /^slidenum$/i.test(r.getAttribute('type') || '')) t = String(si + 1);
              if (t) runs.push(runStyle(kid(r, 'rPr'), t));
            }
            else if (r.localName === 'br') runs.push(runStyle(kid(r, 'rPr'), '\n'));
          }
          const endPx = runStyle(kid(p, 'endParaRPr'), '').px;
          const para = { runs, endPx, a: { ctr: 'center', r: 'right', just: 'justify', dist: 'justify' }[pa('algn')] || 'left' };
          const firstPx = runs.find(r => r.t.trim())?.px || endPx;
          const ml = num(pa('marL')) * s, ind = num(pa('indent')) * s;
          if (ml) para.mlPx = ml; if (ind) para.indPx = ind;
          const lnSpc = pk('lnSpc'), sp = (node, base) => { const pct = at(node, 'spcPct'), pts = at(node, 'spcPts'); return pts ? num(pts.getAttribute('val')) / 100 * pxPerPt * scale : pct ? num(pct.getAttribute('val')) / 1e5 * base : 0; };
          if (at(lnSpc, 'spcPts')) para.lhPxAbs = num(at(lnSpc, 'spcPts').getAttribute('val')) / 100 * pxPerPt * scale;
          else para.lh = Math.max(0.1, (lnSpc ? num(at(lnSpc, 'spcPct')?.getAttribute('val'), 1e5) / 1e5 : 1) - lnRed);
          const sb = sp(pk('spcBef'), firstPx * 1.2), sa = sp(pk('spcAft'), firstPx * 1.2);
          if (sb) para.sbPx = sb; if (sa) para.saPx = sa;
          if (runs.some(r => r.t.includes('\t'))) para.tabPx = num(pa('defTabSz'), 914400) * s;
          const bu = pk('buNone', 'buChar', 'buAutoNum', 'buBlip');
          if (bu && bu.localName !== 'buNone' && runs.some(r => r.t.trim())) {
            let t = '•';
            if (bu.localName === 'buChar') t = bu.getAttribute('char') || '•';
            else if (bu.localName === 'buAutoNum') { const key = lvl + ':' + bu.getAttribute('type'); counters[key] = (counters[key] ?? num(bu.getAttribute('startAt'), 1) - 1) + 1; t = autoNum(bu.getAttribute('type'), counters[key]); }
            const bf = pk('buFont', 'buFontTx'), bc = pk('buClr', 'buClrTx'), bs = pk('buSzPct', 'buSzPts', 'buSzTx');
            para.bu = { t };
            if (bf?.localName === 'buFont') para.bu.f = themeFont(bf.getAttribute('typeface'));
            if (bc?.localName === 'buClr') para.bu.c = cssColor(colorOf(bc, ctx));
            if (bs?.localName === 'buSzPct') para.bu.s = num(bs.getAttribute('val'), 1e5) / 1e5;
          } else for (const k of Object.keys(counters)) if (+k.split(':')[0] >= lvl) delete counters[k];
          paras.push(para);
        }
        const ins = (n, d) => num(bodyAttr(n), d) * s;
        return { paras, pad: [ins('tIns', 45720), ins('rIns', 91440), ins('bIns', 45720), ins('lIns', 91440)], anchor: bodyAttr('anchor'), wrap: bodyAttr('wrap'), vert: bodyAttr('vert'), cols: num(bodyAttr('numCol'), 1), colGap: ins('spcCol', 0) };
      };
      // A text element from a text body (paras in em of the box's base size, so resizing and "Fit" keep proportions).
      const textEl = (txBody, box, opts) => {
        const tb = readText(txBody, opts);
        const text = tb.paras.map(p => p.runs.map(r => r.t).join('')).join('\n');
        if (!text.trim()) return null;
        const first = tb.paras.flatMap(p => p.runs).find(r => r.t.trim());
        const k = Math.max(1, first.px);
        const em = v => Math.round(v / k * 10000) / 10000;
        const paras = tb.paras.map(p => {
          const o = { a: p.a, runs: p.runs.map(r => {
            const q = { t: r.t, f: r.f, s: em(r.px) };
            for (const key of ['f2', 'b', 'i', 'u', 'st', 'cap', 'bl', 'c', 'hl', 'sh', 'ol']) if (r[key] != null) q[key] = r[key];
            if (r.spPx) q.sp = em(r.spPx);
            return q;
          }) };
          if (!p.runs.length) o.es = em(p.endPx);
          if (p.mlPx) o.ml = em(p.mlPx); if (p.indPx) o.ind = em(p.indPx);
          if (p.lhPxAbs) o.lhPx = em(p.lhPxAbs); else if (p.lh !== 1) o.lh = Math.round(p.lh * 1000) / 1000;
          if (p.sbPx) o.sb = em(p.sbPx); if (p.saPx) o.sa = em(p.saPx);
          if (p.tabPx) o.tab = em(p.tabPx);
          if (p.bu) o.bu = p.bu;
          return o;
        });
        const el = textElFromTheme(text, baseTheme({
          font: fontFace(first.f).family, size: Math.round(k * 100) / 100, color: first.hex || '#000000', bold: !!first.b, italic: !!first.i, uppercase: false,
          align: paras[0].a === 'justify' ? 'left' : paras[0].a, valign: { ctr: 'middle', b: 'bottom' }[tb.anchor] || 'top', lineHeight: 1.2, shadow: false,
        }));
        Object.assign(el, { x: Math.round(box.x), y: Math.round(box.y), w: Math.max(4, Math.round(box.w)), h: Math.max(4, Math.round(box.h)),
          pad: tb.pad.map(v => Math.round(v * 10) / 10), padding: Math.round(tb.pad[3]), autofit: false, tracking: 0, paras, rich: true });
        if (tb.wrap === 'none') el.nowrap = true;
        if (tb.cols > 1) { el.cols = tb.cols; el.colGap = Math.round(tb.colGap); }
        if (box.rot) el.rot = box.rot;
        if (tb.vert === 'vert') el.rot = (el.rot || 0) + 90; else if (tb.vert === 'vert270') el.rot = (el.rot || 0) - 90;
        if (el.rot && /^vert/.test(tb.vert || '')) { const cxm = el.x + el.w / 2, cym = el.y + el.h / 2; [el.w, el.h] = [el.h, el.w]; el.x = Math.round(cxm - el.w / 2); el.y = Math.round(cym - el.h / 2); }
        let ln = 0; const ranges = {};
        kidsOf(txBody, 'p').forEach((_, pi) => { const n = 1 + (paras[pi].runs.map(r => r.t).join('').match(/\n/g) || []).length; ranges[pi] = [ln, ln + n - 1]; ln += n; });
        el._paras = ranges;
        return el;
      };
      const lstOf = sp => kid(kid(sp, 'txBody'), 'lstStyle');
      const catOf = ph => (!ph ? 'otherStyle' : /title/i.test(ph.type) ? 'titleStyle' : /^(body|subTitle|obj)$/.test(ph.type) || !/^(dt|ftr|sldNum)$/.test(ph.type) ? 'bodyStyle' : 'otherStyle');
      const fontRefOf = node => {
        const fr = at(node, 'style', 'fontRef'); if (!fr) return null;
        const idx = fr.getAttribute('idx');
        return { font: idx === 'major' ? theme.mj.latin : idx === 'minor' ? theme.mn.latin : null, color: colorOf(fr, ctx) };
      };

      // ----- Outlines and effects -----
      const lineOf = (spPr, node) => {
        let ln = kid(spPr, 'ln');
        const ref = styleRef(at(node, 'style', 'lnRef'), theme.lns, ctx);
        const base = ref?.node;
        if (!ln && !base) return null;
        const pick = n => (ln && kid(ln, n)) || (base && kid(base, n));
        if ((ln && kid(ln, 'noFill')) || (!ln && kid(base, 'noFill'))) return null;
        const fillEl = (ln && [...ln.children].find(c => /^(solidFill|gradFill)$/.test(c.localName))) || (base && [...base.children].find(c => /^(solidFill|gradFill)$/.test(c.localName)));
        if (!fillEl) return null;
        const f = fillNode(fillEl, ctx, ref?.ph);
        if (!f) return null;
        const c = f.grad ? f.grad.first : f;
        const w = num(ln?.getAttribute('w') ?? base?.getAttribute('w'), 9525) * s;
        const dash = pick('prstDash')?.getAttribute('val');
        return { hex: c.hex, alpha: c.alpha ?? 1, w: Math.max(0.75, Math.round(w * 10) / 10), dash: dash && dash !== 'solid' ? ({ dot: [1, 1], sysDot: [1, 1], sysDash: [3, 1], dash: [4, 3], lgDash: [8, 3], dashDot: [4, 3, 1, 3] }[dash] || [4, 3]) : null };
      };
      const effectOf = (spPr, node) => {
        const own = kid(spPr, 'effectLst');
        if (own) return own;
        const ref = styleRef(at(node, 'style', 'effectRef'), theme.effects, ctx);
        return ref?.node || null;
      };

      // spMap: PowerPoint shape id → ids of the elements made from it (a group maps to all of its children).
      const vinfo = slideVideoInfo(sld);
      const spMap = {}, sidName = {};
      const walk = async (tree, T, rs, onlyArtwork, keyPre = '') => {
        for (const n of tree ? tree.children : []) {
          const start = elements.length;
          const sid = await walkOne(n, T, rs, onlyArtwork, keyPre);
          const made = elements.slice(start);
          made.forEach((e, i) => {
            if (!onlyArtwork && sid) (spMap[sid] ||= []).push(e.id);
            // Morph pairs objects across slides by name; one shape can become several elements (fill, text, cells).
            if (!e.morphKey && sid && sidName[sid] != null) e.morphKey = (onlyArtwork ? 'master:' : '') + keyPre + sidName[sid] + ':' + e.type + (made.filter(x => x.type === e.type).indexOf(e) || '');
          });
        }
      };
      const walkOne = async (n, T, rs, onlyArtwork, keyPre) => {
        let node = n;
        if (n.localName === 'AlternateContent') node = kid(n, 'Fallback')?.firstElementChild || kid(n, 'Choice')?.firstElementChild;
        if (!node || !/^(sp|pic|grpSp|graphicFrame|cxnSp)$/.test(node.localName)) return null;
        const nv = node.firstElementChild, cNvPr = kid(nv, 'cNvPr'), sid = cNvPr?.getAttribute('id');
        if (sid) sidName[sid] = cNvPr.getAttribute('name') || '';
        if (cNvPr?.getAttribute('hidden') === '1') return sid;
        const ph = phOf(node);
        if (onlyArtwork && ph) return sid;
        if (node.localName === 'grpSp') {
          const xf = at(node, 'grpSpPr', 'xfrm');
          if (!xf) { await walk(node, T, rs, onlyArtwork, keyPre); return sid; }
          const g = k => num(kid(xf, k.split('.')[0])?.getAttribute(k.split('.')[1]));
          const fx = g('chExt.cx') ? g('ext.cx') / g('chExt.cx') : 1, fy = g('chExt.cy') ? g('ext.cy') / g('chExt.cy') : 1;
          await walk(node, { sx: T.sx * fx, sy: T.sy * fy, tx: T.tx + T.sx * (g('off.x') - g('chOff.x') * fx), ty: T.ty + T.sy * (g('off.y') - g('chOff.y') * fy) }, rs, onlyArtwork, keyPre);
          return sid;
        }
        const spPr = kid(node, 'spPr');
        const lph = ph && !onlyArtwork ? findPh(trees.layout, ph, true) : null;
        const mph = ph && !onlyArtwork ? findPh(trees.master, ph, false) : null;
        const xfrm = node.localName === 'graphicFrame' ? kid(node, 'xfrm') : (kid(spPr, 'xfrm') || kid(kid(lph, 'spPr'), 'xfrm') || kid(kid(mph, 'spPr'), 'xfrm'));
        if (!xfrm) return sid;
        const box = toBox(ph && !kid(spPr, 'xfrm') && node.localName !== 'graphicFrame' ? { sx: 1, sy: 1, tx: 0, ty: 0 } : T, xfrm);
        const geoSrc = kid(spPr, 'prstGeom') || kid(spPr, 'custGeom') ? spPr : kid(lph, 'spPr') || kid(mph, 'spPr') || spPr;
        const geom = geomOf(geoSrc, box.w, box.h);
        const effects = effectOf(spPr, node), shadow = effects && shadowOf(effects, ctx, s);
        const common = () => {
          const o = {};
          if (box.rot) o.rot = Math.round(box.rot * 100) / 100;
          if (box.flipH) o.flipH = true; if (box.flipV) o.flipV = true;
          if (shadow) o.dropShadow = dropCss(shadow);
          return o;
        };

        // Videos: the file inside the presentation plays in Lumen; its picture is the still shown until it plays.
        const nvPr = node.localName === 'pic' ? at(node, 'nvPicPr', 'nvPr') : null;
        const vf = nvPr && (kid(nvPr, 'videoFile') || kid(nvPr, 'quickTimeFile'));
        if (vf) {
          const p14 = [...nvPr.getElementsByTagNameNS('*', 'media')].find(x => x.localName === 'media');
          const target = (p14 && rs[p14.getAttributeNS(NS_R, 'embed')]?.target) || rs[vf.getAttributeNS(NS_R, 'link')]?.target;
          const bf0 = kid(node, 'blipFill'), pic = bf0 ? await picOf(bf0, rs, ctx) : null;
          const ref = target ? await storeVideo(target) : null;
          if (!ref) { onlineVideos++; if (pic) elements.push(imageEl(box, pic.id, { ...common(), name: 'Online video (picture only)' })); return sid; }
          const trim = p14 && [...p14.getElementsByTagNameNS('*', 'trim')][0];
          const vi = vinfo[sid] || {};
          const ve = { id: uid(), type: 'video', x: Math.round(box.x), y: Math.round(box.y), w: Math.max(1, Math.round(box.w)), h: Math.max(1, Math.round(box.h)), opacity: 1,
            video: ref, poster: pic?.id || null, name: (cNvPr?.getAttribute('name') || 'Video').replace(/^Online Media \d+$/, 'Video'),
            auto: !!vi.auto, loop: !!vi.loop, vol: vi.vol ?? 1, mute: !!vi.mute, hideStopped: !!vi.hide, ...common() };
          if (trim) { const st = num(trim.getAttribute('st')), en = num(trim.getAttribute('end')); if (st) ve.trimSt = st / 1000; if (en) ve.trimEnd = en / 1000; }
          if (geom.kind === 'round') ve.radius = Math.round(geom.r * 10) / 10; else if (geom.kind === 'ellipse') ve.ellipse = true;
          elements.push(ve);
          return sid;
        }
        // Pictures (and shapes filled with a picture)
        const bf = node.localName === 'pic' ? kid(node, 'blipFill') : kid(spPr, 'blipFill');
        if (bf) {
          const pic = await picOf(bf, rs, ctx);
          if (!pic) { skipped++; return sid; }
          const extra = { ...common(), opacity: pic.opacity };
          if (geom.kind === 'round') extra.radius = Math.round(geom.r * 10) / 10; else if (geom.kind === 'ellipse') extra.ellipse = true;
          if (pic.tile) extra.fit = 'cover';
          elements.push(imageEl(box, pic.id, extra));
          return sid;
        }
        if (node.localName === 'graphicFrame') {
          const gd = at(node, 'graphic', 'graphicData'), uri = gd?.getAttribute('uri') || '';
          if (/table/.test(uri)) { await tableEls(kid(gd, 'tbl'), box, keyPre + (sidName[sid] || 'table')); return sid; }
          if (/diagram/.test(uri)) {
            // SmartArt: PowerPoint saves a drawn copy of the diagram as ordinary shapes; place those.
            const dm = [...gd.getElementsByTagNameNS('*', 'relIds')][0]?.getAttributeNS(NS_R, 'dm');
            const dataPart = dm && rs[dm]?.target, dataDoc = dataPart && (await xml(dataPart))?.documentElement;
            const ext = dataDoc && [...dataDoc.getElementsByTagNameNS('*', 'dataModelExt')][0];
            const drawPart = (ext && rs[ext.getAttribute('relId')]?.target) || relOfType(rs, '/diagramDrawing');
            const draw = drawPart && (await xml(drawPart))?.documentElement;
            const tree = draw && [...draw.getElementsByTagNameNS('*', 'spTree')][0];
            if (tree) { const off = kid(xfrm, 'off'); await walk(tree, { sx: T.sx, sy: T.sy, tx: T.tx + num(off?.getAttribute('x')) * T.sx, ty: T.ty + num(off?.getAttribute('y')) * T.sy }, await rels(drawPart), onlyArtwork, keyPre + (sidName[sid] || 'smartart') + '/'); }
            else skipped++;
            return sid;
          }
          if (/chart/.test(uri)) charts++; else skipped++;
          return sid;
        }

        // Shapes, lines and text boxes
        let fill = fillOf(spPr, ctx);
        if (fill === undefined) {
          const ref = styleRef(at(node, 'style', 'fillRef'), theme.fills, ctx);
          fill = ref ? fillNode(ref.node, ctx, ref.ph) : null;
          if (fill === undefined) fill = null;
        }
        if (fill?.blip) fill = null;
        const line = lineOf(spPr, node);
        const isLine = node.localName === 'cxnSp' || geom.open;
        const txBody = kid(node, 'txBody');
        if (isLine) {
          if (!line) return sid;
          const w = Math.max(1, box.w), hh = Math.max(1, box.h);
          let d = geom.kind === 'path' ? geom.d : `M0 0 L${w} ${hh}`;
          elements.push({ id: uid(), type: 'shape', x: Math.round(box.x), y: Math.round(box.y), w: Math.round(w), h: Math.round(hh), pw: w, ph: hh, path: d, fill: '#000000', fillAlpha: 0, borderW: line.w, borderC: hexA(line.hex, line.alpha), dash: line.dash, radius: 0, opacity: 1, ...common() });
          return sid;
        }
        if (fill || line) {
          const sh = { id: uid(), type: 'shape', x: Math.round(box.x), y: Math.round(box.y), w: Math.max(1, Math.round(box.w)), h: Math.max(1, Math.round(box.h)), fill: fill ? fill.hex : '#000000', fillAlpha: fill ? fill.alpha ?? 1 : 0, radius: 0, opacity: 1, ...common() };
          if (fill?.grad) sh.grad = fill.grad;
          if (line) Object.assign(sh, { borderW: line.w, borderC: hexA(line.hex, line.alpha), dash: line.dash });
          if (geom.kind === 'round') sh.radius = Math.round(geom.r * 10) / 10;
          else if (geom.kind === 'ellipse') sh.ellipse = true;
          else if (geom.kind === 'path') Object.assign(sh, { path: geom.d, pw: box.w, ph: box.h });
          elements.push(sh);
        }
        if (txBody) {
          const phLists = [lstOf(lph), lstOf(mph)].filter(Boolean);
          const late = ph ? [kid(txStyles, catOf(ph)), defaultTextStyle] : [defaultTextStyle, kid(txStyles, 'otherStyle')];
          const txBox = kid(node, 'txXfrm') ? toBox(T, kid(node, 'txXfrm')) : box;
          const te = textEl(txBody, txBox, { early: [kid(txBody, 'lstStyle'), ...phLists], late: late.filter(Boolean), fontRef: fontRefOf(node),
            bodySrc: [kid(kid(lph, 'txBody'), 'bodyPr'), kid(kid(mph, 'txBody'), 'bodyPr')].filter(Boolean) });
          if (te) {
            // A text box's own shadow (no fill) falls on its letters, as in PowerPoint.
            if (shadow && !fill && !line) te.dropShadow = dropCss(shadow);
            if (box.flipH || box.flipV) { /* PowerPoint never mirrors text */ }
            elements.push(te);
          }
        }
        return sid;
      };
      // Tables: each cell becomes its fill and border plus its text, so it looks the same and can still be edited.
      const tableEls = async (tbl, box, name) => {
        if (!tbl) return;
        const cols = kidsOf(kid(tbl, 'tblGrid'), 'gridCol').map(c => num(c.getAttribute('w')) * s);
        const rows = kidsOf(tbl, 'tr');
        const tblPr = kid(tbl, 'tblPr'), flag = n => tblPr?.getAttribute(n) === '1';
        const styleId = kid(tblPr, 'tableStyleId')?.textContent;
        const tstyle = tableStyles && [...tableStyles.children].find(t => t.getAttribute('styleId') === styleId);
        const part = n => kid(tstyle, n);
        const partFill = n => { const p = part(n); const f = p && at(p, 'tcStyle', 'fill'); return f ? fillOf(f, ctx) : undefined; };
        const partText = n => { const p = part(n), t = p && kid(p, 'tcTxStyle'); return t ? { color: colorOf(t, ctx), bold: t.getAttribute('b') === 'on' } : null; };
        let y = box.y;
        rows.forEach((tr, ri) => {
          const rh = num(tr.getAttribute('h')) * s;
          let x = box.x;
          kidsOf(tr, 'tc').forEach((tc, ci) => {
            const span = num(tc.getAttribute('gridSpan'), 1), vspan = num(tc.getAttribute('rowSpan'), 1);
            const w = cols.slice(ci, ci + span).reduce((a, v) => a + v, 0) || cols[ci] || 0;
            let hgt = rh; for (let k = 1; k < vspan; k++) hgt += num(rows[ri + k]?.getAttribute('h')) * s;
            if (tc.getAttribute('hMerge') === '1' || tc.getAttribute('vMerge') === '1') { x += cols[ci] || 0; return; }
            const tcPr = kid(tc, 'tcPr');
            const region = ri === 0 && flag('firstRow') ? 'firstRow' : ri === rows.length - 1 && flag('lastRow') ? 'lastRow' : ci === 0 && flag('firstCol') ? 'firstCol' : flag('bandRow') && (ri - (flag('firstRow') ? 1 : 0)) % 2 === 0 ? 'band1H' : null;
            let f = fillOf(tcPr, ctx);
            if (f === undefined) f = (region && partFill(region)) ?? partFill('wholeTbl') ?? null;
            const tx = (region && partText(region)) || partText('wholeTbl');
            const cell = { id: uid(), type: 'shape', x: Math.round(x), y: Math.round(y), w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(hgt)), fill: f?.hex || '#000000', fillAlpha: f ? f.alpha ?? 1 : 0, radius: 0, opacity: 1, morphKey: `${name}:cell${ri}.${ci}` };
            const bd = kid(tcPr, 'lnB') || kid(tcPr, 'lnT');
            const bc = bd && !kid(bd, 'noFill') && colorOf(kid(bd, 'solidFill'), ctx);
            if (bc) Object.assign(cell, { borderW: Math.max(0.75, num(bd.getAttribute('w'), 12700) * s), borderC: bc.hex });
            if (f || bc) elements.push(cell);
            const txBody = kid(tc, 'txBody');
            const insets = ['marT', 'marR', 'marB', 'marL'].map((k, i) => num(tcPr?.getAttribute(k), i % 2 ? 91440 : 45720) * s);
            const te = txBody && textEl(txBody, { x, y, w, h: hgt }, { early: [kid(txBody, 'lstStyle')], late: [defaultTextStyle, kid(txStyles, 'otherStyle')].filter(Boolean),
              fontRef: tx ? { color: tx.color } : null });
            if (te) {
              te.pad = insets.map(v => Math.round(v * 10) / 10);
              te.valign = { ctr: 'middle', b: 'bottom' }[tcPr?.getAttribute('anchor')] || 'top';
              if (tx?.bold) te.paras.forEach(p => p.runs.forEach(r => (r.b ??= true)));
              te.morphKey = `${name}:text${ri}.${ci}`;
              elements.push(te);
            }
            x += w;
          });
          y += rh;
        });
      };

      const I0 = { sx: 1, sy: 1, tx: 0, ty: 0 };
      const showMaster = sld.getAttribute('showMasterSp') !== '0';
      if (showMaster && layout?.getAttribute('showMasterSp') !== '0') await walk(trees.master, I0, mRels, true);
      if (showMaster) await walk(trees.layout, I0, lRels, true);
      await walk(trees.slide, I0, sRels, false);
      Object.assign(slide, pptTransition(sld));
      const anim = pptBuilds(sld, spMap, elements);
      if (anim.builds.length) slide.builds = anim.builds;
      unsupportedFx += anim.skipped;
      elements.forEach(e => delete e._paras);

      const notesPart = relOfType(sRels, '/notesSlide');
      const notes = notesPart && (await xml(notesPart))?.documentElement;
      if (notes) {
        const body = [...notes.getElementsByTagNameNS('*', 'sp')].find(sp => phOf(sp)?.type === 'body');
        if (body) slide.notes = kidsOf(kid(body, 'txBody'), 'p').map(p => [...p.getElementsByTagNameNS('*', 't')].map(t => t.textContent).join('')).join('\n').trim();
      }
      slides.push(slide);
    }
    // Fonts the deck uses that this Mac doesn't have: free ones are downloaded once (and then work offline).
    if (window.lumen?.ensureFonts) {
      const missing = [...new Set(slides.flatMap(sl => fontsOf(sl.elements)))].filter(f => !fontInstalled(f));
      if (missing.length) {
        b.set('Getting fonts for ' + file.name + '…');
        const added = await Promise.race([lumen.ensureFonts(missing).catch(() => 0), new Promise(r => setTimeout(() => r(0), 20000))]);
        if (added) { reloadWebFonts(); bc.postMessage({ type: 'fonts' }); await new Promise(r => setTimeout(r, 300)); await document.fonts.ready; }
      }
    }
    const p = opts.into ? replaceSlides(opts.into, slides) : addImportedPres(baseName(file), slides, 'PowerPoint');
    if (opts.source) { p.source = { path: opts.source, mtime: opts.mtime || Date.now() }; commit(); }
    if (onlineVideos) setTimeout(() => toast(`${onlineVideos} online video${onlineVideos > 1 ? 's' : ''} (YouTube links) can’t play offline — ${onlineVideos > 1 ? 'they show' : 'it shows'} as a picture. Download ${onlineVideos > 1 ? 'them' : 'it'} with the YouTube button instead.`), 4500);
    // Videos in formats the player can't decode (WMV, AVI, ProRes…) are converted once, in the background.
    for (const ref of newVideos) if (ref.file) {
      const m = { id: uid(), file: ref.file, type: 'video', name: ref.file };
      prepareVideo(m).then(() => { if (m.file !== ref.file) { const old = ref.file; for (const s of slides) for (const e of s.elements) if (e.type === 'video' && e.video.file === old) e.video.file = m.file; ref.file = m.file; commit(); broadcast(); } });
    }
    const nb = slides.reduce((n, x) => n + (x.builds?.length || 0), 0), nt = slides.filter(x => x.transition).length;
    toast(`${opts.into ? 'Refreshed' : 'Imported'} ${slides.length} slides from ${file.name}` + (nt || nb ? ` with ${nt} transition${nt === 1 ? '' : 's'} and ${nb} animation${nb === 1 ? '' : 's'}` : '')
      + (charts ? ` · ${charts} chart${charts > 1 ? 's' : ''} can't be shown yet (paste ${charts > 1 ? 'them' : 'it'} into PowerPoint as a picture first)` : '')
      + (skipped ? ` · ${skipped} item${skipped > 1 ? 's' : ''} could not be converted` : ''));
    if (unsupportedFx) setTimeout(() => toast(`${unsupportedFx} motion-path or media animation${unsupportedFx > 1 ? 's were' : ' was'} skipped`), 2300);
    return p;
  } finally { b.done(); }
}
