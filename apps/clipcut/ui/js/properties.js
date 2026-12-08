/* ClipCut interface: selection and the Properties panel: titles, animations, ducking, beats, trimming, speed. */
'use strict';

/* ---------- selection, properties and details ---------- */
/** `kf`: a keyframe singled out on the timeline ({clip, t}), else null. */
function select(ids, kf = null) {
  S.sel = new Set(ids);
  S.cut = null;
  S.kf = kf;
  renderSelection();
}
const isSelKf = (clip, t) => !!S.kf && S.kf.clip === clip && Math.abs(S.kf.t - t) < KF_EPS();
/** A keyframe's diamond: a click singles it out (its clip selected, the playhead on it); a drag
 *  moves it along the clip, frame by frame. */
function kfPointerDown(e, c, t, d) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  select([c.id], { clip: c.id, t });
  seek(t);
  const x0 = e.clientX, step = frameStep();
  const lo = c.start, hi = Math.max(c.start, c.end - step);
  let to = t, moved = false;
  const at = ev => Math.min(hi, Math.max(lo, Math.round((t + (ev.clientX - x0) / S.px) / step) * step));
  const move = ev => {
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    moved = true;
    S.dragging = true;
    to = at(ev);
    d.style.left = ((to - c.start) / (c.end - c.start) * 100) + '%';
    d.title = `Move to ${fmtFrames(to)}`;
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    S.dragging = false;
    if (!moved || Math.abs(to - t) < KF_EPS()) { d.style.left = ((t - c.start) / (c.end - c.start) * 100) + '%'; return; }
    edit('move_keyframes', { clip: c.id, from: t, to }).then(tl => { if (tl) { S.kf = { clip: c.id, t: to }; seek(to); renderSelection(); } });
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}
function renderSelection() {
  refreshLive();
  for (const [id, el] of S.els) {
    el.classList.toggle('sel', S.sel.has(id));
    for (const d of el.querySelectorAll('.kfs i')) d.classList.toggle('sel', isSelKf(id, +d.dataset.t));
  }
  for (const el of document.querySelectorAll('#track .cut, #track .tr-span')) el.classList.toggle('sel', +el.dataset.from === S.cut);
  renderTransitionsPanel();
  renderTools();
  renderProps();
  renderDetails();
  drawOverlay();
}
function selectedClips() { return laneThings().filter(c => S.sel.has(c.id)).sort(byStart); }

/* Property changes: coalesced so a dragged slider sends its latest value, and merged into one undo
   step per drag (the key changes when the drag ends). */
const propQueue = [];
let propBusy = false, keySeq = 0;
const nextKey = name => `${name}:${++keySeq}`;
function queueProps(ids, props, merge = null) {
  // an animated property gets its keyframe at the playhead (kept on the clip)
  const c = ids.length === 1 ? clipById(ids[0]) : null;
  if (c && props.at == null) props = { ...props, at: clamp(S.t, c.start, Math.max(c.start, c.end - frameStep())) };
  const last = propQueue[propQueue.length - 1];
  if (last && merge && last.merge === merge && String(last.ids) === String(ids)) Object.assign(last.props, props);
  else propQueue.push({ ids, props: { ...props }, merge });
  if (!propBusy) flushProps();
}
async function flushProps() {
  propBusy = true;
  try {
    while (propQueue.length) {
      const { ids, props, merge } = propQueue.shift();
      await edit('set_props', { clips: ids, props, merge });
    }
  } finally {
    propBusy = false;
  }
}

