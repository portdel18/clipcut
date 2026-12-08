/* ClipCut interface: stills, Graphics (Clip Studio), the player's overlay. */
'use strict';

/* Stills: a frame of a video file at its own size, for Thumbnails or as a PNG */
// `item` null: a still of the whole video (the timeline's picture); else of that media's footage
const ST = { item: null, t: 0, name: '', fps: 30, len: 0, want: null, busy: false, clip: null, mode: 'video' };
try { ST.mode = localStorage.getItem('clipcut.stillFrom') || 'video'; } catch (_) {}
/** The still at the playhead: of the selected clip under it, else the main track's. */
async function stillAtPlayhead() {
  if (!has()) return;
  const sel = selectedClips().find(c => c.track[0] === 'V' && (c.kind === 'video' || c.kind === 'image') && c.start <= S.t + 1e-6 && c.end > S.t);
  let src = null;
  try { src = await invoke('still_source', { seconds: S.t, clip: sel ? sel.id : null }); } catch (_) { /* only the whole video then */ }
  ST.clip = src && { item: src.item, t: src.seconds };
  if (ST.mode === 'clip' && ST.clip) openStill(src.item, src.seconds);
  else openVideoStill(S.t);
}
/** The still dialog over the whole video: scrubs the timeline, shows everything on screen. */
function openVideoStill(t) {
  ST.item = null;
  ST.len = dur();
  ST.name = projectName();
  ST.fps = (S.tl && S.tl.fps) || 30;
  $('#still-time').max = String(Math.max(0, dur() - frameStep()));
  $('#still-time').disabled = false;
  $('#still-title').textContent = 'Still of the video';
  $('#still-note').textContent = `Everything on screen: every lane, text, graphics and captions, at the video's size (${S.tl.width} × ${S.tl.height}).`;
  showStillFrom('video');
  stillSeek(t);
  if (!$('#still-dlg').open) $('#still-dlg').showModal();
}
function showStillFrom(mode) {
  for (const b of $('#still-from').children) b.setAttribute('aria-pressed', String(b.dataset.v === mode));
  $('#still-from-clip').disabled = !ST.clip;
  $('#still-from-clip').title = ST.clip ? "The clip's own footage, at the file's own size, without anything over it" : 'There is no video or picture clip at the playhead';
}
function openStill(item, t) {
  const m = mediaOf(item);
  if (!m) return;
  if (!ST.clip || ST.clip.item !== item) ST.clip = { item, t };
  showStillFrom('clip');
  $('#still-note').textContent = 'The picture comes from the video file at its own size, without text or captions.';
  ST.item = item;
  ST.len = m.duration;
  ST.name = m.name.replace(/\.[^.]+$/, '');
  ST.fps = m.fps || (S.tl && S.tl.fps) || 30;
  const r = $('#still-time');
  r.max = String(Math.max(0, m.duration - 1 / ST.fps));
  $('#still-title').textContent = `Still from ${m.name}`;
  $('#still-time').disabled = m.kind === 'image';
  stillSeek(t);
  if (!$('#still-dlg').open) $('#still-dlg').showModal();
}
const fmtAt = t => { const mm = Math.floor(t / 60); return `${mm}:${(t - mm * 60).toFixed(2).padStart(5, '0')}`; };
/** The still's name, as Thumbnails and the Save dialog show it. */
const stillName = () => { const mm = Math.floor(ST.t / 60); return `${ST.name} ${String(mm).padStart(2, '0')}m${(ST.t - mm * 60).toFixed(2).padStart(5, '0')}s.png`; };
function stillSeek(t) {
  ST.t = Math.min(Math.max(0, t), +$('#still-time').max || 0);
  $('#still-time').value = String(ST.t);
  $('#still-at').textContent = fmtAt(ST.t);
  stillPaint();
}
/** Shows the frame (only the latest wish waits while one is drawn). */
async function stillPaint() {
  ST.want = ST.t;
  if (ST.busy) return;
  ST.busy = true;
  try {
    while (ST.want != null) {
      const t = ST.want;
      ST.want = null;
      try {
        const img = toImage(ST.item == null
          ? await invoke('frame', { seconds: t, maxWidth: 960, quality: 'full' })
          : await invoke('thumb', { item: ST.item, seconds: t, maxWidth: 960 }));
        const c = $('#still-view');
        c.width = img.width; c.height = img.height;
        c.getContext('2d').putImageData(img, 0, 0);
      } catch (_) { /* the next one */ }
    }
  } finally { ST.busy = false; }
}
async function stillToThumbnails() {
  const { item, t } = ST, name = stillName();
  $('#still-dlg').close();
  let bytes;
  try { bytes = await invoke('still_png', { item, seconds: t }); } catch (e) { toast(e, true); return; }
  await openGraphics(null);
  const w = graphicsWin();
  if (!w || !w.CS || !w.CS.hosted.photo) { toast('Graphics did not load: try again.', true); return; }
  const took = await w.CS.hosted.photo(new w.File([bytes], name, { type: 'image/png' }));
  if (!took) { toast('Thumbnails could not open the still.', true); return; }
  $('#graphics-note').innerHTML = 'Thumbnails, with the still as its photo. <b>Save</b> puts the picture where you choose.';
}
async function stillSave() {
  const { item, t } = ST, name = stillName();
  $('#still-dlg').close();
  try {
    const path = await invoke('save_still', { item, seconds: t, name });
    if (path) toast(`Saved ${path.split(/[\\/]/).pop()}`);
  } catch (e) { toast(e, true); }
}
function wireStill() {
  $('#still-time').addEventListener('input', e => stillSeek(+e.target.value));
  $('#still-prev').onclick = () => stillSeek(ST.t - 1 / ST.fps);
  $('#still-next').onclick = () => stillSeek(ST.t + 1 / ST.fps);
  $('#still-cancel').onclick = () => $('#still-dlg').close();
  $('#still-thumb').onclick = stillToThumbnails;
  $('#still-save').onclick = stillSave;
  $('#still-btn').onclick = stillAtPlayhead;
  for (const b of $('#still-from').children) b.onclick = () => {
    const mode = b.dataset.v;
    if (mode === 'clip' && !ST.clip) return;
    ST.mode = mode;
    try { localStorage.setItem('clipcut.stillFrom', mode); } catch (_) {}
    if (mode === 'clip') openStill(ST.clip.item, ST.clip.t);
    else openVideoStill(S.t);
  };
  $('#still-dlg').addEventListener('keydown', e => {
    if (e.target.closest('input[type="range"]')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); stillSeek(ST.t - 1 / ST.fps); }
    if (e.key === 'ArrowRight') { e.preventDefault(); stillSeek(ST.t + 1 / ST.fps); }
  });
}

