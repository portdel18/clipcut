/* ClipCut interface: editing and dragging on the timeline. */
'use strict';

/* ---------- editing ---------- */
async function split() {
  if (!has()) return;
  await edit('split', () => ({ seconds: S.t, selection: [...S.sel] }));
}
async function splitKeep(keep) {
  if (!has()) return;
  const r = await run('split_keep', () => ({ seconds: S.t, selection: [...S.sel], keep }));
  if (!r) return;
  S.t = r.playhead;
  apply(r.timeline);
}
async function deleteSelection() {
  if (S.kf) { await deleteKeyframe(); return; }
  if (transitionAt(S.cut)) { await edit('remove_transitions', { from: [S.cut] }); return; }
  if (!S.sel.size) { toast('Select a clip to delete'); return; }
  const caps = new Set(capClips().map(c => c.id));
  const c = [...S.sel].filter(id => caps.has(id)), v = [...S.sel].filter(id => !caps.has(id));
  if (c.length) await edit('delete_captions', { ids: c });
  if (v.length) await edit('delete_clips', { clips: v });
}
const undo = () => edit('undo');
const redo = () => edit('redo');
/** A lane clip linkage moves with the main track: it starts over a main-track clip (the main
 *  track's own sound and captions follow by their own rules). */
function isLinked(c) {
  if (isCap(c) || isMain(c) || c.track === 'A1' || isMainSound(c)) return false;
  return mainClips().some(m => m.start <= c.start + 1e-6 && c.start < m.end - 1e-6);
}
function toggleLinkage() {
  S.linkage = !S.linkage;
  try { localStorage.setItem('clipcut.linkage', S.linkage ? 'on' : 'off'); } catch (_) {}
  invoke('set_linkage', { on: S.linkage }).catch(e => toast(e, true));
  renderTools();
  renderTrack();
  toast(S.linkage ? 'Linkage on: B-roll, text and sound move with the main-track clip they start on' : 'Linkage off: clips on the lanes stay where they are');
}
function toggleSnap() {
  S.snap = !S.snap;
  renderTools();
  toast(S.snap ? 'Snapping on' : 'Snapping off');
}

/* ---------- dragging ---------- */
/** Follows the pointer until it is released (or Esc), scrolling the timeline when it nears an
    edge. `move(ev)` gets the pointer (and runs again as the timeline scrolls); `end(cancelled)`. */
function follow(e, move, end, { scroll = true } = {}) {
  const sc = scroller();
  let last = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
  let raf = 0, done = false;
  S.dragging = true;
  const tick = () => {
    if (done) return;
    const r = sc.getBoundingClientRect();
    const inRows = last.clientY > r.top - 60 && last.clientY < r.bottom + 60;
    let d = 0;
    if (inRows && last.clientX < r.left + EDGE_PX) d = -EDGE_STEP;
    else if (inRows && last.clientX > r.right - EDGE_PX) d = EDGE_STEP;
    if (d) {
      const before = sc.scrollLeft;
      sc.scrollLeft += d;
      if (sc.scrollLeft !== before) { drawVisible(); move(last); }
    }
    raf = requestAnimationFrame(tick);
  };
  const onMove = ev => {
    last = { clientX: ev.clientX, clientY: ev.clientY, shiftKey: ev.shiftKey };
    if (scroll && !raf) raf = requestAnimationFrame(tick);
    move(last);
  };
  const onKey = ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(true); }
    else if (ev.key === 'Shift') { last = { ...last, shiftKey: ev.type === 'keydown' }; move(last); }
  };
  const onUp = () => finish(false);
  function finish(cancelled) {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    S.dragging = false;
    hideSnap();
    end(cancelled, last);
  }
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
}
/** Pulls `t` to the nearest of `targets` within reach, unless snapping is off or Shift is held. */
function snapTo(t, ev, targets) {
  const best = nearest(t, ev, targets);
  if (best === null) { hideSnap(); return t; }
  showSnap(best);
  return best;
}
function nearest(t, ev, targets) {
  if (!S.snap || ev.shiftKey) return null;
  let best = null, reach = SNAP_PX / S.px;
  for (const x of targets) {
    const d = Math.abs(x - t);
    if (d <= reach) { reach = d; best = x; }
  }
  return best;
}
function showSnap(t) {
  const line = $('#snap-line');
  line.style.left = (PAD + t * S.px) + 'px';
  line.hidden = false;
}
function hideSnap() { $('#snap-line').hidden = true; }
/** Every cut on the main track, and its ends. */
function cuts() {
  const set = new Set([0]);
  for (const c of mainClips()) { set.add(+c.start.toFixed(6)); set.add(+c.end.toFixed(6)); }
  return [...set].sort((a, b) => a - b);
}
/** Where things can snap to: the playhead, the main track's cuts, every other clip's edges, beats. */
function snapTargets(except) {
  const out = [S.t, ...cuts()];
  for (const c of visibleClips()) if (!except.has(c.id)) out.push(c.start, c.end);
  // and the beats of music (of a picture clip's own sound too)
  for (const c of S.tl.clips) if (c.beats && !except.has(c.id) && !except.has((visibleClips().find(v => v.link && v.link === c.link) || {}).id)) out.push(...c.beats);
  return out;
}

