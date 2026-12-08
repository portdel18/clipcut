/* ClipCut interface: colour, filters, scopes and the clip effects in Properties (two mics, cut-outs, voice cleanup, background fill, crop, keying). */
'use strict';

/* ---------- colour: Adjust in Properties, the Filters tab, the scopes ---------- */
// name, label, range, step, neutral (clipcut-core's colour::ADJUST)
const ADJ = [
  ['exposure', 'Exposure', -5, 5, 0.05, 0], ['contrast', 'Contrast', -100, 100, 1, 0], ['highlights', 'Highlights', -100, 100, 1, 0],
  ['shadows', 'Shadows', -100, 100, 1, 0], ['whites', 'Whites', -100, 100, 1, 0], ['blacks', 'Blacks', -100, 100, 1, 0],
  ['temperature', 'Temperature', -100, 100, 1, 0], ['tint', 'Tint', -100, 100, 1, 0], ['saturation', 'Saturation', 0, 200, 1, 100],
  ['vibrance', 'Vibrance', -100, 100, 1, 0], ['fade', 'Fade', 0, 100, 1, 0], ['sharpen', 'Sharpen', -100, 100, 1, 0], ['vignette', 'Vignette', -5, 5, 0.05, 0],
];
/* A dragged adjustment sends its latest value; each drag is one undo step */
let colWant = null, colBusy = false;
/** Edits a dragged slider sends: only the latest wish per command waits while one runs. */
const LATEST = new Map();
async function latest(cmd, args) {
  const busy = LATEST.has(cmd);
  LATEST.set(cmd, args);
  if (busy) return;
  try {
    while (LATEST.get(cmd)) {
      const a = LATEST.get(cmd);
      LATEST.set(cmd, null);
      await edit(cmd, a);
    }
  } finally { LATEST.delete(cmd); }
}
/** A slider row for a custom edit: `send(value, merge)` while dragging (one undo step). */
function customSlider(label, id, { min, max, step, unit, read, send, dp = null }) {
  const row = document.createElement('label');
  row.className = 'prop';
  row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><input type="number" step="${step}" title="${unit}">`;
  const [range, num] = row.querySelectorAll('input');
  range.id = id;
  if (dp != null) num.dataset.dp = String(dp);
  let k = nextKey(id);
  range.addEventListener('input', () => { num.value = range.value; send(+range.value, k); });
  range.addEventListener('change', () => { k = nextKey(id); range.blur(); });
  num.addEventListener('change', () => { const v = clamp(+num.value, min, max); if (Number.isFinite(v)) { range.value = v; send(v, null); } });
  controls.push({ el: range, read }, { el: num, read });
  return row;
}

/* Two-mic recordings: how a clip's two sides play (Channel Mixer in the engine) */
const CH = { levels: new Map() };
const CH_MODES = [
  ['stereo', 'As recorded', 'Play the two sides as they were recorded'],
  ['left', 'Left mic', 'Play only the left side, in both ears'],
  ['right', 'Right mic', 'Play only the right side, in both ears'],
  ['mono', 'Both mics', 'Mix both sides into both ears: with one person on each side, both are heard everywhere'],
];
const chOf = c => { const snd = c && (soundOf(c) || c); return snd && snd.props.channels; };
function channelControls(s, one, ids) {
  const ch = chOf(one);
  const seg = buttons(CH_MODES.map(([m, l, t]) => [l, t, () => setChannels(ids, m)]));
  seg.id = 'ch-mode';
  seg.classList.add('ch-mode');
  controls.push({ el: seg, read: c => (chOf(c) || {}).mode, write: (el, v) => { [...el.children].forEach((b, i) => b.setAttribute('aria-pressed', String(CH_MODES[i][0] === v))); } });
  s.appendChild(seg);
  if (ch.mode === 'mono') {
    const send = side => (v, merge) => {
      const c = chOf(clipById(one.id));
      latest('set_channels', { clips: ids, mode: 'mono', leftDb: side === 'l' ? v : c.leftDb, rightDb: side === 'r' ? v : c.rightDb, merge });
    };
    s.appendChild(customSlider('Left mic', 'ch-left', { min: -24, max: 0, step: 0.5, unit: 'dB', read: c => (chOf(c) || {}).leftDb, send: send('l'), dp: 0 }));
    s.appendChild(customSlider('Right mic', 'ch-right', { min: -24, max: 0, step: 0.5, unit: 'dB', read: c => (chOf(c) || {}).rightDb, send: send('r'), dp: 0 }));
  }
  const hint = document.createElement('div');
  hint.className = 'ch-hint';
  hint.id = 'ch-hint';
  s.appendChild(hint);
  channelHint(one, ids);
}
/** The mode `m` for `ids`; Both mics starts with the two voices evened out when they were measured. */
function setChannels(ids, m) {
  const one = clipById(ids[0]);
  const ch = chOf(one) || {};
  const lv = CH.levels.get((soundOf(one) || one).id);
  let l = 0, r = 0;
  if (m === 'mono') {
    if (ch.mode === 'mono') { l = ch.leftDb; r = ch.rightDb; } else if (lv && lv.evenLeftDb != null) { l = lv.evenLeftDb; r = lv.evenRightDb; }
  }
  return edit('set_channels', { clips: ids, mode: m, leftDb: l, rightDb: r, merge: null });
}
/** Measures the clip's sides once (per sound clip and trim) and says what it seems to need. */
async function channelHint(one, ids) {
  const snd = soundOf(one) || one;
  const key = `${snd.id}:${snd.sourceIn}:${snd.sourceOut}`;
  let lv = CH.levels.get(snd.id);
  if (!lv || lv.key !== key) {
    try { lv = { ...(await invoke('channel_levels', { clip: snd.id })), key }; } catch (_) { lv = { key, suggest: null }; }
    CH.levels.set(snd.id, lv);
  }
  const box = $('#ch-hint');
  const now = clipById(one.id);
  if (!box || !now) return;
  const mode = (chOf(now) || {}).mode;
  box.innerHTML = '';
  const say = (text, label, fn) => {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    box.appendChild(p);
    if (label) box.appendChild(buttons([[label, text, fn]]));
  };
  if (lv.suggest === 'mono' && mode !== 'mono') say('Each side has its own voice. Mix both mics so each is heard in both ears?', 'Both mics', () => setChannels(ids, 'mono'));
  else if ((lv.suggest === 'left' || lv.suggest === 'right') && mode !== lv.suggest) say(`Only the ${lv.suggest} side has sound. Play it in both ears?`, lv.suggest === 'left' ? 'Left mic' : 'Right mic', () => setChannels(ids, lv.suggest));
  else if (mode === 'mono' && lv.leftVoiceDb != null && lv.rightVoiceDb != null) {
    say(`The left voice is ${Math.abs(lv.leftVoiceDb - lv.rightVoiceDb).toFixed(1)} dB ${lv.leftVoiceDb >= lv.rightVoiceDb ? 'louder' : 'quieter'} than the right as recorded.`, 'Even out', () => edit('set_channels', { clips: ids, mode: 'mono', leftDb: lv.evenLeftDb, rightDb: lv.evenRightDb, merge: null }));
  }
}

/** Under Volume: when the clip plays too loud (red on its waveform), by how much, and a button
 *  that turns it down to just under full scale. */
function loudHint(s, one, ids) {
  const box = document.createElement('div');
  box.id = 'loud-hint';
  s.appendChild(box);
  let waiting = false;
  const show = () => {
    const now = clipById(one.id);
    const snd = now && soundOf(now);
    if (!snd) return;
    const over = overBy(snd);
    box.innerHTML = '';
    // its waveform is still being read
    if (over == null) { if (!waiting) { waiting = true; setTimeout(() => { waiting = false; if (box.isConnected) show(); }, 300); } return; }
    if (over < -0.01) return;
    const p = document.createElement('p');
    p.className = 'hint loud';
    p.textContent = `Too loud: the red on its waveform goes ${over < 0.1 ? 'up to' : `${over.toFixed(1)} dB past`} the limit, where the sound distorts.`;
    box.appendChild(p);
    // to 1 dB under the limit; the same change for every selected clip
    const by = -(over + 1);
    const b = buttons([['Lower to fit', 'Turn the volume down so the loudest part is just under the limit', () => {
      const vols = ids.map(id => { const c = clipById(id); const x = c && (soundOf(c) || c); return x ? (x.props.volumeDb || 0) : 0; });
      const v = Math.round((Math.min(...vols) + by) * 2) / 2;
      queueProps(ids, { volumeDb: Math.max(-60, v) });
    }]]);
    b.firstChild.id = 'loud-fit';
    box.appendChild(b);
  };
  // again when the volume changes
  controls.push({ el: box, read: () => null, write: show });
  show();
}

/* Remove background on any picture on the timeline: Clip Studio's cut-out (graphics/js/cutout.js,
   the model Thumbnails uses) runs in the Graphics page, unseen, on the picture as it was; the
   cut-out takes its place (cutout_clip), and Put background back brings the picture back */
const CUT = { busy: false, clip: null, note: '' };
const CUT_QUALITIES = [['standard', 'Standard (178 MB)'], ['best', 'Best (973 MB, needs the graphics card)'], ['people', 'Best for people (973 MB, needs the graphics card)']];
function cutQuality() {
  try { const q = localStorage.getItem('clipcut.cutQuality'); return CUT_QUALITIES.some(([v]) => v === q) ? q : 'standard'; } catch (_) { return 'standard'; }
}
function cutoutControls(s, one) {
  const row = document.createElement('label');
  row.className = 'prop';
  row.innerHTML = '<span>Quality</span><select id="cut-quality"></select>';
  const sel = row.querySelector('select');
  for (const [v, l] of CUT_QUALITIES) sel.add(new Option(l, v));
  sel.value = cutQuality();
  sel.title = 'Best: finer hair and edges on the main subject. Best for people: keeps every person in the picture.';
  sel.addEventListener('change', () => { try { localStorage.setItem('clipcut.cutQuality', sel.value); } catch (_) {} });
  s.appendChild(row);
  const cut = one.cutFrom != null;
  const b = buttons(cut
    ? [['Remove again', 'Remove the background again from the picture as it was, with the quality chosen', () => removeBackground(one.id)], ['Put background back', 'Show the picture as it was', () => edit('put_background_back', { clip: one.id })]]
    : [['Remove background', 'Cut out the person or object: the rest of the picture becomes see-through', () => removeBackground(one.id)]]);
  b.firstChild.id = 'cut-btn';
  if (b.children[1]) b.children[1].id = 'cut-back';
  for (const x of b.children) x.disabled = CUT.busy;
  s.appendChild(b);
  const note = document.createElement('p');
  note.className = 'hint';
  note.id = 'cut-note';
  note.textContent = CUT.clip === one.id && CUT.note ? CUT.note : cut ? 'Background removed: what is under the picture on the timeline shows through.' : '';
  s.appendChild(note);
}
async function removeBackground(id) {
  const c = clipById(id);
  if (CUT.busy || !c) return;
  CUT.busy = true;
  CUT.clip = id;
  const say = t => { CUT.note = t; const n = $('#cut-note'); if (n && CUT.clip === id) n.textContent = t; };
  for (const x of document.querySelectorAll('#cut-btn, #cut-back')) x.disabled = true;
  const quality = cutQuality(), big = quality !== 'standard', t0 = performance.now();
  try {
    say('Getting the background model ready…');
    const bytes = await invoke('still_png', { item: c.cutFrom ?? c.item, seconds: 0 });
    await loadGraphics();
    const w = graphicsWin();
    if (!w || !w.CS || !w.CS.hosted || !w.CS.hosted.cutout) throw new Error('Graphics did not load: try again.');
    const png = await w.CS.hosted.cutout(new w.File([bytes], 'picture.png', { type: 'image/png' }), quality, (done, total, phase) => {
      if (phase === 'start') say(big ? 'Removing the background with the Best model… (up to half a minute)' : 'Removing the background… (a few seconds on a graphics card, up to half a minute without one)');
      else say(`Downloading the ${big ? 'Best' : 'background'} model, once: ${Math.round(done / 1e6)} of ${Math.round(total / 1e6)} MB`);
    });
    // the page's bytes belong to its own window: Tauri takes one of this window's
    const body = new Uint8Array(png);
    const tl = await serial(async () => {
      if (S.playing) await pause();
      return invoke('cutout_clip', body, { headers: { clip: String(id) } });
    });
    CUT.busy = false;
    say(`Background removed in ${((performance.now() - t0) / 1000).toFixed(1)} s: what is under the picture on the timeline shows through.`);
    apply(tl);
  } catch (e) {
    say(e && e.message ? e.message : String(e));
  } finally {
    CUT.busy = false;
    for (const x of document.querySelectorAll('#cut-btn, #cut-back')) x.disabled = false;
  }
}

/* Voice cleanup (CapCut's Reduce noise / Enhance voice): AI noise reduction (DeepFilterNet,
   ai_denoise.rs) or the engine's DeNoise, and Enhance Speech, on the clip's sound (voice.rs) */
const VOICE_DEFAULT = { noise: 100, enhance: 100 };
const voiceOf = c => { const snd = c && (soundOf(c) || c); return (snd && snd.props.voice) || { noise: null, ai: false, enhance: null, tone: 'low' }; };
const voiceSig = c => { const v = voiceOf(c); return `${v.noise != null}${v.enhance != null}`; };
/** A file with several sound tracks (OBS: the mix, then each source): which of them play. Its
 *  further tracks come in off, so the mix and its sources don't double every sound. */
function trackControls(s, one) {
  const mine = one.link != null ? S.tl.clips.filter(c => c.link === one.link && c.soundTrack) : one.soundTrack ? [one] : [];
  if (!mine.length) return;
  mine.sort((a, b) => a.soundTrack.n - b.soundTrack.n);
  const box = document.createElement('div');
  box.className = 'prop wide sound-tracks';
  box.innerHTML = '<span>Sound tracks</span><div class="tracks-list"></div>';
  const list = box.querySelector('.tracks-list');
  for (const c of mine) {
    const row = document.createElement('label');
    row.className = 'check';
    row.title = c.soundTrack.n === 1 && c.soundTrack.of > 1
      ? 'The file’s first sound track (in OBS recordings, the whole mix)'
      : 'One of the file’s further sound tracks (in OBS recordings, one source each: they double the sound if the mix plays too)';
    row.innerHTML = `<input type="checkbox" id="track-on-${c.id}"> Play track ${c.soundTrack.n} of ${c.soundTrack.of}`;
    const cb = row.querySelector('input');
    cb.checked = c.on !== false;
    cb.addEventListener('change', () => edit('set_clip_on', { clip: c.id, on: cb.checked }));
    list.appendChild(row);
  }
  s.appendChild(box);
}
function voiceControls(s, one, ids) {
  const v = voiceOf(one);
  const check = (id, label, on, tip) => {
    const row = document.createElement('label');
    row.className = 'check';
    row.title = tip;
    row.innerHTML = `<input type="checkbox" id="${id}"> ${label}`;
    row.firstChild.checked = on;
    s.appendChild(row);
    return row.firstChild;
  };
  const noise = check('voice-noise', 'Reduce noise', v.noise != null, 'Takes background noise out from under the voice: hiss, fans, traffic, wind, room tone');
  noise.addEventListener('change', () => setVoice(ids, noise.checked ? { noise: VOICE_DEFAULT.noise, ai: true } : { noise: null }));
  if (v.noise != null) {
    const ways = [[true, 'AI', 'Learns what a voice is and keeps only that: takes out traffic, wind, chatter and music too'], [false, 'Standard', 'Takes out steady noise only (hiss, hum, fans) and changes the voice least']];
    const how = buttons(ways.map(([ai, l, t]) => [l, t, () => setVoice(ids, { ai })]));
    how.id = 'voice-noise-how';
    controls.push({ el: how, read: c => !!voiceOf(c).ai, write: (el, ai) => { [...el.children].forEach((b, i) => b.setAttribute('aria-pressed', String(ways[i][0] === ai))); } });
    s.appendChild(how);
    s.appendChild(customSlider('Strength', 'voice-noise-amount', { min: 0, max: 100, step: 1, unit: '%', read: c => voiceOf(c).noise ?? VOICE_DEFAULT.noise, send: (x, m) => setVoice(ids, { noise: x }, m) }));
  }
  const enh = check('voice-enhance', 'Enhance voice', v.enhance != null, 'Makes speech clearer and more even: less mud, more presence');
  enh.addEventListener('change', () => setVoice(ids, { enhance: enh.checked ? VOICE_DEFAULT.enhance : null }));
  if (v.enhance != null) {
    s.appendChild(customSlider('Amount', 'voice-enhance-amount', { min: 0, max: 100, step: 1, unit: '%', read: c => voiceOf(c).enhance ?? VOICE_DEFAULT.enhance, send: (x, m) => setVoice(ids, { enhance: x }, m) }));
    const tones = [['low', 'Lower voice', 'For a lower speaking voice'], ['high', 'Higher voice', 'For a higher speaking voice']];
    const seg = buttons(tones.map(([k, l, t]) => [l, t, () => setVoice(ids, { high: k === 'high' })]));
    seg.id = 'voice-tone';
    controls.push({ el: seg, read: c => voiceOf(c).tone, write: (el, t) => { [...el.children].forEach((b, i) => b.setAttribute('aria-pressed', String(tones[i][0] === t))); } });
    s.appendChild(seg);
  }
}
/** The voice cleanup with `change` over the clip's current one. */
function setVoice(ids, change, merge = null) {
  const v = voiceOf(clipById(ids[0]));
  const voice = { noise: v.noise ?? null, ai: !!v.ai, enhance: v.enhance ?? null, high: v.tone === 'high', ...change };
  return latest('set_voice', { clips: ids, voice, merge });
}

/* Background fill (CapCut's Canvas › Blur): a clip that doesn't fill the frame shows its own
   picture behind it, zoomed to cover the frame, blurred and darkened (the engine's Blur Fill) */
const FILL_DEFAULT = { blur: 60, darken: 25, zoom: 100, rounding: 0 };
function fillControls(s, one, ids) {
  const fill = one.props.fill;
  const on = document.createElement('label');
  on.className = 'check';
  on.innerHTML = '<input type="checkbox" id="fill-on"> Fill the frame behind it, blurred';
  const box = on.querySelector('input');
  box.checked = !!fill;
  box.addEventListener('change', () => box.checked ? setFill(ids, {}) : edit('set_fill', { clips: ids, fill: null, merge: null }));
  s.appendChild(on);
  if (!fill) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'For a vertical video in a horizontal one, or the other way round: the empty sides show the same video, zoomed in and blurred.';
    s.appendChild(p);
    return;
  }
  const read = k => c => (c.props.fill || FILL_DEFAULT)[k];
  s.appendChild(customSlider('Blur', 'fill-blur', { min: 0, max: 100, step: 1, unit: '', read: read('blur'), send: (v, m) => setFill(ids, { blur: v }, m) }));
  s.appendChild(customSlider('Darken', 'fill-darken', { min: 0, max: 100, step: 1, unit: '%', read: read('darken'), send: (v, m) => setFill(ids, { darken: v }, m) }));
  s.appendChild(customSlider('Zoom', 'fill-zoom', { min: 100, max: 200, step: 1, unit: '%', read: read('zoom'), send: (v, m) => setFill(ids, { zoom: v }, m) }));
  s.appendChild(customSlider('Corners', 'fill-rounding', { min: 0, max: 50, step: 1, unit: '%', read: read('rounding'), send: (v, m) => setFill(ids, { rounding: v }, m) }));
  const all = buttons([['Apply to all clips', 'Give every clip on the main track this background', () => {
    const cur = (clipById(one.id) || one).props.fill || FILL_DEFAULT;
    const clips = mainClips().filter(c => c.kind === 'video' || c.kind === 'image').map(c => c.id);
    if (clips.length) edit('set_fill', { clips, fill: { ...cur }, merge: null }).then(tl => { if (tl) toast(`Background fill on ${clips.length} clip${clips.length === 1 ? '' : 's'}`); });
  }]]);
  all.firstChild.id = 'fill-all';
  s.appendChild(all);
}
/** The fill with `change` over the clip's current one (or the defaults). */
function setFill(ids, change, merge = null) {
  const cur = (clipById(ids[0]) || {}).props?.fill || FILL_DEFAULT;
  return latest('set_fill', { clips: ids, fill: { ...cur, ...change }, merge });
}

/* Crop, flip and blur (CapCut's Crop, Mirror and Blur): the engine's Crop, Horizontal and Vertical
   Flip and Gaussian Blur on the clip's own picture, before its position and scale */
const FRAMING_DEFAULT = { left: 0, top: 0, right: 0, bottom: 0, flipH: false, flipV: false, blur: 0 };
const framingOf = c => (c && c.props.framing) || FRAMING_DEFAULT;
function framingControls(s, one, ids) {
  const read = k => c => framingOf(c)[k];
  const side = (label, k) => customSlider(label, `crop-${k}`, { min: 0, max: 95, step: 1, unit: '%', dp: 0, read: read(k), send: (v, m) => latest('set_framing', { clips: ids, change: { [k]: v }, merge: m }) });
  s.appendChild(side('Left', 'left'));
  s.appendChild(side('Right', 'right'));
  s.appendChild(side('Top', 'top'));
  s.appendChild(side('Bottom', 'bottom'));
  const flips = buttons([
    ['Flip ↔', 'Mirror the picture left to right', () => edit('set_framing', { clips: ids, change: { flipH: !framingOf(clipById(one.id)).flipH }, merge: null })],
    ['Flip ↕', 'Turn the picture upside down', () => edit('set_framing', { clips: ids, change: { flipV: !framingOf(clipById(one.id)).flipV }, merge: null })],
    ['Reset crop', 'Show the whole picture again', () => edit('set_framing', { clips: ids, change: { left: 0, top: 0, right: 0, bottom: 0 }, merge: null })],
  ]);
  flips.id = 'framing-flips';
  [...flips.children].forEach((b, i) => { b.id = ['flip-h', 'flip-v', 'crop-reset'][i]; });
  controls.push({ el: flips, read: c => framingOf(c), write: (el, f) => {
    el.children[0].setAttribute('aria-pressed', String(!!f.flipH));
    el.children[1].setAttribute('aria-pressed', String(!!f.flipV));
    el.children[2].disabled = !(f.left || f.top || f.right || f.bottom);
  } });
  s.appendChild(flips);
  s.appendChild(customSlider('Blur', 'blur-amount', { min: 0, max: 100, step: 1, unit: '', dp: 0, read: read('blur'), send: (v, m) => latest('set_framing', { clips: ids, change: { blur: v }, merge: m }) }));
}

/* Remove a colour (green screen): the engine's Ultra Key on picture clips */
const KY = { picking: null, color: '#00b140' };
function keyControls(s, one, ids) {
  const key = one.props.key;
  const on = document.createElement('label');
  on.className = 'check';
  on.innerHTML = '<input type="checkbox" id="key-on"> Remove a colour (green screen)';
  const box = on.querySelector('input');
  box.checked = !!key;
  box.addEventListener('change', () => box.checked ? setKey(ids, { color: KY.color }) : edit('set_key', { clips: ids, key: null, merge: null }));
  s.appendChild(on);
  const pick = buttons([['Pick from the video', 'Then click the colour to remove, in the player or on the clip in the timeline (Esc: stop)', () => startPicking(ids)]]);
  pick.firstChild.id = 'key-pick';
  if (!key) { s.appendChild(pick); return; }
  const row = document.createElement('label');
  row.className = 'prop';
  row.innerHTML = '<span>Colour</span><input type="color" id="key-color">';
  const col = row.querySelector('input');
  col.addEventListener('input', () => setKey(ids, { color: col.value }, 'key-color'));
  controls.push({ el: col, read: c => (c.props.key ? c.props.key.color : KY.color) });
  s.appendChild(row);
  s.appendChild(pick);
  const strengths = [['gentle', 'Gentle', 'Keeps more of the picture: for a colour close to what stays'], ['normal', 'Normal', 'For an evenly lit screen'], ['strong', 'Strong', 'Removes more: for an unevenly lit screen']];
  const seg = buttons(strengths.map(([k, l, t]) => [l, t, () => setKey(ids, { strength: k })]));
  seg.id = 'key-strength';
  controls.push({ el: seg, read: c => (c.props.key || {}).strength, write: (el, v) => { [...el.children].forEach((b, i) => b.setAttribute('aria-pressed', String(strengths[i][0] === v))); } });
  s.appendChild(seg);
  s.appendChild(customSlider('Soft edges', 'key-soften', { min: 0, max: 100, step: 1, unit: '%', read: c => (c.props.key || {}).soften, send: (v, m) => setKey(ids, { soften: v }, m) }));
  s.appendChild(customSlider('Remove tint', 'key-spill', { min: 0, max: 100, step: 1, unit: '%', read: c => (c.props.key || {}).spill, send: (v, m) => setKey(ids, { spill: v }, m) }));
}
/** The key with `change` over the clip's current one (or the defaults). */
function setKey(ids, change, merge = null) {
  const cur = (clipById(ids[0]) || {}).props?.key || { color: KY.color, strength: 'normal', soften: 0, spill: 50 };
  const key = { ...cur, ...change };
  if (change.color) KY.color = change.color;
  return latest('set_key', { clips: ids, key, merge });
}
function startPicking(ids) {
  KY.picking = ids;
  $('#stage').classList.add('picking');
  document.body.classList.add('picking-colour');
  toast('Click the colour to remove, in the player or on the clip in the timeline (Esc: stop)');
}
function stopPicking() {
  KY.picking = null;
  $('#stage').classList.remove('picking');
  document.body.classList.remove('picking-colour');
}
/** The colour under the pointer in a clip's pictures on the timeline (its media's own frame). */
async function pickColourFromStrip(cv, e) {
  const ids = KY.picking;
  stopPicking();
  try {
    const r = cv.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left) * cv.width / Math.max(1, r.width)), y = Math.floor((e.clientY - r.top) * cv.height / Math.max(1, r.height));
    const d = cv.getContext('2d').getImageData(Math.max(0, x - 1), Math.max(0, y - 1), 3, 3).data;
    let rr = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) { rr += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    if (!n) { toast('Click on the picture itself to pick its colour.'); return; }
    const hex = v => Math.round(v / n).toString(16).padStart(2, '0');
    await setKey(ids, { color: `#${hex(rr)}${hex(g)}${hex(b)}` });
  } catch (err) { toast(err, true); }
}
async function pickColourAt(x, y) {
  const ids = KY.picking;
  stopPicking();
  try {
    const color = await invoke('pick_colour', { seconds: S.t, x, y });
    await setKey(ids, { color });
  } catch (e) { toast(e, true); }
}

