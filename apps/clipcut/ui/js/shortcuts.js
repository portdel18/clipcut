/* ClipCut interface: keyboard shortcuts and their page. */
'use strict';

/* ---------- keyboard shortcuts: every action's keys, which the user can change ---------- */
// a frame at a time (Shift: 10): the selected cut moves, else the selected lane clips
const nudge = n => (S.cut != null ? rollCut(S.cut, n) : nudgeSel(n));
/** Every action a key can do: `keys` are the defaults; `once` acts once per press, not while held. */
const ACTIONS = [
  { group: 'Playback', id: 'play', label: 'Play or pause', keys: ['Space'], fn: () => toggle() },
  { group: 'Playback', id: 'shuttle-on', label: 'Play forward; press again to go faster (1.25×, 1.5×, 1.75×, 2×, 3×…)', keys: ['L'], once: true, fn: () => shuttleOn(1) },
  { group: 'Playback', id: 'shuttle-stop', label: 'Stop', keys: ['K'], once: true, fn: () => { if (S.playing) pause(); } },
  { group: 'Playback', id: 'shuttle-back', label: 'Play backward; press again to go faster (1.25×, 1.5×, 1.75×, 2×, 3×…)', keys: ['J'], once: true, fn: () => shuttleOn(-1) },
  { group: 'Playback', id: 'frame-back', label: 'Back one frame', keys: ['ArrowLeft'], fn: () => seekBy(-frameStep()) },
  { group: 'Playback', id: 'frame-on', label: 'Forward one frame', keys: ['ArrowRight'], fn: () => seekBy(frameStep()) },
  { group: 'Playback', id: 'second-back', label: 'Back one second', keys: [], fn: () => seekBy(-1) },
  { group: 'Playback', id: 'second-on', label: 'Forward one second', keys: [], fn: () => seekBy(1) },
  { group: 'Playback', id: 'five-back', label: 'Back five seconds', keys: ['Shift+ArrowLeft'], fn: () => seekBy(-5) },
  { group: 'Playback', id: 'five-on', label: 'Forward five seconds', keys: ['Shift+ArrowRight'], fn: () => seekBy(5) },
  { group: 'Playback', id: 'cut-back', label: 'Go to the previous event (a cut, a clip’s start or end, a keyframe, a transition, a marker)', keys: ['ArrowUp'], fn: () => seekEvent(-1) },
  { group: 'Playback', id: 'cut-on', label: 'Go to the next event (a cut, a clip’s start or end, a keyframe, a transition, a marker)', keys: ['ArrowDown'], fn: () => seekEvent(1) },
  { group: 'Playback', id: 'start', label: 'Go to the start', keys: ['Home'], fn: () => { seek(0); scrollToTime(0); } },
  { group: 'Playback', id: 'end', label: 'Go to the end', keys: ['End'], fn: () => { seek(Infinity); scrollToTime(dur()); } },
  { group: 'Editing', id: 'split', label: 'Split at the playhead', keys: ['S'], once: true, fn: () => split() },
  { group: 'Editing', id: 'still', label: 'Take a still at the playhead (for Thumbnails or as a PNG)', keys: [], fn: () => stillAtPlayhead() },
  { group: 'Editing', id: 'freeze', label: 'Freeze the frame at the playhead', keys: ['F'], once: true, fn: () => freezeFrame() },
  { group: 'Editing', id: 'marker', label: 'Add a marker with a note at the playhead', keys: ['M'], once: true, fn: () => addMarker() },
  { group: 'Editing', id: 'delleft', label: 'Delete to the left of the playhead', keys: ['Q'], once: true, fn: () => splitKeep('right') },
  { group: 'Editing', id: 'delright', label: 'Delete to the right of the playhead', keys: ['W'], once: true, fn: () => splitKeep('left') },
  { group: 'Editing', id: 'delete', label: 'Delete the selection (clips, a keyframe, a transition or transcript words)', keys: ['Delete', 'Backspace'], once: true, fn: () => deleteSelection() },
  { group: 'Editing', id: 'copy', label: 'Copy the selected clips', keys: ['Ctrl+C'], once: true, when: () => has() && !String(window.getSelection() || ''), fn: () => copyClips() },
  { group: 'Editing', id: 'paste', label: 'Paste the copied clips at the playhead', keys: ['Ctrl+V'], once: true, when: has, fn: () => pasteClips() },
  { group: 'Editing', id: 'undo', label: 'Undo', keys: ['Ctrl+Z'], fn: () => undo() },
  { group: 'Editing', id: 'redo', label: 'Redo', keys: ['Ctrl+Shift+Z', 'Ctrl+Y'], fn: () => redo() },
  { group: 'Editing', id: 'select-all', label: 'Select every clip', keys: ['Ctrl+A'], fn: () => select(visibleClips().map(c => c.id)) },
  { group: 'Editing', id: 'deselect', label: 'Select nothing', keys: ['Escape'], fn: () => select([]) },
  { group: 'Editing', id: 'nudge-back', label: 'Move the selection (or the selected cut) one frame left', keys: [','], when: has, fn: () => nudge(-1) },
  { group: 'Editing', id: 'nudge-on', label: 'Move the selection (or the selected cut) one frame right', keys: ['.'], when: has, fn: () => nudge(1) },
  { group: 'Editing', id: 'nudge-back-10', label: 'Move the selection (or the selected cut) ten frames left', keys: ['Shift+,'], when: has, fn: () => nudge(-10) },
  { group: 'Editing', id: 'nudge-on-10', label: 'Move the selection (or the selected cut) ten frames right', keys: ['Shift+.'], when: has, fn: () => nudge(10) },
  { group: 'Editing', id: 'slip-back', label: 'Slip the selected clip one frame left', keys: ['Alt+,'], when: has, fn: () => slipSel(-1) },
  { group: 'Editing', id: 'slip-on', label: 'Slip the selected clip one frame right', keys: ['Alt+.'], when: has, fn: () => slipSel(1) },
  { group: 'Editing', id: 'slip-back-10', label: 'Slip the selected clip ten frames left', keys: ['Alt+Shift+,'], when: has, fn: () => slipSel(-10) },
  { group: 'Editing', id: 'slip-on-10', label: 'Slip the selected clip ten frames right', keys: ['Alt+Shift+.'], when: has, fn: () => slipSel(10) },
  { group: 'Timeline', id: 'snap', label: 'Snapping on or off', keys: ['N'], once: true, fn: () => toggleSnap() },
  { group: 'Timeline', id: 'linkage', label: 'Linkage on or off', keys: [], once: true, fn: () => toggleLinkage() },
  { group: 'Timeline', id: 'zoom-in', label: 'Zoom in', keys: ['=', 'Shift+=', 'Ctrl+=', 'Num +'], fn: () => setPx(S.px * 1.5) },
  { group: 'Timeline', id: 'zoom-out', label: 'Zoom out', keys: ['-', 'Ctrl+-', 'Num -'], fn: () => setPx(S.px / 1.5) },
  { group: 'Timeline', id: 'zoom-fit', label: 'Fit the whole video', keys: ['Ctrl+0'], fn: () => fitZoom() },
  { group: 'Project', id: 'new', label: 'New project', keys: ['Ctrl+N'], fn: () => newProject() },
  { group: 'Project', id: 'open', label: 'Open a project', keys: ['Ctrl+O'], fn: () => openProject() },
  { group: 'Project', id: 'projects', label: 'All projects', keys: ['Ctrl+Shift+O'], fn: () => showHome() },
  { group: 'Project', id: 'save-as', label: 'Save the project as…', keys: ['Ctrl+Shift+S'], fn: () => saveProjectAs() },
  { group: 'Project', id: 'save', label: 'Save now', keys: ['Ctrl+S'], fn: () => { saveNow(); } },
  { group: 'Project', id: 'import', label: 'Import media', keys: ['Ctrl+I'], fn: () => importClips() },
  { group: 'Project', id: 'export', label: 'Export', keys: ['Ctrl+E'], fn: () => exportClip() },
  { group: 'Project', id: 'find', label: 'Find and replace in the transcript', keys: ['Ctrl+F'], fn: () => openFind() },
  { group: 'Project', id: 'shortcuts', label: 'Keyboard shortcuts', keys: ['Ctrl+/'], fn: () => openShortcuts() },
];
const ACTION = new Map(ACTIONS.map(a => [a.id, a]));
/** The keys of each action now (the defaults, with the user's changes). */
const KEYS = new Map(ACTIONS.map(a => [a.id, [...a.keys]]));
let KEYMAP = new Map();
const MAX_KEYS = 8;
const CODE_NAMES = {
  Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`', BracketLeft: '[', BracketRight: ']',
  Equal: '=', Minus: '-', Space: 'Space', NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .', NumpadEnter: 'Enter', IntlBackslash: '\\',
};
const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS']);
/** A key press as a shortcut ("Ctrl+Shift+Z"); `null` for a modifier on its own. Letters follow
    the keyboard's layout, other keys their place (so Shift doesn't change them). */
function comboOf(e) {
  if (MODIFIERS.has(e.key)) return null;
  const c = e.code || '';
  let k;
  if (e.key && e.key.length === 1 && /[a-z]/i.test(e.key)) k = e.key.toUpperCase();
  else if (/^Key[A-Z]$/.test(c)) k = c.slice(3);
  else if (/^Digit\d$/.test(c)) k = c.slice(5);
  else if (/^Numpad\d$/.test(c)) k = 'Num ' + c.slice(6);
  else if (CODE_NAMES[c]) k = CODE_NAMES[c];
  else if (c) k = c;
  else if (e.key === ' ') k = 'Space';
  else if (e.key) k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  else return null;
  return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
}
const KEY_SHOWN = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc', Space: 'Space' };
/** A shortcut as it is shown: arrows as arrows ("Shift+←"). */
function showKey(combo) {
  const mods = [];
  let rest = combo;
  for (const m of ['Ctrl', 'Alt', 'Shift']) if (rest.startsWith(m + '+') && rest.length > m.length + 1) { mods.push(m); rest = rest.slice(m.length + 1); }
  return [...mods, KEY_SHOWN[rest] || rest].join('+');
}
/** An action's keys for a tooltip ("Delete or Backspace"); empty when it has none. */
function keyText(id) {
  const k = KEYS.get(id) || [];
  return k.slice(0, 2).map(showKey).join(' or ');
}
/** Tooltips that name their keys: `data-tip` with `{k}` where the keys go (else at the end). */
function refreshKeyTips() {
  for (const el of document.querySelectorAll('[data-keys]')) {
    const tip = el.dataset.tip || '', k = keyText(el.dataset.keys);
    el.title = tip.includes('{k}') ? tip.replace('{k}', k ? ` (${k})` : '') : k ? `${tip} (${k})` : tip;
  }
  renderTools();
}
function rebuildKeymap() {
  KEYMAP = new Map();
  for (const a of ACTIONS) for (const k of KEYS.get(a.id) || []) if (!KEYMAP.has(k)) KEYMAP.set(k, a);
}
/** The user's changes: only the actions whose keys differ from the defaults. */
function keyChanges() {
  const out = {};
  for (const a of ACTIONS) {
    const k = KEYS.get(a.id) || [];
    if (k.length !== a.keys.length || k.some((x, i) => x !== a.keys[i])) out[a.id] = k;
  }
  return out;
}
/** The action a key belongs to by default, if any. */
const homeOf = k => ACTIONS.find(a => a.keys.includes(k));
/** A key no action has goes back to the action it belongs to by default (only key `only`, when
    given). Returns what went back, for the note. */
function sendKeysHome(only) {
  const bound = new Set([...KEYS.values()].flat()), back = [];
  for (const a of ACTIONS) for (const k of a.keys) {
    if (bound.has(k) || (only && k !== only)) continue;
    KEYS.set(a.id, [...(KEYS.get(a.id) || []), k]);
    bound.add(k);
    back.push(`${showKey(k)} to “${a.label}”`);
  }
  return back;
}
/* Saved changes from before version 2 could leave a default key on no action at all (moved to
   another action, then taken off it): those go back home once. */
const KEYS_VERSION = 2;
/** Puts saved changes over the defaults; a key a changed action took leaves the others. */
function useKeyChanges(saved) {
  for (const a of ACTIONS) KEYS.set(a.id, [...a.keys]);
  const taken = new Set();
  for (const [id, list] of Object.entries(saved && typeof saved === 'object' ? saved : {})) {
    if (!ACTION.has(id) || !Array.isArray(list)) continue;
    const keys = [...new Set(list.filter(k => typeof k === 'string' && k.length > 0 && k.length <= 40))].slice(0, MAX_KEYS);
    KEYS.set(id, keys);
    keys.forEach(k => taken.add(k));
  }
  for (const a of ACTIONS) if (!(saved && Object.prototype.hasOwnProperty.call(saved, a.id))) KEYS.set(a.id, KEYS.get(a.id).filter(k => !taken.has(k)));
  if (saved && Object.keys(saved).length && saved._version !== KEYS_VERSION && sendKeysHome().length) { saveKeys(); return; }
  rebuildKeymap();
  refreshKeyTips();
}
function saveKeys() {
  rebuildKeymap();
  refreshKeyTips();
  invoke('save_shortcuts', { keys: { ...keyChanges(), _version: KEYS_VERSION } }).catch(e => toast(e, true));
}
rebuildKeymap();
invoke('load_shortcuts').then(useKeyChanges).catch(() => useKeyChanges({}));

/** Whether a key pressed in `el` is someone typing (or choosing) there, so shortcuts leave it alone:
 * text and number boxes, notes, dropdowns; a slider keeps its own arrow keys. Tick boxes, buttons and
 * sliders otherwise pass every key on. */
function typingIn(el, e) {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.matches('textarea, select')) return true;
  if (!el.matches('input')) return false;
  if (el.type === 'range') return /^(Arrow|Page|Home|End)/.test(e.key);
  return !/^(checkbox|radio|color|button|submit|reset|file)$/.test(el.type);
}
document.addEventListener('keydown', e => {
  if (!$('#graphics-view').hidden) { if (e.key === 'Escape') { e.preventDefault(); closeGraphics(); } return; }
  if (typingIn(e.target, e) || document.querySelector('dialog[open]') || S.dragging) return;
  if (KY.picking && e.key === 'Escape') { e.preventDefault(); stopPicking(); return; }
  const combo = comboOf(e);
  const a = combo && KEYMAP.get(combo);
  if (!a || (a.when && !a.when())) return;
  e.preventDefault();
  if (a.once && e.repeat) return;
  // words selected in the transcript: Delete cuts them out of the video
  if (a.id === 'delete' && W.sel && !$('#panel-captions').hidden) { cutSelectedWords(); return; }
  a.fn();
});

/* The Keyboard shortcuts page: each action with its keys; + records new keys, × takes one off */
const KD = { recording: null, last: null };
function openShortcuts() {
  KD.recording = null;
  $('#keys-filter').value = '';
  $('#keys-note').textContent = '';
  renderShortcuts();
  if (!$('#keys-dlg').open) $('#keys-dlg').showModal();
  $('#keys-filter').focus();
}
function renderShortcuts() {
  const list = $('#keys-list'), q = $('#keys-filter').value.trim().toLowerCase();
  const top = list.scrollTop;
  list.innerHTML = '';
  let group = null;
  for (const a of ACTIONS) {
    const keys = KEYS.get(a.id) || [];
    if (q && !a.label.toLowerCase().includes(q) && !keys.some(k => k.toLowerCase().includes(q) || showKey(k).toLowerCase().includes(q))) continue;
    if (a.group !== group) {
      group = a.group;
      const h = document.createElement('h3');
      h.textContent = group;
      list.appendChild(h);
    }
    const row = document.createElement('div');
    row.className = 'key-row';
    row.dataset.action = a.id;
    row.addEventListener('click', () => { KD.last = a.id; }, true);
    const what = document.createElement('span');
    what.className = 'what';
    what.textContent = a.label;
    const changed = keys.length !== a.keys.length || keys.some((k, i) => k !== a.keys[i]);
    if (changed) { const c = document.createElement('span'); c.className = 'changed'; c.textContent = 'changed'; what.appendChild(c); }
    const chips = document.createElement('span');
    chips.className = 'chips';
    for (const k of keys) {
      const chip = document.createElement('span');
      chip.className = 'kbd';
      chip.textContent = showKey(k);
      const x = document.createElement('button');
      x.textContent = '×';
      x.title = `Take ${showKey(k)} off ${a.label.toLowerCase()}`;
      x.setAttribute('aria-label', x.title);
      x.onclick = () => takeKeyOff(a.id, k);
      chip.appendChild(x);
      chips.appendChild(chip);
    }
    if (KD.recording === a.id) {
      const rec = document.createElement('span');
      rec.className = 'kbd rec';
      rec.textContent = 'Press keys… (Esc: stop)';
      chips.appendChild(rec);
    } else if (!keys.length) {
      const none = document.createElement('span');
      none.className = 'kbd none';
      none.textContent = 'No keys';
      chips.appendChild(none);
    }
    const add = document.createElement('button');
    add.className = 'add';
    add.textContent = '+';
    add.title = `Add keys for ${a.label.toLowerCase()}`;
    add.setAttribute('aria-label', add.title);
    add.onclick = () => { KD.recording = a.id; $('#keys-note').textContent = ''; renderShortcuts(); };
    row.append(what, chips, add);
    if (changed) {
      const r = document.createElement('button');
      r.className = 'reset';
      r.textContent = 'Default';
      r.title = `Back to ${a.keys.length ? a.keys.map(showKey).join(', ') : 'no keys'}`;
      r.onclick = () => assignKeys(a.id, a.keys, true);
      row.appendChild(r);
    }
    list.appendChild(row);
  }
  if (!list.children.length) list.innerHTML = '<p class="hint">No action or key matches.</p>';
  list.scrollTop = top;
  // the button pressed went with the old rows: focus stays in the dialog, on that action's +
  if (!$('#keys-dlg').contains(document.activeElement) || document.activeElement === document.body) {
    const add = KD.last && list.querySelector(`.key-row[data-action="${KD.last}"] .add`);
    (add || $('#keys-filter')).focus({ preventScroll: true });
  }
}
/** Takes key `k` off action `id`; a key moved there from the action it belongs to goes back. */
function takeKeyOff(id, k) {
  KEYS.set(id, (KEYS.get(id) || []).filter(y => y !== k));
  const home = homeOf(k);
  const back = home && home.id !== id ? sendKeysHome(k) : [];
  $('#keys-note').textContent = back.length ? `Back to its own action: ${back.join(', ')}.` : '';
  saveKeys();
  renderShortcuts();
}
/** Gives action `id` the keys `keys` (in addition to its own, or instead of them), taking them off
    any other action that had them. */
function assignKeys(id, keys, replace = false) {
  const a = ACTION.get(id);
  const moved = [];
  for (const k of keys) {
    for (const b of ACTIONS) {
      if (b.id === id) continue;
      const bk = KEYS.get(b.id) || [];
      if (bk.includes(k)) { KEYS.set(b.id, bk.filter(x => x !== k)); moved.push(`${showKey(k)} from “${b.label}”`); }
    }
  }
  const mine = replace ? [...keys] : [...new Set([...(KEYS.get(id) || []), ...keys])];
  if (mine.length > MAX_KEYS) { $('#keys-note').textContent = `An action can have at most ${MAX_KEYS} keys: take one off first.`; return; }
  KEYS.set(id, mine);
  $('#keys-note').textContent = moved.length ? `Moved to “${a.label}”: ${moved.join(', ')}.` : '';
  saveKeys();
  renderShortcuts();
}
$('#keys-dlg').addEventListener('keydown', e => {
  // Esc closes the page from anywhere in it (a search box would only clear itself), or stops recording
  if (!KD.recording) {
    if (e.key === 'Escape' && !(e.target === $('#keys-filter') && e.target.value)) { e.preventDefault(); $('#keys-dlg').close(); }
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { KD.recording = null; renderShortcuts(); return; }
  if (e.key === 'Tab') return;
  const combo = comboOf(e);
  if (!combo) return;
  const id = KD.recording;
  KD.recording = null;
  assignKeys(id, [combo]);
}, true);
$('#keys-dlg').addEventListener('cancel', e => { if (KD.recording) e.preventDefault(); });
$('#keys-filter').addEventListener('input', renderShortcuts);
$('#keys-close').onclick = () => $('#keys-dlg').close();
$('#keys-reset').onclick = () => {
  for (const a of ACTIONS) KEYS.set(a.id, [...a.keys]);
  KD.recording = null;
  $('#keys-note').textContent = 'Every action has its default keys again.';
  saveKeys();
  renderShortcuts();
};
$('#keys-btn').onclick = openShortcuts;
new ResizeObserver(() => { fitCanvas(); if (has() && !S.playing) showFrame(S.t); }).observe($('#stage'));
new ResizeObserver(() => {
  if (!S.tl) return;
  // a taller or shorter timeline moves the lanes to its middle
  const shift = S.rowShift;
  layoutRows();
  if (S.rowShift !== shift && !S.geom.size) { renderTrack(); renderSelection(); }
  layoutTimeline();
}).observe(scroller());