/* Scrubbing: the ruler, or the timeline outside the clips */
function scrubFrom(e, deselect) {
  if (!has() || e.button !== 0) return;
  if (deselect && (S.sel.size || S.cut != null)) select([]);
  const at = ev => seek(snapTo(timeAt(ev.clientX), ev, cuts()));
  S.scrubbing = true;
  at(e);
  follow(e, at, () => {
    S.scrubbing = false;
    if (!S.playing) showFrame(S.t);
  });
}

/* Clips: click selects (Ctrl or Shift adds), a drag moves (main clips reorder), the edges trim */
function clipPointerDown(c, el, e) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  // picking the colour to remove: a click on a clip's pictures in the timeline is the colour too
  if (KY.picking && e.target.closest('.pics')) { pickColourFromStrip(el.querySelector('.pics canvas'), e); return; }
  const handle = e.target.closest('.handle');
  if (handle) { (isCap(c) ? captionTrim : startTrim)(c, handle.classList.contains('in') ? 'in' : 'out', e); return; }
  const add = e.ctrlKey || e.metaKey || e.shiftKey;
  const wasSelected = S.sel.has(c.id);
  if (add) {
    const ids = new Set(S.sel);
    if (wasSelected) ids.delete(c.id); else ids.add(c.id);
    select(ids);
    return;
  }
  if (!wasSelected) select([c.id]);
  const after = started => {
    // a plain click on a clip in a group selects just that clip
    if (!started && wasSelected && S.sel.size > 1) select([c.id]);
  };
  if (isCap(c)) captionDrag(c, el, e, after);
  else if (isMain(c) && wasSelected && selectedClips().filter(isMain).length > 1) mainGroupDrag(c, el, e, after);
  else if (isMain(c)) reorderDrag(c, el, e, after);
  else if (wasSelected && groupMembers().length > 1 && groupMembers().some(o => o.id === c.id)) groupDrag(c, el, e, after);
  else laneDrag(c, el, e, after);
}
/** The selected clips a drag moves together: lane clips, not the main track or its sound. */
function groupMembers() {
  const mains = new Set(mainClips().map(m => m.link).filter(l => l != null));
  return [...S.sel].map(clipById).filter(o => o && !isMain(o) && !isCap(o) && !(o.link != null && mains.has(o.link)));
}
/** Several selected lane clips move along the timeline together, each on its own lane. */
function groupDrag(c, el, e, after) {
  const x0 = e.clientX, y0 = e.clientY;
  const members = groupMembers();
  const linked = new Set(members.map(o => o.link).filter(l => l != null));
  const moving = visibleClips().filter(o => members.includes(o) || (o.link != null && linked.has(o.link) && !isMain(o)));
  const ids = new Set(moving.map(o => o.id));
  const targets = snapTargets(ids);
  const grab = timeAt(e.clientX) - c.start, len = c.end - c.start;
  const earliest = Math.min(...moving.map(o => o.start));
  let started = false, shift = 0;
  follow(e, ev => {
    if (!started) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      started = true;
      for (const o of moving) S.els.get(o.id)?.classList.add('dragging');
    }
    let start = timeAt(ev.clientX) - grab;
    const a = nearest(start, ev, targets), b = nearest(start + len, ev, targets);
    if (a !== null && (b === null || Math.abs(a - start) <= Math.abs(b - start - len))) { start = a; showSnap(a); }
    else if (b !== null) { start = b - len; showSnap(b); }
    else hideSnap();
    shift = Math.max(snapFrame(start) - c.start, -earliest);
    for (const o of moving) S.geom.set(o.id, { ...o, start: o.start + shift, end: o.end + shift });
    layoutClips();
    drawVisible();
  }, cancelled => {
    for (const o of moving) S.els.get(o.id)?.classList.remove('dragging');
    S.geom.clear();
    layoutClips();
    drawVisible();
    after(started);
    if (started && !cancelled && Math.abs(shift) > 1e-6) edit('move_clips', { clips: members.map(o => o.id), seconds: shift });
  });
}
function reorderDrag(c, el, e, after) {
  const x0 = e.clientX, y0 = e.clientY;
  let started = false;
  // dragged up above the main track: it leaves it for a lane (the main track's only clip stays)
  const mainRow = rowOf('V1');
  let lift = null, liftStart = c.start;
  const grab = timeAt(e.clientX) - c.start;
  const len = c.end - c.start;
  const others = mainClips().filter(o => o.id !== c.id);
  // the others' places without this clip: where its centre lands among them sets its new place
  const packed = [];
  { let at = 0; for (const o of others) { packed.push({ o, start: at, end: at + o.end - o.start }); at += o.end - o.start; } }
  const from = mainClips().findIndex(o => o.id === c.id);
  let to = from;
  follow(e, ev => {
    if (!started) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      started = true;
      el.classList.add('dragging');
      for (const o of others) S.els.get(o.id)?.classList.add('moving');
    }
    const start = Math.max(0, timeAt(ev.clientX) - grab);
    const y = yAt(ev.clientY);
    lift = mainRow && others.length && y < mainRow.top - 6 ? laneFor(c, y) : null;
    if (lift) {
      // over the lanes: the others close up, and it shows where it would land
      if (lift.id === 'V1') lift = { id: 'V2', dy: mainRow.top - ROW.video - ROW.gap - mainRow.top };
      liftStart = Math.max(0, snapFrame(start));
      S.geom.clear();
      for (const p of packed) S.geom.set(p.o.id, { ...p.o, start: p.start, end: p.end });
      S.geom.set(c.id, { ...c, start: liftStart, end: liftStart + len, dy: lift.dy });
      $('#insert-mark').hidden = true;
      layoutClips();
      drawVisible();
      return;
    }
    const centre = start + len / 2;
    to = packed.filter(p => (p.start + p.end) / 2 < centre).length;
    // the others make room where it would go
    S.geom.clear();
    let at = 0;
    packed.forEach((p, k) => {
      if (k === to) at += len;
      S.geom.set(p.o.id, { ...p.o, start: at, end: at + p.o.end - p.o.start });
      at += p.o.end - p.o.start;
    });
    S.geom.set(c.id, { ...c, start, end: start + len });
    const gap = packed.slice(0, to).reduce((n, p) => n + p.end - p.start, 0);
    const mark = $('#insert-mark');
    mark.style.left = (PAD + gap * S.px) + 'px';
    mark.hidden = false;
    layoutClips();
    drawVisible();
  }, cancelled => {
    $('#insert-mark').hidden = true;
    el.classList.remove('dragging');
    for (const o of others) S.els.get(o.id)?.classList.remove('moving');
    S.geom.clear();
    layoutClips();
    drawVisible();
    after(started);
    if (started && !cancelled && lift) edit('move_clip', { clip: c.id, lane: lift.id, seconds: liftStart });
    else if (started && !cancelled && to !== from) edit('reorder', { clip: c.id, to });
  });
}
/** Several selected main-track clips move as one block, in their order, to where it is dropped;
    the rest close up around them. */
