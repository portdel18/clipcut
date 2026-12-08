/* ClipCut interface: the timeline: lanes, ruler, filmstrips, waveforms, the playhead and tools. */
'use strict';

/* ---------- timeline layout: lanes above and below the main track ---------- */
const minPx = () => {
  const d = dur(), w = scroller().clientWidth - 2 * PAD - 40;
  return Math.min(d > 0 ? Math.max(0.02, w / d) : 60, MAX_PX / 2);
};
function fitZoom(relayout = true) {
  const d = dur(), w = scroller().clientWidth - 2 * PAD - 40;
  S.px = d > 0 ? Math.min(MAX_PX, Math.max(0.02, w / d)) : 60;
  scroller().scrollLeft = 0;
  if (relayout) layoutTimeline();
}
/** Zooms to `px` keeping the time under `clientX` (or the playhead, or the middle) in place. */
function setPx(px, clientX) {
  const sc = scroller(), r = sc.getBoundingClientRect();
  const lo = Math.min(minPx(), S.px);
  px = Math.min(MAX_PX, Math.max(lo, px));
  let ax;
  if (clientX != null) ax = clientX - r.left;
  else {
    const xp = PAD + S.t * S.px - sc.scrollLeft;
    ax = xp >= 0 && xp <= sc.clientWidth ? xp : sc.clientWidth / 2;
  }
  const at = (sc.scrollLeft + ax - PAD) / S.px;
  S.px = px;
  layoutTimeline();
  sc.scrollLeft = PAD + at * S.px - ax;
  drawVisible();
}
function syncZoomSlider() {
  const lo = minPx();
  const z = S.px <= lo ? 0 : Math.log(S.px / lo) / Math.log(MAX_PX / lo);
  $('#zoom').value = Math.round(Math.min(1, Math.max(0, z)) * 100);
}
function zoomFromSlider() {
  const lo = minPx();
  setPx(lo * Math.pow(MAX_PX / lo, +$('#zoom').value / 100));
}

/** The lanes on screen: overlay lanes with clips (highest on top), the main track, sound lanes. */
function layoutRows() {
  const used = new Set(visibleClips().map(c => c.track));
  const lanes = S.tl ? S.tl.lanes : [];
  const vids = lanes.filter(l => l.kind === 'video' && l.id !== 'V1' && used.has(l.id)).sort((a, b) => laneNo(b.id) - laneNo(a.id));
  const auds = lanes.filter(l => l.kind === 'audio' && l.id !== 'A1' && used.has(l.id)).sort((a, b) => laneNo(a.id) - laneNo(b.id));
  const rows = [];
  let y = ROW.top;
  if (S.tl && S.tl.captions.exists && S.tl.captions.items.length) { rows.push({ id: 'C1', kind: 'captions', top: y, h: ROW.caption }); y += ROW.caption + ROW.gap * 2; }
  for (const l of vids) { rows.push({ id: l.id, kind: 'video', top: y, h: ROW.video }); y += ROW.video + ROW.gap; }
  if (vids.length) y += ROW.gap;
  rows.push({ id: 'V1', kind: 'main', top: y, h: ROW.main });
  y += ROW.main + ROW.gap;
  if (auds.length) y += ROW.gap;
  for (const l of auds) { rows.push({ id: l.id, kind: 'audio', top: y, h: ROW.audio }); y += ROW.audio + ROW.gap; }
  // like CapCut, the lanes sit in the middle of a tall timeline, with room above for new ones
  const room = scroller().clientHeight - 26 - 12;
  const shift = Math.max(0, Math.floor((room - y) / 2));
  for (const r of rows) r.top += shift;
  S.rowShift = shift;
  S.rows = rows;
  return Math.max(y + shift, room);
}
const rowOf = id => S.rows.find(r => r.id === id);
const mainRow = () => rowOf('V1');

