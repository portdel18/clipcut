/* ClipCut interface: talks to the Rust side through Tauri commands (apps/clipcut/src/main.rs and
   editing.rs). Every edit comes back as the whole timeline (`TimelineView`), which `apply` redraws.

   The timeline is CapCut's: one magnetic main track (its clips always sit back to back, so a
   delete or a trim closes up), lanes above it for overlay video, pictures and text, and lanes below
   it for music and voiceover. Lane clips stay where they are put.

   The preview shows the frame the engine renders at the playhead; while playing, the sound card is
   the clock and the picture follows it.

   It is split by area into the files in ui/js, which index.html loads in order: this one first
   (constants, the state `S`, small helpers, edits one at a time, `apply`), then the rest. They are
   plain scripts sharing one set of names (no build step), so code that runs while a file loads, or
   an answer it waits for, may use only what that file and the ones before it declare. */
'use strict';
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = s => document.querySelector(s);

const PAD = 16;          // the timeline's left padding, px
const SNAP_PX = 10;      // snapping reach
const EDGE_PX = 100;     // auto-scroll zone at the timeline's edges while dragging
const EDGE_STEP = 15;    // px per frame it scrolls by
const MAX_PX = 600;      // px per second at full zoom (about 20 px a frame at 30 fps)
const THUMB_W = 192;     // filmstrip pictures are rendered this wide
const SAVE_MS = 800;     // autosave this long after the last edit
const PEAKS_PER_SECOND = 100;
const ROW = { main: 84, video: 54, audio: 54, caption: 28, gap: 6, top: 14 };

const S = {
  tl: null,              // TimelineView from the engine
  t: 0,                  // playhead, seconds
  playing: false,
  px: 60,                // timeline zoom, px per second
  sel: new Set(),        // selected clip ids (main track and lanes; never the main track's sound)
  kf: null,              // a keyframe singled out on the timeline: {clip, t}
  cut: null,             // or the selected cut on the main track: the clip before it
  snap: true,
  // linkage: lane clips follow the main-track clip they start on (linkage.rs)
  linkage: (() => { try { return localStorage.getItem('clipcut.linkage') !== 'off'; } catch (_) { return true; } })(),
  frameBusy: false,      // a preview frame request is in flight
  want: null,            // the latest preview asked for while busy
  geom: new Map(),       // clip id → where a drag shows it (overrides its real place)
  dragging: false,
  els: new Map(),        // clip id → element
  rows: [],              // lanes on screen, top to bottom: {id, kind: video|main|audio, top, h}
};

