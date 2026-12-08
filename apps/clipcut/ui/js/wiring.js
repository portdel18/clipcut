/* ClipCut interface: wiring the page: buttons, box select, zoom, copy and paste, voiceover, scene splits, freeze, right-click menus. */
'use strict';

/* ---------- wiring ---------- */
const click = (sel, fn) => $(sel).addEventListener('click', fn);
click('#import-btn', importClips);
click('#empty-import', importClips);
click('#import-audio-btn', importSound);
click('#tab-media', () => showTab('media'));
click('#tab-audio', () => showTab('audio'));
click('#tab-text', () => showTab('text'));
click('#tab-captions', () => showTab('captions'));
click('#tab-transitions', () => showTab('transitions'));
click('#tab-graphics', () => openGraphics());
click('#tab-filters', () => showTab('filters'));
click('#tab-mixer', () => showTab('mixer'));
click('#tab-markers', () => showTab('markers'));
click('#mk-add', () => addMarker());
click('#mk-chapters', () => copyChapters());
click('#marker-btn', () => addMarker());
click('#proxy-make', () => makeProxies(null));
click('#proxy-check', checkPlayback);
click('#check-copy', copyCheck);
click('#colour-check', checkColour);
click('#check-close', () => $('#check-dlg').close());
$('#proxy-auto').addEventListener('change', e => setAutoProxies(e.target.checked));
$('#cap-save').addEventListener('click', saveCapStyle);
$('#cap-save-name').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveCapStyle(); } });
$('#gpu-draw').addEventListener('change', e => setGpuDrawing(e.target.checked));
$('#proxy-use').addEventListener('change', e => edit('set_proxies', { on: e.target.checked }));
// the player's quality is the viewer's own choice
try { const q = localStorage.getItem('clipcut.quality'); if (q && [...$('#quality').options].some(o => o.value === q)) $('#quality').value = q; } catch (_) {}
$('#quality').addEventListener('change', () => {
  try { localStorage.setItem('clipcut.quality', quality()); } catch (_) {}
  $('#quality').blur();
  if (S.playing) { pause().then(play); } else if (has()) showFrame(S.t);
});
click('#scopes-btn', () => setScopes(!SC.on));
click('#scopes-close', () => setScopes(false));
$('#scope-kind').addEventListener('change', () => { setScopes(true); $('#scope-kind').blur(); });
try { const k = localStorage.getItem('clipcut.scopes'); if (k) { $('#scope-kind').value = k; setScopes(true); } } catch (_) {}
$('#fl-strength').addEventListener('input', e => sendStrength(e.target.value, flKey));
$('#fl-strength').addEventListener('change', e => { flKey = nextKey('strength'); e.target.blur(); });
$('#fl-strength-n').addEventListener('change', e => { if (Number.isFinite(+e.target.value)) { $('#fl-strength').value = e.target.value; sendStrength(+e.target.value, null); } });
click('#graphics-back', closeGraphics);
$('#guide').value = guideKind;
$('#guide').addEventListener('change', e => { guideKind = e.target.value; try { localStorage.setItem('clipcut.guide', guideKind); } catch (_) {} drawOverlay(); e.target.blur(); });
click('#tr-all', transitionEverywhere);
click('#cap-go', autoCaptions);
click('#cap-cancel', () => invoke('cancel_captions'));
click('#cap-fillers', removeFillers);
click('#cap-pauses', removePauses);
click('#cap-srt', saveSubtitles);
$('#cap-on').addEventListener('change', e => edit('set_captions_on', { on: e.target.checked }));
$('#cap-model').addEventListener('change', e => { try { localStorage.setItem('clipcut.model', e.target.value); } catch (_) {} capNote(); });
$('#cap-lang').addEventListener('change', e => { try { localStorage.setItem('clipcut.lang', e.target.value); } catch (_) {} });
listen('caption-progress', e => {
  const p = e.payload || {};
  $('#cap-bar').style.width = (100 * (p.fraction || 0)).toFixed(1) + '%';
  $('#cap-status').textContent = `${Math.floor(100 * (p.fraction || 0))}% · ${p.status || ''}`;
});
wireTranscript();
wireFind();
wireStill();
click('#play-btn', toggle);
click('#export-btn', exportClip);
click('#new-btn', newProject);
click('#open-btn', showHome);
click('#project-name', projectNameMenu);
click('#home-new', async () => { await newProject(); hideHome(); });
click('#home-open', async () => { await openProject(); if (has()) hideHome(); });
click('#home-back', hideHome);
click('#undo-btn', undo);
click('#redo-btn', redo);
click('#split-btn', split);
click('#freeze-btn', freezeFrame);
click('#delleft-btn', () => splitKeep('right'));
click('#delright-btn', () => splitKeep('left'));
click('#delete-btn', deleteSelection);
click('#snap-btn', toggleSnap);
click('#link-btn', toggleLinkage);
// the engine starts with linkage on: tell it what the person chose
invoke('set_linkage', { on: S.linkage }).catch(() => {});
click('#zoomin-btn', () => setPx(S.px * 1.5));
click('#zoomout-btn', () => setPx(S.px / 1.5));
click('#fit-btn', () => fitZoom());
$('#zoom').addEventListener('input', zoomFromSlider);
$('#zoom').addEventListener('change', e => e.target.blur());
$('#ratio').addEventListener('change', e => setRatio(e.target.value));
$('#stage').addEventListener('pointerdown', stagePointerDown);
// the corner squares show they resize
$('#stage').addEventListener('pointermove', e => {
  const c = has() && !S.playing ? stageClip() : null, r = $('#preview').getBoundingClientRect();
  const k = r.width ? S.tl.width / r.width : 1;
  $('#stage').classList.toggle('corner', !!c && cornerAt(c, (e.clientX - r.left) * k, (e.clientY - r.top) * k, k));
});
$('#stage').addEventListener('wheel', stageWheel, { passive: false });
// Buttons don't take focus (no focus ring after a click), but a click on one does take it away from
// a box, so the keyboard shortcuts work again straight after (J K L once Play was clicked).
document.addEventListener('mousedown', e => {
  if (!e.target.closest('button')) return;
  e.preventDefault();
  const f = document.activeElement;
  if (f && f !== document.body && f.matches('input, select, textarea, [contenteditable]') && !f.closest('dialog') && !e.target.closest('dialog')) f.blur();
});
// a slider, tick box, choice or number that has changed gives the keys back too
document.addEventListener('change', e => {
  const t = e.target;
  if (t instanceof HTMLElement && t.matches('select, input[type=range], input[type=checkbox], input[type=radio], input[type=number], input[type=color]') && !t.closest('dialog')) t.blur();
});