function renderTrack() {
  const height = layoutRows();
  const rowsEl = $('#rows'), heads = $('#heads-inner');
  rowsEl.innerHTML = '';
  heads.innerHTML = '';
  rowsEl.style.height = height + 'px';
  heads.style.height = (height + 26) + 'px';
  S.els.clear();
  for (const r of S.rows) {
    const row = document.createElement('div');
    row.className = 'row ' + (r.kind === 'main' ? 'track main-track' : 'lane');
    if (r.kind === 'main') row.id = 'track';
    row.dataset.lane = r.id;
    row.style.top = r.top + 'px';
    row.style.height = r.h + 'px';
    rowsEl.appendChild(row);
    heads.appendChild(laneHead(r));
  }
  if (!mainClips().length) {
    $('#track').innerHTML = '<div class="track-empty">Drop videos here, or press + on a Media card</div>';
  }
  for (const c of laneThings().sort(byStart)) {
    const row = rowsEl.querySelector(`[data-lane="${c.track}"]`);
    if (!row) continue;
    const el = makeClipEl(c);
    row.appendChild(el);
    S.els.set(c.id, el);
  }
  // each cut: a square to give it a transition, and the span of the one it has
  const track = $('#track');
  for (const c of mainCuts()) {
    const t = transitionAt(c.from);
    if (t) {
      const sp = document.createElement('div');
      sp.className = 'tr-span';
      sp.dataset.from = c.from;
      track.appendChild(sp);
    }
    const b = document.createElement('button');
    b.className = 'cut' + (t ? ' has' : '');
    b.dataset.from = c.from;
    b.innerHTML = t ? ICON.transition : ICON.plus;
    b.title = t ? `${t.name}, ${fmtLen(t.end - t.start)}: click to change it` : 'Add a transition here';
    b.setAttribute('aria-label', b.title);
    b.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      selectCut(c.from);
      showTab('transitions');
    });
    track.appendChild(b);
  }
  $('#insert-mark').style.top = (26 + mainRow().top) + 'px';
  $('#insert-mark').style.height = ROW.main + 'px';
}
/** The lane's switch on the left: hide or show a picture lane, mute or unmute a sound lane. */
function laneHead(r) {
  const head = document.createElement('div');
  head.className = 'head';
  head.style.top = (26 + r.top) + 'px';
  head.style.height = r.h + 'px';
  if (r.kind === 'captions') {
    const on = S.tl.captions.on;
    const b = document.createElement('button');
    b.className = 'tool' + (on ? '' : ' off');
    b.innerHTML = on ? ICON.eye : ICON.eyeOff;
    b.title = on ? 'Hide the captions (and leave them out of exports)' : 'Show the captions';
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', () => edit('set_captions_on', { on: !on }));
    head.appendChild(b);
    return head;
  }
  const lane = r.kind === 'main' ? 'A1' : r.id;
  const sound = r.kind !== 'video';
  const on = laneOn(lane);
  const b = document.createElement('button');
  b.className = 'tool' + (on ? '' : ' off');
  b.innerHTML = sound ? (on ? ICON.sound : ICON.muted) : (on ? ICON.eye : ICON.eyeOff);
  const what = r.kind === 'main' ? "the main track's sound" : (sound ? 'this sound lane' : 'this lane');
  b.title = sound ? `${on ? 'Mute' : 'Unmute'} ${what}` : `${on ? 'Hide' : 'Show'} ${what}`;
  b.setAttribute('aria-label', b.title);
  b.addEventListener('click', () => edit('set_lane', { lane, on: !on }));
  head.appendChild(b);
  return head;
}
function makeClipEl(c) {
  const el = document.createElement('div');
  const kind = isCap(c) ? 'caption' : isMain(c) ? 'main' : c.kind === 'audio' ? 'audio' : c.kind === 'text' ? 'text' : 'overlay';
  el.className = 'clip ' + kind;
  el.dataset.id = c.id;
  const handles = '<div class="handle in" title="Drag to trim the start"></div><div class="handle out" title="Drag to trim the end"></div>';
  if (kind === 'main') el.innerHTML = '<div class="pics"><canvas></canvas></div><div class="snd"><canvas></canvas><div class="fade in"></div><div class="fade out"></div></div><span class="label"></span>' + handles;
  else if (kind === 'overlay') el.innerHTML = '<div class="pics"><canvas></canvas></div><span class="label"></span>' + handles;
  else if (kind === 'audio') el.innerHTML = '<div class="wave"><canvas></canvas></div><div class="fade in"></div><div class="fade out"></div><span class="label"></span>' + handles;
  else el.innerHTML = '<span class="label"></span>' + handles;
  const name = kind === 'caption' ? c.text.replace(/\n/g, ' ') : kind === 'text' ? (c.props.text && c.props.text.text.split('\n')[0]) || 'Text' : c.name;
  el.querySelector('.label').textContent = kind === 'caption' ? name : `${c.graphic ? TOOL_NAMES[c.graphic] || 'Graphic' : name}${c.soundTrack ? ` · track ${c.soundTrack.n} of ${c.soundTrack.of}` : ''}${c.on === false ? ' · off' : ''} · ${fmtLen(c.end - c.start)}`;
  if (c.on === false) { el.classList.add('off'); el.title = 'Turned off: it stays on the timeline without playing. Select it and tick Play in Sound to hear it.'; }
  if (S.linkage && isLinked(c)) {
    el.classList.add('linked');
    el.title = (el.title ? el.title + ' ' : '') + 'Linked: it moves with the main-track clip under its start, and goes if that footage is deleted.';
  }
  if ((c.props.ramp || []).length && !isCap(c)) { const t = document.createElement('span'); t.className = 'gr-tag ramp-tag'; t.textContent = 'Curve'; el.appendChild(t); }
  if (c.graphic) { const t = document.createElement('span'); t.className = 'gr-tag'; t.textContent = 'Graphic'; el.appendChild(t); el.title = `${name}: made in Graphics. Select it and press Edit in Graphics to change it.`; }
  if (kind === 'caption') el.title = c.text;
  if (kind === 'main') el.querySelector('.snd').classList.toggle('none', !hasSound(c));
  if (kind === 'audio' || kind === 'main') {
    // a main clip's fades are its sound's
    const p = (soundOf(c) || c).props;
    el.querySelector('.fade.in').style.width = (p.fadeIn * S.px) + 'px';
    el.querySelector('.fade.out').style.width = (p.fadeOut * S.px) + 'px';
  }
  el.classList.toggle('muted', kind === 'caption' ? !S.tl.captions.on : !laneOn(c.track));
  if (kind === 'main') el.querySelector('.snd').classList.toggle('off', !laneOn('A1'));
  const times = keyTimes(c);
  if (times.length && c.end > c.start) {
    const kfs = document.createElement('div');
    kfs.className = 'kfs';
    for (const t of times) {
      const d = document.createElement('i');
      d.style.left = ((t - c.start) / (c.end - c.start) * 100) + '%';
      d.dataset.t = t;
      d.title = `Keyframe at ${fmtFrames(t)}: click to select it (Delete removes it), drag to move it`;
      d.classList.toggle('sel', isSelKf(c.id, t));
      d.addEventListener('pointerdown', e => kfPointerDown(e, c, t, d));
      kfs.appendChild(d);
    }
    el.appendChild(kfs);
  }
  if (c.beats && c.beats.length && c.end > c.start) {
    const row = document.createElement('div');
    row.className = 'beats';
    for (const t of c.beats) {
      const d = document.createElement('i');
      d.style.left = ((t - c.start) / (c.end - c.start) * 100) + '%';
      row.appendChild(d);
    }
    el.appendChild(row);
  }
  el.addEventListener('pointerdown', e => clipPointerDown(c, el, e));
  el.addEventListener('contextmenu', e => clipContextMenu(c, e));
  return el;
}
let extraWidth = 0;   // room a drag past the end needs
function layoutTimeline() {
  const sc = scroller();
  const end = Math.max(dur(), ...laneThings().map(c => c.end));
  const width = Math.max(sc.clientWidth, PAD + end * S.px + 240 + extraWidth);
  content().style.width = width + 'px';
  layoutClips();
  syncZoomSlider();
  updateTime();
  drawVisible();
}
function layoutClips() {
  for (const c of laneThings()) {
    const el = S.els.get(c.id);
    if (!el) continue;
    const g = geom(c);
    const w = Math.max(2, (g.end - g.start) * S.px);
    el.style.left = (g.start * S.px) + 'px';
    el.style.width = w + 'px';
    el.style.transform = g.dy ? `translateY(${g.dy}px)` : '';
    el.classList.toggle('narrow', w < 48);
  }
  const track = $('#track');
  if (!track) return;
  // a drag moves the clips: the cuts come back when it lands
  track.classList.toggle('dragging-now', S.geom.size > 0);
  for (const el of track.querySelectorAll('.cut, .tr-span')) {
    const from = +el.dataset.from, t = transitionAt(from), cut = mainCuts().find(c => c.from === from);
    if (!cut) continue;
    if (el.classList.contains('cut')) el.style.left = (cut.at * S.px) + 'px';
    else if (t) { el.style.left = (t.start * S.px) + 'px'; el.style.width = Math.max(2, (t.end - t.start) * S.px) + 'px'; }
  }
}
let drawQueued = 0;
/** Ruler, filmstrips and waveforms for what is on screen, once per frame at most. */
function drawVisible() {
  if (drawQueued) return;
  drawQueued = requestAnimationFrame(() => { drawQueued = 0; drawRuler(); drawStrips(); });
}

