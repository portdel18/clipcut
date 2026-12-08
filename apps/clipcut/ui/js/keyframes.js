/* ClipCut interface: keyframes. */
'use strict';

/* ---------- keyframes: an animated clip's properties as they are at the playhead ---------- */
const LIVE = { id: null, t: -1, props: null, seq: 0 };
const KF_EPS = () => frameStep() / 2;
/** The clip, with its animated properties as they are at the playhead (once props_at has said). */
function liveClip(c) {
  if (!c || LIVE.id !== c.id || !LIVE.props || Math.abs(LIVE.t - S.t) > 1e-6) return c;
  const p = {};
  for (const [k, v] of Object.entries(LIVE.props)) if (v != null) p[k] = v;
  return { ...c, props: { ...c.props, ...p }, live: LIVE.props };
}
const keyTimes = c => [...new Set((c.keys || []).flatMap(k => k.times))].sort((a, b) => a - b);
/** A property's keyframe state at the playhead: 'on' (a keyframe here), 'anim' (animated), ''. */
function kfState(c, prop) {
  const k = (c.keys || []).find(x => x.prop === prop);
  if (!k) return '';
  return k.times.some(t => Math.abs(t - S.t) < KF_EPS()) ? 'on' : 'anim';
}
let liveTimer = 0;
function refreshLive() {
  clearTimeout(liveTimer);
  const one = S.sel.size === 1 ? clipById([...S.sel][0]) : null;
  if (!one || isCap(one) || !(one.keys || []).length || S.playing) { LIVE.id = null; return; }
  liveTimer = setTimeout(async () => {
    const seq = ++LIVE.seq, t = S.t;
    try {
      const props = await invoke('props_at', { clip: one.id, seconds: t });
      if (seq !== LIVE.seq) return;
      Object.assign(LIVE, { id: one.id, t, props });
      renderProps();
      drawOverlay();
    } catch (_) { /* the clip went */ }
  }, 30);
}
/** The diamond beside a property: adds a keyframe at the playhead, or removes the one there. */
function kfButton(ids, prop) {
  const b = document.createElement('button');
  b.className = 'kf';
  b.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1l5 5-5 5-5-5z"/></svg>';
  b.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    edit('toggle_keyframe', { clip: ids[0], prop, seconds: S.t });
  });
  controls.push({
    el: b,
    read: c => kfState(c, prop),
    write: (el, v) => {
      el.dataset.state = v;
      el.title = v === 'on' ? 'Remove the keyframe here' : v === 'anim' ? 'Add a keyframe here (or change the value: it makes one)' : 'Animate it: a keyframe here, with the value now';
      el.setAttribute('aria-label', el.title);
    },
  });
  return b;
}
/** The keyframe singled out on the timeline goes (every property keyed there). */
async function deleteKeyframe() {
  const k = S.kf;
  if (!k) return;
  if (await edit('delete_keyframes', { clip: k.clip, seconds: k.t })) { S.kf = null; renderSelection(); }
}
/** Previous / next keyframe, and whether the clip's keyframes ease in and out. */
function keyframeControls(s, c) {
  const times = keyTimes(c);
  if (S.kf && S.kf.clip === c.id) {
    const names = { position: 'Position', scale: 'Scale', rotation: 'Rotation', opacity: 'Opacity', volume: 'Volume' };
    const here = (c.keys || []).filter(k => k.times.some(t => Math.abs(t - S.kf.t) < KF_EPS())).map(k => names[k.prop] || k.prop);
    const p = document.createElement('p');
    p.className = 'kf-sel';
    p.textContent = `Selected keyframe at ${fmtFrames(S.kf.t)}: ${here.join(', ') || 'none'}. Drag its diamond to move it.`;
    s.appendChild(p);
    s.appendChild(buttons([['Delete keyframe', `Remove this keyframe${keyText('delete') ? ` (${keyText('delete')})` : ''}`, deleteKeyframe]]));
  }
  if (!times.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Press ◇ beside a property to animate it: it keeps its value here, and changing it at another time makes the next keyframe.';
    s.appendChild(p);
    return;
  }
  const go = dir => {
    const t = dir < 0 ? [...keyTimes(clipById(c.id))].reverse().find(x => x < S.t - KF_EPS()) : keyTimes(clipById(c.id)).find(x => x > S.t + KF_EPS());
    if (t == null) { toast(dir < 0 ? 'No keyframe before the playhead' : 'No keyframe after the playhead'); return; }
    seek(t);
    scrollToTime(t);
  };
  const row = buttons([
    ['◀ Previous', 'Go to the previous keyframe', () => go(-1)],
    ['Next ▶', 'Go to the next keyframe', () => go(1)],
    ['Smooth', 'Ease in and out of every keyframe, rather than changing at a steady rate', () => {
      const cc = clipById(c.id);
      edit('set_easing', { clip: c.id, smooth: !(cc.keys || []).every(k => k.smooth) });
    }],
  ]);
  const smooth = row.lastChild;
  controls.push({ el: smooth, read: x => (x.keys || []).length > 0 && x.keys.every(k => k.smooth), write: (el, v) => el.setAttribute('aria-pressed', String(!!v)) });
  const hold = document.createElement('button');
  hold.id = 'kf-hold';
  hold.textContent = 'Hold the last value';
  hold.title = 'Keep the values of the last keyframe to the end of the clip, rather than going straight back to the first keyframe’s';
  hold.onclick = () => edit('set_hold', { clip: c.id, hold: !clipById(c.id).hold });
  row.appendChild(hold);
  controls.push({ el: hold, read: x => !!x.hold, write: (el, v) => el.setAttribute('aria-pressed', String(!!v)) });
  s.appendChild(row);
  const p = document.createElement('p');
  p.className = 'hint';
  p.id = 'kf-after';
  controls.push({ el: p, read: x => !!x.hold, write: (el, v) => { el.textContent = v ? 'After the last keyframe the clip keeps its last values.' : 'After the last keyframe the clip goes straight back to the values at its first keyframe.'; } });
  s.appendChild(p);
}
