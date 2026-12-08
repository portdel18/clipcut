/* ClipCut interface: the preview: frames, and moving or scaling the selected picture on it. */
'use strict';

/* ---------- preview ---------- */
function fitCanvas() {
  const stage = $('#stage'), c = $('#preview'), o = $('#overlay');
  if (!has()) { c.style.width = c.style.height = o.style.width = o.style.height = '0'; return; }
  const aw = stage.clientWidth - 28, ah = stage.clientHeight - 28;
  const k = Math.min(aw / S.tl.width, ah / S.tl.height);
  const w = Math.max(1, Math.floor(S.tl.width * k)), h = Math.max(1, Math.floor(S.tl.height * k));
  c.style.width = o.style.width = w + 'px';
  c.style.height = o.style.height = h + 'px';
  drawOverlay();
}
function clearPreview() {
  const c = $('#preview');
  c.getContext('2d').clearRect(0, 0, c.width, c.height);
  drawOverlay();
}
/** Shows a program frame (`{t}`) or a media frame (`{item, t}`, while trimming). Requests never
    pile up: while one renders, only the latest wish is kept. */
/** The player's width in device pixels, and the quality chosen for it. */
const previewWidth = () => Math.min(3840, Math.ceil(parseFloat($('#preview').style.width || '640') * (window.devicePixelRatio || 1)));
const quality = () => $('#quality').value;
async function show(req) {
  if (!has()) return;
  if (S.frameBusy) { S.want = req; return; }
  S.frameBusy = true;
  try {
    const c = $('#preview');
    const maxWidth = previewWidth();
    const buf = req.item != null
      ? await invoke('thumb', { item: req.item, seconds: Math.max(0, req.t), maxWidth })
      : await invoke('frame', { seconds: req.t, maxWidth, quality: req.shuttle && quality() === 'auto' ? 'half' : quality(), scrub: !!req.scrub });
    const img = toImage(buf);
    if (c.width !== img.width || c.height !== img.height) { c.width = img.width; c.height = img.height; }
    c.getContext('2d').putImageData(img, 0, 0);
    if (req.item == null) drawScope();
  } catch (e) {
    if (req.item == null) toast(e, true);
  } finally {
    S.frameBusy = false;
    if (S.want) { const next = S.want; S.want = null; show(next); }
  }
  drawOverlay();
}
/** While the playhead is dragged (`S.scrubbing`) a quick picture near `t` stands in; the drag's
    end shows the exact one. */
const showFrame = t => show({ t, scrub: !!(S.scrubbing && S.dragging) });