/* ---------- titles: the engine's templates and the user's own, in the Text tab ---------- */
const TI = { list: null, thumbs: new Map(), controls: null, clip: null, sig: '' };
async function renderTitles(reload = false) {
  const box = $('#titles');
  if (reload || !TI.list) {
    try { TI.list = await invoke('titles'); } catch (e) { box.innerHTML = '<p class="hint">The titles could not be loaded.</p>'; return; }
  }
  box.innerHTML = '';
  const cats = [...new Set(TI.list.map(t => t.category))];
  for (const cat of cats) {
    const h = document.createElement('h3');
    h.className = 'sub';
    h.textContent = cat;
    box.appendChild(h);
    const grid = document.createElement('div');
    grid.className = 'title-grid';
    for (const t of TI.list.filter(x => x.category === cat)) {
      const b = document.createElement('button');
      b.className = 'title-tile';
      b.id = `title-${t.id.replace(/[^a-z0-9-]/gi, '-')}`;
      b.title = `${t.description || t.name} Click to add it at the playhead.`;
      b.innerHTML = '<span class="pic"></span><span class="name"></span>';
      b.querySelector('.name').textContent = t.name;
      b.addEventListener('click', () => addTitle(t));
      if (t.mine) {
        const x = document.createElement('span');
        x.className = 'remove';
        x.textContent = '×';
        x.title = `Remove ${t.name} from your titles`;
        x.addEventListener('click', async e => {
          e.stopPropagation();
          try { await invoke('remove_title', { id: t.id }); } catch (err) { toast(err, true); return; }
          TI.thumbs.delete(t.id);
          renderTitles(true);
        });
        b.appendChild(x);
      }
      grid.appendChild(b);
      paintTitle(t, b.querySelector('.pic'));
    }
    box.appendChild(grid);
  }
}
async function paintTitle(t, el) {
  let src = TI.thumbs.get(t.id);
  if (!src) {
    try { src = 'data:image/png;base64,' + await invoke('title_thumbnail', { id: t.id, width: 240 }); } catch (_) { return; }
    TI.thumbs.set(t.id, src);
  }
  const img = new Image();
  img.onload = () => {
    // the drawn part of the frame, with a margin, so a lower third isn't a speck in a corner
    const w = img.naturalWidth, h = img.naturalHeight, c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 < 0) { el.appendChild(img); return; }
    const m = Math.max(4, (x1 - x0) * 0.06), bw = Math.min(w, x1 - x0 + 2 * m), bh = Math.min(h, y1 - y0 + 2 * m);
    // keep the tile's 16:9
    const cw = Math.max(bw, bh * 16 / 9), ch = cw * 9 / 16;
    const cx = clamp((x0 + x1) / 2 - cw / 2, 0, Math.max(0, w - cw)), cy = clamp((y0 + y1) / 2 - ch / 2, 0, Math.max(0, h - ch));
    const out = document.createElement('canvas');
    out.width = 240; out.height = 135;
    out.getContext('2d').drawImage(c, cx, cy, Math.min(cw, w), Math.min(ch, h), 0, 0, 240, 135);
    el.appendChild(out);
  };
  img.src = src;
}
async function addTitle(t) {
  if (!has()) { toast('Add a video first: titles go over it.'); return; }
  await make('add_title', () => ({ id: t.id, seconds: S.t }));
}
/** A title's own controls (its words, colours, what shows), in Properties. */
async function titleControls(s, c) {
  const box = document.createElement('div');
  box.className = 'title-controls';
  s.appendChild(box);
  let list;
  try { list = await invoke('title_controls', { clip: c.id }); } catch (e) { box.innerHTML = '<p class="hint">This title has nothing to change.</p>'; return; }
  if (!list.length) { box.innerHTML = '<p class="hint">This title has nothing to change.</p>'; return; }
  const send = (id, value, merge = null) => edit('set_title', { clip: c.id, values: { [id]: value }, merge });
  for (const k of list) {
    const row = document.createElement('label');
    row.className = 'prop wide';
    row.innerHTML = '<span></span>';
    row.firstChild.textContent = k.name;
    let el;
    if (k.kind === 'text') {
      el = document.createElement('textarea');
      el.rows = 1;
      el.value = k.value || '';
      el.addEventListener('keydown', e => e.stopPropagation());
      el.addEventListener('change', () => send(k.id, el.value));
    } else if (k.kind === 'color') {
      el = document.createElement('input');
      el.type = 'color';
      el.value = k.value || '#ffffff';
      let key = nextKey('tcol');
      el.addEventListener('input', () => send(k.id, el.value, key));
      el.addEventListener('change', () => { key = nextKey('tcol'); });
    } else if (k.kind === 'checkbox') {
      row.className = 'check';
      row.innerHTML = '<input type="checkbox"> <span></span>';
      row.lastChild.textContent = k.name;
      el = row.firstChild;
      el.checked = !!k.value;
      el.addEventListener('change', () => send(k.id, el.checked));
    } else if (k.kind === 'slider') {
      el = document.createElement('input');
      el.type = 'range';
      el.min = k.min ?? 0;
      el.max = k.max ?? 100;
      el.step = 'any';
      el.value = k.value ?? 0;
      let key = nextKey('tsl');
      el.addEventListener('input', () => send(k.id, +el.value, key));
      el.addEventListener('change', () => { key = nextKey('tsl'); });
    } else if (k.kind === 'font') {
      el = document.createElement('select');
      const fill = fonts => {
        const cur = (k.value && k.value.family) || '';
        el.innerHTML = '';
        for (const f of new Set([cur, ...fonts].filter(Boolean))) { const o = document.createElement('option'); o.textContent = f; el.appendChild(o); }
        el.value = cur;
      };
      fill(fontList || ['Inter', 'Noto Serif', 'JetBrains Mono']);
      if (!fontList) invoke('fonts').then(l => { fontList = l; fill(l); }).catch(() => {});
      el.addEventListener('change', () => send(k.id, { family: el.value }));
    } else continue;
    el.id = `prop-title-${k.id}`;
    if (row.className !== 'check') row.appendChild(el);
    box.appendChild(row);
  }
}
/** Saves a text clip as one of the user's titles, named by its first line. */
async function saveAsTitle(c) {
  const name = ((c.props.text && c.props.text.text) || 'My title').split('\n')[0].trim().slice(0, 40) || 'My title';
  try { await invoke('save_title', { clip: c.id, name }); } catch (e) { toast(e, true); return; }
  TI.thumbs.clear();
  toast(`Saved as a title: “${name}”. It is in the Text tab, under My Titles.`);
  if (!$('#panel-text').hidden) renderTitles(true); else TI.list = null;
}

/* ---------- text animations (in and out) and music that ducks under speech ---------- */
const AN = { list: null, timer: 0 };
/** Plays a text clip's animation once, so the choice can be seen. */
async function previewAnimation(id, enter) {
  const c = clipById(id), a = c && c.props.text && c.props.text.animations[enter ? 'in' : 'out'];
  if (!a) return;
  clearTimeout(AN.timer);
  const from = enter ? c.start : Math.max(c.start, c.end - a.seconds - 0.4);
  const to = enter ? Math.min(c.end, c.start + a.seconds + 0.4) : c.end;
  await seek(from);
  await play();
  AN.timer = setTimeout(() => { if (S.playing) pause(); }, (to - from) * 1000);
}
/** The Animation section: how a text comes in and goes out, and how long each takes. */
function animationControls(s, ids) {
  if (!AN.list) { s.innerHTML += '<p class="hint">Loading the animations…</p>'; return; }
  for (const [side, enter, label] of [['in', true, 'In'], ['out', false, 'Out']]) {
    const now = c => c.props.text && c.props.text.animations[side];
    const head = document.createElement('div');
    head.className = 'prop wide lead';
    head.innerHTML = `<span>${label}</span>`;
    const opts = [{ id: null, name: 'None' }].concat(AN.list[side]);
    const seg = buttons(opts.map(o => [o.name, o.id ? `${enter ? 'Come in' : 'Go out'} with ${o.name.toLowerCase()}` : `No animation ${enter ? 'in' : 'out'}`, async () => {
      const c = clipById(ids[0]), cur = c && now(c);
      const tl = await edit('set_text_animation', { clips: ids, enter, id: o.id, seconds: cur ? cur.seconds : AN.list.seconds });
      if (tl && o.id) previewAnimation(ids[0], enter);
    }]));
    seg.id = `prop-anim-${side}`;
    head.appendChild(seg);
    controls.push({ el: seg, read: c => { const a = now(c); return a ? a.id : null; }, write: (el, v) => { [...el.children].forEach((b, i) => b.setAttribute('aria-pressed', String(opts[i].id === v))); } });
    s.appendChild(head);
    const row = document.createElement('label');
    row.className = 'prop';
    row.innerHTML = `<span>Length</span><input type="range" min="0.1" max="3" step="0.05"><input type="number" step="0.1" title="seconds">`;
    const [range, num] = row.querySelectorAll('input');
    range.id = `prop-anim-${side}-length`;
    num.dataset.dp = '2';
    let k = nextKey(`anim${side}`);
    const send = (v, merge) => {
      const c = clipById(ids[0]), cur = c && now(c);
      num.value = v;
      if (cur) edit('set_text_animation', { clips: ids, enter, id: cur.id, seconds: +v, merge });
    };
    range.addEventListener('input', () => send(range.value, k));
    range.addEventListener('change', () => { k = nextKey(`anim${side}`); range.blur(); previewAnimation(ids[0], enter); });
    num.addEventListener('change', () => { if (+num.value > 0) { range.value = num.value; send(+num.value, null); } });
    const read = c => { const a = now(c); return a ? a.seconds : AN.list.seconds; };
    controls.push({ el: range, read }, { el: num, read });
    s.appendChild(row);
  }
}
/** Ducking: music on a lane goes quieter while people talk. */
async function setDucking(ids, on, reduceDb) {
  const r = await run('set_ducking', { clips: ids, on, reduceDb });
  if (!r) { propsSig = ''; renderProps(); return; }
  apply(r.timeline);
  if (on) toast(r.dips ? `The music goes down under speech in ${r.dips} ${r.dips === 1 ? 'place' : 'places'}` : 'There is no speech under this music to duck under');
}
function duckingControls(s, ids) {
  const duck = c => (soundOf(c) || c).props.ducking;
  const row = document.createElement('label');
  row.className = 'prop wide';
  row.innerHTML = '<span>Ducking</span><span class="check"><input type="checkbox" id="prop-duck"> Lower under speech</span>';
  const box = row.querySelector('input');
  const amount = document.createElement('label');
  amount.className = 'prop';
  amount.innerHTML = '<span>Lower by</span><input type="range" min="-40" max="-3" step="1"><input type="number" step="1" title="dB">';
  const [range, num] = amount.querySelectorAll('input');
  range.id = 'prop-duck-db';
  num.dataset.dp = '0';
  const want = () => clamp(+range.value || -15, -40, -3);
  const again = buttons([['Update', 'Find the speech again (after moving or trimming clips)', () => setDucking(ids, true, want())]]);
  box.addEventListener('change', () => { amount.hidden = again.hidden = !box.checked; setDucking(ids, box.checked, want()); });
  range.addEventListener('input', () => { num.value = range.value; });
  range.addEventListener('change', () => { range.blur(); if (box.checked) setDucking(ids, true, want()); });
  num.addEventListener('change', () => { range.value = num.value; if (box.checked) setDucking(ids, true, want()); });
  const read = c => { const d = duck(c); return d == null ? -15 : d; };
  // how far, and Update, only while it ducks
  const shown = on => { box.checked = on; amount.hidden = again.hidden = !on; };
  controls.push({ el: box, read: c => duck(c) != null, write: (_, on) => shown(on) }, { el: range, read }, { el: num, read });
  s.appendChild(row);
  s.appendChild(amount);
  s.appendChild(again);
}