function mainGroupDrag(c, el, e, after) {
  const x0 = e.clientX;
  const all = mainClips();
  const block = all.filter(o => S.sel.has(o.id));
  const others = all.filter(o => !S.sel.has(o.id));
  const len = block.reduce((n, o) => n + o.end - o.start, 0);
  // where in the block the pointer took hold
  const before = block.filter(o => o.start < c.start).reduce((n, o) => n + o.end - o.start, 0);
  const grab = timeAt(e.clientX) - c.start + before;
  const packed = [];
  { let at = 0; for (const o of others) { packed.push({ o, start: at, end: at + o.end - o.start }); at += o.end - o.start; } }
  let started = false, to = 0;
  follow(e, ev => {
    if (!started) {
      if (Math.abs(ev.clientX - x0) < 5) return;
      started = true;
      for (const o of block) S.els.get(o.id)?.classList.add('dragging');
      for (const o of others) S.els.get(o.id)?.classList.add('moving');
    }
    const start = Math.max(0, timeAt(ev.clientX) - grab);
    to = packed.filter(p => (p.start + p.end) / 2 < start + len / 2).length;
    S.geom.clear();
    let at = 0;
    packed.forEach((p, k) => {
      if (k === to) at += len;
      S.geom.set(p.o.id, { ...p.o, start: at, end: at + p.o.end - p.o.start });
      at += p.o.end - p.o.start;
    });
    let b = start;
    for (const o of block) { S.geom.set(o.id, { ...o, start: b, end: b + o.end - o.start }); b += o.end - o.start; }
    const gap = packed.slice(0, to).reduce((n, p) => n + p.end - p.start, 0);
    const mark = $('#insert-mark');
    mark.style.left = (PAD + gap * S.px) + 'px';
    mark.hidden = false;
    layoutClips();
    drawVisible();
  }, cancelled => {
    $('#insert-mark').hidden = true;
    for (const o of all) S.els.get(o.id)?.classList.remove('dragging', 'moving');
    S.geom.clear();
    layoutClips();
    drawVisible();
    after(started);
    if (started && !cancelled) edit('reorder_clips', { clips: block.map(o => o.id), to });
  });
}
/** The lane a lane clip would go to with the pointer at `y`: one of its kind's lanes, or a new
    one past the far edge (above the top overlay lane, below the last sound lane). */