/* The selected picture's frame in the player, which a drag moves and the wheel scales */
const visual = c => c && c.props && c.props.x != null;
/** The selected clip the player can move: one picture or text clip under the playhead. */
function stageClip() {
  if (S.sel.size !== 1) return null;
  const c = clipById([...S.sel][0]);
  return visual(c) && c.start <= S.t + 1e-6 && c.end > S.t ? c : null;
}
/** Where a clip sits on the canvas: centre, size and turn (canvas pixels). Text is estimated. */
function boxOf(c) {
  const p = liveClip(c).props, k = (p.scale || 100) / 100;
  let w, h, cy = p.y;
  if (c.kind === 'text' && p.text && p.text.bounds) {
    // the layers' real extent, placed by the clip's position and scale
    const [x0, y0, x1, y1] = p.text.bounds;
    return { x: p.x + k * ((x0 + x1) / 2 - S.tl.width / 2), y: p.y + k * ((y0 + y1) / 2 - S.tl.height / 2), w: k * (x1 - x0) + 16, h: k * (y1 - y0) + 12, r: (p.rotation || 0) * Math.PI / 180 };
  }
  if (c.kind === 'text' && p.text) {
    const lines = (p.text.text || ' ').split('\n');
    const longest = Math.max(1, ...lines.map(l => l.length));
    w = longest * p.text.size * 0.56 * k + 24;
    h = lines.length * p.text.size * 1.2 * k + 16;
    // point text sits on its first baseline at the centre of its frame
    cy = p.y - p.text.size * 0.35 * k + (lines.length - 1) * p.text.size * 0.6 * k;
  } else {
    const m = mediaOf(c.item);
    w = (m && m.width ? m.width : S.tl.width) * k;
    h = (m && m.height ? m.height : S.tl.height) * k;
  }
  return { x: p.x, y: cy, w, h, r: (p.rotation || 0) * Math.PI / 180 };
}
let guides = { x: false, y: false };
function drawOverlay() {
  const o = $('#overlay'), dpr = window.devicePixelRatio || 1;
  const w = parseFloat(o.style.width) || 0, h = parseFloat(o.style.height) || 0;
  if (o.width !== Math.round(w * dpr) || o.height !== Math.round(h * dpr)) { o.width = Math.round(w * dpr); o.height = Math.round(h * dpr); }
  const g = o.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, o.width, o.height);
  if (has()) { g.setTransform(dpr, 0, 0, dpr, 0, 0); drawGuide(g, w, h); g.setTransform(1, 0, 0, 1, 0, 0); }
  const c = has() && !S.playing ? stageClip() : null;
  $('#stage').classList.toggle('grab', !!c);
  if (!c || !w) return;
  const k = w / S.tl.width * dpr, b = boxOf(c);
  g.setTransform(k, 0, 0, k, 0, 0);
  g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#f4c443';
  g.lineWidth = 2 / k * dpr;
  if (guides.x || guides.y) {
    g.save();
    g.setLineDash([6 / k * dpr, 6 / k * dpr]);
    g.beginPath();
    if (guides.x) { g.moveTo(S.tl.width / 2, 0); g.lineTo(S.tl.width / 2, S.tl.height); }
    if (guides.y) { g.moveTo(0, S.tl.height / 2); g.lineTo(S.tl.width, S.tl.height / 2); }
    g.stroke();
    g.restore();
  }
  g.translate(b.x, b.y);
  g.rotate(b.r);
  g.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
  g.fillStyle = g.strokeStyle;
  const r = 5 / k * dpr;
  for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) g.fillRect(x * b.w / 2 - r, y * b.h / 2 - r, 2 * r, 2 * r);
}
/** The topmost picture or text clip under the playhead whose frame holds the canvas point. */
function clipAtPoint(x, y) {
  const lanes = visibleClips().filter(c => visual(c) && c.start <= S.t + 1e-6 && c.end > S.t && laneOn(c.track));
  lanes.sort((a, b) => laneNo(b.track) - laneNo(a.track));
  for (const c of lanes) {
    const b = boxOf(c), dx = x - b.x, dy = y - b.y;
    const u = dx * Math.cos(-b.r) - dy * Math.sin(-b.r), v = dx * Math.sin(-b.r) + dy * Math.cos(-b.r);
    if (Math.abs(u) <= b.w / 2 && Math.abs(v) <= b.h / 2) return c;
  }
  return null;
}
function stagePointerDown(e) {
  if (!has() || e.button !== 0 || S.playing) return;
  const c0 = $('#preview'), r = c0.getBoundingClientRect();
  if (!r.width) return;
  const k = S.tl.width / r.width;
  const px = (e.clientX - r.left) * k, py = (e.clientY - r.top) * k;
  // picking the colour to remove: this click is the colour
  if (KY.picking) { e.preventDefault(); pickColourAt(px, py); return; }
  // a click picks the clip under the pointer; a drag moves the selected one
  let c = stageClip();
  // a corner of the selected clip's frame: dragging it scales the clip about its centre
  if (c && cornerAt(c, px, py, k)) { e.preventDefault(); scaleDrag(c, e, k); return; }
  const hit = clipAtPoint(px, py);
  if (hit && (!c || hit.id !== c.id)) { select([hit.id]); c = hit; }
  if (!c) { if (S.sel.size || S.cut != null) select([]); return; }
  e.preventDefault();
  const x0 = liveClip(c).props.x, y0 = liveClip(c).props.y, cx = e.clientX, cy = e.clientY;
  const key = nextKey('move');
  let moved = false;
  follow(e, ev => {
    let x = x0 + (ev.clientX - cx) * k, y = y0 + (ev.clientY - cy) * k;
    if (!moved && Math.hypot(ev.clientX - cx, ev.clientY - cy) < 3) return;
    moved = true;
    // the frame's centre lines pull it in
    const reach = 8 * k;
    guides = { x: S.snap && !ev.shiftKey && Math.abs(x - S.tl.width / 2) < reach, y: S.snap && !ev.shiftKey && Math.abs(y - S.tl.height / 2) < reach };
    if (guides.x) x = S.tl.width / 2;
    if (guides.y) y = S.tl.height / 2;
    queueProps([c.id], { x: Math.round(x), y: Math.round(y) }, key);
  }, () => { guides = { x: false, y: false }; drawOverlay(); }, { scroll: false });
}
/** Whether canvas point (x, y) is on a corner square of clip `c`'s frame (`k`: canvas px per screen px). */
function cornerAt(c, x, y, k) {
  const b = boxOf(c), reach = 10 * k;
  return [[-1, -1], [1, -1], [-1, 1], [1, 1]].some(([sx, sy]) => {
    const u = sx * b.w / 2, v = sy * b.h / 2;
    const cx = b.x + u * Math.cos(b.r) - v * Math.sin(b.r), cy = b.y + u * Math.sin(b.r) + v * Math.cos(b.r);
    return Math.hypot(x - cx, y - cy) <= reach;
  });
}
/** Drags a corner: the clip scales about its centre with the pointer's distance from it. Near the
    size that fills the frame's width or height, it snaps there (Shift: no snapping). */
function scaleDrag(c, e, k) {
  const r = $('#preview').getBoundingClientRect();
  const b0 = boxOf(c), s0 = liveClip(c).props.scale || 100;
  const at = ev => [(ev.clientX - r.left) * k - b0.x, (ev.clientY - r.top) * k - b0.y];
  const d0 = Math.max(1, Math.hypot(...at(e)));
  const key = nextKey('scale');
  follow(e, ev => {
    let scale = s0 * Math.hypot(...at(ev)) / d0;
    if (S.snap && !ev.shiftKey) {
      // the scales at which the frame is exactly as wide, or as tall, as the picture
      const fits = [S.tl.width / (b0.w / s0), S.tl.height / (b0.h / s0)];
      const near = fits.find(f => Math.abs(f - scale) / f < 0.03);
      if (near) scale = near;
    }
    queueProps([c.id], { scale: Math.round(clamp(scale, 1, 2000) * 10) / 10 }, key);
  }, () => drawOverlay(), { scroll: false });
}
let wheelKey = null, wheelTimer = 0;
function stageWheel(e) {
  const c = stageClip();
  if (!c) return;
  e.preventDefault();
  if (!wheelKey) wheelKey = nextKey('scale');
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { wheelKey = null; }, 500);
  const pending = propQueue.length ? propQueue[propQueue.length - 1].props.scale : undefined;
  const now = pending != null ? pending : c.props.scale;
  queueProps([c.id], { scale: Math.round(clamp(now * Math.exp(-e.deltaY * 0.0015), 1, 2000) * 10) / 10 }, wheelKey);
}