$('#ruler').addEventListener('pointerdown', rulerDown);
content().addEventListener('contextmenu', timelineContextMenu);
$('#ruler').addEventListener('pointermove', e => {
  const m = !S.dragging && markerAt(e.clientX);
  $('#ruler').style.cursor = m ? 'grab' : '';
  $('#ruler').title = m ? `${m.name || 'Marker'}${m.notes ? '\n' + m.notes : ''}\nClick to edit, drag to move` : '';
});
content().addEventListener('pointerdown', e => {
  if (e.target.closest('.clip, .ruler')) return;
  boxSelect(e);
});
/* A drag on empty timeline draws a box: the clips it touches are selected (Ctrl or Shift adds them
   to the selection). A click without a drag puts the playhead there and selects nothing. */
function boxSelect(e) {
  if (!has() || e.button !== 0) return;
  const box = $('#sel-box'), con = content();
  const add = e.ctrlKey || e.metaKey || e.shiftKey;
  const before = add ? new Set(S.sel) : new Set();
  S.sel0 = new Set(S.sel);
  const x0 = e.clientX, y0 = e.clientY;
  // the start in content coordinates, so it stays put when the timeline scrolls under the drag
  const r0 = con.getBoundingClientRect();
  const cx0 = x0 - r0.left, cy0 = y0 - r0.top;
  let started = false;
  follow(e, ev => {
    if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
    started = true;
    const r = con.getBoundingClientRect();
    const cx = ev.clientX - r.left, cy = ev.clientY - r.top;
    const L = Math.min(cx0, cx), T = Math.max(26, Math.min(cy0, cy)), R = Math.max(cx0, cx), B = Math.max(26, Math.max(cy0, cy));
    Object.assign(box.style, { left: L + 'px', top: T + 'px', width: (R - L) + 'px', height: (B - T) + 'px' });
    box.hidden = false;
    const ids = new Set(before);
    for (const [id, el] of S.els) {
      const q = el.getBoundingClientRect();
      if (q.right > r.left + L && q.left < r.left + R && q.bottom > r.top + T && q.top < r.top + B) ids.add(id);
    }
    if (ids.size !== S.sel.size || [...ids].some(id => !S.sel.has(id))) select(ids);
  }, cancelled => {
    box.hidden = true;
    if (started && cancelled) select(S.sel0);
    if (started) return;
    if (!add && (S.sel.size || S.cut != null)) select([]);
    seek(snapTo(timeAt(e.clientX), e, cuts()));
  });
}
scroller().addEventListener('scroll', () => {
  $('#heads-inner').style.transform = `translateY(${-scroller().scrollTop}px)`;
  drawVisible();
});
// Zoom: Ctrl + mouse wheel, or a touchpad pinch (the webview sends a pinch as a Ctrl + wheel with
// small, often fractional steps: spreading two fingers is negative deltaY). Anywhere over the
// timeline, the toolbar and the lane heads included, zooming around the pointer.
const pinchZoom = e => {
  if (!(e.ctrlKey || e.metaKey)) return false;
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
  // a pinch moves a few units an event, a mouse wheel notch about 100
  const k = Math.abs(dy) < 50 ? 0.012 : 0.0015;
  const sc = scroller().getBoundingClientRect();
  // a pinch sends dozens of steps a second: one relayout per screen refresh, all steps together
  zoomStep.factor *= Math.exp(-dy * k);
  zoomStep.x = Math.min(sc.right, Math.max(sc.left, e.clientX));
  if (!zoomStep.queued) {
    zoomStep.queued = true;
    requestAnimationFrame(() => {
      zoomStep.queued = false;
      const f = zoomStep.factor;
      zoomStep.factor = 1;
      setPx(S.px * f, zoomStep.x);
    });
  }
  return true;
};
const zoomStep = { factor: 1, x: 0, queued: false };
/** The page itself never zooms: on Windows the window lets the touchpad's pinch through as Ctrl +
    wheel for the timeline (src/main.rs), which WebView2 would otherwise also use to zoom the whole
    page, as it would Ctrl + = / - / 0. The timeline's own handlers still see the events. */