async function queueColour(ids, values, merge) {
  if (colWant && colWant.merge === merge && String(colWant.clips) === String(ids)) Object.assign(colWant.values, values);
  else colWant = { clips: ids, values: { ...values }, merge };
  if (colBusy) return;
  colBusy = true;
  try {
    while (colWant) {
      const w = colWant;
      colWant = null;
      await edit('set_colour', w);
    }
  } finally {
    colBusy = false;
  }
}
/** The Adjust section: every adjustment, Reset and Apply to all clips. Folds away. */
function adjustControls(box, ids) {
  const d = document.createElement('details');
  d.className = 'adjust';
  let open = false;
  try { open = localStorage.getItem('clipcut.adjust') === 'open'; } catch (_) {}
  d.open = open;
  d.innerHTML = '<summary>Adjust</summary>';
  d.addEventListener('toggle', () => { try { localStorage.setItem('clipcut.adjust', d.open ? 'open' : ''); } catch (_) {} });
  for (const [key, label, min, max, step, neutral] of ADJ) {
    const row = document.createElement('label');
    row.className = 'prop';
    row.innerHTML = `<span title="Double-click to reset">${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><input type="number" step="${step}">`;
    const [range, num] = row.querySelectorAll('input');
    range.id = `adj-${key}`;
    num.dataset.dp = step < 1 ? '2' : '0';
    let k = nextKey(key);
    const read = c => (c.props.colour ? c.props.colour.values[key] : neutral);
    const send = (v, merge) => { num.value = v; queueColour(ids, { [key]: +v }, merge); };
    range.addEventListener('input', () => send(range.value, k));
    range.addEventListener('change', () => { k = nextKey(key); range.blur(); });
    num.addEventListener('change', () => { if (Number.isFinite(+num.value)) { range.value = num.value; send(+num.value, null); } });
    row.firstChild.addEventListener('dblclick', e => { e.preventDefault(); range.value = neutral; send(neutral, null); });
    controls.push({ el: range, read }, { el: num, read });
    d.appendChild(row);
  }
  d.appendChild(buttons([
    ['Reset', 'Take every adjustment and filter off this clip', () => edit('reset_colour', { clips: ids })],
    ['Apply to all clips', "Give every clip on the main track this clip's colour", async () => {
      const tl = await edit('colour_everywhere', { clip: ids[0] });
      if (tl) toast("Every clip on the main track has this clip's colour");
    }],
  ]));
  box.appendChild(d);
}