function laneFor(c, y) {
  const kind = laneKind(c);
  const rows = S.rows.filter(r => r.kind === kind);
  const own = rowOf(c.track);
  if (!rows.length || !own) return { id: c.track, dy: 0 };
  const first = rows[0], last = rows[rows.length - 1];
  if (kind === 'video' && y < first.top - 6) {
    const top = Math.max(...S.tl.lanes.filter(l => l.kind === 'video').map(l => laneNo(l.id)));
    return { id: `V${top + 1}`, dy: first.top - ROW.video - ROW.gap - own.top };
  }
  if (kind === 'audio' && y > last.top + last.h + 6) {
    const bottom = Math.max(...S.tl.lanes.filter(l => l.kind === 'audio').map(l => laneNo(l.id)));
    return { id: `A${bottom + 1}`, dy: last.top + last.h + ROW.gap - own.top };
  }
  let best = own, d = Infinity;
  // a picture (not text) can also go down into the main track
  const main = kind === 'video' && c.kind !== 'text' && !isMain(c) ? rowOf('V1') : null;
  for (const r of main ? [...rows, main] : rows) { const dd = Math.abs(y - (r.top + r.h / 2)); if (dd < d) { d = dd; best = r; } }
  return { id: best.id, dy: best.top - own.top };
}
function laneDrag(c, el, e, after) {
  const x0 = e.clientX, y0 = e.clientY;
  let started = false, lane = c.track, start = c.start;
  const grab = timeAt(e.clientX) - c.start, len = c.end - c.start;
  const partner = soundOf(c) && soundOf(c).id !== c.id ? soundOf(c) : (c.link ? visibleClips().find(o => o.link === c.link && o.id !== c.id) : null);
  const moving = new Set([c.id, ...(partner ? [partner.id] : [])]);
  const targets = snapTargets(moving);
  follow(e, ev => {
    if (!started) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      started = true;
      el.classList.add('dragging');
    }
    start = Math.max(0, timeAt(ev.clientX) - grab);
    // snap its start or its end, whichever is nearer something
    const a = nearest(start, ev, targets), b = nearest(start + len, ev, targets);
    if (a !== null && (b === null || Math.abs(a - start) <= Math.abs(b - start - len))) { start = a; showSnap(a); }
    else if (b !== null) { start = b - len; showSnap(b); }
    else hideSnap();
    start = Math.max(0, snapFrame(start));
    const to = laneFor(c, yAt(ev.clientY));
    lane = to.id;
    S.geom.set(c.id, { ...c, start, end: start + len, dy: to.dy });
    if (partner) S.geom.set(partner.id, { ...partner, start: partner.start + start - c.start, end: partner.end + start - c.start });
    layoutClips();
    drawVisible();
  }, cancelled => {
    el.classList.remove('dragging');
    S.geom.clear();
    layoutClips();
    drawVisible();
    after(started);
    if (started && !cancelled && (lane !== c.track || Math.abs(start - c.start) > 1e-6)) edit('move_clip', { clip: c.id, lane, seconds: start });
  });
}

/* Captions: dragged along their lane (they then belong to the words there) or trimmed; they
   never cover one another */