/* ---------- Graphics: Clip Studio over the editor; its graphics come in as clips ---------- */
const TOOL_NAMES = { ul: 'Underline', mp: 'Map', sp: 'Split screen', sz: 'Scroll zoom', tl: 'Timeline', nm: 'Numbers', au: 'Audiogram', lt: 'Lower third', cl: 'Closer' };
const GR = { loaded: null, batch: false };
/** Graphics covers the editor: while it shows, the editor underneath can't take focus or clicks. */
function showGraphicsView(on) {
  $('#graphics-view').hidden = !on;
  $('.app').inert = on;
}
const graphicsWin = () => $('#graphics-frame').contentWindow;
/* What Clip Studio calls (see "Inside ClipCut" in graphics/js/core.js): it renders with its own draw
   functions and hands each frame here; the frames go to a folder beside the project, then the timeline. */
window.__clipcutHost = {
  get aspect() { return S.tl && S.tl.hasSequence ? ratioName(S.tl.width, S.tl.height) : '16:9'; },
  begin: info => invoke('graphic_begin', { name: info.name || 'Graphic' }),
  frame: (job, i, bytes, ext) => invoke('graphic_frame', bytes, { headers: { job: String(job), index: String(i), ext } }),
  audio: (job, bytes) => invoke('graphic_audio', bytes, { headers: { job: String(job) } }),
  async finish(job, info) {
    const replace = typeof info.edit === 'number' && clipById(info.edit) ? info.edit : null;
    const r = await run('graphic_finish', { job, info, seconds: S.t, replace });
    if (!r) throw new Error('The graphic could not be added to the video.');
    if (GR.batch) { apply(r.timeline); return; }
    S.sel = new Set(r.clips.filter(id => r.timeline.clips.some(c => c.id === id && c.track[0] === 'V')));
    apply(r.timeline);
    closeGraphics();
    toast(replace != null ? 'Graphic updated' : 'Graphic added at the playhead');
  },
  abort: job => { invoke('graphic_abort', { job }).catch(() => {}); },
  // Thumbnails' background-removal model: ClipCut downloads it once and keeps it (src/cutout.rs)
  async model(name, progress) {
    const off = await listen('cutout-model', e => { try { progress?.(e.payload.done, e.payload.total); } catch (_) {} });
    try { return await invoke('cutout_model', { name }); } finally { off(); }
  },
  // a thumbnail, a rendered video or presets Graphics would download: the Save dialog, then the file
  async save(blob, name) {
    let path;
    try { path = await invoke('save_graphic_file', { name }); } catch (e) { toast(e, true); return null; }
    if (!path) return null;
    try { await invoke('write_graphic_file', new Uint8Array(await blob.arrayBuffer())); } catch (e) { toast(e, true); return null; }
    toast(`Saved ${path.split(/[\\/]/).pop()}`);
    return path;
  },
};
function loadGraphics() {
  if (!GR.loaded) {
    GR.loaded = new Promise((resolve, reject) => {
      const f = $('#graphics-frame');
      f.addEventListener('load', () => {
        try { noPageZoom(graphicsWin()); } catch (_) { /* Graphics zooms as a page, no worse */ }
        try { noWebMenu(graphicsWin().document); } catch (_) { /* the page's own menu, no worse */ }
        return graphicsWin().CS && graphicsWin().CS.hosted ? resolve() : reject(new Error('Graphics did not load.'));
      }, { once: true });
      f.src = 'graphics/index.html';
    });
    GR.loaded.catch(() => { GR.loaded = null; });
  }
  return GR.loaded;
}
/** Opens the Graphics view: for a new graphic, or (`edit`, a clip) to change the graphic it is. */
async function openGraphics(edit = null) {
  if (S.playing) await pause();
  let made = null;
  if (edit != null) {
    try { made = await invoke('graphic_info', { clip: edit }); } catch (e) { toast(e, true); return; }
  }
  showGraphicsView(true);
  try { await loadGraphics(); } catch (e) { showGraphicsView(false); toast(e, true); return; }
  const cs = graphicsWin().CS;
  if (made && made.tool) cs.hosted.open(made.tool, made.state, edit);
  else cs.hosted.open(null);
  // the video's shape, even for a graphic made when it had another
  cs.hosted.setAspect(window.__clipcutHost.aspect);
  showBackdrop(cs, edit);
  $('#graphics-note').innerHTML = made
    ? `Changing <b>${TOOL_NAMES[made.tool] || 'a graphic'}</b>. <b>Update in video</b> puts the new version in its place. Photos, videos and sound it used must be added again.`
    : 'Made with Clip Studio. <b>Add to video</b> puts the graphic on a lane at the playhead.';
  $('#graphics-frame').focus();
}
/** Graphics shows the video under what is being made: the frame at the playhead (or, for a graphic
 *  being changed, inside it), without that graphic. */
