/* ClipCut interface: the timeline divider, file drops, start-up, updates. */
'use strict';

/* The divider above the timeline: drag it to give the timeline more or less of the window. */
{
  const app = $('.app'), bar = $('#tl-split');
  const TL_MIN = 220, TOP_MIN = 300;
  const setTl = frac => {
    const h = window.innerHeight;
    const px = Math.min(Math.max(frac * h, TL_MIN), Math.max(TL_MIN, h - 44 - TOP_MIN));
    app.style.setProperty('--tl-h', px + 'px');
    return px / h;
  };
  let frac = 0.44;
  try { const v = +localStorage.getItem('clipcut.tlHeight'); if (v > 0.1 && v < 0.9) frac = v; } catch (_) {}
  setTl(frac);
  window.addEventListener('resize', () => setTl(frac));
  bar.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
    const move = ev => { frac = setTl((window.innerHeight - ev.clientY) / window.innerHeight); };
    const up = () => {
      bar.classList.remove('dragging');
      bar.removeEventListener('pointermove', move);
      try { localStorage.setItem('clipcut.tlHeight', String(frac)); } catch (_) {}
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up, { once: true });
    bar.addEventListener('pointercancel', up, { once: true });
  });
  bar.addEventListener('dblclick', () => {
    frac = setTl(0.44);
    try { localStorage.removeItem('clipcut.tlHeight'); } catch (_) {}
  });
}

// Files dropped on the window: videos to the end of the main track, sound below it at the playhead.
// While Graphics is open they go to the Clip Studio drop zone under the pointer instead: the window
// takes every drop itself (on Windows the page never sees one), so the files are handed over.
const graphicsOpen = () => !$('#graphics-view').hidden;
listen('tauri://drag-enter', () => { if (!graphicsOpen()) $('#drop-veil').classList.add('on'); });
listen('tauri://drag-leave', () => $('#drop-veil').classList.remove('on'));
listen('tauri://drag-drop', e => {
  $('#drop-veil').classList.remove('on');
  const paths = (e.payload && e.payload.paths) || [];
  if (!paths.length) return;
  if (graphicsOpen()) dropIntoGraphics(paths, e.payload.position);
  else addPaths(paths);
});
const DROP_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
  pdf: 'application/pdf', srt: 'application/x-subrip', vtt: 'text/vtt', txt: 'text/plain',
};
async function dropIntoGraphics(paths, pos) {
  const frame = $('#graphics-frame'), cs = graphicsWin().CS;
  if (!cs || !cs.hosted || !cs.hosted.drop) return;
  const files = [];
  try {
    for (let i = 0; i < paths.length; i++) {
      const name = paths[i].split(/[\\/]/).pop();
      const bytes = await invoke('dropped_file', { index: i });
      files.push(new (graphicsWin().File)([bytes], name, { type: DROP_TYPES[(name.split('.').pop() || '').toLowerCase()] || '' }));
    }
  } catch (err) { toast(String(err), true); return; }
  // the drop's position is in the screen's pixels, the page's in CSS pixels
  const r = frame.getBoundingClientRect(), k = window.devicePixelRatio || 1;
  const x = (pos ? pos.x / k : r.width / 2 + r.left) - r.left, y = (pos ? pos.y / k : r.height / 2 + r.top) - r.top;
  if (!cs.hosted.drop(files, x, y)) toast('Drop it on the preview or a photo, video or sound box of the tool on screen.');
}

renderTextStyles();
// Start-up questions to the app, asked once every script has loaded: their answers redraw parts of the page.
{
  let off = false;
  try { off = localStorage.getItem('clipcut.gpuDrawing') === 'off'; } catch (_) { /* default: on */ }
  setGpuDrawing(off ? false : undefined);
}
invoke('text_animations').then(l => { AN.list = l; propsSig = ''; if (has()) renderProps(); }).catch(() => {});
// The last project comes back (or files given on the command line start a new one)
invoke('restore').then(r => {
  apply(r.timeline, { fit: true });
  if (r.errors.length) toast(r.errors.join('\n'), true);
  // the home screen first, with the last project open behind it (not when started with files)
  if (!r.from_files) showHome();
}).catch(e => {
  toast(e, true);
  invoke('timeline').then(tl => apply(tl, { fit: true })).catch(() => {});
});