/* ---------- ruler (a canvas the width of the view, redrawn as it scrolls) ---------- */
let rulerColors = null;
function drawRuler() {
  const sc = scroller(), r = $('#ruler');
  let c = r.querySelector('canvas');
  if (!c) { c = document.createElement('canvas'); r.appendChild(c); }
  const dpr = window.devicePixelRatio || 1, w = sc.clientWidth, h = 26;
  c.style.left = sc.scrollLeft + 'px';
  c.style.width = w + 'px';
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!has()) return;
  if (!rulerColors) {
    const cs = getComputedStyle(document.documentElement);
    rulerColors = { line: cs.getPropertyValue('--line').trim(), faint: cs.getPropertyValue('--faint').trim(), mono: cs.getPropertyValue('--mono').trim() };
  }
  // a labelled tick whichever step keeps labels about 90 px apart; frames when zoomed right in
  const f = frameStep();
  const steps = [f, 2 * f, 5 * f, 10 * f, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];
  const major = steps.find(s => s * S.px >= 90) || 3600;
  const minor = major / 5;
  const t0 = Math.max(0, (sc.scrollLeft - PAD) / S.px), t1 = (sc.scrollLeft + w - PAD) / S.px;
  g.font = `10.5px ${rulerColors.mono}`;
  g.textBaseline = 'top';
  // count ticks rather than adding up `minor`, which drifts
  for (let i = Math.floor(t0 / minor); i * minor <= t1 + minor; i++) {
    const t = i * minor, isMajor = i % 5 === 0;
    const x = Math.round(PAD + t * S.px - sc.scrollLeft) + 0.5;
    g.fillStyle = isMajor ? rulerColors.faint : rulerColors.line;
    g.fillRect(x - 0.5, h - (isMajor ? 11 : 6), 1, isMajor ? 11 : 6);
    if (isMajor) {
      g.fillStyle = rulerColors.faint;
      const lab = major < 1 && Math.abs(t - Math.round(t)) > 1e-6 ? `${Math.round((t % 1) / f)}f` : fmt(t).replace(/^00:/, '');
      g.fillText(lab, x + 4, 4);
    }
  }
  // marker flags (the one being dragged where the pointer has it)
  for (const m of (S.tl && S.tl.markers) || []) {
    const t = MK.drag && MK.drag.id === m.id ? MK.drag.t : m.time;
    const x = Math.round(PAD + t * S.px - sc.scrollLeft) + 0.5;
    if (x < -10 || x > w + 10) continue;
    const big = m.id === MK.sel;
    g.fillStyle = m.colour;
    g.fillRect(x - 0.5, 2, big ? 2 : 1.5, h - 2);
    g.beginPath(); g.moveTo(x, 2); g.lineTo(x + (big ? 10 : 8), 2); g.lineTo(x + (big ? 7 : 5.5), big ? 7 : 6); g.lineTo(x + (big ? 10 : 8), big ? 12 : 10); g.lineTo(x, big ? 12 : 10); g.closePath(); g.fill();
  }
}