async function showBackdrop(cs, edit) {
  if (!cs.hosted.setBackdrop || !has()) return;
  const c = edit != null ? clipById(edit) : null;
  const t = c && (S.t < c.start || S.t >= c.end) ? c.start + Math.min(1, (c.end - c.start) / 2) : S.t;
  try {
    const img = toImage(await invoke('graphic_backdrop', { seconds: t, maxWidth: 960, hide: c ? [c.id] : [] }));
    const cv = toCanvas(img);
    await cs.hosted.setBackdrop(cv.toDataURL('image/jpeg', 0.9));
  } catch (_) { /* designing without it */ }
}
/* After the video changes shape: its graphics, made for the old one, made again for the new one */
const shapeOf = (w, h) => ratioName(w, h);
function graphicsInOtherShape() {
  const want = shapeOf(S.tl.width, S.tl.height);
  return S.tl.clips.filter(c => c.graphic && c.track[0] === 'V').filter(c => {
    const m = mediaOf(c.item);
    return m && m.width && m.height && shapeOf(m.width, m.height) !== want;
  });
}
async function offerRemake() {
  const list = graphicsInOtherShape();
  if (!list.length) return;
  const shape = shapeOf(S.tl.width, S.tl.height);
  const n = list.length;
  $('#remake-text').textContent = `${n === 1 ? 'A graphic was' : `${n} graphics were`} made for another shape. Make ${n === 1 ? 'it' : 'them'} again for ${shape}, in the same places? Graphics renders ${n === 1 ? 'it' : 'each one'} again; photos and videos ${n === 1 ? 'it' : 'they'} used must be added again.`;
  $('#remake-go').textContent = `Make for ${shape}`;
  $('#remake-skip').textContent = n === 1 ? 'Keep it as it is' : 'Keep them as they are';
  const go = await new Promise(done => {
    $('#remake-go').onclick = () => { $('#remake-dlg').close(); done(true); };
    $('#remake-skip').onclick = () => { $('#remake-dlg').close(); done(false); };
    $('#remake-dlg').oncancel = () => done(false);
    $('#remake-dlg').showModal();
  });
  if (go) await remakeGraphics(list.map(c => c.id));
}
async function remakeGraphics(ids) {
  if (S.playing) await pause();
  showGraphicsView(true);
  try { await loadGraphics(); } catch (e) { showGraphicsView(false); toast(e, true); return; }
  const cs = graphicsWin().CS;
  GR.batch = true;
  let done = 0;
  try {
    for (const [k, id] of ids.entries()) {
      let made;
      try { made = await invoke('graphic_info', { clip: id }); } catch (_) { continue; }
      if (!made || !made.tool || !clipById(id)) continue;
      $('#graphics-note').innerHTML = `Making graphics for ${shapeOf(S.tl.width, S.tl.height)}: <b>${k + 1} of ${ids.length}</b> (${TOOL_NAMES[made.tool] || 'graphic'}).`;
      cs.hosted.open(made.tool, made.state, id);
      cs.hosted.setAspect(window.__clipcutHost.aspect);
      const status = await cs.hosted.add(made.tool);
      if (status === 'done') done += 1;
      else if (status !== 'busy') break;
    }
  } finally {
    GR.batch = false;
    closeGraphics();
  }
  toast(done === ids.length ? `${done === 1 ? 'The graphic was' : `All ${done} graphics were`} made for the new shape.` : `${done} of ${ids.length} graphics were made for the new shape. Open the others with Edit in Graphics.`, done < ids.length);
}
function closeGraphics() {
  showGraphicsView(false);
  // a graphic being changed and left unfinished: the next one is new
  try { graphicsWin().CS?.hosted?.open(null); } catch (_) { /* not loaded */ }
  $('#tab-graphics').blur();
}

