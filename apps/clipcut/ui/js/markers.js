/* ClipCut interface: markers with notes. */
'use strict';

/* ---------- markers with notes (they don't change the picture: playback keeps going) ---------- */
const MK = { sel: null, sig: '', drag: null };
const MARKER_COLOURS = [['#4d9cff', 'Blue'], ['#46c99a', 'Green'], ['#f4c443', 'Yellow'], ['#ff9f43', 'Orange'], ['#ff6b5e', 'Red'], ['#b48cff', 'Purple']];
function markerRun(cmd, args) {
  return serial(async () => {
    try { return await invoke(cmd, args); } catch (e) { toast(e, true); return null; }
  });
}
const markerById = id => ((S.tl && S.tl.markers) || []).find(m => m.id === id);
/** A timeline back from a marker edit: while playing, only the markers, Undo and the ruler change. */
function applyMarkers(tl) {
  if (!S.playing) { apply(tl); return; }
  for (const k of ['markers', 'canUndo', 'canRedo', 'undoLabel', 'redoLabel', 'project']) S.tl[k] = tl[k];
  renderTools();
  drawRuler();
  renderMarkers();
  if (tl.project.dirty) saveSoon();
}
async function addMarker() {
  if (!has()) { toast('Add a video first: markers go on its timeline.'); return; }
  const r = await markerRun('add_marker', { seconds: S.t, name: '', notes: '', colour: null });
  if (!r) return;
  MK.sel = r.marker;
  applyMarkers(r.timeline);
  showTab('markers');
  const name = $(`#mk-list [data-id="${r.marker}"] .mk-name`);
  if (name) name.focus();
}
async function editMarker(id, changes, merge = null) {
  const tl = await markerRun('edit_marker', { id, changes, merge });
  if (tl) applyMarkers(tl);
}
async function deleteMarker(id) {
  const tl = await markerRun('delete_marker', { id });
  if (tl) { if (MK.sel === id) MK.sel = null; applyMarkers(tl); }
}
function selectMarker(id, { jump = true } = {}) {
  MK.sel = id;
  const m = markerById(id);
  if (m && jump) { seek(m.time); scrollToTime(m.time); }
  MK.sig = '';
  renderMarkers();
  drawRuler();
}
/** The Markers tab: every marker with its time, colour, name and notes; the chosen one opens to edit. */
function renderMarkers() {
  const list = $('#mk-list');
  if (!list || $('#panel-markers').hidden) return;
  const ms = (S.tl && S.tl.markers) || [];
  const sig = JSON.stringify([ms, MK.sel]);
  // typing in a marker's boxes is not interrupted by the timeline coming back
  if (sig === MK.sig || list.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return;
  MK.sig = sig;
  list.innerHTML = '';
  if (!ms.length) { const li = document.createElement('li'); li.className = 'meta mk-empty'; li.textContent = 'No markers yet.'; list.appendChild(li); }
  for (const m of ms) {
    const li = document.createElement('li');
    li.className = 'mk-item' + (m.id === MK.sel ? ' sel' : '');
    li.dataset.id = m.id;
    const head = document.createElement('button');
    head.className = 'mk-head';
    head.title = 'Go to this marker';
    head.innerHTML = '<i class="mk-dot"></i><span class="mk-time"></span><span class="mk-title"></span>';
    head.querySelector('.mk-dot').style.background = m.colour;
    head.querySelector('.mk-time').textContent = fmt(m.time).replace(/^00:/, '');
    head.querySelector('.mk-title').textContent = m.name || (m.notes ? m.notes.split('\n')[0] : 'Marker');
    head.addEventListener('click', () => selectMarker(m.id === MK.sel ? null : m.id, { jump: m.id !== MK.sel }));
    li.appendChild(head);
    if (m.id === MK.sel) {
      const box = document.createElement('div');
      box.className = 'mk-edit';
      const name = document.createElement('input');
      name.className = 'mk-name'; name.id = 'mk-name'; name.placeholder = 'Name (a chapter, a shot…)'; name.value = m.name; name.maxLength = 200;
      name.setAttribute('aria-label', 'Marker name');
      const notes = document.createElement('textarea');
      notes.className = 'mk-notes'; notes.id = 'mk-notes'; notes.placeholder = 'Notes'; notes.value = m.notes; notes.rows = 3;
      notes.setAttribute('aria-label', 'Marker notes');
      let typing = 0;
      const send = (key, el) => { clearTimeout(typing); typing = setTimeout(() => editMarker(m.id, { [key]: el.value }, `marker:${m.id}:${key}`), 300); };
      name.addEventListener('input', () => send('name', name));
      notes.addEventListener('input', () => send('notes', notes));
      for (const el of [name, notes]) {
        el.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') el.blur(); });
        el.addEventListener('blur', () => { MK.sig = ''; setTimeout(renderMarkers, 350); });
      }
      const sw = document.createElement('div');
      sw.className = 'mk-colours';
      for (const [hex, label] of MARKER_COLOURS) {
        const b = document.createElement('button');
        b.className = 'mk-swatch'; b.style.background = hex; b.title = label; b.setAttribute('aria-label', label);
        b.setAttribute('aria-pressed', String(m.colour === hex));
        b.addEventListener('click', () => editMarker(m.id, { colour: hex }));
        sw.appendChild(b);
      }
      const del = document.createElement('button');
      del.className = 'btn mk-delete'; del.textContent = 'Delete marker';
      del.addEventListener('click', () => deleteMarker(m.id));
      sw.appendChild(del);
      box.append(name, notes, sw);
      li.appendChild(box);
    }
    list.appendChild(li);
  }
}
async function copyChapters() {
  if (!has()) return;
  let c;
  try { c = await invoke('chapters'); } catch (e) { toast(e, true); return; }
  const probs = $('#mk-problems');
  probs.innerHTML = '';
  for (const p of c.problems) { const li = document.createElement('li'); li.textContent = p; probs.appendChild(li); }
  const box = $('#mk-chapters-text');
  box.value = c.text;
  box.hidden = !c.text;
  if (!c.text) return;
  const done = c.problems.length ? 'Copied. YouTube won’t show them as chapters until the points below are fixed.' : 'The chapters are copied: paste them into the video’s description.';
  try { await navigator.clipboard.writeText(c.text); toast(done); return; } catch (_) { /* below */ }
  box.select();
  try { document.execCommand('copy'); toast(done); } catch (_) { toast('Select the chapters and copy them with Ctrl+C.', true); }
}
/** The marker flag under a pointer on the ruler, if any. */
function markerAt(clientX) {
  const ms = (S.tl && S.tl.markers) || [];
  let best = null, gap = 7;
  for (const m of ms) { const d = Math.abs(timeAt(clientX) - m.time) * S.px; if (d <= gap) { gap = d; best = m; } }
  return best;
}
/** On the ruler: a flag is clicked (open it) or dragged (move it); elsewhere it scrubs. */
function rulerDown(e) {
  const m = has() && e.button === 0 ? markerAt(e.clientX) : null;
  if (!m) { scrubFrom(e, false); return; }
  e.preventDefault();
  const x0 = e.clientX;
  MK.drag = { id: m.id, t: m.time, moved: false };
  follow(e, ev => {
    if (Math.abs(ev.clientX - x0) > 3) MK.drag.moved = true;
    if (MK.drag.moved) { MK.drag.t = Math.max(0, Math.min(dur(), snapTo(timeAt(ev.clientX), ev, cuts()))); drawRuler(); }
  }, () => {
    const d = MK.drag;
    MK.drag = null;
    if (d.moved) editMarker(d.id, { seconds: d.t });
    else { showTab('markers'); selectMarker(d.id); }
    drawRuler();
  }, { scroll: true });
}