/* The Filters tab: the clip's picture under each of the engine's looks */
const FL = { looks: null, sig: '', timer: 0 };
const pictureClip = c => c && !isCap(c) && c.track[0] === 'V' && c.kind !== 'text';
/** The clip a filter goes on: the selected picture clip, else the main-track clip under the playhead. */
function filterTarget() {
  const sel = selectedClips();
  if (sel.length === 1) return pictureClip(sel[0]) ? sel[0] : null;
  return mainClips().find(c => S.t >= c.start && S.t < c.end) || null;
}
function filtersSoon() { clearTimeout(FL.timer); FL.timer = setTimeout(renderFiltersPanel, 150); }
async function renderFiltersPanel() {
  if ($('#panel-filters').hidden || !S.tl) return;
  if (!FL.looks) { try { FL.looks = await invoke('looks'); } catch (e) { toast(e, true); return; } }
  const c = filterTarget(), grid = $('#fl-grid');
  const col = c && c.props.colour;
  $('#fl-target').textContent = !has() ? 'Add a video first.' : !c ? 'Select a picture clip to give it a filter.'
    : col && col.look ? `${c.name} has ${col.look}. Pick another, or None to take it off.` : `Pick a filter for ${c.name}.`;
  $('#fl-strength-row').hidden = !(col && col.look);
  if (col) { $('#fl-strength').value = col.intensity; $('#fl-strength-n').value = Math.round(col.intensity); }
  if (!c) { grid.innerHTML = ''; FL.sig = ''; return; }
  const names = ['None', ...FL.looks];
  const sig = `${c.id}:${Math.round(S.t * 10)}:${c.start}:${c.sourceIn}`;
  if (sig !== FL.sig || grid.children.length !== names.length) {
    FL.sig = sig;
    let buf;
    try { buf = await invoke('look_previews', { clip: c.id, seconds: S.t, width: 160 }); } catch (e) { return; }
    const dv = new DataView(buf), n = dv.getUint32(0, true);
    let at = 4;
    grid.innerHTML = '';
    for (let i = 0; i < n && i < names.length; i++) {
      const w = dv.getUint32(at, true), h = dv.getUint32(at + 4, true);
      const img = new ImageData(new Uint8ClampedArray(buf, at + 8, w * h * 4), w, h);
      at += 8 + w * h * 4;
      const b = document.createElement('button');
      b.className = 'tr-tile';
      b.dataset.look = i === 0 ? '' : names[i];
      b.title = i === 0 ? 'No filter' : `Give the clip ${names[i]}`;
      b.innerHTML = '<canvas></canvas><span></span>';
      b.querySelector('span').textContent = names[i];
      const cv = b.querySelector('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').putImageData(img, 0, 0);
      b.addEventListener('click', () => {
        const t = filterTarget();
        if (!t) return;
        edit('set_look', { clips: [t.id], look: b.dataset.look || null, intensity: +$('#fl-strength').value || 100 });
      });
      grid.appendChild(b);
    }
  }
  for (const b of grid.children) b.setAttribute('aria-pressed', String((b.dataset.look || null) === ((col && col.look) || null)));
}
let flKey = 'strength:0';   // a new key each drag (nextKey is defined further down)
function sendStrength(v, merge) {
  const t = filterTarget();
  const col = t && t.props.colour;
  if (!col || !col.look) return;
  $('#fl-strength-n').value = Math.round(v);
  edit('set_look', { clips: [t.id], look: col.look, intensity: +v, merge });
}

/* Scopes of the frame in the player, above Properties */
const SC = { on: false, busy: false, want: false };
async function drawScope() {
  if (!SC.on || !has()) return;
  if (SC.busy) { SC.want = true; return; }
  SC.busy = true;
  try {
    const img = toImage(await invoke('scope', { seconds: S.t, kind: $('#scope-kind').value }));
    const c = $('#scope-canvas');
    if (c.width !== img.width || c.height !== img.height) { c.width = img.width; c.height = img.height; }
    c.getContext('2d').putImageData(img, 0, 0);
  } catch (_) { /* nothing to measure */ } finally {
    SC.busy = false;
    if (SC.want) { SC.want = false; drawScope(); }
  }
}
function setScopes(on) {
  SC.on = on;
  $('#scopes').hidden = !on;
  $('#scopes-btn').setAttribute('aria-pressed', String(on));
  try { localStorage.setItem('clipcut.scopes', on ? $('#scope-kind').value : ''); } catch (_) {}
  if (on) drawScope();
}