/* ---------- small helpers ---------- */
let toastTimer = 0;
function toast(msg, err = false) {
  const el = $('#toast');
  el.textContent = cap(String(msg));
  el.classList.toggle('err', err);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, err ? 6000 : 3500);
}
// a message that starts with a file's name keeps the name as it is
const cap = s => !s || /^[^\n:]+\.[a-z0-9]{2,5}:/i.test(s) ? s : s[0].toUpperCase() + s.slice(1);
const pad = n => String(n).padStart(2, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function fmt(sec) {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = Math.floor(sec) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}
/** hh:mm:ss:ff */
function fmtFrames(sec, fps = S.tl ? S.tl.fps : 30) {
  const total = Math.round(Math.max(0, sec) * fps);
  const f = total % Math.round(fps), whole = Math.floor(total / Math.round(fps));
  return `${fmt(whole)}:${pad(f)}`;
}
/** mm:ss:ff, with hours only when there are some. */
const tcShort = sec => sec >= 3600 ? fmtFrames(sec) : fmtFrames(sec).slice(3);
/** A short length: 4.5s, 1:05, 1:02:03. */
function fmtLen(sec) {
  if (sec < 60) return `${(Math.round(sec * 10) / 10).toFixed(1)}s`;
  const t = fmt(sec);
  return sec < 3600 ? t.slice(3) : t;
}
/** Decodes a frame or thumb reply: width, height (u32 LE), then RGBA. */
function toImage(buf) {
  const dv = new DataView(buf);
  const w = dv.getUint32(0, true), h = dv.getUint32(4, true);
  return new ImageData(new Uint8ClampedArray(buf, 8, w * h * 4), w, h);
}
function toCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(img, 0, 0);
  return c;
}
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = {
  eye: svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: svg('<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.1 6.1C3.6 7.8 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 4.9-1.3"/>'),
  sound: svg('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>'),
  muted: svg('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 5M22 9l-5 5"/>'),
  music: svg('<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  transition: svg('<path d="M3 6l9 6-9 6zM21 6l-9 6 9 6z"/>'),
  camera: svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
};
const has = () => !!(S.tl && S.tl.hasSequence);
const dur = () => has() ? S.tl.duration : 0;
const frameStep = () => 1 / Math.max(1, S.tl ? S.tl.fps : 30);
const clampT = t => has() ? Math.min(Math.max(0, t), Math.max(0, dur() - frameStep())) : 0;
const snapFrame = t => Math.round(t / frameStep()) * frameStep();
const byStart = (a, b) => a.start - b.start;
/** Main-track clips in order. */
const mainClips = () => S.tl ? S.tl.clips.filter(c => c.track === 'V1').sort(byStart) : [];
/** Every clip the timeline shows: all but the main track's own sound, which is drawn inside it. */
const visibleClips = () => S.tl ? S.tl.clips.filter(c => c.track !== 'A1') : [];
const clipById = id => S.tl && (S.tl.clips.find(c => c.id === id) || capClips().find(c => c.id === id));
const isMain = c => c.track === 'V1';
/** Sound on a lane that Extract Audio took from a main-track clip and is still linked to it. */
const isMainSound = c => c.track[0] === 'A' && !!c.link && S.tl.clips.some(v => v.track === 'V1' && v.link === c.link);
const laneKind = c => c.track[0] === 'A' ? 'audio' : 'video';
const laneNo = id => parseInt(id.slice(1), 10) || 0;
/** The captions, shaped like clips for the timeline (lane `C1`). */
const capClips = () => S.tl && S.tl.captions.exists ? S.tl.captions.items.map(c => ({ ...c, track: 'C1', kind: 'caption', props: {} })) : [];
const isCap = c => c && c.kind === 'caption';
/** Everything on the timeline's lanes: clips and captions. */
const laneThings = () => visibleClips().concat(capClips());
/** A clip's sound: itself for a sound clip, else its linked sound clip, if any. */
const soundOf = c => c.track[0] === 'A' ? c : (c.link ? S.tl.clips.find(a => a.link === c.link && a.track[0] === 'A') : null);
const hasSound = c => !!soundOf(c);
const mediaOf = item => S.tl && S.tl.media.find(m => m.item === item);
const laneOn = id => { const l = S.tl.lanes.find(l => l.id === id); return !l || l.on; };
const geom = c => S.geom.get(c.id) || c;
const content = () => $('#tl-content');
const scroller = () => $('#tl-scroll');
/** The timeline time under a pointer. */
const timeAt = clientX => (clientX - content().getBoundingClientRect().left - PAD) / S.px;
/** A pointer's height inside the lanes. */
const yAt = clientY => clientY - $('#rows').getBoundingClientRect().top;

/* ---------- edits: one at a time, in order ---------- */
let chain = Promise.resolve();
function serial(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}
/** Runs an engine command after any edit before it; `args` may be a function, read when it runs. */
function run(cmd, args = {}) {
  return serial(async () => {
    if (S.playing) await pause();
    try {
      return await invoke(cmd, typeof args === 'function' ? args() : args);
    } catch (e) {
      toast(e, true);
      return null;
    }
  });
}
async function edit(cmd, args) {
  const tl = await run(cmd, args);
  if (tl) apply(tl);
  return tl;
}
/** An edit that makes clips (`{timeline, clips}`): they become the selection. */
async function make(cmd, args) {
  const r = await run(cmd, args);
  if (!r) return null;
  // select what was made, but not a picture's own sound (selecting the picture covers it)
  const made = r.timeline.clips.filter(c => r.clips.includes(c.id));
  S.sel = new Set(made.filter(c => c.track[0] === 'V' || !made.some(v => v.track[0] === 'V' && v.link && v.link === c.link)).map(c => c.id));
  apply(r.timeline);
  return r;
}

/** Redraws everything from a new timeline. */
function apply(tl, { fit = false } = {}) {
  const had = has();
  S.tl = tl;
  const ids = new Set(laneThings().map(c => c.id));
  for (const id of [...S.sel]) if (!ids.has(id)) S.sel.delete(id);
  if (S.cut != null && !mainCuts().some(c => c.from === S.cut)) S.cut = null;
  S.geom.clear();
  S.t = clampT(S.t);
  if (fit || (!had && has())) fitZoom(false);
  $('#empty').hidden = has();
  $('#play-btn').disabled = !has();
  $('#export-btn').disabled = !has();
  $('#ratio').disabled = !has();
  $('#ratio').value = ratioName(tl.width, tl.height);
  $('#tc-total').textContent = fmtFrames(dur());
  renderProject();
  renderMedia();
  renderTrack();
  renderSelection();
  layoutTimeline();
  fitCanvas();
  if (has()) showFrame(S.t); else clearPreview();
  if (tl.project.dirty && has()) saveSoon();
  renderCaptionsPanel();
  renderTransitionsPanel();
  renderMixer();
  renderMarkers();
  filtersSoon();
}
