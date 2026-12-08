/* ClipCut interface: captions, their look, the transcript, find and replace. */
'use strict';

/* ---------- captions: auto captions, their look, cleaning up the speech, the transcript ---------- */
const CAP = { models: null, presets: null, busy: false };
async function openCaptionsPanel() {
  if (!CAP.models) {
    try {
      const r = await invoke('speech_models');
      CAP.models = r.models;
      const sel = $('#cap-model');
      sel.innerHTML = '';
      const names = { 'whisper-tiny': 'Fast', 'whisper-base': 'Balanced', 'whisper-small': 'Best (slow)' };
      for (const m of r.models) {
        const o = document.createElement('option');
        o.value = m.id;
        o.textContent = `${names[m.id] || m.name} · ${Math.round(m.size / 1e6)} MB${m.installed ? ', ready' : ''}`;
        sel.appendChild(o);
      }
      let want = 'whisper-base';
      try { want = localStorage.getItem('clipcut.model') || want; } catch (_) {}
      if ([...sel.options].some(o => o.value === want)) sel.value = want;
    } catch (e) { toast(e, true); }
    try { const l = localStorage.getItem('clipcut.lang'); if (l) $('#cap-lang').value = l; } catch (_) {}
  }
  if (!CAP.presets) {
    try { CAP.presets = await invoke('caption_presets'); } catch (e) { CAP.presets = []; }
    renderCapPresets();
  }
  renderCaptionsPanel();
  loadWords();
}
/** The looks to pick from: ClipCut's, then the person's own (`mine`, with a remove button). */
function renderCapPresets() {
  const box = $('#cap-styles');
  box.innerHTML = '';
  for (const p of CAP.presets || []) {
    const b = document.createElement('button');
    b.className = 'text-style cap';
    b.title = p.mine ? `${p.name}: your caption style` : `${p.name} captions`;
    const st = p.style;
    const span = document.createElement('span');
    span.textContent = p.name;
    span.style.color = st.color || '#ffffff';
    if (st.background && st.backgroundColor) {
      const a = st.backgroundOpacity === undefined || st.backgroundColor.length > 7 ? '' : Math.round(clamp(st.backgroundOpacity, 0, 100) * 2.55).toString(16).padStart(2, '0');
      span.style.background = st.backgroundColor + a;
    }
    if (st.outline) span.style.webkitTextStroke = `1px ${st.outlineColor || '#000000'}`;
    if (st.font) span.style.fontFamily = st.font === 'Noto Serif' ? 'Georgia, serif' : `"${st.font}", sans-serif`;
    b.appendChild(span);
    b.addEventListener('click', () => edit('set_caption_style', { style: st }));
    if (p.mine) {
      const x = document.createElement('span');
      x.className = 'remove';
      x.textContent = '×';
      x.title = `Remove ${p.name} from your caption styles`;
      x.addEventListener('click', async e => {
        e.stopPropagation();
        let mine;
        try { mine = await invoke('remove_caption_style', { name: p.name }); } catch (err) { toast(err, true); return; }
        CAP.presets = CAP.presets.filter(q => !q.mine).concat(mine);
        renderCapPresets();
      });
      b.appendChild(x);
    }
    box.appendChild(b);
  }
}
/** Keeps the captions' look as a style of the person's own, named in the box beside the button. */
async function saveCapStyle() {
  const st = S.tl && S.tl.captions && S.tl.captions.style;
  const box = $('#cap-save-name');
  const name = box.value.trim();
  if (!st) return;
  if (!name) { toast('Type a name for the style first.', true); box.focus(); return; }
  let mine;
  try { mine = await invoke('save_caption_style', { name, style: st }); } catch (e) { toast(e, true); return; }
  CAP.presets = (CAP.presets || []).filter(q => !q.mine).concat(mine);
  renderCapPresets();
  box.value = '';
  box.blur();
  toast(`Saved the caption style “${name}”. It's with the looks in every project.`);
}
/* The captions' look, one control per setting (presets above set many at once). Dragged sliders
   send their latest value, one undo step per drag. */