/* The player's overlay: what TikTok, Reels or Shorts cover (9:16), or the safe zones. Never exported. */
let guideKind = 'none';
try { guideKind = localStorage.getItem('clipcut.guide') || 'none'; } catch (_) {}
function drawGuide(g, w, h) {
  if (guideKind === 'none' || !w || !h) return;
  const tall = S.tl && ratioName(S.tl.width, S.tl.height) === '9:16';
  if (guideKind !== 'safe' && tall && window.CS && window.CS.drawPlatformUI) { window.CS.drawPlatformUI(g, w, h, guideKind); return; }
  g.save();
  g.lineWidth = Math.max(1, w / 640);
  g.setLineDash([6, 5]);
  g.strokeStyle = 'rgba(244,196,67,0.85)';
  g.strokeRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9);
  g.strokeStyle = 'rgba(255,255,255,0.45)';
  g.strokeRect(w * 0.1, h * 0.1, w * 0.8, h * 0.8);
  g.restore();
  if (guideKind !== 'safe' && !tall) {
    g.save();
    g.font = `600 ${Math.max(11, w / 60)}px system-ui, sans-serif`;
    g.fillStyle = 'rgba(244,196,67,0.9)';
    g.fillText('App overlays are for 9:16 videos', w * 0.05 + 6, h * 0.05 + Math.max(14, w / 45));
    g.restore();
  }
}