/* ---------- updates ---------- */
// The app asks GitHub Releases for a newer version once at start; a build that can't install
// updates itself (no signing key) only links to the Releases page.
const Upd = { info: null, busy: false, test: false };
function showUpdate() {
  const i = Upd.info;
  $('#about-version').textContent = i ? `Version ${i.current}` : '';
  $('#update-btn').hidden = !(i && i.available && i.can_update);
  if (i && i.available) $('#update-btn').textContent = `Update to ${i.available}`;
  $('#about-install').hidden = !(i && i.available && i.can_update) || Upd.busy;
  $('#about-check').hidden = !(i && i.can_update) || Upd.busy;
  $('#about-notes').hidden = !(i && i.available && i.notes);
  // release notes are GitHub's Markdown: shown as plain text
  $('#about-notes').textContent = ((i && i.notes) || '').replace(/^#+\s*/gm, '').replace(/\*\*/g, '');
}
async function checkUpdate(quiet) {
  if (Upd.busy) return;
  if (!quiet) $('#about-status').textContent = 'Checking for updates…';
  try {
    Upd.info = await invoke('check_update');
    const i = Upd.info;
    $('#about-status').textContent = !i.can_update
      ? 'This copy of ClipCut doesn\'t update itself. New versions are on the Releases page.'
      : i.available ? `ClipCut ${i.available} is ready to install. Your project is saved first, then ClipCut restarts.`
      : 'ClipCut is up to date.';
  } catch (e) {
    if (!quiet) $('#about-status').textContent = String(e);
  }
  showUpdate();
  // the end-to-end update test (Windows CI) presses Update and restart itself
  if (Upd.test && Upd.info && Upd.info.available && Upd.info.can_update) installUpdate();
}
async function installUpdate() {
  if (Upd.busy) return;
  if (S.playing) await pause();
  await flushSave();
  Upd.busy = true;
  showUpdate();
  $('#about-status').textContent = `Downloading ClipCut ${Upd.info.available}…`;
  if (!$('#about-dlg').open) $('#about-dlg').showModal();
  try {
    await invoke('install_update');
  } catch (e) {
    $('#about-status').textContent = String(e);
  }
  Upd.busy = false;
  showUpdate();
}
$('#about-btn').onclick = () => {
  showUpdate();
  $('#about-dlg').showModal();
  if (!Upd.info) checkUpdate(false);
};
$('#about-check').onclick = () => checkUpdate(false);
$('#about-install').onclick = installUpdate;
$('#update-btn').onclick = installUpdate;
$('#about-releases').onclick = () => invoke('open_releases').catch(e => toast(e, true));
$('#about-close').onclick = () => $('#about-dlg').close();
$('#about-dlg').oncancel = e => { if (Upd.busy) e.preventDefault(); };
invoke('update_test').then(t => { Upd.test = !!t; }).catch(() => {});
setTimeout(() => checkUpdate(true), 3000);

// For tests and debugging in the web inspector
window.__clipcut = { S, apply, openGraphics, closeGraphics, selectCut, pickTransition, mainCuts, transitionEverywhere, seek, play, pause, split, splitKeep, deleteSelection, undo, redo, select, setPx, fitZoom, saveNow, addPaths, mainClips, addToLane, addText, queueProps, showTab, queueMixer, takeLevels, slipSel, nudgeSel, rollCut, setDucking, previewAnimation, pickExport, addTitle, saveAsTitle, renderTitles, remakeGraphics, offerRemake, checkUpdate, Upd };
