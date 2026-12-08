/* ClipCut interface: transitions. */
'use strict';

/* ---------- transitions: one per cut on the main track ---------- */
const TR = { presets: null, frames: null, w: 0, h: 0, n: 0, len: 0.5 };
try { const v = +localStorage.getItem('clipcut.trlen'); if (v > 0) TR.len = v; } catch (_) {}
const transitionAt = from => (S.tl && from != null ? S.tl.transitions.find(t => t.from === from) : null) || null;
/** The main track's cuts, left to right: {from, to, at}. */
function mainCuts() {
  const m = mainClips(), out = [];
  for (let k = 0; k + 1 < m.length; k++) if (Math.abs(m[k].end - m[k + 1].start) < 1e-6) out.push({ from: m[k].id, to: m[k + 1].id, at: m[k + 1].start });
  return out;
}
function selectCut(from) {
  S.sel.clear();
  S.cut = from;
  renderSelection();
}
/** The cut a tile goes on: the selected one, else the one nearest the playhead. */
function targetCut() {
  const cs = mainCuts();
  if (S.cut != null && cs.some(c => c.from === S.cut)) return S.cut;
  if (!cs.length) return null;
  return cs.reduce((a, b) => Math.abs(b.at - S.t) < Math.abs(a.at - S.t) ? b : a).from;
}
async function openTransitionsPanel() {
  if (!TR.presets) {
    try { TR.presets = await invoke('transition_presets'); } catch (e) { toast(e, true); return; }
    const grid = $('#tr-grid');
    for (const p of TR.presets) {
      const b = document.createElement('button');
      b.className = 'tr-tile';
      b.dataset.id = p.id;
      b.title = `Put ${p.name} on the cut`;
      b.innerHTML = '<canvas width="160" height="90"></canvas><span></span>';
      b.querySelector('span').textContent = p.name;
      b.addEventListener('click', () => pickTransition(p.id));
      b.addEventListener('pointerenter', () => animateTile(b, true));
      b.addEventListener('pointerleave', () => animateTile(b, false));
      grid.appendChild(b);
    }
    try {
      const buf = await invoke('transition_previews', { w: 160, h: 90, frames: 16 });
      const dv = new DataView(buf);
      [TR.w, TR.h, TR.n] = [dv.getUint32(0, true), dv.getUint32(4, true), dv.getUint32(8, true)];
      TR.frames = buf;
      for (const b of grid.children) paintTile(b, restFrame());
    } catch (e) { /* the tiles stay plain */ }
  }
  renderTransitionsPanel();
}
/** The frame a tile shows at rest: a third of the way, where every transition shows itself. */
const restFrame = () => Math.round((TR.n - 1) * 0.3);
function paintTile(b, k) {
  if (!TR.frames) return;
  const i = TR.presets.findIndex(p => p.id === b.dataset.id), size = TR.w * TR.h * 4;
  const c = b.querySelector('canvas');
  if (c.width !== TR.w || c.height !== TR.h) { c.width = TR.w; c.height = TR.h; }
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(TR.frames, 12 + (i * TR.n + k) * size, size), TR.w, TR.h), 0, 0);
}
/** Plays a tile's preview while the pointer is on it: through, then a short hold at each end. */
function animateTile(b, on) {
  cancelAnimationFrame(b.raf || 0);
  if (!TR.frames) return;
  if (!on) { paintTile(b, restFrame()); return; }
  const t0 = performance.now();
  const step = now => {
    const cyc = ((now - t0) / 1500) % 1;
    paintTile(b, Math.round(clamp((cyc - 0.15) / 0.6, 0, 1) * (TR.n - 1)));
    b.raf = requestAnimationFrame(step);
  };
  b.raf = requestAnimationFrame(step);
}
function renderTransitionsPanel() {
  if (!S.tl || !TR.presets) return;
  const from = targetCut(), t = transitionAt(from);
  for (const b of $('#tr-grid').children) b.setAttribute('aria-pressed', String(!!t && t.preset === b.dataset.id));
  const cs = mainCuts();
  $('#tr-target').textContent = !cs.length ? 'Transitions go between clips: add a second clip to the main track.'
    : S.cut == null ? 'Click the square between two clips on the main track, or pick one here for the cut nearest the playhead.'
    : t ? `This cut has ${t.name}: pick another to change it.` : 'Pick a transition for the selected cut.';
  $('#tr-all').disabled = !cs.length;
}
async function pickTransition(id) {
  const from = targetCut();
  if (from == null) { toast('Add a second clip to the main track first: transitions go between clips.'); return; }
  const tl = await edit('set_transition', () => ({ from, preset: id, seconds: transitionAt(from) ? null : TR.len }));
  if (!tl) return;
  S.cut = from;
  renderSelection();
  // show it half way through
  const t = transitionAt(from);
  if (t) { seek(t.at); scrollToTime(t.at); }
}
async function transitionEverywhere() {
  const t = transitionAt(targetCut());
  const preset = t && t.preset !== 'other' ? t.preset : 'mix';
  const tl = await edit('transition_everywhere', { preset, seconds: t ? t.end - t.start : TR.len });
  if (tl) toast(`${tl.transitions.length} cut${tl.transitions.length === 1 ? '' : 's'} now have ${(TR.presets || []).find(p => p.id === preset)?.name || 'a transition'}`);
}
/* A dragged length slider sends its latest value; each drag is one undo step */
let trLenWant = null, trLenBusy = false;
async function queueTransitionLength(from, seconds, merge) {
  trLenWant = { from, seconds, merge };
  if (trLenBusy) return;
  trLenBusy = true;
  try {
    while (trLenWant) {
      const w = trLenWant;
      trLenWant = null;
      await edit('set_transition_length', w);
    }
  } finally {
    trLenBusy = false;
  }
}
/** The selected cut's transition: its length, and what to do with it. */
function transitionControls(box, t) {
  if (!t) {
    box.innerHTML = '<p class="hint">A plain cut. Pick a transition for it in the Transitions tab.</p>';
    box.appendChild(buttons([['Transitions tab', 'Show the transitions', () => showTab('transitions')]]));
    return;
  }
  const row = document.createElement('label');
  row.className = 'prop';
  row.innerHTML = `<span>Length</span><input type="range" min="0.1" max="${Math.max(0.1, t.max).toFixed(2)}" step="0.05"><input type="number" step="0.1" title="seconds">`;
  const [range, num] = row.querySelectorAll('input');
  range.id = 'prop-transition-length';
  let k = nextKey('trlen');
  const send = (v, merge) => {
    num.value = (+v).toFixed(2);
    TR.len = +v;
    try { localStorage.setItem('clipcut.trlen', String(TR.len)); } catch (_) {}
    queueTransitionLength(t.from, +v, merge);
  };
  range.addEventListener('input', () => send(range.value, k));
  range.addEventListener('change', () => { k = nextKey('trlen'); range.blur(); });
  num.addEventListener('change', () => { if (+num.value > 0) { range.value = num.value; send(num.value, null); } });
  const read = () => { const x = transitionAt(t.from); return x ? x.end - x.start : 0; };
  controls.push({ el: range, read }, { el: num, read, write: (el, v) => { el.value = v.toFixed(2); } });
  box.appendChild(row);
  box.appendChild(buttons([
    ['Remove', `Back to a plain cut${keyText('delete') ? ` (${keyText('delete')})` : ''}`, () => edit('remove_transitions', { from: [t.from] })],
    ['Apply to every cut', `Put ${t.name} on every cut`, transitionEverywhere],
    ['Change', 'Pick another in the Transitions tab', () => showTab('transitions')],
  ]));
}