/** Beats: marked on music, shown on the clip, snapped to. */
function beatControls(s, ids) {
  const row = document.createElement('div');
  row.className = 'prop wide lead';
  row.innerHTML = '<span>Beats</span>';
  const snd = () => { const c = clipById(ids[0]); return c && (soundOf(c) || c); };
  row.appendChild(buttons([
    ['Mark beats', 'Find the beats of this music and mark them on the clip (things then snap to them)', async () => {
      const r = await run('mark_beats', { clip: ids[0] });
      if (!r) return;
      apply(r.timeline);
      toast(`${r.count} beats marked, ${Math.round(r.bpm)} a minute`);
    }],
    ['Beat at playhead', 'Add a beat at the playhead, or take away the one there', () => edit('toggle_beat', () => ({ clip: ids[0], seconds: S.t }))],
    ['Clear', 'Take every beat off this clip', () => { const c = snd(); if (c && c.beats.length) edit('clear_beats', { clip: ids[0] }); }],
  ]));
  s.appendChild(row);
}
/* ---------- precise trimming: edges to the playhead, slips, nudges, moving a cut ---------- */
const hasMedia = c => c && c.kind !== 'text' && c.kind !== 'image' && !isCap(c);
/** Clip `c`'s start or end to the playhead. */
function trimToPlayhead(c, edgeIn) {
  return edit('trim_to', () => ({ clip: c.id, edgeIn, seconds: S.t }));
}
/** The selected clip shows media `n` frames later (earlier when negative), in the same place. */
async function slipSel(n) {
  const c = selectedClips().length === 1 ? selectedClips()[0] : null;
  if (!hasMedia(c)) { toast('Select one video or sound clip to slip it.'); return; }
  await edit('slip', { clip: c.id, frames: n });
}
/** The selected lane clips `n` frames later (earlier when negative). */
async function nudgeSel(n) {
  const sel = selectedClips().filter(c => !isCap(c));
  if (!sel.length) { toast('Select a clip to move it a frame at a time.'); return; }
  await edit('nudge', { clips: sel.map(c => c.id), frames: n });
}
/** The cut after main-track clip `from`, `n` frames later (earlier when negative). */
async function rollCut(from, n) {
  await edit('roll', { from, frames: n });
}
const NUDGE = '(, and . ; with Shift, 10 frames)';
function trimControls(s, c) {
  s.appendChild(buttons([
    ['Start to playhead', 'Trim the start of the clip to the playhead', () => trimToPlayhead(c, true)],
    ['End to playhead', 'Trim the end of the clip to the playhead', () => trimToPlayhead(c, false)],
  ]));
  if (hasMedia(c)) {
    const row = document.createElement('div');
    row.className = 'prop wide';
    row.innerHTML = '<span title="Other frames of the media, in the same place and length">Slip</span>';
    row.appendChild(buttons([
      ['◀ 1 frame', 'Show the media a frame earlier (Alt+,)', () => slipSel(-1)],
      ['1 frame ▶', 'Show the media a frame later (Alt+.)', () => slipSel(1)],
    ]));
    s.appendChild(row);
  }
  if (!isMain(c)) {
    const row = document.createElement('div');
    row.className = 'prop wide';
    row.innerHTML = '<span>Move</span>';
    row.appendChild(buttons([
      ['◀ 1 frame', `Move the clip a frame earlier ${NUDGE}`, () => nudgeSel(-1)],
      ['1 frame ▶', `Move the clip a frame later ${NUDGE}`, () => nudgeSel(1)],
    ]));
    s.appendChild(row);
  }
}
/** Moving the selected cut: one clip grows as the other shrinks. */
function rollControls(box, from) {
  const row = document.createElement('div');
  row.className = 'prop wide';
  row.innerHTML = '<span title="One clip grows as the other shrinks, so the video keeps its length">Move cut</span>';
  row.appendChild(buttons([
    ['◀ 1 frame', `Move the cut a frame earlier ${NUDGE}`, () => rollCut(from, -1)],
    ['1 frame ▶', `Move the cut a frame later ${NUDGE}`, () => rollCut(from, 1)],
  ]));
  box.appendChild(row);
}