/* ---------- filmstrips (media pictures, cached by media and time) and waveforms ---------- */
const Thumbs = {
  cache: new Map(),       // "item:time" → canvas, or null when it couldn't be read
  queue: [],
  running: false,
  clear() { this.cache.clear(); this.queue = []; mediaThumbs.clear(); mediaSig = ''; },
};
const Peaks = {
  cache: new Map(),       // "item:track" → Uint8Array (1/100 s each), or null when there is none
  pending: new Set(),
  clear() { this.cache.clear(); this.pending.clear(); },
  /** Sound clip `snd`'s media's waveform: of the sound track it plays. */
  of(snd) { return this.get(snd.item, snd.soundTrack ? snd.soundTrack.n - 1 : 0); },
  get(item, track = 0) {
    const key = `${item}:${track}`;
    if (this.cache.has(key)) return this.cache.get(key);
    if (!this.pending.has(key)) {
      this.pending.add(key);
      invoke('peaks', { item, track })
        .then(buf => { this.cache.set(key, new Uint8Array(buf)); })
        .catch(() => { this.cache.set(key, null); })
        .finally(() => { this.pending.delete(key); drawStripsSoon(); });
    }
    return undefined;
  },
};
const view = () => { const sc = scroller(); return [sc.scrollLeft - PAD - 200, sc.scrollLeft - PAD + sc.clientWidth + 200]; };
function drawStrips() {
  const [viewL, viewR] = view();
  const need = [];
  for (const c of visibleClips()) {
    const el = S.els.get(c.id);
    if (!el) continue;
    if (el.querySelector('.pics')) drawStrip(c, el, viewL, viewR, need);
    const wave = el.querySelector('.wave canvas, .snd canvas');
    if (wave) drawWave(isMain(c) ? soundOf(c) : c, c, wave, viewL, viewR);
  }
  Thumbs.queue = [...new Set(need)];
  // a thumbnail is a decode of the video the player is reading: none while it plays
  if (!S.playing) pumpThumbs();
}
/** Fits a lane canvas to the part of clip `g` that is on screen; returns [left, right] or null. */
function fitPart(cv, g, viewL, viewR, h) {
  const L = g.start * S.px, R = g.end * S.px;
  const a = Math.max(L, viewL), b = Math.min(R, viewR);
  if (b <= a || h <= 0) { cv.style.display = 'none'; return null; }
  const dpr = window.devicePixelRatio || 1;
  cv.style.display = '';
  cv.style.left = (a - L) + 'px';
  cv.style.width = (b - a) + 'px';
  const pw = Math.round((b - a) * dpr), ph = Math.round(h * dpr);
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [a, b, L];
}
function drawStrip(c, el, viewL, viewR, need) {
  const g = geom(c);
  const pics = el.querySelector('.pics'), cv = pics.querySelector('canvas');
  const h = pics.clientHeight;
  const part = fitPart(cv, g, viewL, viewR, h);
  if (!part) return;
  const [a, b, L] = part, ctx = cv.getContext('2d');
  ctx.fillStyle = '#0b0b0d';
  ctx.fillRect(0, 0, b - a, h);
  const m = mediaOf(c.item);
  const aspect = m && m.width && m.height ? m.width / m.height : S.tl.width / Math.max(1, S.tl.height);
  const tileW = Math.max(16, h * aspect);
  // a picture per tile, its time quantized to a step about one tile long
  const rate = (g.sourceOut - g.sourceIn) / Math.max(1e-6, g.end - g.start);
  const tileDur = tileW / S.px * rate;
  const steps = [0.04, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600];
  const q = steps.find(s => s >= tileDur) || 600;
  const last = Math.max(0, (m ? m.duration : g.sourceOut) - frameStep());
  for (let k = Math.floor((a - L) / tileW); k * tileW < b - L; k++) {
    const src = Math.min(last, g.sourceIn + (k + 0.5) * tileDur);
    const key = `${c.item}:${+(Math.round(src / q) * q).toFixed(3)}`;
    const x = L + k * tileW - a;
    let img = Thumbs.cache.get(key);
    if (img === undefined) {
      need.push(key);
      // until it comes, a picture near that time made for a wider zoom (the zoom before a pinch)
      for (const s of steps) {
        if (s <= q) continue;
        const near = Thumbs.cache.get(`${c.item}:${+(Math.round(src / s) * s).toFixed(3)}`);
        if (near) { img = near; break; }
      }
    }
    if (img) {
      drawCover(ctx, img, x, 0, tileW, h);
      ctx.fillStyle = 'rgba(0,0,0,.35)';
      ctx.fillRect(x + tileW - 1, 0, 1, h);
    }
  }
}
let waveColour = '', loudColour = '';
/** How much louder or quieter sound clip `snd` plays than it was recorded: its volume and its
 *  lane's, as a gain. */