function captionRoom(c) {
  const others = capClips().filter(o => o.id !== c.id);
  return {
    prev: Math.max(0, ...others.filter(o => o.end <= c.start + 1e-6).map(o => o.end)),
    next: Math.min(Infinity, ...others.filter(o => o.start >= c.end - 1e-6).map(o => o.start)),
  };
}
function captionDrag(c, el, e, after) {
  const x0 = e.clientX, len = c.end - c.start, grab = timeAt(e.clientX) - c.start;
  const { prev, next } = captionRoom(c);
  const targets = [S.t, ...cuts(), ...visibleClips().flatMap(o => [o.start, o.end])];
  let started = false, start = c.start;
  follow(e, ev => {
    if (!started) { if (Math.abs(ev.clientX - x0) < 5) return; started = true; el.classList.add('dragging'); }
    start = timeAt(ev.clientX) - grab;
    const a = nearest(start, ev, targets), b = nearest(start + len, ev, targets);
    if (a !== null && (b === null || Math.abs(a - start) <= Math.abs(b - start - len))) { start = a; showSnap(a); }
    else if (b !== null) { start = b - len; showSnap(b); } else hideSnap();
    start = snapFrame(clamp(start, prev, Math.max(prev, next - len)));
    S.geom.set(c.id, { ...c, start, end: start + len });
    layoutClips();
  }, cancelled => {
    el.classList.remove('dragging');
    S.geom.clear();
    layoutClips();
    after(started);
    if (started && !cancelled && Math.abs(start - c.start) > 1e-6) edit('retime_caption', { id: c.id, start, end: start + len });
  });
}
function captionTrim(c, edge, e) {
  if (!S.sel.has(c.id)) select([c.id]);
  const f = frameStep(), x0 = e.clientX, { prev, next } = captionRoom(c);
  const targets = [S.t, ...cuts(), ...visibleClips().flatMap(o => [o.start, o.end])];
  let a = c.start, b = c.end;
  follow(e, ev => {
    const t = snapFrame(snapTo((edge === 'in' ? c.start : c.end) + (ev.clientX - x0) / S.px, ev, targets));
    if (edge === 'in') a = clamp(t, prev, c.end - f); else b = clamp(t, c.start + f, next);
    S.geom.set(c.id, { ...c, start: a, end: b });
    layoutClips();
  }, cancelled => {
    S.geom.clear();
    layoutClips();
    if (!cancelled && (a !== c.start || b !== c.end)) edit('retime_caption', { id: c.id, start: a, end: b });
  });
}

/* Trimming an edge: the clip follows (on the main track, later clips with it); the player shows
   the new first or last frame */
function startTrim(c, edge, e) {
  if (!S.sel.has(c.id)) select([c.id]);
  const f = frameStep(), len = c.end - c.start, main = isMain(c);
  const rate = (c.sourceOut - c.sourceIn) / Math.max(1e-6, len);
  // a lane clip stops at its neighbours on the lane; anything stops at its media's ends
  const lane = visibleClips().filter(o => o.track === c.track && o.id !== c.id);
  const prevEnd = main ? 0 : Math.max(0, ...lane.filter(o => o.end <= c.start + 1e-6).map(o => o.end));
  const nextStart = main ? Infinity : Math.min(Infinity, ...lane.filter(o => o.start >= c.end - 1e-6).map(o => o.start));
  const lo = edge === 'out' ? -(len - f) : -Math.min(c.sourceIn / rate, main ? Infinity : c.start - prevEnd);
  const hi = edge === 'out' ? Math.min((c.mediaDuration - c.sourceOut) / rate, nextStart - c.end) : len - f;
  const x0 = e.clientX, s0 = scroller().scrollLeft;
  const later = main ? mainClips().filter(o => o.start >= c.end - 1e-6 && o.id !== c.id) : [];
  const base = edge === 'out' ? c.end : c.start;
  // later main-track cuts move with an end trim, so only the playhead and earlier cuts pull it
  const targets = main ? [S.t, ...(edge === 'out' ? cuts().filter(t => t <= c.start + 1e-6) : cuts())] : snapTargets(new Set([c.id]));
  const tip = document.createElement('div');
  tip.className = 'trim-tip';
  document.body.appendChild(tip);
  let d = 0;
  follow(e, ev => {
    const raw = base + (ev.clientX - x0 + scroller().scrollLeft - s0) / S.px;
    d = snapFrame(Math.min(hi, Math.max(lo, snapTo(raw, ev, targets) - base)));
    if (edge === 'out') {
      S.geom.set(c.id, { ...c, end: c.end + d, sourceOut: c.sourceOut + d * rate });
      for (const o of later) S.geom.set(o.id, { ...o, start: o.start + d, end: o.end + d });
      extraWidth = Math.max(0, d * S.px);
    } else {
      S.geom.set(c.id, { ...c, start: c.start + d, sourceIn: c.sourceIn + d * rate });
    }
    layoutTimeline();
    tip.textContent = `${d >= 0 ? '+' : '−'}${fmtLen(Math.abs(d))} · ${fmtLen(len + (edge === 'out' ? d : -d))}`;
    const r = S.els.get(c.id).getBoundingClientRect();
    tip.style.left = (edge === 'out' ? r.right : r.left) + 'px';
    tip.style.top = r.top + 'px';
    if (c.kind === 'video' || c.kind === 'image') show({ item: c.item, t: edge === 'out' ? c.sourceOut + d * rate - f : c.sourceIn + d * rate });
  }, cancelled => {
    tip.remove();
    S.geom.clear();
    extraWidth = 0;
    layoutTimeline();
    if (!cancelled && Math.abs(d) >= f / 2) edit('trim', { clip: c.id, edge, delta: d });
    else showFrame(S.t);
  });
}

