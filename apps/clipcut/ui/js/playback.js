/* ClipCut interface: playback and shuttle. */
'use strict';

/* ---------- playback ---------- */
let raf = 0;
function stopLoop() { cancelAnimationFrame(raf); raf = 0; }
// `speed` above 1 is a shuttle speed (L pressed again): the player keeps the sound's pitch
async function play(speed = 1) {
  if (!has()) return;
  if (S.rate < 0) stopShuttle();
  stopLoop();
  if (S.t >= dur() - frameStep()) S.t = 0;
  try {
    await invoke('play', { from: S.t, maxWidth: previewWidth(), quality: quality(), speed });
  } catch (e) { toast(e, true); return; }
  S.playing = true;
  S.rate = speed;
  setPlayIcon();
  showRate();
  followWords(true);
  drawOverlay();
  const loop = async () => {
    if (!S.playing) return;
    const st = await invoke('playback');
    if (!S.playing) return;
    S.t = st.seconds;
    $('#sound-note').textContent = st.sound ? '' : 'No sound device';
    $('#sound-note').title = st.sound ? '' : 'There is no sound device to play on, so the video plays without sound. Plug in headphones or speakers, then press Play again.';
    updateTime();
    followPlayhead();
    showFrame(S.t);
    pollMeters();
    if (!st.playing) { S.playing = false; S.rate = 1; showRate(); setPlayIcon(); drawOverlay(); settleMeters(); drawVisible(); return; }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}
async function pause() {
  if (S.rate < 0) { stopShuttle(); return; }
  stopLoop();
  S.playing = false;
  $('#tr-follow').hidden = true;
  S.rate = 1;
  showRate();
  setPlayIcon();
  settleMeters();
  try {
    const st = await invoke('pause');
    S.t = clampT(st.seconds);
  } catch (e) { /* keep the last known time */ }
  updateTime();
  showFrame(S.t);
  // the thumbnails skipped while playing
  drawVisible();
}
function toggle() { (S.playing ? pause : play)(); }

/* Shuttle (J K L, as in Premiere): L plays forward and each press goes one step faster
   (`SHUTTLE`: 1×, 1.25×, 1.5×, 1.75×, 2×, 3×… 8×), J the same backward, K stops. Forward is the
   player at that speed, with its sound (pitch kept); backward runs the playhead on the wall clock
   and shows the frames it can, without sound. */
S.rate = 1;
let shuttleRaf = 0;
async function shuttle(rate) {
  if (!has()) return;
  if (rate > 0) { if (!S.playing || S.rate !== rate) await play(rate); return; }
  if (S.playing && S.rate > 0) await pause();
  if (S.t <= 0) S.t = dur();
  const was = S.rate;
  S.rate = rate;
  S.playing = true;
  setPlayIcon();
  showRate();
  if (was !== 1) return;
  let from = S.t, t0 = performance.now(), r = rate;
  const loop = now => {
    if (S.rate >= 0) return;
    // a new speed carries on from where the playhead is
    if (S.rate !== r) { from = S.t; t0 = now; r = S.rate; }
    const t = Math.min(Math.max(from + r * (now - t0) / 1000, 0), dur());
    S.t = t;
    updateTime();
    followPlayhead();
    show({ t, shuttle: true });
    if ((r > 0 && t >= dur()) || (r < 0 && t <= 0)) { stopShuttle(); return; }
    shuttleRaf = requestAnimationFrame(loop);
  };
  shuttleRaf = requestAnimationFrame(loop);
}
// ends backward shuttling (forward speeds are the player, stopped by `pause`)
function stopShuttle() {
  cancelAnimationFrame(shuttleRaf);
  shuttleRaf = 0;
  if (S.rate >= 0) return;
  S.rate = 1;
  S.playing = false;
  S.t = clampT(snapFrame(S.t));
  setPlayIcon();
  showRate();
  invoke('seek', { seconds: S.t }).catch(() => {});
  updateTime();
  showFrame(S.t);
  drawVisible();
}
// J and L step through these speeds, one per press (the last one holds)
const SHUTTLE = [1, 1.25, 1.5, 1.75, 2, 3, 4, 5, 6, 8];
function shuttleOn(dir) {
  const going = S.playing ? S.rate : 0;
  let next = dir;
  if (Math.sign(going) === dir) {
    const at = SHUTTLE.findIndex(r => r >= Math.abs(going) - 1e-9);
    next = dir * SHUTTLE[Math.min(at < 0 ? SHUTTLE.length - 1 : at + 1, SHUTTLE.length - 1)];
  }
  shuttle(next);
}
function showRate() {
  const n = $('#rate-note');
  n.textContent = S.rate === 1 ? '' : `${S.rate < 0 ? '◀ ' : ''}${Math.abs(S.rate)}×${S.rate > 0 ? ' ▶' : ''}`;
  n.hidden = S.rate === 1;
}
async function seek(t) {
  if (!has()) return;
  if (S.playing) await pause();
  // the playhead sits on a frame, so the timecode, the picture and a cut all agree
  S.t = clampT(Number.isFinite(t) ? snapFrame(t) : t);
  invoke('seek', { seconds: S.t }).catch(() => {});
  updateTime();
  showFrame(S.t);
}
function seekBy(d) { seek(S.t + d); scrollToTime(S.t); }
/** Up / Down: the previous or next cut. */
/** Every place ↑ and ↓ stop at: the main track's cuts and the end, every other clip's start and
    end (graphics, text, overlays, sound), keyframes, and where transitions start and end. */
function events() {
  if (!S.tl) return [0];
  const set = new Set([...cuts(), dur()]);
  const add = t => { if (Number.isFinite(t) && t >= 0) set.add(+t.toFixed(6)); };
  for (const c of S.tl.clips) { add(c.start); add(c.end); keyTimes(c).forEach(add); }
  for (const t of S.tl.transitions || []) { add(t.start); add(t.end); }
  for (const m of S.tl.markers || []) add(m.time);
  return [...set].sort((a, b) => a - b);
}
function seekEvent(dir) {
  const half = frameStep() / 2, list = events();
  const t = dir > 0 ? list.find(x => x > S.t + half) : [...list].reverse().find(x => x < S.t - half);
  if (t !== undefined) { seek(t); scrollToTime(S.t); }
}
/** Keeps the playhead in view while playing, a page at a time. */
function followPlayhead() {
  const sc = scroller(), x = PAD + S.t * S.px;
  if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 40) { sc.scrollLeft = Math.max(0, x - 80); drawVisible(); }
}