let propsSig = '';
const controls = [];   // {el, read: clip → value, write?(el, v)}
function renderProps() {
  const box = $('#props'), sel = selectedClips();
  if (S.cut != null) {
    const t = transitionAt(S.cut), sig = `cut:${S.cut}:${t ? t.id + ':' + t.max : ''}`;
    $('#props-title').textContent = t ? 'Transition' : 'Cut';
    if (sig === propsSig) { syncTransition(); return; }
    propsSig = sig;
    box.innerHTML = '';
    controls.length = 0;
    transitionControls(box, t);
    rollControls(box, S.cut);
    syncTransition();
    return;
  }
  const one = sel.length === 1 ? sel[0] : null;
  const sig = one ? `${one.id}:${one.kind}:${isCap(one) || isMain(one)}:${!isCap(one) && hasSound(one)}:${keyTimes(one).length > 0}:${pictureClip(one)}:${S.kf && S.kf.clip === one.id ? S.kf.t : ''}:${(chOf(one) || {}).mode || ''}:${!!one.props.key}:${!!one.props.fill}:${voiceSig(one)}:${one.link || ''}:${(soundOf(one) || {}).track || ''}:${!!one.props.freeze}:${one.cutFrom != null}:${!!one.props.reverse}:${(one.props.ramp || []).length > 0}` : `n:${sel.map(c => c.id).join(',')}`;
  $('#props-title').textContent = one ? (one.graphic ? 'Graphic' : one.title ? 'Title' : { text: 'Text', audio: 'Sound', image: 'Picture', caption: 'Caption' }[one.kind] || (isMain(one) ? 'Clip' : 'Overlay')) : sel.length ? `${sel.length} clips` : 'Project';
  if (sig === propsSig) { syncProps(one); return; }
  propsSig = sig;
  box.innerHTML = '';
  controls.length = 0;
  if (!one) {
    if (sel.length > 1) { severalControls(box, sel); syncProps(sel.find(c => !isCap(c))); }
    return;
  }
  const ids = [one.id];
  if (isCap(one)) { captionControls(box, one); syncProps(one); return; }
  // a section named like the panel needs no heading of its own
  const section = title => {
    const s = document.createElement('section');
    if (title.toLowerCase() !== $('#props-title').textContent.toLowerCase()) s.innerHTML = `<h3>${title}</h3>`;
    box.appendChild(s);
    return s;
  };
  if (one.graphic) {
    const s = section('Graphic');
    s.appendChild(buttons([[`Edit in Graphics`, `Open this ${(TOOL_NAMES[one.graphic] || 'graphic').toLowerCase()} in Graphics to change it`, () => openGraphics(one.id)]]));
  }
  if (one.title) titleControls(section('Title'), one);
  if (one.kind === 'text' && !one.title) {
    const t = section('Text');
    textControls(t, ids);
    t.appendChild(buttons([['Save as title', 'Keep this text, its look and its animations as a title to use again (Text tab, My Titles)', () => saveAsTitle(clipById(one.id))]]));
    animationControls(section('Animation'), ids);
  }
  if (visual(one)) {
    const s = section('Picture');
    s.appendChild(slider('Scale', ids, 'scale', { min: 5, max: 400, step: 1, unit: '%', read: c => c.props.scale, kf: 'scale' }));
    s.appendChild(pair('Position', ids, [['x', c => c.props.x], ['y', c => c.props.y]], 'position'));
    s.appendChild(slider('Rotation', ids, 'rotation', { min: -180, max: 180, step: 1, unit: '°', read: c => c.props.rotation, kf: 'rotation' }));
    s.appendChild(slider('Opacity', ids, 'opacity', { min: 0, max: 100, step: 1, unit: '%', read: c => c.props.opacity, kf: 'opacity' }));
    if (one.kind !== 'text') {
      s.appendChild(buttons([
        ['Fit', 'Show the whole picture', () => edit('fit_clips', { clips: ids, fill: false })],
        ['Fill', 'Fill the frame, cropping the edges', () => edit('fit_clips', { clips: ids, fill: true })],
        ['Centre', 'Back to the middle, full size', () => queueProps(ids, { x: S.tl.width / 2, y: S.tl.height / 2, scale: 100, rotation: 0 })],
      ]));
    }
  }
  if (hasSound(one)) {
    const s = section('Sound');
    s.appendChild(slider('Volume', ids, 'volumeDb', { min: -60, max: 15, step: 0.5, unit: 'dB', read: c => (c.live && c.live.volumeDb != null ? c.live.volumeDb : (soundOf(c) || c).props.volumeDb), kf: 'volume' }));
    // fades of the clip's own sound (a main clip's too: its picture's edges are the transitions')
    loudHint(s, one, ids);
    s.appendChild(slider('Fade in', ids, 'fadeIn', { min: 0, max: 10, step: 0.1, unit: 's', read: c => (soundOf(c) || c).props.fadeIn }));
    s.appendChild(slider('Fade out', ids, 'fadeOut', { min: 0, max: 10, step: 0.1, unit: 's', read: c => (soundOf(c) || c).props.fadeOut }));
    if (chOf(one)) channelControls(s, one, ids);
    if (ids.length === 1) trackControls(s, one);
    voiceControls(s, one, ids);
    if (!isMain(one) && !isMainSound(one)) {
      duckingControls(s, ids);
      beatControls(s, ids);
    }
    // a picture's own sound can go on a sound lane, still linked to it, and be parted from it
    const pic = one.track[0] === 'V' ? one : one.link && S.tl.clips.find(v => v.link === one.link && v.track[0] === 'V');
    const snd = one.track[0] === 'A' ? one : soundOf(one);
    if (pic && snd && ids.length === 1) {
      if (snd.track === 'A1') {
        s.appendChild(buttons([['Extract audio', 'Put this clip’s sound on a sound lane under it, still linked to the picture: cuts, trims and the transcript take both', () => make('extract_audio', { clip: one.id })]]));
        s.lastChild.firstChild.id = 'extract-audio';
      } else {
        s.appendChild(buttons([['Unlink from picture', 'Part the sound from its picture, to move and cut it on its own (its words leave the transcript)', () => edit('unlink_sound', { clip: one.id })]]));
        s.lastChild.firstChild.id = 'unlink-sound';
      }
    } else if (one.track[0] === 'A' && one.track !== 'A1' && !one.link && ids.length === 1 && pictureInStep(one)) {
      s.appendChild(buttons([['Link to picture', 'Link this sound back to its picture, so they cut and move together again', () => edit('link_sound', { clip: one.id })]]));
      s.lastChild.firstChild.id = 'link-sound';
    }
  }
  if (visual(one) || hasSound(one)) keyframeControls(section('Keyframes'), one);
  trimControls(section('Trim'), one);
  if (pictureClip(one) && one.kind === 'image' && !one.graphic && !one.title && ids.length === 1) cutoutControls(section('Remove background'), one);
  if (pictureClip(one) && (one.kind === 'video' || one.kind === 'image') && !one.graphic && !one.title) framingControls(section('Crop, flip and blur'), one, ids);
  if (pictureClip(one) && (one.kind === 'video' || one.kind === 'image') && !one.graphic && !one.title) fillControls(section('Background'), one, ids);
  if (pictureClip(one) && (one.kind === 'video' || one.kind === 'image') && !one.graphic && !one.title) keyControls(section('Remove a colour'), one, ids);
  if (pictureClip(one)) adjustControls(box, ids);
  if (one.kind !== 'text' && one.kind !== 'image') {
    const s = section('Speed');
    const presets = [50, 100, 150, 200, 300];
    const seg = buttons(presets.map(p => [`${p / 100}×`, `Play at ${p}%`, () => queueProps(ids, { speed: p })]));
    s.appendChild(seg);
    controls.push({ el: seg, read: c => (c.props.ramp || []).length ? -1 : c.props.speed, write: (el, v) => { [...el.children].forEach((b, i) => b.setAttribute('aria-pressed', String(Math.abs(presets[i] - v) < 0.5))); } });
    s.appendChild(slider('Speed', ids, 'speed', { min: 10, max: 400, step: 5, unit: '%', read: c => c.props.speed, live: false }));
    if (ids.length === 1 && !one.props.freeze && !one.props.reverse) rampControls(s, one);
    const rev = buttons([['Reverse', 'Play the clip backwards', () => edit('set_reverse', { clips: ids, on: !clipById(one.id).props.reverse })]]);
    rev.firstChild.id = 'reverse-btn';
    controls.push({ el: rev, read: c => c.props.reverse, write: (el, v) => el.firstChild.setAttribute('aria-pressed', String(!!v)) });
    if (one.kind === 'video' && one.track[0] === 'V' && !one.props.freeze) {
      const fr = document.createElement('button');
      fr.id = 'freeze-prop';
      fr.textContent = 'Freeze frame';
      fr.title = `Hold the frame at the playhead for ${FREEZE_SECONDS} seconds`;
      fr.addEventListener('click', () => freezeFrame());
      rev.appendChild(fr);
      const sc = document.createElement('button');
      sc.id = 'scenes-prop';
      sc.textContent = 'Split at scene changes';
      sc.title = 'Cut this clip wherever a new shot starts (for footage that is already edited)';
      sc.addEventListener('click', () => splitScenes(one.id));
      rev.appendChild(sc);
    }
    s.appendChild(rev);
    if (hasSound(one)) {
      const kp = document.createElement('label');
      kp.className = 'check';
      kp.innerHTML = '<input type="checkbox" id="keep-pitch"> Keep the voice’s pitch at other speeds';
      const cb = kp.querySelector('input');
      cb.addEventListener('change', () => edit('set_keep_pitch', { clips: ids, on: cb.checked }));
      controls.push({ el: cb, read: c => (soundOf(c) || c).props.keepPitch });
      s.appendChild(kp);
    }
  }
  syncProps(one);
}
/** Speed curves (CapCut's curve speed): `[place in the footage 0…1, speed]` points. */
const RAMPS = [
  ['Moment', 'Fast, slow motion on the middle, fast again', [[0, 2], [0.35, 2], [0.5, 0.3], [0.65, 2], [1, 2]]],
  ['Burst', 'Slow, a fast burst in the middle, slow again', [[0, 0.6], [0.4, 0.6], [0.5, 4], [0.6, 0.6], [1, 0.6]]],
  ['Speed up', 'Starts slow and keeps getting faster', [[0, 0.5], [1, 3]]],
  ['Slow down', 'Starts fast and slows into slow motion', [[0, 3], [1, 0.4]]],
  ['Montage', 'Fast and slow by turns', [[0, 1], [0.2, 3], [0.4, 0.5], [0.6, 3], [0.8, 0.5], [1, 1]]],
  ['Jump', 'Normal speed with a quick jump forward in the middle', [[0, 1], [0.42, 1], [0.5, 6], [0.58, 1], [1, 1]]],
];
const RAMP_LO = 0.1, RAMP_HI = 10;
/** The Speed section's curve: presets, and a graph whose points drag (up is faster, double-click adds or removes one). */
function rampControls(s, one) {
  const wrap = document.createElement('div');
  wrap.className = 'ramp';
  const head = document.createElement('div');
  head.className = 'ramp-head';
  head.innerHTML = '<span>Speed curve</span><span class="ramp-len"></span>';
  wrap.appendChild(head);
  const same = (a, b) => a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 0.005 && Math.abs(p[1] - b[i][1]) < 0.005);
  const set = points => { if (wrap.contains(document.activeElement)) document.activeElement.blur(); return edit('set_ramp', { clip: one.id, points }); };
  const chips = buttons([['None', 'Play at one speed all along', () => set([])], ...RAMPS.map(([n, t, p]) => [n, t, () => set(p)]), ['Custom', 'Start from a flat curve and drag its points', () => set([[0, 1], [0.5, 1], [1, 1]])]]);
  chips.classList.add('ramp-presets');
  chips.id = 'ramp-presets';
  wrap.appendChild(chips);
  const cv = document.createElement('canvas');
  cv.id = 'ramp-graph';
  cv.title = 'Drag a point: up plays faster, down slower. Double-click to add a point, or on one to remove it.';
  wrap.appendChild(cv);
  s.appendChild(wrap);
  let pts = [], drag = -1;
  // speeds are labelled in a margin on the left
  const W = () => cv.clientWidth || 280, H = 110, PAD = 8, LEFT = 34;
  const xOf = at => LEFT + clamp(at, 0, 1) * (W() - LEFT - PAD);
  const yOf = v => PAD + (1 - (Math.log10(clamp(v, RAMP_LO, RAMP_HI)) + 1) / 2) * (H - 2 * PAD);
  const atOf = x => clamp((x - LEFT) / (W() - LEFT - PAD), 0, 1);
  const vOf = y => clamp(10 ** ((1 - (y - PAD) / (H - 2 * PAD)) * 2 - 1), RAMP_LO, RAMP_HI);
  // the speed between points as the engine eases it (flat at each point)
  const valueAt = at => {
    if (!pts.length) return 1;
    if (at <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      if (at <= b[0]) { const u = (at - a[0]) / Math.max(1e-9, b[0] - a[0]); const e = u * u * (3 - 2 * u); return a[1] + (b[1] - a[1]) * e; }
    }
    return pts[pts.length - 1][1];
  };
  const draw = () => {
    const dpr = window.devicePixelRatio || 1, w = W();
    cv.width = Math.round(w * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + 'px';
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, H);
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue('--accent').trim() || '#f4c443', dim = css.getPropertyValue('--faint').trim() || '#6f6d76';
    const well = css.getPropertyValue('--panel-2').trim() || '#242328';
    g.font = `10px ${css.getPropertyValue('--mono').trim() || 'monospace'}`;
    g.fillStyle = dim; g.strokeStyle = dim; g.textBaseline = 'middle';
    for (const v of [0.1, 0.5, 1, 2, 5, 10]) {
      const y = yOf(v);
      g.globalAlpha = v === 1 ? 0.7 : 0.4;
      g.setLineDash(v === 1 ? [4, 3] : [1, 4]);
      g.beginPath(); g.moveTo(LEFT, y); g.lineTo(w - PAD, y); g.stroke();
      if (v !== 5) g.fillText(`${v}×`, 4, y);
    }
    g.setLineDash([]); g.globalAlpha = 1; g.textBaseline = 'alphabetic';
    if (!pts.length) { g.fillStyle = dim; g.textAlign = 'center'; g.fillText('One speed all along', (LEFT + w - PAD) / 2, yOf(1) - 8); g.textAlign = 'left'; return; }
    g.strokeStyle = accent; g.lineWidth = 2;
    g.beginPath();
    for (let x = LEFT; x <= w - PAD; x += 2) { const y = yOf(valueAt(atOf(x))); x === LEFT ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.stroke();
    pts.forEach(([at, v], i) => {
      g.beginPath(); g.arc(xOf(at), yOf(v), i === drag ? 6 : 5, 0, Math.PI * 2);
      g.fillStyle = i === drag ? accent : well; g.fill(); g.stroke();
      if (i === drag) { g.fillStyle = accent; g.fillText(`${v.toFixed(v < 1 ? 2 : 1)}×`, clamp(xOf(at) - 12, LEFT, w - 40), yOf(v) < 22 ? yOf(v) + 18 : yOf(v) - 10); }
    });
  };
  const near = e => {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    return { x, y, i: pts.findIndex(([at, v]) => Math.hypot(xOf(at) - x, yOf(v) - y) < 9) };
  };
  cv.addEventListener('pointerdown', e => {
    const { i } = near(e);
    if (i < 0) return;
    drag = i; cv.setPointerCapture(e.pointerId); draw();
  });
  cv.addEventListener('pointermove', e => {
    if (drag < 0) { cv.style.cursor = near(e).i >= 0 ? 'grab' : 'default'; return; }
    const { x, y } = near(e);
    const p = pts[drag];
    // the first and last points stay at the clip's ends; the others keep their order
    if (drag > 0 && drag < pts.length - 1) p[0] = clamp(atOf(x), pts[drag - 1][0] + 0.02, pts[drag + 1][0] - 0.02);
    p[1] = Math.round(vOf(y) * 100) / 100;
    draw();
  });
  const drop = () => { if (drag < 0) return; drag = -1; draw(); set(pts.map(p => [...p])); };
  cv.addEventListener('pointerup', drop);
  cv.addEventListener('pointercancel', drop);
  cv.addEventListener('dblclick', e => {
    if (!pts.length) return;
    const { x, i } = near(e);
    if (i > 0 && i < pts.length - 1) pts.splice(i, 1);
    else if (i < 0) { const at = atOf(x); pts.push([at, Math.round(valueAt(at) * 100) / 100]); pts.sort((a, b) => a[0] - b[0]); }
    else return;
    set(pts.map(p => [...p]));
  });
  controls.push({ el: wrap, read: c => c, write: (el, c) => {
    pts = (c.props.ramp || []).map(p => [...p]);
    drag = -1;
    [...chips.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === 0 ? !pts.length : i <= RAMPS.length ? same(pts, RAMPS[i - 1][2]) : false)));
    head.querySelector('.ramp-len').textContent = pts.length ? `Plays in ${fmtLen(c.end - c.start)}` : '';
    requestAnimationFrame(draw);
  } });
}
/** Sound on a lane that its picture's clip plays in step with (and has no sound of its own). */
function pictureInStep(a) {
  const half = 0.5 / (S.tl.fps || 30);
  return S.tl.clips.some(v => v.track[0] === 'V' && v.item === a.item && Math.abs(v.start - a.start) <= half && Math.abs(v.sourceIn - a.sourceIn) <= half
    && !(v.link && S.tl.clips.some(x => x.track[0] === 'A' && x.link === v.link)));
}
/** A caption's words and times (its look is the Captions tab's, for all of them). */
function captionControls(box, c) {
  const ta = document.createElement('textarea');
  ta.id = 'prop-caption';
  ta.setAttribute('aria-label', 'Caption');
  ta.addEventListener('keydown', e => e.stopPropagation());
  ta.addEventListener('change', () => edit('set_caption_text', { id: c.id, text: ta.value }));
  controls.push({ el: ta, read: x => x.text });
  box.appendChild(ta);
  const times = document.createElement('div');
  times.className = 'prop';
  times.innerHTML = '<span>From, to</span><input type="number" step="0.1" title="Starts at, seconds"><input type="number" step="0.1" title="Ends at, seconds">';
  const [a, b] = times.querySelectorAll('input');
  a.style.gridColumn = '2';
  const send = () => { if (Number.isFinite(+a.value) && Number.isFinite(+b.value)) edit('retime_caption', { id: c.id, start: +a.value, end: +b.value }); };
  a.addEventListener('change', send);
  b.addEventListener('change', send);
  a.dataset.dp = b.dataset.dp = '2';
  controls.push({ el: a, read: x => x.start }, { el: b, read: x => x.end });
  box.appendChild(times);
  box.appendChild(buttons([
    ['Go to it', 'Move the playhead to this caption', () => { seek(c.start); scrollToTime(c.start); }],
    ['Delete', 'Delete this caption', () => edit('delete_captions', { ids: [c.id] })],
    ['Captions tab', 'Change how all the captions look', () => showTab('captions')],
  ]));
}
function syncTransition() {
  for (const k of controls) {
    if (k.el === document.activeElement) continue;
    const v = k.read();
    if (k.write) k.write(k.el, v); else k.el.value = v;
  }
}
function syncProps(one) {
  if (!one) return;
  const c = liveClip(clipById(one.id));
  if (!c) return;
  for (const k of controls) {
    if (k.el.contains(document.activeElement) && document.activeElement !== document.body && !k.el.matches('.seg')) continue;
    const v = k.read(c);
    if (k.write) k.write(k.el, v);
    else if (k.el.type === 'checkbox') k.el.checked = !!v;
    else k.el.value = v == null ? '' : (typeof v === 'number' ? +v.toFixed(k.el.dataset.dp ? +k.el.dataset.dp : 1) : v);
  }
}
/** A labelled slider with a number box; dragging it is one undo step. */
function slider(label, ids, key, { min, max, step, unit, read, live = true, kf = null }) {
  const row = document.createElement('label');
  row.className = 'prop';
  row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><input type="number" step="${step}" title="${unit}">`;
  if (kf) row.firstChild.prepend(kfButton(ids, kf));
  const [range, num] = row.querySelectorAll('input');
  range.id = `prop-${key}`;
  let k = nextKey(key);
  const send = (v, merge) => { num.value = v; queueProps(ids, { [key]: +v }, merge); };
  range.addEventListener('input', () => { if (live) send(range.value, k); else num.value = range.value; });
  range.addEventListener('change', () => { if (!live) send(range.value, null); k = nextKey(key); range.blur(); });
  num.addEventListener('change', () => { const v = clamp(+num.value, -1e6, 1e6); if (Number.isFinite(v)) { range.value = v; send(v, null); } });
  controls.push({ el: range, read }, { el: num, read });
  return row;
}
/** Two number boxes on one row (position X and Y). */
function pair(label, ids, keys, kf = null) {
  const row = document.createElement('div');
  row.className = 'prop';
  row.innerHTML = `<span>${label}</span><input type="number" step="1" title="X, canvas pixels"><input type="number" step="1" title="Y, canvas pixels">`;
  if (kf) row.firstChild.prepend(kfButton(ids, kf));
  row.querySelectorAll('input').forEach((inp, i) => {
    const [key, read] = keys[i];
    inp.dataset.dp = '0';
    inp.addEventListener('change', () => { if (Number.isFinite(+inp.value)) queueProps(ids, { [key]: +inp.value }); });
    controls.push({ el: inp, read });
  });
  row.querySelectorAll('input')[0].style.gridColumn = '2';
  return row;
}
function buttons(list) {
  const seg = document.createElement('div');
  seg.className = 'seg';
  for (const [label, title, fn] of list) {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', fn);
    seg.appendChild(b);
  }
  return seg;
}
let fontList = null;
function textControls(s, ids) {
  const t = c => c.props.text || {};
  const ta = document.createElement('textarea');
  ta.id = 'prop-text';
  ta.setAttribute('aria-label', 'Text');
  ta.spellcheck = true;
  let typing = 0;
  ta.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => queueProps(ids, { text: ta.value }, `text:${ids}`), 250); });
  ta.addEventListener('keydown', e => e.stopPropagation());
  controls.push({ el: ta, read: c => t(c).text });
  s.appendChild(ta);
  // font
  const fr = document.createElement('label');
  fr.className = 'prop wide';
  fr.innerHTML = '<span>Font</span><select id="prop-font"></select>';
  const sel = fr.querySelector('select');
  const fill = list => {
    const cur = sel.value;
    sel.innerHTML = '';
    for (const f of list) { const o = document.createElement('option'); o.value = o.textContent = f; sel.appendChild(o); }
    if (cur) sel.value = cur;
  };
  fill(fontList || ['Inter', 'Noto Serif', 'JetBrains Mono']);
  if (!fontList) invoke('fonts').then(list => { fontList = list; fill(list); syncProps(clipById(ids[0])); }).catch(() => {});
  sel.addEventListener('change', () => { queueProps(ids, { font: sel.value }); sel.blur(); });
  controls.push({ el: sel, read: c => t(c).font, write: (el, v) => { if (v && ![...el.options].some(o => o.value === v)) { const o = document.createElement('option'); o.value = o.textContent = v; el.appendChild(o); } el.value = v || 'Inter'; } });
  s.appendChild(fr);
  s.appendChild(slider('Size', ids, 'size', { min: 8, max: 400, step: 1, unit: 'px', read: c => t(c).size }));
  // style and alignment
  const style = buttons([
    ['Bold', 'Bold', () => queueProps(ids, { bold: !t(clipById(ids[0])).bold })],
    ['Italic', 'Italic', () => queueProps(ids, { italic: !t(clipById(ids[0])).italic })],
  ]);
  controls.push({ el: style, read: c => t(c), write: (el, v) => { el.children[0].setAttribute('aria-pressed', String(!!v.bold)); el.children[1].setAttribute('aria-pressed', String(!!v.italic)); } });
  const align = buttons(['left', 'center', 'right'].map(a => [cap(a === 'center' ? 'centre' : a), `Align ${a === 'center' ? 'centre' : a}`, () => queueProps(ids, { align: a })]));
  controls.push({ el: align, read: c => t(c).align, write: (el, v) => { ['left', 'center', 'right'].forEach((a, i) => el.children[i].setAttribute('aria-pressed', String(a === v))); } });
  const both = document.createElement('div');
  both.className = 'prop wide';
  both.innerHTML = '<span>Style</span>';
  const pair2 = document.createElement('div');
  pair2.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
  pair2.append(style, align);
  both.appendChild(pair2);
  s.appendChild(both);
  // colours, outline, shadow, box
  s.appendChild(colorRow('Colour', ids, null, 'color', c => t(c).color));
  s.appendChild(colorRow('Outline', ids, ['stroke', c => t(c).stroke], 'strokeColor', c => t(c).strokeColor));
  s.appendChild(slider('Width', ids, 'strokeWidth', { min: 0, max: 40, step: 1, unit: 'px', read: c => t(c).strokeWidth }));
  s.appendChild(colorRow('Box', ids, ['background', c => t(c).background], 'backgroundColor', c => t(c).backgroundColor));
  const sh = document.createElement('label');
  sh.className = 'check';
  sh.innerHTML = '<input type="checkbox" id="prop-shadow"> Shadow';
  const shc = sh.querySelector('input');
  shc.addEventListener('change', () => queueProps(ids, { shadow: shc.checked }));
  controls.push({ el: shc, read: c => t(c).shadow });
  s.appendChild(sh);
}
/** Several clips selected: the settings they share, changed on all of them at once (each slider
    drag one undo step). Values shown are the first clip's. */
function severalControls(box, sel) {
  const clips = sel.filter(c => !isCap(c));
  const ids = clips.map(c => c.id);
  if (!ids.length) return;
  const section = title => { const s = document.createElement('section'); s.innerHTML = `<h3>${title}</h3>`; box.appendChild(s); return s; };
  const sounding = clips.filter(c => hasSound(c));
  if (sounding.length) {
    const s = section(sounding.length === clips.length ? 'Sound' : `Sound (${sounding.length} of ${clips.length} clips have sound)`);
    const sids = sounding.map(c => c.id);
    s.appendChild(slider('Volume', sids, 'volumeDb', { min: -60, max: 15, step: 0.5, unit: 'dB', read: c => (soundOf(c) || c).props.volumeDb }));
    s.appendChild(slider('Fade in', sids, 'fadeIn', { min: 0, max: 10, step: 0.1, unit: 's', read: c => (soundOf(c) || c).props.fadeIn }));
    s.appendChild(slider('Fade out', sids, 'fadeOut', { min: 0, max: 10, step: 0.1, unit: 's', read: c => (soundOf(c) || c).props.fadeOut }));
    s.appendChild(buttons([
      ['Mute', 'Silence every selected clip (volume all the way down)', () => queueProps(sids, { volumeDb: -60 })],
      ['0 dB', 'Every selected clip back to its recorded level', () => queueProps(sids, { volumeDb: 0 })],
    ]));
  }
  const pictures = clips.filter(c => visual(c));
  if (pictures.length) {
    const s = section('Picture');
    s.appendChild(slider('Opacity', pictures.map(c => c.id), 'opacity', { min: 0, max: 100, step: 1, unit: '%', read: c => c.props.opacity }));
  }
  const s = section('Clips');
  s.appendChild(buttons([['Delete', 'Delete every selected clip', () => deleteSelection()]]));
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = `${clips.length} clips selected. Drag one of them to move them all.`;
  s.appendChild(hint);
}
/** A colour, with an on/off switch in front when `toggle` is given. */
function colorRow(label, ids, toggle, key, read) {
  const row = document.createElement('div');
  row.className = 'prop wide';
  row.innerHTML = `<span>${label}</span><div class="check"></div>`;
  const box = row.querySelector('.check');
  if (toggle) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.title = `${label} on or off`;
    cb.addEventListener('change', () => queueProps(ids, { [toggle[0]]: cb.checked }));
    controls.push({ el: cb, read: toggle[1] });
    box.appendChild(cb);
  }
  const col = document.createElement('input');
  col.type = 'color';
  col.title = label;
  let k = nextKey(key);
  col.addEventListener('input', () => queueProps(ids, toggle ? { [key]: col.value, [toggle[0]]: true } : { [key]: col.value }, k));
  col.addEventListener('change', () => { k = nextKey(key); });
  controls.push({ el: col, read });
  box.appendChild(col);
  return row;
}

function renderDetails() {
  let rows;
  const sel = selectedClips();
  const cut = S.cut != null && mainCuts().find(c => c.from === S.cut);
  if (!has()) rows = [['Project', projectName()], ['Clips', 'None yet']];
  else if (cut) {
    const t = transitionAt(cut.from), name = id => { const c = clipById(id); return c ? c.name : ''; };
    rows = [['Transition', t ? t.name : 'None'], ['Cut at', fmtFrames(cut.at)], ['From', name(cut.from)], ['Into', name(cut.to)]];
    if (t) rows.push(['Plays', `${tcShort(t.start)} – ${tcShort(t.end)}`], ['Length', fmtLen(t.end - t.start)]);
  } else if (sel.length === 1 && isCap(sel[0])) {
    const c = sel[0];
    rows = [['Caption', `${tcShort(c.start)} – ${tcShort(c.end)}`], ['Length', fmtLen(c.end - c.start)], ['Speaker', c.speaker || '—']];
  } else if (sel.length === 1) {
    const c = sel[0], m = mediaOf(c.item);
    rows = [
      ['Clip', c.kind === 'text' ? 'Text' : c.name],
      ['Starts at', fmtFrames(c.start)],
      ['Length', fmtFrames(c.end - c.start)],
    ];
    if (c.kind !== 'text') {
      rows.push(['From the media', `${tcShort(c.sourceIn)} – ${tcShort(c.sourceOut)}`], ['Media length', fmtFrames(c.mediaDuration)]);
      if (c.kind !== 'audio') rows.push(['Sound', hasSound(c) ? 'Its own' : 'None']);
      rows.push(['File', m ? m.path : '']);
    }
  } else if (sel.length > 1) {
    rows = [['Selected', `${sel.length} clips`], ['Total length', fmtFrames(sel.reduce((n, c) => n + c.end - c.start, 0))]];
  } else {
    rows = [
      ['Project', projectName()],
      ['Canvas', `${S.tl.width} × ${S.tl.height} (${ratioName(S.tl.width, S.tl.height)})`],
      ['Frame rate', `${+S.tl.fps.toFixed(3)} fps`],
      ['Length', fmtFrames(dur())],
      ['Clips', String(mainClips().length)],
      ['Captions', S.tl.captions.exists ? String(S.tl.captions.items.length) : 'None'],
      ['Saved in', S.tl.project.path || 'Not saved yet'],
    ];
  }
  const dl = $('#details');
  dl.innerHTML = rows.map(() => '<div><dt></dt><dd></dd></div>').join('');
  [...dl.children].forEach((d, k) => {
    d.firstChild.textContent = rows[k][0];
    const path = /^(File|Saved in)$/.test(rows[k][0]);
    // a path is cut at its start; the marks keep it reading left to right inside the rtl box
    d.lastChild.textContent = path ? `‎${rows[k][1]}‎` : rows[k][1];
    d.lastChild.title = rows[k][1];
    d.lastChild.classList.toggle('path', path);
  });
}
