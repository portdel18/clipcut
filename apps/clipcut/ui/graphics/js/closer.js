/* Clip Studio · Closers tool (end-of-video logo animations)
   Classic script (not an ES module) so index.html still works when opened straight from disk.
   Shared helpers live on window.CS; each tool registers itself in CS.tools.

   A closer is a logo and up to two lines of text. clLayout places them for the logo's role (in the middle with the
   message under it, beside the message, small in a corner, or as a faint watermark behind the message) and gives
   the point the animation centers on (focus) and the line it can split from (divider). clTimeline gives each part's
   window for the chosen style; clDraw (shared by preview and export) draws the background, the parts and the style's
   shapes (rings, panels, stripes, a line, an iris), then the ending: fade to black, the animation in reverse, or a
   hold. The logo the person adds is never stored; without one a sample mark stands in. */
(() => {
'use strict';
const {
  $, clamp, lerp, EASE, easeOutBack, fmtSec, slug, clone, store, toast, loadImageFile,
  FRAMES, dims, resync, saveSoon, bindRange, bindColor, bindCheck, bindSeg, bindText, bindSelect,
  buildOutputPanel, buildPresetPanel, makePlayer, fitViewer, drawGuides, runRender, renderBoth, saveStill, hosted,
} = window.CS;

const FONTS = {
  'Montserrat': 'Montserrat, Arial, sans-serif',
  'Inter': 'Inter, Arial, sans-serif',
  'Libre Franklin': '"Libre Franklin", Arial, sans-serif',
  'Oswald': 'Oswald, "Arial Narrow", sans-serif',
  'Bebas Neue': '"Bebas Neue", Oswald, "Arial Narrow", sans-serif',
  'Playfair Display': '"Playfair Display", Georgia, serif',
  'Source Serif 4': '"Source Serif 4", Georgia, serif',
};
const GREEN = '#00B140';
const STYLES = ['reveal', 'wipe', 'iris', 'split', 'stripes', 'type'];
const STYLE_NAMES = { reveal: 'logo reveal', wipe: 'panel wipe', iris: 'iris', split: 'split line', stripes: 'stripes', type: 'type on' };
const ROLES = ['center', 'beside', 'corner', 'watermark'];
const CORNERS = ['tl', 'tr', 'bl', 'br'];
const ENDS = ['black', 'out', 'hold'];
const CL_DEFAULT = {
  style: 'reveal', logoAt: 'center', corner: 'br',
  line1: 'Thanks for watching', line2: 'Follow The Daily Ledger for more', caps1: false,
  font: 'Montserrat', size: 1, logoSize: 1, tint: false, tintColor: '#FFFFFF',
  bgMode: 'gradient', bg: '#0F1216', bg2: '#1D2A44', text: '#FFFFFF', accent: '#F4C443',
  delay: 0.2, inDur: 1.4, hold: 2.5, end: 'black', outDur: 0.8, soundVol: 1,
  out: { aspect: '16:9', quality: '1080', fps: 30, format: 'mp4' },
};
const CL_PRESET_KEYS = ['style', 'logoAt', 'corner', 'caps1', 'font', 'size', 'logoSize', 'tint', 'tintColor', 'bgMode', 'bg', 'bg2', 'text', 'accent', 'delay', 'inDur', 'hold', 'end', 'outDur', 'soundVol', 'out'];
const CL_BUILTINS = {
  'Logo reveal': { style: 'reveal', logoAt: 'center', font: 'Montserrat', bgMode: 'gradient', bg: '#0F1216', bg2: '#1D2A44', text: '#FFFFFF', accent: '#F4C443', inDur: 1.4, hold: 2.5, end: 'black', outDur: 0.8 },
  'Panel wipe': { style: 'wipe', logoAt: 'beside', font: 'Libre Franklin', bgMode: 'solid', bg: '#FFFFFF', bg2: '#1D2A44', text: '#111418', accent: '#C8102E', inDur: 1.2, hold: 2.5, end: 'out', outDur: 0.9 },
  'Iris out': { style: 'iris', logoAt: 'center', font: 'Playfair Display', bgMode: 'gradient', bg: '#111111', bg2: '#3A3328', text: '#F5EFE3', accent: '#E8B04B', inDur: 1.2, hold: 2.5, end: 'out', outDur: 1 },
  'Split line': { style: 'split', logoAt: 'center', font: 'Inter', bgMode: 'solid', bg: '#0B0D10', text: '#FFFFFF', accent: '#4FC3F7', inDur: 1.4, hold: 2.5, end: 'black', outDur: 0.8 },
  'Corner sign-off': { style: 'type', logoAt: 'corner', corner: 'br', font: 'Oswald', caps1: true, bgMode: 'gradient', bg: '#101418', bg2: '#22303F', text: '#FFFFFF', accent: '#F4C443', inDur: 1.6, hold: 2.5, end: 'black', outDur: 0.8 },
  'Watermark stripes': { style: 'stripes', logoAt: 'watermark', font: 'Bebas Neue', bgMode: 'solid', bg: '#14110F', bg2: '#C8102E', text: '#FFFFFF', accent: '#F4C443', inDur: 1.3, hold: 2.5, end: 'black', outDur: 0.7 },
  'Vertical closer (9:16)': { style: 'reveal', logoAt: 'center', size: 1.1, logoSize: 1.1, out: { aspect: '9:16' } },
};

const cl = Object.assign(clone(CL_DEFAULT), store.get('cl', {}));
cl.out = Object.assign({}, CL_DEFAULT.out, cl.out || {});
if (!FRAMES[cl.out.aspect]) cl.out.aspect = '16:9';
if (!FONTS[cl.font]) cl.font = CL_DEFAULT.font;
if (!STYLES.includes(cl.style)) cl.style = 'reveal';
if (!ROLES.includes(cl.logoAt)) cl.logoAt = 'center';
if (!CORNERS.includes(cl.corner)) cl.corner = 'br';
if (!ENDS.includes(cl.end)) cl.end = 'black';

const toolCl = $('#tool-cl');
const clCanvas = $('#cl-canvas'), clGuides = $('#cl-guides'), clViewer = $('#cl-viewer'), clMonitor = $('#cl-monitor');
const mctx = document.createElement('canvas').getContext('2d');
let clL = null, clTL = null;
// the logo (an <img>, never stored) and the sound ({ name, buf, url, el }, never stored)
let logo = null, logoName = '', sound = null;

/* ---------- the logo: the person's own, tinted if asked, or a sample mark ---------- */
let sampleCache = { key: '', canvas: null }, tintCache = { key: '', canvas: null };
function sampleLogo() {
  const key = [cl.accent, cl.bg, cl.font].join('|');
  if (sampleCache.key === key) return sampleCache.canvas;
  const c = document.createElement('canvas'); c.width = c.height = 600;
  const g = c.getContext('2d');
  g.fillStyle = cl.accent; g.beginPath(); g.arc(300, 300, 290, 0, Math.PI * 2); g.fill();
  g.fillStyle = cl.bg; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `700 150px ${FONTS[cl.font]}`; g.fillText('LOGO', 300, 312);
  sampleCache = { key, canvas: c };
  return c;
}
/** The logo in one color (its own shape, the chosen color): for a dark logo on a dark background, or the reverse. */
function tintedLogo() {
  const key = [logo.src, cl.tintColor].join('|');
  if (tintCache.key === key) return tintCache.canvas;
  const s = Math.min(1, 2048 / Math.max(logo.naturalWidth, logo.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(logo.naturalWidth * s)); c.height = Math.max(1, Math.round(logo.naturalHeight * s));
  const g = c.getContext('2d');
  g.drawImage(logo, 0, 0, c.width, c.height);
  g.globalCompositeOperation = 'source-in'; g.fillStyle = cl.tintColor; g.fillRect(0, 0, c.width, c.height);
  tintCache = { key, canvas: c };
  return c;
}
function logoImage() { return !logo ? sampleLogo() : cl.tint ? tintedLogo() : logo; }
const sizeOf = img => [img.naturalWidth || img.width || 1, img.naturalHeight || img.height || 1];

/* ---------- layout ---------- */
function textW(str, font) { mctx.font = font; return mctx.measureText(str).width; }
/** One or two lines of text, each shrunk to fit maxW. Returns lines with their font size and width, and the block's
    size; positions are filled in by place(). */
function textBlock(l1, l2, s1, s2, maxW) {
  const stack = FONTS[cl.font], lines = [];
  const fit = (str, size, weight) => { const w = textW(str, `${weight} ${size}px ${stack}`); return w > maxW ? size * maxW / w : size; };
  if (l1) { const s = fit(l1, s1, 700); lines.push({ str: l1, size: s, font: `700 ${s}px ${stack}`, w: textW(l1, `700 ${s}px ${stack}`), k: 1 }); }
  if (l2) { const s = fit(l2, s2, 400); lines.push({ str: l2, size: s, font: `400 ${s}px ${stack}`, w: textW(l2, `400 ${s}px ${stack}`), k: 2, alpha: 0.86 }); }
  let h = 0;
  lines.forEach((ln, i) => { h += (i ? ln.size * 0.55 : 0) + ln.size * 1.05; });
  return { lines, w: Math.max(0, ...lines.map(l => l.w)), h };
}
/** Puts a block's lines at top y, anchored at x with the given alignment. */
function place(block, x, top, align) {
  let y = top;
  block.lines.forEach((ln, i) => {
    y += (i ? ln.size * 0.55 : 0);
    ln.base = y + ln.size * 0.82; ln.x = x; ln.align = align; ln.top = y; ln.bottom = y + ln.size * 1.05;
    y += ln.size * 1.05;
  });
}
function clLayout() {
  const [W, H] = FRAMES[cl.out.aspect];
  const minSide = Math.min(W, H), ls = cl.logoSize;
  const l1 = (cl.caps1 ? cl.line1.toUpperCase() : cl.line1).trim(), l2 = cl.line2.trim();
  const hasText = !!(l1 || l2);
  // Without a message the logo has nothing to sit beside, in the corner of, or behind: it goes in the middle
  const role = hasText ? cl.logoAt : 'center';
  const img = logoImage(), [iw, ih] = sizeOf(img);
  const fitLogo = (maxW, maxH) => { const s = Math.min(maxW / iw, maxH / ih); return { w: iw * s, h: ih * s }; };
  const maxTextW = W * 0.86;
  const build = k => {
    const u = minSide / 1080 * cl.size * k;
    let lg, block, logoBox, divider, focus, alpha = 1;
    if (role === 'center') {
      lg = fitLogo(minSide * 0.5 * ls * k, minSide * 0.32 * ls * k);
      block = textBlock(l1, l2, 64 * u, 34 * u, maxTextW);
      const gap = hasText ? 56 * u : 0, top = (H - lg.h - gap - block.h) / 2;
      logoBox = { x: (W - lg.w) / 2, y: top, ...lg };
      place(block, W / 2, top + lg.h + gap, 'center');
      block.lines.forEach(ln => { ln.side = 'b'; });
      divider = { dir: 'h', x: W / 2, y: top + lg.h + gap / 2, len: Math.max(lg.w, block.w) * 1.15 };
      logoBox.side = 'a';
      focus = { x: W / 2, y: top + lg.h / 2, r: Math.max(lg.w, lg.h) * 0.6 };
    } else if (role === 'beside') {
      lg = fitLogo(minSide * 0.4 * ls * k, minSide * 0.3 * ls * k);
      block = textBlock(l1, l2, 60 * u, 32 * u, maxTextW);
      const gap = 64 * u, groupW = lg.w + gap + block.w, x0 = (W - groupW) / 2;
      logoBox = { x: x0, y: (H - lg.h) / 2, ...lg, side: 'a' };
      place(block, x0 + lg.w + gap, (H - block.h) / 2, 'left');
      block.lines.forEach(ln => { ln.side = 'b'; });
      divider = { dir: 'v', x: x0 + lg.w + gap / 2, y: H / 2, len: Math.max(lg.h, block.h) * 1.15 };
      focus = { x: x0 + lg.w / 2, y: H / 2, r: Math.max(lg.w, lg.h) * 0.6 };
      return { lg, block, logoBox, divider, focus, alpha, groupW };
    } else {
      // the message in the middle; the logo small in a corner, or large and faint behind it
      block = textBlock(l1, l2, 84 * u, 40 * u, maxTextW);
      const top = (H - block.h) / 2;
      place(block, W / 2, top, 'center');
      const [a, b] = block.lines;
      if (b) { a.side = 'a'; b.side = 'b'; } else a.side = 'a';
      const dy = b ? (a.bottom + b.top) / 2 : a.bottom + 22 * u;
      divider = { dir: 'h', x: W / 2, y: dy, len: block.w * 0.6 };
      focus = { x: W / 2, y: H / 2, r: block.w * 0.55 };
      if (role === 'corner') {
        lg = fitLogo(minSide * 0.22 * ls * k, minSide * 0.12 * ls * k);
        const m = minSide * 0.06;
        const x = cl.corner[1] === 'l' ? m : W - m - lg.w, y = cl.corner[0] === 't' ? m : H - m - lg.h;
        logoBox = { x, y, ...lg, side: 'free' };
      } else {
        lg = fitLogo(W * 0.8 * ls, H * 0.62 * ls);
        logoBox = { x: (W - lg.w) / 2, y: (H - lg.h) / 2, ...lg, side: 'free' };
        alpha = 0.14;
      }
    }
    return { lg, block, logoBox, divider, focus, alpha, groupW: 0 };
  };
  let L = build(1);
  // Logo and message side by side too wide for the frame (9:16): shrink both to fit
  if (L.groupW > maxTextW) L = build(maxTextW / L.groupW);
  const u = minSide / 1080 * cl.size;
  return { W, H, u, minSide, role, hasText, img, logo: L.logoBox, logoAlpha: L.alpha, lines: L.block.lines, block: L.block, divider: L.divider, focus: L.focus };
}

/* ---------- timeline ---------- */
// Each style's windows, as fractions of Animate in: its shapes (deco), the logo, and the text lines
const WINDOWS = {
  reveal: { deco: [0, 0.75], logo: [0, 0.6], text: [0.42, 0.85], step: 0.13 },
  wipe: { deco: [0, 0.65], logo: [0.3, 0.85], text: [0.45, 0.92], step: 0.08 },
  iris: { deco: [0, 0.65], logo: [0.15, 0.7], text: [0.42, 0.9], step: 0.1 },
  split: { deco: [0, 0.35], logo: [0.3, 0.82], text: [0.36, 0.86], step: 0 },
  stripes: { deco: [0, 0.62], logo: [0.34, 0.74], text: [0.48, 0.9], step: 0.1 },
  type: { deco: [0, 0.3], logo: [0, 0.4], text: [0.35, 1], step: 0 },
};
function clTimeline(L) {
  const start = cl.delay, D = cl.inDur, inEnd = start + D, outStart = inEnd + cl.hold;
  const outDur = cl.end === 'hold' ? 0 : cl.outDur;
  const total = outStart + outDur;
  const w = WINDOWS[cl.style], n = L.lines.length;
  const win = (a, b) => t => (D > 0 ? clamp((t - start - a * D) / Math.max(1e-6, (Math.min(b, 1) - a) * D), 0, 1) : (t >= start ? 1 : 0));
  // type on: the lines are typed one after the other across the text window
  const textWin = k => {
    if (cl.style === 'type') { const [a, b] = w.text, span = (b - a) / Math.max(1, n); return win(a + k * span, a + (k + 1) * span); }
    return win(Math.min(0.95, w.text[0] + k * w.step), w.text[1] + k * w.step);
  };
  const out = t => (outDur > 0 ? clamp((t - outStart) / outDur, 0, 1) : 0);
  return {
    start, inEnd, outStart, total, outDur,
    deco: win(...w.deco), logo: win(...w.logo), text: (k, t) => textWin(k)(t), out,
    // in reverse (End: Animate out), the text leaves first, then the logo, then the shapes
    outOf(part, t) {
      if (cl.end !== 'out') return 0;
      const p = out(t), at = { text: 0, logo: 0.25, deco: 0.45 }[part];
      return clamp((p - at) / 0.55, 0, 1);
    },
  };
}

/* ---------- drawing (shared by preview and export) ---------- */
function drawBackground(ctx, W, H, mode, L) {
  if (mode === 'none') return;
  if (mode === 'green') { ctx.fillStyle = GREEN; ctx.fillRect(0, 0, W, H); return; }
  if (mode === 'gradient') {
    const g = ctx.createRadialGradient(L.focus.x, L.focus.y, 0, W / 2, H / 2, Math.hypot(W, H) * 0.62);
    g.addColorStop(0, cl.bg2); g.addColorStop(1, cl.bg);
    ctx.fillStyle = g;
  } else ctx.fillStyle = cl.bg;
  ctx.fillRect(0, 0, W, H);
}
/** Draws the logo and the lines, each at its own progress f (0 hidden → 1 in place) for the style. */
function drawParts(ctx, L, TL, t) {
  const { u } = L, style = cl.style;
  const fLogo = Math.min(TL.logo(t), 1 - TL.outOf('logo', t));
  if (fLogo > 0) {
    const b = L.logo;
    ctx.save();
    let a = 1, s = 1, dx = 0, dy = 0;
    if (style === 'reveal') { s = lerp(0.55, 1, easeOutBack(fLogo)); a = clamp(fLogo * 2.2, 0, 1); }
    else if (style === 'wipe') { dx = -(1 - EASE.glide(fLogo)) * 70 * u; a = clamp(fLogo * 2, 0, 1); }
    else if (style === 'iris') { s = lerp(1.18, 1, EASE.glide(fLogo)); a = clamp(fLogo * 1.6, 0, 1); }
    else if (style === 'stripes') { s = lerp(1.4, 1, EASE.snappy(fLogo)); a = clamp(fLogo * 3, 0, 1); }
    else if (style === 'type') { s = lerp(0.9, 1, EASE.glide(fLogo)); a = fLogo; }
    else if (style === 'split') {
      const e = EASE.glide(fLogo);
      if (b.side === 'free') { a = fLogo; s = lerp(0.85, 1, e); }
      else ({ dx, dy } = slideFromDivider(ctx, L, b, e));
    }
    ctx.globalAlpha *= a * L.logoAlpha;
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    ctx.translate(cx + dx, cy + dy); ctx.scale(s, s);
    ctx.drawImage(L.img, -b.w / 2, -b.h / 2, b.w, b.h);
    ctx.restore();
  }
  const fOut = TL.outOf('text', t);
  L.lines.forEach((ln, k) => {
    const fIn = TL.text(k, t), f = Math.min(fIn, 1 - fOut);
    if (f <= 0) return;
    ctx.save();
    ctx.font = ln.font; ctx.fillStyle = cl.text; ctx.textAlign = ln.align; ctx.textBaseline = 'alphabetic';
    let a = 1, dx = 0, dy = 0, str = ln.str;
    const e = EASE.glide(f);
    if (style === 'reveal' || style === 'iris') { dy = (1 - e) * 30 * u; a = clamp(f * 1.8, 0, 1); }
    else if (style === 'wipe') { dx = -(1 - e) * 46 * u; a = clamp(f * 2, 0, 1); }
    else if (style === 'stripes') { dx = (1 - e) * (k % 2 ? 90 : -90) * u; a = clamp(f * 2.5, 0, 1); }
    else if (style === 'split') {
      // the lines on one side of the line move as one block, so they never cross
      const same = L.lines.filter(x => x.side === ln.side);
      const x0 = Math.min(...same.map(x => (x.align === 'left' ? x.x : x.x - x.w / 2))), x1 = Math.max(...same.map(x => (x.align === 'left' ? x.x + x.w : x.x + x.w / 2)));
      const y0 = Math.min(...same.map(x => x.top)), y1 = Math.max(...same.map(x => x.bottom));
      ({ dx, dy } = slideFromDivider(ctx, L, { x: x0, y: y0, w: x1 - x0, h: y1 - y0, side: ln.side }, e));
    } else if (style === 'type') {
      // typing in; leaving (End: Animate out) fades instead of un-typing
      if (fOut > 0) a = 1 - fOut; else str = ln.str.slice(0, Math.round(fIn * ln.str.length));
    }
    ctx.globalAlpha *= a * (ln.alpha ?? 1);
    ctx.fillText(str, ln.x + dx, ln.base + dy);
    if (style === 'type' && fOut === 0) drawCaret(ctx, L, TL, t, k, ln, str);
    ctx.restore();
  });
}
/** Split line: a part rises out from behind the divider on its own side (clipped to that side). */
function slideFromDivider(ctx, L, box, e) {
  const d = L.divider, { W, H } = L;
  ctx.beginPath();
  if (d.dir === 'h') {
    if (box.side === 'a') ctx.rect(0, 0, W, d.y); else ctx.rect(0, d.y, W, H - d.y);
    ctx.clip();
    const travel = box.side === 'a' ? d.y - box.y : d.y - (box.y + box.h);
    return { dx: 0, dy: (1 - e) * travel };
  }
  if (box.side === 'a') ctx.rect(0, 0, d.x, H); else ctx.rect(d.x, 0, W - d.x, H);
  ctx.clip();
  const travel = box.side === 'a' ? d.x - box.x : d.x - (box.x + box.w);
  return { dx: (1 - e) * travel, dy: 0 };
}
/** Type on: a caret after the last typed letter, blinking once the line is done (on the last line only). */
function drawCaret(ctx, L, TL, t, k, ln, str) {
  const n = L.lines.length, typing = TL.text(k, t) < 1, last = k === n - 1;
  if (!typing && !last) return;
  if (typing && TL.text(k, t) <= 0) return;
  if (!typing && Math.floor((t - TL.inEnd) * 2.2) % 2 === 1) return;
  const w = textW(str, ln.font);
  const x = ln.align === 'left' ? ln.x + w : ln.align === 'center' ? ln.x + w / 2 : ln.x;
  ctx.fillStyle = cl.accent;
  ctx.fillRect(x + ln.size * 0.08, ln.base - ln.size * 0.78, Math.max(2, ln.size * 0.07), ln.size * 0.92);
}
/** The style's own shapes over (or around) the parts. */
function drawDeco(ctx, L, TL, t) {
  const { u, W, H, focus: F } = L, pd = TL.deco(t), po = TL.outOf('deco', t);
  if (cl.style === 'reveal') {
    if (pd <= 0 || pd >= 1) return;
    for (const [lag, wmul] of [[0, 1], [0.18, 0.6]]) {
      const p = clamp((pd - lag) / (1 - lag), 0, 1);
      if (p <= 0 || p >= 1) continue;
      ctx.save();
      ctx.globalAlpha = 1 - p; ctx.strokeStyle = cl.accent; ctx.lineWidth = (12 * (1 - p) + 2) * u * wmul;
      ctx.beginPath(); ctx.arc(F.x, F.y, F.r * (0.75 + 1.1 * EASE.glide(p)), 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
  } else if (cl.style === 'split') {
    const f = Math.min(EASE.smooth(pd), 1 - EASE.smooth(po));
    if (f <= 0) return;
    const d = L.divider, len = d.len * f, th = 6 * u;
    ctx.fillStyle = cl.accent;
    if (d.dir === 'h') ctx.fillRect(d.x - len / 2, d.y - th / 2, len, th); else ctx.fillRect(d.x - th / 2, d.y - len / 2, th, len);
  } else if (cl.style === 'type') {
    const f = Math.min(EASE.glide(pd), 1 - EASE.smooth(po));
    if (f <= 0 || !L.lines.length) return;
    const first = L.lines[0], rw = 90 * u * f, th = 7 * u, y = first.top - 26 * u;
    const x = first.align === 'left' ? first.x : first.x - rw / 2;
    ctx.fillStyle = cl.accent; ctx.fillRect(x, y, rw, th);
  } else if (cl.style === 'iris') {
    if (pd <= 0 || pd >= 1) return;
    ctx.save(); ctx.strokeStyle = cl.accent; ctx.lineWidth = 8 * u; ctx.globalAlpha = 1 - pd;
    ctx.beginPath(); ctx.arc(F.x, F.y, irisR(L, EASE.smooth(pd)), 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }
}
const irisR = (L, f) => f * Math.hypot(Math.max(L.focus.x, L.W - L.focus.x), Math.max(L.focus.y, L.H - L.focus.y)) * 1.02;
/* Panel wipe: two panels sweep left to right and leave the closer behind them; leaving, they sweep back over it. */
function wipeGeom(L, TL, t) {
  const { W } = L, bw = W * 0.22, bw2 = W * 0.1, span = bw + bw2;
  const pd = EASE.smooth(TL.deco(t)), po = EASE.smooth(TL.outOf('deco', t));
  if (po > 0) { const x = lerp(0, W + span, po); return { keep: [x, W], bands: x - span }; }
  const x = lerp(-span, W, pd);
  return { keep: [0, Math.max(0, x)], bands: x };
}
function drawWipeBands(ctx, L, g) {
  const { W, H } = L, bw = W * 0.22, bw2 = W * 0.1;
  ctx.fillStyle = cl.accent; ctx.fillRect(g.bands, 0, bw, H);
  ctx.fillStyle = cl.bg2; ctx.fillRect(g.bands + bw, 0, bw2, H);
}
/* Stripes: slanted bands sweep across; behind the last one is the closer. */
function stripesGeom(L, TL, t) {
  const { W, H } = L, n = 4, sw = W * 0.11, slant = H * 0.35;
  const pd = EASE.smooth(TL.deco(t)), po = EASE.smooth(TL.outOf('deco', t));
  const travel = (from, to, p) => lerp(from, to, p);
  if (po > 0) return { edge: travel(-slant, W + n * sw, po), n, sw, slant, out: true };
  return { edge: travel(-slant, W + n * sw, pd), n, sw, slant, out: false };
}
function slantPath(ctx, a, b, slant, H) {
  ctx.moveTo(a + slant, 0); ctx.lineTo(b + slant, 0); ctx.lineTo(b, H); ctx.lineTo(a, H); ctx.closePath();
}
function drawStripes(ctx, L, g) {
  const colors = [cl.accent, cl.bg2, cl.text, cl.accent];
  for (let i = 0; i < g.n; i++) {
    const b = g.edge - i * g.sw, a = b - g.sw;
    ctx.beginPath(); slantPath(ctx, a, b, g.slant, L.H); ctx.fillStyle = colors[i % colors.length]; ctx.fill();
  }
}

/** opts.bg: 'gradient', 'solid', 'green' or 'none'. opts.photo: an image drawn first (preview only). */
function clDraw(ctx, W, H, t, L, TL, opts = {}) {
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  if (opts.photo) {
    const img = opts.photo, s = Math.max(W / img.naturalWidth, H / img.naturalHeight);
    ctx.drawImage(img, (W - img.naturalWidth * s) / 2, (H - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
  }
  const bg = opts.bg || 'none';
  // Before the closer starts, the frame is empty (the video it follows shows through, or black)
  if (t >= TL.start) {
    ctx.save();
    let after = null;
    if (cl.style === 'iris') {
      const fin = EASE.smooth(TL.deco(t)), fout = EASE.smooth(TL.outOf('deco', t));
      const r = irisR(L, Math.min(fin, 1 - fout));
      ctx.beginPath(); ctx.arc(L.focus.x, L.focus.y, Math.max(0, r), 0, Math.PI * 2); ctx.clip();
    } else if (cl.style === 'wipe') {
      const g = wipeGeom(L, TL, t);
      ctx.beginPath(); ctx.rect(g.keep[0], 0, Math.max(0, g.keep[1] - g.keep[0]), H); ctx.clip();
      after = () => drawWipeBands(ctx, L, g);
    } else if (cl.style === 'stripes') {
      const g = stripesGeom(L, TL, t), trail = g.edge - g.n * g.sw;
      ctx.beginPath();
      // coming in, the closer is behind the last stripe; leaving, ahead of the first
      if (g.out) slantPath(ctx, g.edge, W + g.slant + 10, g.slant, H); else slantPath(ctx, -g.slant - 10, trail, g.slant, H);
      ctx.clip();
      after = () => drawStripes(ctx, L, g);
    } else {
      // the other styles bring the background up with their first moment
      const f = Math.min(clamp(TL.deco(t) * 3, 0, 1), cl.end === 'out' ? 1 - TL.outOf('deco', t) : 1);
      ctx.globalAlpha = f;
    }
    drawBackground(ctx, W, H, bg, L);
    drawParts(ctx, L, TL, t);
    ctx.restore();
    drawDeco(ctx, L, TL, t);
    after?.();
  }
  if (cl.end === 'black') {
    // fully black for the last stretch of the ending, so the last frame (just before the end) is black
    const p = EASE.smooth(clamp(TL.out(t) / 0.85, 0, 1));
    if (p > 0) { ctx.globalAlpha = p; ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
  }
  ctx.restore();
}
/** The background a render uses: transparent only in PNG frames (MP4 can't hold it: green screen instead). */
function renderBg(format) {
  if (cl.bgMode !== 'transparent') return cl.bgMode;
  return format === 'png-seq' ? 'none' : 'green';
}

/* ---------- sound (optional): from the start, faded out with the ending ---------- */
function soundGain(t) {
  if (!TLready()) return 1;
  const fadeLen = clTL.outDur > 0 ? clTL.outDur : 0.4, fadeAt = clTL.total - fadeLen;
  return cl.soundVol * (t <= fadeAt ? 1 : clamp((clTL.total - t) / fadeLen, 0, 1));
}
const TLready = () => !!clTL;
function sliceSound() {
  const b = sound.buf, sr = b.sampleRate, n = Math.max(1, Math.round(clTL.total * sr));
  const out = new AudioBuffer({ length: n, numberOfChannels: b.numberOfChannels, sampleRate: sr });
  const have = Math.min(n, b.length), fadeIn = Math.min(Math.round(0.02 * sr), have);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = new Float32Array(n);
    d.set(b.getChannelData(c).subarray(0, have));
    for (let i = 0; i < n; i++) d[i] *= soundGain(i / sr) * (i < fadeIn ? i / fadeIn : 1);
    out.copyToChannel(d, c);
  }
  return out;
}
async function setSound(file) {
  if (!/^(audio|video)\//.test(file.type) && !/\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i.test(file.name)) { toast('Choose a sound file (MP3, M4A or WAV).'); return; }
  if (file.size > 100e6) { toast('That sound file is over 100 MB. A closer only needs a few seconds: trim it first.'); return; }
  try {
    const buf = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer());
    clearSound();
    const url = URL.createObjectURL(file), el = document.createElement('audio');
    el.preload = 'auto'; el.src = url; $('#cl-media').appendChild(el);
    sound = { name: file.name, buf, url, el };
    soundUI();
  } catch (e) { toast('That file couldn’t be read as sound. Try an MP3, M4A or WAV.'); }
}
function clearSound() {
  if (!sound) return;
  sound.el.pause(); sound.el.remove(); URL.revokeObjectURL(sound.url); sound = null;
  soundUI();
}
function soundUI() {
  $('#cl-sound-name').textContent = sound ? `${sound.name} · ${fmtSec(Math.round(sound.buf.duration * 10) / 10)}` : '';
  $('#cl-sound-clear').hidden = !sound;
  $('#cl-soundvol-field').hidden = !sound;
}

/* ---------- logo ---------- */
async function setLogo(file) {
  if (!/^image\//.test(file.type) && !/\.(png|jpe?g|webp|svg|gif)$/i.test(file.name)) { toast('Choose an image for the logo (PNG, SVG, JPEG or WebP).'); return; }
  try {
    logo = await loadImageFile(file); logoName = file.name;
    logoUI(); clRefresh(); clPlayer.seek(restTime());
  } catch (e) { toast('That file couldn’t be opened as an image. Try a PNG or SVG.'); }
}
function logoUI() {
  $('#cl-logo-name').textContent = logo ? logoName : 'Sample logo: choose your own';
  $('#cl-logo-clear').hidden = !logo;
}

/* ---------- preview ---------- */
function clPaint(t) {
  if (!clL) return;
  const { W, H } = clL;
  if (clCanvas.width !== W || clCanvas.height !== H) { clCanvas.width = W; clCanvas.height = H; }
  const ctx = clCanvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const see = cl.bgMode === 'transparent';
  clDraw(ctx, W, H, t, clL, clTL, { bg: see ? 'none' : cl.bgMode, photo: see ? hosted.backdrop : null });
  clViewer.classList.toggle('checker', see && !hosted.backdrop);
  const g = clGuides.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const gw = Math.round(clViewer.clientWidth * dpr), gh = Math.round(clViewer.clientHeight * dpr);
  if (clGuides.width !== gw || clGuides.height !== gh) { clGuides.width = gw; clGuides.height = gh; }
  g.clearRect(0, 0, gw, gh);
  if (clPlayer.guides) drawGuides(g, gw, gh, cl.out.aspect, gw / W * 2);
  // the sound follows the picture
  if (sound && clPlayer.playing) {
    if (Math.abs(sound.el.currentTime - t) > 0.25 && t < sound.buf.duration) sound.el.currentTime = t;
    sound.el.volume = clamp(soundGain(t), 0, 1);
  }
}
const END_NAMES = { black: 'To black', out: 'Out', hold: '' };
function clRenderTrack() {
  const tr = $('#cl-track'), T = clTL.total;
  const blk = (from, len, c, label, dim) => `<div class="blk${dim ? ' dim' : ''}" style="left:${from / T * 100}%;width:${Math.max(0.3, len / T * 100)}%;--c:${c}">${label ? `<span>${label}</span>` : ''}</div>`;
  let html = blk(clTL.start, clTL.inEnd - clTL.start, cl.accent, 'In');
  html += blk(clTL.inEnd, clTL.outStart - clTL.inEnd, '#8a857c', 'Hold', true);
  if (clTL.outDur > 0) html += blk(clTL.outStart, clTL.outDur, cl.accent, END_NAMES[cl.end]);
  tr.innerHTML = html + '<div class="head"></div>';
}
function clRefresh() {
  clL = clLayout();
  clTL = clTimeline(clL);
  const { OW, OH } = dims(cl.out);
  $('#cl-fmt').textContent = `${OW} × ${OH} · ${STYLE_NAMES[cl.style]} · ${fmtSec(clTL.total)} · ${cl.out.fps} fps`;
  toolCl.dataset.role = cl.logoAt;
  $('#cl-corner-field').hidden = cl.logoAt !== 'corner';
  $('#cl-tintcolor-field').hidden = !cl.tint;
  $('#cl-outdur-field').hidden = cl.end === 'hold';
  $('#cl-bgcolors').hidden = cl.bgMode === 'transparent';
  $('#cl-bg2-field').hidden = cl.bgMode !== 'gradient';
  $('#cl-rolenote').textContent = !clL.hasText && cl.logoAt !== 'center' ? 'With no message, the logo goes in the middle.' : '';
  $('#cl-outnote').textContent = cl.bgMode === 'transparent' && cl.out.format === 'mp4'
    ? 'MP4 can’t store transparency, so the video renders on green screen for keying. Choose PNG frames to keep the background transparent.'
    : cl.bgMode === 'transparent' ? 'PNG frames keep the background transparent: the closer plays over the end of your video in your editor.' : '';
  clRenderTrack();
  if (clPlayer.t > clTL.total) clPlayer.seek(clTL.total); else { clPaint(clPlayer.t); clPlayer.sync(); }
  saveSoon('cl', cl);
}
function clFit() { fitViewer(clMonitor, clViewer, cl.out.aspect); clPaint(clPlayer.t); }
async function clEnsureFonts() {
  try { await Promise.all([400, 700].map(w => document.fonts.load(`${w} 40px ${FONTS[cl.font]}`, 'AaBbGg09'))); } catch (e) { /* fall back silently */ }
  sampleCache.key = '';   // the sample mark is drawn in the font, which may only now have arrived
}
/** The moment the closer is all on screen: where the preview rests and what Save this frame captures. */
const restTime = () => Math.min(clTL.total, clTL.inEnd + Math.min(0.5, cl.hold));

/* ---------- controls ---------- */
const clChanged = key => {
  if (key === 'out.aspect') clFit();
  if (key === 'font') clEnsureFonts().then(clRefresh);
  clRefresh();
  // Changing the look while parked before or after it shows nothing: jump to where it is all on screen
  if (!clPlayer.playing && !/^(delay|inDur|outDur|hold|end|soundVol)$/.test(key) && (clPlayer.t < clTL.inEnd || clPlayer.t > clTL.outStart)) clPlayer.seek(restTime());
};
bindSelect('cl-style', cl, 'style', clChanged);
bindSeg('cl-logoat', cl, 'logoAt', clChanged);
bindSeg('cl-corner', cl, 'corner', clChanged);
bindText('cl-line1', cl, 'line1', clChanged);
bindText('cl-line2', cl, 'line2', clChanged);
bindCheck('cl-caps1', cl, 'caps1', clChanged);
bindSelect('cl-font', cl, 'font', clChanged);
bindRange('cl-size', cl, 'size', v => `${Math.round(v * 100)}%`, clChanged);
bindRange('cl-logosize', cl, 'logoSize', v => `${Math.round(v * 100)}%`, clChanged);
bindCheck('cl-tint', cl, 'tint', clChanged);
bindColor('cl-tintcolor', cl, 'tintColor', clChanged);
for (const k of ['text', 'accent', 'bg', 'bg2']) bindColor('cl-' + k, cl, k, clChanged);
bindSeg('cl-bgmode', cl, 'bgMode', clChanged);
bindRange('cl-delay', cl, 'delay', fmtSec, clChanged);
bindRange('cl-indur', cl, 'inDur', fmtSec, clChanged);
bindRange('cl-hold', cl, 'hold', fmtSec, clChanged);
bindSeg('cl-end', cl, 'end', clChanged);
bindRange('cl-outdur', cl, 'outDur', fmtSec, clChanged);
bindRange('cl-soundvol', cl, 'soundVol', v => `${Math.round(v * 100)}%`, clChanged);

$('#cl-logo-pick').addEventListener('click', () => $('#cl-logo-file').click());
$('#cl-logo-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) setLogo(f); });
$('#cl-logo-clear').addEventListener('click', () => { logo = null; logoName = ''; logoUI(); clRefresh(); });
$('#cl-sound-pick').addEventListener('click', () => $('#cl-sound-file').click());
$('#cl-sound-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) setSound(f); });
$('#cl-sound-clear').addEventListener('click', clearSound);
// Dropping an image on the preview makes it the logo; a sound file becomes the sound
clViewer.addEventListener('dragover', e => { if ([...e.dataTransfer.items].some(i => i.kind === 'file')) { e.preventDefault(); clViewer.classList.add('dropping'); } });
clViewer.addEventListener('dragleave', () => clViewer.classList.remove('dropping'));
clViewer.addEventListener('drop', e => {
  e.preventDefault(); clViewer.classList.remove('dropping');
  const files = [...e.dataTransfer.files];
  const img = files.find(x => x.type.startsWith('image/')), snd = files.find(x => x.type.startsWith('audio/'));
  if (img) setLogo(img);
  if (snd) setSound(snd);
  if (!img && !snd) toast('Drop an image for the logo (PNG or SVG), or a sound file.');
});
hosted.onBackdrop(() => clPaint(clPlayer.t));

const clPlayer = makePlayer('cl', {
  total: () => (clTL ? clTL.total : 1), fps: () => cl.out.fps, render: clPaint, track: $('#cl-track'),
  onPlay: t => { if (sound && t < sound.buf.duration) { sound.el.currentTime = t; sound.el.volume = clamp(soundGain(t), 0, 1); sound.el.play().catch(() => {}); } },
  onPause: () => sound?.el.pause(),
  onLoop: () => { if (sound) { sound.el.currentTime = 0; sound.el.play().catch(() => {}); } },
});

/* ---------- export ---------- */
const fileName = () => {
  const { OW, OH } = dims(cl.out);
  return `closer_${slug(cl.line1 || cl.line2 || logoName.replace(/\.\w+$/, '') || 'logo')}_${OW}x${OH}`;
};
async function clRenderOne() {
  clPlayer.pause();
  await clEnsureFonts(); clRefresh();
  const L = clL, TL = clTL, { q, OW, OH } = dims(cl.out), bg = renderBg(cl.out.format);
  return runRender({
    title: `Rendering ${STYLE_NAMES[cl.style]} closer`, OW, OH, fps: cl.out.fps, total: TL.total, format: cl.out.format,
    name: fileName(),
    frame: (ctx, t) => { ctx.setTransform(q, 0, 0, q, 0, 0); clDraw(ctx, L.W, L.H, t, L, TL, { bg }); },
    getAudio: sound ? async () => sliceSound() : undefined,
  });
}
async function clStill() {
  await clEnsureFonts(); clRefresh();
  const { q, OW, OH } = dims(cl.out);
  const c = document.createElement('canvas'); c.width = OW; c.height = OH;
  const ctx = c.getContext('2d'); ctx.setTransform(q, 0, 0, q, 0, 0);
  const t = clPlayer.t < clTL.inEnd || clPlayer.t >= clTL.outStart ? restTime() : clPlayer.t;
  clDraw(ctx, clL.W, clL.H, t, clL, clTL, { bg: renderBg('png-seq') });
  await saveStill(c, `${fileName()}.png`);
}
buildOutputPanel('cl', cl.out, clChanged, {
  render: clRenderOne,
  renderBoth: () => renderBoth(cl.out, () => { clFit(); clRefresh(); }, clRenderOne),
  still: clStill,
});
buildPresetPanel('cl', cl, CL_PRESET_KEYS, CL_BUILTINS, () => { resync(cl); resync(cl.out); clEnsureFonts().then(clRefresh); clFit(); clRefresh(); clPlayer.seek(restTime()); });
new ResizeObserver(() => { if (!toolCl.hidden) clFit(); }).observe(clMonitor);
logoUI(); soundUI();

CS.tools.cl = {
  id: 'cl',
  player: clPlayer,
  boot() { clRefresh(); clPlayer.seek(restTime()); clEnsureFonts().then(clRefresh); },
  show() { requestAnimationFrame(clFit); },
  hide() { clPlayer.pause(); },
  debug: { cl, clPlayer, get clL() { return clL; }, get clTL() { return clTL; }, clRenderBg: renderBg, clSoundGain: soundGain, get clHasSound() { return !!sound; } },
};
})();