function playGain(snd) {
  const lane = S.tl.lanes.find(l => l.id === snd.track);
  return Math.pow(10, ((snd.props.volumeDb || 0) + (lane ? lane.volumeDb || 0 : 0)) / 20);
}
/** How far over full scale (dB) sound clip `snd` goes where it plays, as loud as it will sound;
 *  0 or less when it never does, null before its waveform is read. */
function overBy(snd) {
  if (snd.on === false) return null;
  const peaks = Peaks.of(snd);
  if (!peaks) return null;
  let v = 0;
  for (let i = Math.floor(snd.sourceIn * PEAKS_PER_SECOND), n = Math.min(peaks.length, Math.ceil(snd.sourceOut * PEAKS_PER_SECOND)); i < n; i++) if (peaks[i] > v) v = peaks[i];
  return v > 0 ? 20 * Math.log10(v / 255 * playGain(snd)) : -Infinity;
}
/** The sound clip `snd`'s waveform, drawn in clip `c`'s element (a main clip draws its sound's):
 *  red where it plays too loud (past full scale, where it distorts). */
function drawWave(snd, c, cv, viewL, viewR) {
  const g = geom(c);
  const h = cv.parentElement.clientHeight;
  const part = fitPart(cv, g, viewL, viewR, h);
  if (!part || !snd) return;
  const [a, b, L] = part, ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, b - a, h);
  const peaks = Peaks.of(snd);
  if (!peaks) return;
  // louder or quieter with the clip's and its lane's volume, as it will sound
  const gain = playGain(snd);
  const rate = (g.sourceOut - g.sourceIn) / Math.max(1e-6, g.end - g.start);
  const css = getComputedStyle(document.documentElement);
  const ok = waveColour || (waveColour = css.getPropertyValue('--sound-wave').trim() || '#46c99a');
  const loud = loudColour || (loudColour = css.getPropertyValue('--sound-loud').trim() || '#ff5a4f');
  const mid = h / 2;
  for (let x = 0; x < b - a; x++) {
    const t0 = g.sourceIn + (a - L + x) / S.px * rate, t1 = g.sourceIn + (a - L + x + 1) / S.px * rate;
    let v = 0;
    for (let i = Math.floor(t0 * PEAKS_PER_SECOND), n = Math.max(i + 1, Math.ceil(t1 * PEAKS_PER_SECOND)); i < n && i < peaks.length; i++) v = Math.max(v, peaks[i]);
    const level = v / 255 * gain;
    // a gentle curve so quiet speech still shows
    const amp = Math.min(1, Math.sqrt(level)) * (h / 2 - 1);
    if (amp <= 0.3) continue;
    ctx.fillStyle = ok;
    ctx.fillRect(x, mid - amp, 1, amp * 2);
    if (level < 0.999) continue;
    // too loud: red edges where it hits the top and bottom, as CapCut and Premiere show it
    const tip = Math.max(2, amp * 0.3);
    ctx.fillStyle = loud;
    ctx.fillRect(x, mid - amp, 1, tip);
    ctx.fillRect(x, mid + amp - tip, 1, tip);
  }
}
async function pumpThumbs() {
  if (Thumbs.running) return;
  Thumbs.running = true;
  try {
    while (Thumbs.queue.length) {
      const key = Thumbs.queue.shift();
      if (Thumbs.cache.has(key)) continue;
      const [item, t] = key.split(':').map(Number);
      try {
        Thumbs.cache.set(key, toCanvas(toImage(await invoke('thumb', { item, seconds: t, maxWidth: THUMB_W }))));
      } catch (e) {
        Thumbs.cache.set(key, null);
      }
      if (Thumbs.cache.size > 900) {
        let n = 150;
        for (const k of Thumbs.cache.keys()) { Thumbs.cache.delete(k); if (--n <= 0) break; }
      }
      drawStripsSoon();
      // the player comes first: the rest wait until it stops (or the playback check is done)
      if (S.playing || PX.checking) break;
    }
  } finally {
    Thumbs.running = false;
  }
}
let stripsQueued = 0;
function drawStripsSoon() {
  if (stripsQueued) return;
  stripsQueued = setTimeout(() => {
    stripsQueued = 0;
    const [viewL, viewR] = view();
    for (const c of visibleClips()) {
      const el = S.els.get(c.id);
      if (!el) continue;
      if (el.querySelector('.pics')) drawStrip(c, el, viewL, viewR, []);
      const wave = el.querySelector('.wave canvas, .snd canvas');
      if (wave) drawWave(isMain(c) ? soundOf(c) : c, c, wave, viewL, viewR);
    }
  }, 60);
}