function noPageZoom(w) {
  w.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) e.preventDefault(); }, { passive: false, capture: true });
  const keys = new Set(['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract', 'Numpad0']);
  w.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && keys.has(e.code)) e.preventDefault(); }, true);
}
noPageZoom(window);
$('.timeline').addEventListener('wheel', e => { if (!e.target.closest('#tl-scroll')) pinchZoom(e); }, { passive: false });
scroller().addEventListener('wheel', e => {
  if (pinchZoom(e)) {
    // zoomed
  } else if (e.shiftKey || scroller().scrollHeight <= scroller().clientHeight + 1) {
    // a plain wheel scrolls through time; with lanes to spare it scrolls them, Shift through time
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); scroller().scrollLeft += e.deltaY; }
  }
}, { passive: false });

/** Ctrl+C: the selected clips (captions are copied as text in the Captions panel). */
async function copyClips() {
  const ids = selectedClips().filter(c => !isCap(c)).map(c => c.id);
  if (!ids.length) { toast('Select the clips to copy first.'); return; }
  try {
    await invoke('copy_clips', { clips: ids });
    const n = ids.length;
    toast(n === 1 ? 'Copied 1 clip: Ctrl+V pastes it at the playhead' : `Copied ${n} clips: Ctrl+V pastes them at the playhead`);
  } catch (e) { toast(e, true); }
}
/** Ctrl+V: copies at the playhead, selected; a graphic plays the same files, nothing is rendered again. */
async function pasteClips() {
  const r = await make('paste_clips', { seconds: S.t });
  if (r) renderSelection();
}
/* ---------- Voiceover (Audio tab): a script spoken onto a sound lane ---------- */
const VO = { voices: null, missing: 0, size: 0, busy: false, audio: null };
const mb = n => `${Math.round(n / 1e6)} MB`;
async function loadVoices() {
  let r;
  try { r = await invoke('voiceover_voices'); } catch (e) { toast(e, true); return; }
  VO.voices = r.voices; VO.missing = r.missing; VO.size = r.size;
  const sel = $('#vo-voice');
  let want = sel.value;
  try { want = want || localStorage.getItem('clipcut.voice') || ''; } catch (_) {}
  sel.innerHTML = '';
  for (const [label, natural] of [['Natural', true], ['Built in', false]]) {
    const g = document.createElement('optgroup');
    g.label = natural ? `Natural${VO.missing ? ' (download once)' : ''}` : 'Built in (robotic, no download)';
    for (const v of r.voices.filter(v => v.natural === natural)) {
      const o = document.createElement('option');
      o.value = v.id;
      o.textContent = natural ? `${v.name} · ${v.gender}` : v.name;
      g.appendChild(o);
    }
    if (g.children.length) sel.appendChild(g);
  }
  const ready = r.voices.filter(v => v.installed);
  sel.value = r.voices.some(v => v.id === want) ? want : (ready.find(v => v.natural) || ready[0] || r.voices[0] || {}).id || '';
  voiceNote();
}
function voiceNote() {
  const v = (VO.voices || []).find(x => x.id === $('#vo-voice').value);
  const need = !!(v && !v.installed);
  $('#vo-get').hidden = !need;
  $('#vo-download').textContent = `Download natural voices (${mb(VO.missing || VO.size)}, once)`;
  $('#vo-note').textContent = v ? (v.description || '') : '';
  $('#vo-listen').disabled = $('#vo-add').disabled = need || VO.busy;
}
function voArgs() {
  return { text: $('#vo-text').value, voice: $('#vo-voice').value, pace: Number($('#vo-pace').value) || 1 };
}
async function listenVoiceover() {
  if (VO.busy) return;
  VO.busy = true; voiceNote();
  $('#vo-listen').textContent = 'Speaking…';
  try {
    const bytes = await invoke('preview_voiceover', voArgs());
    if (VO.audio) { VO.audio.pause(); URL.revokeObjectURL(VO.audio.src); }
    VO.audio = new Audio(URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' })));
    await VO.audio.play();
  } catch (e) { toast(e, true); }
  VO.busy = false; voiceNote();
  $('#vo-listen').textContent = 'Listen';
}
async function addVoiceover() {
  if (VO.busy || !has()) { if (!has()) toast('Open a video first, then add a voiceover to it.', true); return; }
  if (VO.audio) VO.audio.pause();
  VO.busy = true; voiceNote();
  $('#vo-add').textContent = 'Speaking…';
  const r = await make('add_voiceover', () => ({ ...voArgs(), seconds: S.t }));
  VO.busy = false; voiceNote();
  $('#vo-add').textContent = 'Add at the playhead';
  if (r) toast('The voiceover is on a sound lane at the playhead.');
}
async function downloadVoices() {
  if (VO.busy) { invoke('cancel_voices'); return; }
  VO.busy = true;
  $('#vo-download').textContent = 'Stop';
  $('#vo-bar-wrap').hidden = false;
  try { await invoke('download_voices'); toast('The natural voices are ready.'); } catch (e) { if (!/stopped/i.test(String(e))) toast(e, true); }
  VO.busy = false;
  $('#vo-bar-wrap').hidden = true;
  await loadVoices();
}
listen('voice-progress', e => { $('#vo-bar').style.width = (100 * (Number(e.payload) || 0)).toFixed(1) + '%'; });
$('#vo-voice').addEventListener('change', e => { try { localStorage.setItem('clipcut.voice', e.target.value); } catch (_) {} voiceNote(); });
click('#vo-listen', listenVoiceover);
click('#vo-add', addVoiceover);
click('#vo-download', downloadVoices);

/** Split at scene changes: looks at every frame of `clip` (with progress and Stop), then cuts it
    wherever a new shot starts, in one undo step. */
async function splitScenes(clip) {
  if (S.playing) await pause();
  const dlg = $('#scene-dlg');
  $('#scene-bar').style.width = '0';
  $('#scene-meta').textContent = 'Looking at every frame of the clip…';
  $('#scene-cancel').onclick = () => { $('#scene-meta').textContent = 'Stopping…'; invoke('cancel_scenes'); };
  dlg.oncancel = e => { e.preventDefault(); invoke('cancel_scenes'); };
  dlg.showModal();
  let r = null;
  try { r = await serial(() => invoke('split_scenes', { clip })); } catch (e) { dlg.close(); if (!/^stopped/i.test(String(e))) toast(e, true); return; }
  dlg.close();
  if (!r) return;
  apply(r.timeline);
  toast(r.cuts ? `Cut at ${r.cuts} scene change${r.cuts === 1 ? '' : 's'}.` : 'No scene changes found in this clip: it looks like one shot.');
}
listen('scene-progress', e => {
  const f = Number(e.payload) || 0;
  $('#scene-bar').style.width = (100 * f).toFixed(1) + '%';
  if ($('#scene-meta').textContent !== 'Stopping…') $('#scene-meta').textContent = `Looking at every frame of the clip… ${Math.floor(100 * f)}%`;
});
/** Freezes the frame at the playhead: of the selected video clip under it, else the main track's. */
async function freezeFrame() {
  if (!has()) return;
  const sel = selectedClips().find(c => c.track[0] === 'V' && c.kind === 'video' && c.start <= S.t + 1e-6 && c.end > S.t);
  const r = await make('freeze', { seconds: S.t, clip: sel ? sel.id : null, length: FREEZE_SECONDS });
  if (r) toast(`Frame frozen for ${FREEZE_SECONDS} seconds: trim the still to change how long`);
}
const FREEZE_SECONDS = 3;

/* ---------- right-click menus ----------
   ClipCut's own menus (the web view's Back / Reload / Inspect menu never shows: Reload would throw
   the interface away mid-edit). Text boxes keep the system's menu for cut, copy, paste and spelling. */
const MENU = { el: null };
const typingTarget = t => !!(t && t.closest && t.closest('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, [contenteditable="true"]'));
function closeMenu() {
  if (!MENU.el) return;
  MENU.el.remove();
  MENU.el = null;
}
/** Shows a menu at (x, y): items `{ label, keys?, fn, disabled? }`, `'-'` for a line between groups. */
function showMenu(x, y, items) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  m.id = 'context-menu';
  m.setAttribute('role', 'menu');
  for (const it of items) {
    if (it === '-') { const hr = document.createElement('div'); hr.className = 'menu-sep'; m.appendChild(hr); continue; }
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    if (it.id) b.dataset.item = it.id;
    b.innerHTML = `<span></span><kbd></kbd>`;
    b.firstChild.textContent = it.label;
    b.lastChild.textContent = it.keys ? keyText(it.keys) : '';
    b.addEventListener('click', () => { closeMenu(); it.fn(); });
    m.appendChild(b);
  }
  // drop separators at the ends and doubled ones (items left out)
  for (const sep of [...m.querySelectorAll('.menu-sep')]) {
    const prev = sep.previousElementSibling, next = sep.nextElementSibling;
    if (!prev || !next || next.classList.contains('menu-sep')) sep.remove();
  }
  if (!m.children.length) return;
  document.body.appendChild(m);
  // kept inside the window
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  MENU.el = m;
  const first = m.querySelector('button:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
}
document.addEventListener('pointerdown', e => { if (MENU.el && !MENU.el.contains(e.target)) closeMenu(); }, true);
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);
document.addEventListener('keydown', e => {
  if (!MENU.el) return;
  const items = [...MENU.el.querySelectorAll('button:not(:disabled)')];
  const at = items.indexOf(document.activeElement);
  if (e.key === 'Escape') closeMenu();
  else if (e.key === 'ArrowDown') items[(at + 1) % items.length]?.focus();
  else if (e.key === 'ArrowUp') items[(at - 1 + items.length) % items.length]?.focus();
  else if (e.key === 'Enter' || e.key === ' ') { if (at >= 0) items[at].click(); }
  else return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
/** No web-view menu anywhere in a document (`doc`: ClipCut's, or Graphics' page in its frame). */
function noWebMenu(doc) {
  doc.addEventListener('contextmenu', e => { if (!typingTarget(e.target)) e.preventDefault(); });
}
noWebMenu(document);

/** What a right-click on clip `c` offers. */
function clipMenu(c) {
  const sel = selectedClips();
  const one = sel.length === 1 ? sel[0] : null;
  const under = sel.some(x => x.start <= S.t + 1e-6 && x.end > S.t + 1e-6);
  const video = one && one.track[0] === 'V' && one.kind === 'video' && !one.props.freeze && one.start <= S.t + 1e-6 && one.end > S.t;
  const pic = one && (one.track[0] === 'V' ? one : one.link && S.tl.clips.find(v => v.link === one.link && v.track[0] === 'V'));
  const snd = one && (one.track[0] === 'A' ? one : soundOf(one));
  const items = [
    { id: 'split', label: 'Split at the playhead', keys: 'split', fn: () => split(), disabled: !under },
    { id: 'freeze', label: 'Freeze the frame at the playhead', keys: 'freeze', fn: () => freezeFrame(), disabled: !video },
    '-',
    { id: 'copy', label: sel.length > 1 ? `Copy ${sel.length} clips` : 'Copy', keys: 'copy', fn: () => copyClips() },
    { id: 'paste', label: 'Paste at the playhead', keys: 'paste', fn: () => pasteClips() },
    { id: 'delete', label: sel.length > 1 ? `Delete ${sel.length} clips` : 'Delete', keys: 'delete', fn: () => deleteSelection() },
    '-',
  ];
  if (one && one.graphic) items.push({ id: 'graphic', label: 'Edit in Graphics', fn: () => openGraphics(one.id) });
  if (one && !isCap(one) && one.kind !== 'text' && one.kind !== 'image') items.push({ id: 'reverse', label: one.props.reverse ? 'Play forwards again' : 'Reverse', fn: () => edit('set_reverse', { clips: [one.id], on: !one.props.reverse }) });
  if (pic && snd && one) {
    if (snd.track === 'A1') items.push({ id: 'extract', label: 'Extract audio', fn: () => make('extract_audio', { clip: one.id }) });
    else items.push({ id: 'unlink', label: 'Unlink from picture', fn: () => edit('unlink_sound', { clip: one.id }) });
  } else if (one && one.track[0] === 'A' && one.track !== 'A1' && !one.link && pictureInStep(one)) {
    items.push({ id: 'link', label: 'Link to picture', fn: () => edit('link_sound', { clip: one.id }) });
  }
  if (one && one.kind === 'text' && !one.title) items.push({ id: 'title', label: 'Save as title', fn: () => saveAsTitle(clipById(one.id)) });
  return items;
}
function clipContextMenu(c, e) {
  e.preventDefault();
  e.stopPropagation();
  if (!S.sel.has(c.id)) select([c.id]);
  showMenu(e.clientX, e.clientY, clipMenu(clipById(c.id) || c));
}
/** A right-click on the timeline where there is no clip. */
function timelineContextMenu(e) {
  if (!has() || e.target.closest('.clip')) return;
  e.preventDefault();
  showMenu(e.clientX, e.clientY, [
    { id: 'paste', label: 'Paste at the playhead', keys: 'paste', fn: () => pasteClips() },
    { id: 'marker', label: 'Add a marker at the playhead', keys: 'marker', fn: () => addMarker() },
    '-',
    { id: 'select-all', label: 'Select every clip', keys: 'select-all', fn: () => select(visibleClips().map(c => c.id)) },
  ]);
}