/* A Media card dragged onto the timeline: between main clips on the main track, as an overlay
   above it, and sound below it (anywhere, for a sound card) */
function startMediaDrag(m, e) {
  const x0 = e.clientX, y0 = e.clientY;
  let ghost = null, drop = null;
  const clips = mainClips(), sound = m.kind === 'audio';
  const box = $('#drop-box');
  follow(e, ev => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      ghost = document.createElement('div');
      ghost.className = 'media-ghost' + (sound ? ' sound' : '');
      const src = mediaThumbs.get(m.item);
      if (src) { const c = document.createElement('canvas'); c.width = 120; c.height = 68; drawCover(c.getContext('2d'), src, 0, 0, 120, 68); ghost.appendChild(c); }
      else ghost.innerHTML = `<div class="sound">${ICON.music}</div>`;
      document.body.appendChild(ghost);
    }
    ghost.style.left = ev.clientX + 'px';
    ghost.style.top = ev.clientY + 'px';
    const r = $('.timeline').getBoundingClientRect();
    const over = ev.clientY >= r.top && ev.clientY <= r.bottom && ev.clientX >= r.left && ev.clientX <= r.right;
    S.geom.clear();
    $('#insert-mark').hidden = true;
    box.hidden = true;
    drop = null;
    if (over && has()) {
      const t = Math.max(0, snapFrame(snapTo(timeAt(ev.clientX), ev, snapTargets(new Set()))));
      const y = yAt(ev.clientY), main = mainRow();
      if (sound || y < main.top - 2) {
        // a lane: shown as a box where it will sit
        drop = { kind: 'lane', t };
        const top = sound ? (S.rows.filter(x => x.kind === 'audio').reduce((a, x) => Math.max(a, x.top + x.h), main.top + main.h) + ROW.gap) : Math.max(0, (S.rows[0].kind === 'video' ? S.rows[0].top : main.top) - ROW.video - ROW.gap);
        box.style.left = (PAD + t * S.px) + 'px';
        box.style.width = Math.max(4, m.duration * S.px) + 'px';
        box.style.top = (26 + top) + 'px';
        box.style.height = (sound ? ROW.audio : ROW.video) + 'px';
        box.hidden = false;
      } else {
        const tt = timeAt(ev.clientX);
        const to = clips.filter(c => (c.start + c.end) / 2 < tt).length;
        drop = { kind: 'main', to };
        const at = to < clips.length ? clips[to].start : dur();
        for (const c of clips.slice(to)) S.geom.set(c.id, { ...c, start: c.start + m.duration, end: c.end + m.duration });
        const mark = $('#insert-mark');
        mark.style.left = (PAD + at * S.px) + 'px';
        mark.hidden = false;
      }
    } else if (over) drop = { kind: 'first' };
    layoutClips();
    drawVisible();
  }, cancelled => {
    ghost?.remove();
    $('#insert-mark').hidden = true;
    box.hidden = true;
    S.geom.clear();
    hideSnap();
    layoutClips();
    drawVisible();
    if (cancelled || !ghost || !drop) return;
    if (drop.kind === 'main') edit('insert_media', { item: m.item, index: drop.to });
    else if (drop.kind === 'lane') addToLane(m.item, drop.t);
    // nothing on the timeline yet: a video dropped anywhere on it starts the sequence
    else if (!sound) appendMedia(m.item);
    else edit('start_with_sound', { item: m.item });
  });
}