/* ---------- time, playhead and tools ---------- */
function updateTime() {
  $('#tc-now').textContent = fmtFrames(S.t);
  $('#playhead').style.left = (PAD + S.t * S.px) + 'px';
  renderTools();
  markWord();
  if (!S.playing && LIVE.t !== S.t) { refreshLive(); syncKfButtons(); }
  if (!S.playing && !$('#panel-filters').hidden) filtersSoon();
}
/** The diamonds follow the playhead before props_at answers. */
function syncKfButtons() {
  const one = S.sel.size === 1 ? clipById([...S.sel][0]) : null;
  if (!one) return;
  for (const k of controls) if (k.el.classList && k.el.classList.contains('kf') && k.write) k.write(k.el, k.read(one));
}
/** The clips a split at the playhead would cut: the selected ones, or the main track's. */
function cutTargets() {
  const half = frameStep() / 2;
  const pool = S.sel.size ? visibleClips().filter(c => S.sel.has(c.id)) : mainClips();
  return pool.filter(c => c.start + half < S.t && c.end - half > S.t);
}
let lastAt = -1;
function renderTools() {
  if (!S.tl) return;
  const cut = has() && cutTargets().length > 0;
  for (const id of ['#split-btn', '#delleft-btn', '#delright-btn']) $(id).disabled = !cut;
  $('#still-btn').disabled = !has();
  $('#marker-btn').disabled = !has();
  $('#freeze-btn').disabled = !has() || !visibleClips().some(c => c.track[0] === 'V' && c.kind === 'video' && !c.props.freeze && c.start <= S.t + 1e-6 && c.end > S.t);
  $('#delete-btn').disabled = S.sel.size === 0 && !transitionAt(S.cut);
  $('#undo-btn').disabled = !S.tl.canUndo;
  $('#redo-btn').disabled = !S.tl.canRedo;
  const uk = keyText('undo'), rk = keyText('redo');
  $('#undo-btn').title = (S.tl.undoLabel ? `Undo ${S.tl.undoLabel}` : 'Undo') + (uk ? ` (${uk})` : '');
  $('#redo-btn').title = (S.tl.redoLabel ? `Redo ${S.tl.redoLabel}` : 'Redo') + (rk ? ` (${rk})` : '');
  $('#snap-btn').setAttribute('aria-pressed', String(S.snap));
  $('#link-btn').setAttribute('aria-pressed', String(S.linkage));
  // the player's frame follows whether the selected clip is under the playhead
  const at = stageClip() ? 1 : 0;
  if (at !== lastAt) { lastAt = at; drawOverlay(); }
}
function setPlayIcon() {
  $('#play-icon').innerHTML = S.playing ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
  $('#play-btn').setAttribute('aria-label', S.playing ? 'Pause' : 'Play');
}
function scrollToTime(t) {
  const sc = scroller(), x = PAD + t * S.px;
  if (x < sc.scrollLeft + 40 || x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = Math.max(0, x - sc.clientWidth / 2);
}