const CSTY = { built: false, controls: [] };
function sendCapStyle(patch, merge) { latest('set_caption_style', { style: merge ? { ...patch, merge } : patch }); }
function buildCapStyle() {
  if (CSTY.built) return;
  CSTY.built = true;
  const box = $('#cap-style-form');
  const add = (el, read, write) => { CSTY.controls.push({ el, read, write }); return el; };
  const range = (label, key, { min, max, step, unit = '', toView = v => v, fromView = v => v }) => {
    const row = document.createElement('label');
    row.className = 'prop';
    row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><input type="number" min="${min}" max="${max}" step="${step}" title="${unit}">`;
    const [r, n] = row.querySelectorAll('input');
    r.id = `cs-${key}`;
    let k = nextKey(`cs-${key}`);
    r.addEventListener('input', () => { n.value = r.value; sendCapStyle({ [key]: fromView(+r.value) }, k); });
    r.addEventListener('change', () => { k = nextKey(`cs-${key}`); r.blur(); });
    n.addEventListener('change', () => { const v = clamp(+n.value, min, max); if (Number.isFinite(v)) { r.value = n.value = v; sendCapStyle({ [key]: fromView(v) }); } });
    add(r, st => toView(st[key]));
    add(n, st => toView(st[key]));
    return row;
  };
  const colour = (label, key, extra) => {
    const row = document.createElement('label');
    row.className = 'prop wide';
    row.innerHTML = `<span>${label}</span><span class="cs-line"><input type="color"></span>`;
    const c = row.querySelector('input');
    c.id = `cs-${key}`;
    let k = nextKey(`cs-${key}`);
    c.addEventListener('input', () => sendCapStyle({ [key]: c.value, ...(extra ? extra() : {}) }, k));
    c.addEventListener('change', () => { k = nextKey(`cs-${key}`); });
    add(c, st => st[key]);
    return row;
  };
  const seg = (label, key, opts) => {
    const row = document.createElement('div');
    row.className = 'prop wide';
    row.innerHTML = `<span>${label}</span><div class="seg"></div>`;
    const g = row.querySelector('.seg');
    for (const [v, text] of opts) {
      const b = document.createElement('button');
      b.textContent = text;
      b.dataset.v = v;
      b.id = `cs-${key}-${v}`;
      b.onclick = () => sendCapStyle({ [key]: v });
      g.appendChild(b);
    }
    add(g, st => st[key], (el, v) => { for (const b of el.children) b.setAttribute('aria-pressed', String(b.dataset.v === v)); });
    return row;
  };
  // font
  const fr = document.createElement('label');
  fr.className = 'prop wide';
  fr.innerHTML = '<span>Font</span><select id="cs-font"></select>';
  const sel = fr.querySelector('select');
  const fill = list => { const cur = sel.value; sel.innerHTML = ''; for (const f of list) { const o = document.createElement('option'); o.value = o.textContent = f; sel.appendChild(o); } if (cur) sel.value = cur; };
  fill(fontList || ['Inter', 'Noto Serif', 'JetBrains Mono']);
  if (!fontList) invoke('fonts').then(l => { fontList = l; fill(l); syncCapStyle(); }).catch(() => {});
  sel.addEventListener('change', () => { sendCapStyle({ font: sel.value }); sel.blur(); });
  add(sel, st => st.font, (el, v) => { if (v && ![...el.options].some(o => o.value === v)) { const o = document.createElement('option'); o.value = o.textContent = v; el.appendChild(o); } el.value = v || 'Inter'; });
  // the box: on or off, its colour and how solid
  const bx = document.createElement('label');
  bx.className = 'check';
  bx.innerHTML = '<input type="checkbox" id="cs-background"> Box behind the words';
  const bc = bx.querySelector('input');
  bc.addEventListener('change', () => sendCapStyle({ background: bc.checked }));
  add(bc, st => st.background, (el, v) => { el.checked = !!v; });
  box.append(
    fr,
    range('Size', 'size', { min: 20, max: 160, step: 1, unit: 'px at 1080 lines' }),
    colour('Colour', 'color'),
    range('Outline', 'outline', { min: 0, max: 16, step: 0.5, unit: 'px' }),
    colour('Outline colour', 'outlineColor'),
    bx,
    colour('Box colour', 'backgroundColor', () => ({ background: true })),
    range('Box opacity', 'backgroundOpacity', { min: 0, max: 100, step: 1, unit: '% solid' }),
    seg('Place', 'position', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]),
    range('From edge', 'margin', { min: 0, max: 45, step: 0.5, unit: '% of the height', toView: v => +(v * 100).toFixed(1), fromView: v => v / 100 }),
    seg('Align', 'align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]),
    range('Line height', 'lineSpacing', { min: 0.8, max: 2.5, step: 0.05, unit: '× the size' }),
  );
}
/** Shows the captions' look in the controls (except the one being used). */
function syncCapStyle() {
  const st = S.tl && S.tl.captions && S.tl.captions.style;
  if (!st || !CSTY.built) return;
  for (const c of CSTY.controls) {
    if (document.activeElement === c.el && c.el.type !== 'checkbox') continue;
    const v = c.read(st);
    if (c.write) c.write(c.el, v);
    else c.el.value = v;
  }
  $('#cs-backgroundColor').closest('label').classList.toggle('dim', !st.background);
}
function capNote() {
  const m = CAP.models && CAP.models.find(x => x.id === $('#cap-model').value);
  const c = S.tl && S.tl.captions;
  let note = 'The speech model downloads once and runs on this computer: nothing is uploaded.';
  if (m && !m.installed) note = `The first run downloads this speech model (${Math.round(m.size / 1e6)} MB, once). It runs on this computer: nothing is uploaded.`;
  if (c && c.exists && c.untranscribed) note = `${c.untranscribed} clip${c.untranscribed > 1 ? 's' : ''} on the main track ${c.untranscribed > 1 ? "aren't" : "isn't"} captioned yet: press Auto captions to add ${c.untranscribed > 1 ? 'them' : 'it'}.`;
  else if (c && c.exists) note = 'Captions follow the speech when you cut, trim or move clips. Press Auto captions again to lay them out afresh.';
  $('#cap-note').textContent = note;
}
function renderCaptionsPanel() {
  if (!S.tl) return;
  const c = S.tl.captions;
  $('#cap-tools').hidden = !c.exists;
  $('#cap-on').checked = c.on;
  if (c.exists) { buildCapStyle(); syncCapStyle(); }
  $('#cap-go').disabled = CAP.busy || !has();
  $('#cap-go').textContent = c.exists ? 'Auto captions again' : 'Auto captions';
  capNote();
  if (!$('#panel-captions').hidden) loadWordsSoon();
}
async function autoCaptions() {
  if (!has() || CAP.busy) return;
  CAP.busy = true;
  $('#cap-go').disabled = true;
  $('#cap-progress').hidden = false;
  $('#cap-bar').style.width = '0';
  $('#cap-status').textContent = 'Starting…';
  if (S.playing) await pause();
  // again: lay the captions out afresh from all the speech (an existing transcript is reused)
  const again = false;
  try {
    const tl = await invoke('auto_captions', { model: $('#cap-model').value, language: $('#cap-lang').value, again });
    apply(tl);
    toast(`${tl.captions.items.length} captions made`);
    CAP.models = null;  // a model may have been downloaded
    openCaptionsPanel();
  } catch (e) {
    if (/cancel/i.test(String(e))) toast('Captions cancelled: nothing was changed');
    else toast(e, true);
  } finally {
    CAP.busy = false;
    $('#cap-progress').hidden = true;
    renderCaptionsPanel();
  }
}
async function removeFillers() {
  const r = await run('remove_fillers');
  if (!r) return;
  apply(r.timeline);
  toast(r.removed ? `${r.removed} filler word${r.removed > 1 ? 's' : ''} cut` : 'No filler words found');
}
async function removePauses() {
  const r = await run('remove_pauses', { minSeconds: 0.5, keepSeconds: 0.15 });
  if (!r) return;
  apply(r.timeline);
  toast(r.removed ? `${r.removed} pause${r.removed > 1 ? 's' : ''} shortened, ${r.seconds.toFixed(1)} s saved` : 'No long pauses found');
}
async function saveSubtitles() {
  let path;
  try { path = await invoke('pick_captions_path', { name: projectName() }); } catch (e) { toast(e, true); return; }
  if (!path) return;
  try {
    const n = await invoke('export_captions', { path });
    toast(`${n} captions saved`);
  } catch (e) { toast(e, true); }
}

/* The transcript: the main track's words, as paragraphs; click to go, drag or Shift+click to
   select, Delete to cut */
const W = { words: [], spans: [], sel: null, anchor: null, now: -1 };
let wordsTimer = 0;
function loadWordsSoon() { clearTimeout(wordsTimer); wordsTimer = setTimeout(loadWords, 120); }
async function loadWords() {
  if ($('#panel-captions').hidden || !has()) return;
  try { W.words = await invoke('words'); } catch (e) { W.words = []; }
  W.sel = null;
  renderTranscript();
}
function renderTranscript() {
  const box = $('#transcript');
  // emptied for a moment, the panel would lose its place
  const pane = $('#panel-captions'), top = pane.scrollTop;
  box.innerHTML = '';
  W.spans = [];
  W.now = -1;
  if (!W.words.length) { box.innerHTML = '<p class="empty">No transcript yet: press Auto captions.</p>'; return; }
  let p = null, last = null;
  W.words.forEach((w, i) => {
    if (!p || w.start - last.end > 1.2 || w.speaker !== last.speaker) {
      p = document.createElement('p');
      if (w.speaker && (!last || w.speaker !== last.speaker)) { const who = document.createElement('span'); who.className = 'who'; who.textContent = w.speaker; p.appendChild(who); }
      box.appendChild(p);
    }
    const sp = document.createElement('span');
    sp.className = 'w';
    sp.dataset.i = i;
    sp.textContent = w.text;
    p.appendChild(sp);
    p.appendChild(document.createTextNode(' '));
    W.spans.push(sp);
    last = w;
  });
  markWord();
  runFind(true);
  pane.scrollTop = top;
  if (F.scroll && !$('#find-bar').hidden) $('#find-bar').scrollIntoView({ block: 'start' });
  F.scroll = false;
}
function paintWordSel() {
  W.spans.forEach((sp, i) => sp.classList.toggle('sel', !!W.sel && i >= W.sel[0] && i <= W.sel[1]));
}
function wireTranscript() {
  const box = $('#transcript');
  let dragging = false;
  box.addEventListener('mousedown', e => {
    const sp = e.target.closest('span.w');
    if (!sp || e.button !== 0) return;
    e.preventDefault();
    box.focus();
    const i = +sp.dataset.i;
    if (e.shiftKey && W.anchor != null) W.sel = [Math.min(W.anchor, i), Math.max(W.anchor, i)];
    else { W.anchor = i; W.sel = null; seek(W.words[i].start); scrollToTime(W.words[i].start); }
    dragging = true;
    paintWordSel();
  });
  box.addEventListener('mouseover', e => {
    if (!dragging || W.anchor == null) return;
    const sp = e.target.closest('span.w');
    if (!sp) return;
    const i = +sp.dataset.i;
    W.sel = [Math.min(W.anchor, i), Math.max(W.anchor, i)];
    paintWordSel();
  });
  window.addEventListener('mouseup', () => { dragging = false; });
}
async function cutSelectedWords() {
  if (!W.sel) return;
  const [a, b] = W.sel;
  W.sel = null;
  const tl = await edit('cut_words', { from: a, to: b });
  if (tl) toast(a === b ? 'Word cut' : `${b - a + 1} words cut`);
}
/** Lights the word under the playhead (and keeps it in view while playing, until the person
    scrolls the transcript themselves: then "Follow the playback" brings it back). */
function markWord() {
  if (!W.spans.length || $('#panel-captions').hidden) return;
  let lo = 0, hi = W.words.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (W.words[mid].start <= S.t + 1e-6) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (at >= 0 && W.words[at].end < S.t - 0.3) at = -1;
  if (at === W.now) return;
  if (W.now >= 0 && W.spans[W.now]) W.spans[W.now].classList.remove('now');
  W.now = at;
  if (at >= 0 && W.spans[at]) {
    W.spans[at].classList.add('now');
    if (S.playing && W.follow !== false) keepWordInView(W.spans[at]);
  }
}

/** Scrolls the transcript box (never the panel around it) so `span` shows, a third of the way down. */
function keepWordInView(span) {
  const box = $('#transcript'), b = box.getBoundingClientRect(), r = span.getBoundingClientRect();
  if (r.top >= b.top && r.bottom <= b.bottom) return;
  const was = box.scrollTop;
  box.scrollTop += r.top - b.top - b.height / 3;
  // the scroll event this fires is ours, not the person's
  if (box.scrollTop !== was) W.autoScroll = true;
}
/** Playing, the transcript follows the words; scrolling it by hand stops that until "Follow the
    playback" is pressed or playback starts again. */
function followWords(on) {
  W.follow = on;
  $('#tr-follow').hidden = on || !S.playing;
  if (on) { const sp = W.spans[W.now]; if (sp && S.playing) keepWordInView(sp); }
}
for (const ev of ['wheel', 'touchmove']) $('#transcript').addEventListener(ev, () => { if (S.playing) followWords(false); }, { passive: true });
$('#transcript').addEventListener('scroll', () => {
  // the scrollbar dragged, or keys: anything but our own scrolling
  if (W.autoScroll) { W.autoScroll = false; return; }
  if (S.playing) followWords(false);
});
$('#tr-follow').onclick = () => followWords(true);

/* Find and replace in the transcript. The search runs over the words joined by spaces, as in a text
   editor: the same rules as `find_in` in clipcut-core's replace.rs, which does the replacing. */
const F = { matches: [], at: -1, scroll: false };
/** A character as the search compares it (see `fold` in replace.rs). */
function foldChar(c, matchCase) {
  if (matchCase) return c;
  const l = c.toLowerCase();
  return [...l].length === 1 ? l : c;
}
/** Every place `find` appears in `words` ({first, last} word), left to right, no overlaps. */
function findMatches(words, find, matchCase) {
  const needle = [...find.split(/\s+/).filter(Boolean).join(' ')].map(c => foldChar(c, matchCase));
  if (!needle.length) return [];
  const text = [], at = [];
  words.forEach((w, i) => {
    if (i) { text.push(' '); at.push(-1); }
    for (const c of w) { text.push(foldChar(c, matchCase)); at.push(i); }
  });
  const out = [];
  for (let i = 0; i + needle.length <= text.length;) {
    let j = 0;
    while (j < needle.length && text[i + j] === needle[j]) j++;
    if (j === needle.length) {
      const first = at[i], last = at[i + needle.length - 1];
      if (first >= 0 && last >= 0) out.push({ first, last });
      i += needle.length;
    } else i++;
  }
  return out;
}
function openFind() {
  showTab('captions');
  if (!S.tl || !S.tl.captions.exists) { toast('There is no transcript to search yet: press Auto captions first.'); return; }
  $('#find-bar').hidden = false;
  $('#find-open').hidden = true;
  const q = $('#find-q');
  // words selected in the transcript are what to find
  if (W.sel && W.words.length) q.value = W.words.slice(W.sel[0], W.sel[1] + 1).map(w => w.text).join(' ');
  // the bar at the top, the transcript under it: now, and again once the words are in
  F.scroll = true;
  requestAnimationFrame(() => $('#find-bar').scrollIntoView({ block: 'start' }));
  q.focus({ preventScroll: true });
  q.select();
  runFind();
}
function closeFind() {
  $('#find-bar').hidden = true;
  $('#find-open').hidden = false;
  F.matches = [];
  F.at = -1;
  paintFound();
}
/** Finds again (after typing, or new words); `keep` stays on the same match number. */
function runFind(keep = false) {
  if ($('#find-bar').hidden) return;
  F.matches = findMatches(W.words.map(w => w.text), $('#find-q').value, $('#find-case').checked);
  if (!F.matches.length) F.at = -1;
  else if (keep && F.at >= 0) F.at = Math.min(F.at, F.matches.length - 1);
  else {
    // the first match from the playhead on
    const i = F.matches.findIndex(m => W.words[m.first].start >= S.t - 1e-6);
    F.at = i >= 0 ? i : 0;
  }
  paintFound();
}
function paintFound() {
  const now = F.matches[F.at];
  const found = new Set();
  for (const m of F.matches) for (let i = m.first; i <= m.last; i++) found.add(i);
  W.spans.forEach((sp, i) => {
    sp.classList.toggle('found', found.has(i));
    sp.classList.toggle('found-now', !!now && i >= now.first && i <= now.last);
  });
  const c = $('#find-count'), q = $('#find-q').value.trim();
  c.textContent = !q ? '' : F.matches.length ? `${F.at + 1} of ${F.matches.length}` : 'No matches';
  c.classList.toggle('none', !!q && !F.matches.length);
  $('#find-one').disabled = !now;
  $('#find-all').disabled = !F.matches.length;
  $('#find-prev').disabled = $('#find-next').disabled = F.matches.length < 2 && !now;
}
/** Goes to the next (1) or previous (-1) match: the playhead and the transcript follow. */
function goFind(dir) {
  if (!F.matches.length) return;
  F.at = (F.at + dir + F.matches.length) % F.matches.length;
  paintFound();
  showFound();
}
function showFound() {
  const m = F.matches[F.at];
  if (!m) return;
  seek(W.words[m.first].start);
  scrollToTime(W.words[m.first].start);
  const sp = W.spans[m.first];
  if (sp) sp.scrollIntoView({ block: 'nearest' });
}
async function replaceFound(all) {
  const find = $('#find-q').value, matchCase = $('#find-case').checked, w = $('#find-with').value;
  if (!find.trim() || (!all && F.at < 0)) return;
  const r = await run('replace_words', { find, with: w, case: matchCase, only: all ? null : F.at });
  if (!r) return;
  apply(r.timeline);
  // the words again; the match after the one replaced is now at its number
  try { W.words = await invoke('words'); } catch (e) { W.words = []; }
  W.sel = null;
  renderTranscript();
  runFind(!all);
  if (!all) showFound();
  toast(all ? `${r.removed} place${r.removed === 1 ? '' : 's'} replaced` : F.matches.length ? `Replaced: ${F.matches.length} more to go` : 'Replaced: no more matches');
}
function wireFind() {
  const q = $('#find-q'), w = $('#find-with');
  q.addEventListener('input', () => runFind());
  $('#find-case').addEventListener('change', () => runFind());
  for (const el of [q, w]) {
    el.addEventListener('keydown', e => {
      e.stopPropagation();
      const combo = comboOf(e);
      if (e.key === 'Escape') { e.preventDefault(); closeFind(); $('#transcript').focus(); }
      else if (e.key === 'Enter' && el === q) { e.preventDefault(); goFind(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Enter' && el === w) { e.preventDefault(); replaceFound(e.ctrlKey || e.metaKey); }
      else if (combo && (KEYS.get('find') || []).includes(combo)) { e.preventDefault(); q.focus(); q.select(); }
    });
  }
  $('#find-prev').onclick = () => goFind(-1);
  $('#find-next').onclick = () => goFind(1);
  $('#find-close').onclick = closeFind;
  $('#find-one').onclick = () => replaceFound(false);
  $('#find-all').onclick = () => replaceFound(true);
  $('#find-open').onclick = openFind;
}
