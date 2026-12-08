/* ClipCut interface: the project bar, autosave, the projects home screen, the canvas's shape. */
'use strict';

/* ---------- project bar and autosave ---------- */
function projectName() {
  const p = S.tl && S.tl.project;
  if (!p) return 'Untitled';
  if (p.path) return p.path.split(/[\\/]/).pop().replace(/\.fcproj$/i, '');
  return p.name || 'Untitled';
}
function renderProject() {
  $('#project-name').textContent = projectName();
  $('#project-name').title = S.tl.project.path || 'Not saved yet: ClipCut saves it in Documents\\ClipCut after your first edit';
  const p = S.tl.project;
  if (!has()) setSaveState('');
  else if (!p.dirty) setSaveState('Saved');
  renderTools();
}
function setSaveState(text, err = false) {
  const el = $('#save-state');
  el.textContent = text;
  el.classList.toggle('err', err);
}
let saveTimer = 0, saving = null;
function saveSoon() {
  setSaveState('Edited');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, SAVE_MS);
}
/** Saves now (the first save gives the project its folder in Documents\ClipCut). */
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  while (saving) await saving;
  if (!has()) return;
  saving = (async () => {
    setSaveState('Saving…');
    try {
      const p = await invoke('save_project');
      S.tl.project = p;
      setSaveState(p.dirty ? 'Edited' : 'Saved');
      $('#project-name').textContent = projectName();
      $('#project-name').title = p.path || '';
      renderDetails();
    } catch (e) {
      setSaveState('Not saved', true);
      toast(`The project couldn't be saved: ${e}. Check that there is space on the drive and that Documents\\ClipCut can be written to.`, true);
    }
  })();
  await saving;
  saving = null;
}
async function flushSave() { if (saveTimer || saving) await saveNow(); }

function resetView() { S.t = 0; S.sel.clear(); Thumbs.clear(); Peaks.clear(); propsSig = ''; }
async function newProject() {
  await flushSave();
  const tl = await run('new_project');
  if (tl) { resetView(); apply(tl, { fit: true }); toast('New project'); }
}
async function openProject() {
  await flushSave();
  let path;
  try { path = await invoke('pick_project'); } catch (e) { toast(e, true); return; }
  if (!path) return;
  const tl = await run('open_project', { path });
  if (tl) { resetView(); apply(tl, { fit: true }); }
}

/* ---------- the projects home screen ----------
   Every project (Documents\ClipCut and the ones opened from elsewhere), newest first, with a
   picture of each; it shows at start (unless ClipCut was started with files) and from Projects. */
const HOME = { urls: [], token: 0 };
const homeOpen = () => !$('#home').hidden;
function ago(sec) {
  if (!sec) return '';
  const d = Date.now() / 1000 - sec;
  if (d < 60) return 'Just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)} day${d < 86400 * 2 ? '' : 's'} ago`;
  return new Date(sec * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
async function showHome() {
  if (S.playing) await pause();
  await flushSave();
  $('#home').hidden = false;
  $('#home-back').hidden = !has();
  await renderHome();
}
function hideHome() {
  $('#home').hidden = true;
  closeMenu();
  HOME.urls.forEach(u => URL.revokeObjectURL(u));
  HOME.urls = [];
}
async function renderHome() {
  const token = ++HOME.token;
  let cards = [];
  try { cards = await invoke('list_projects'); } catch (e) { toast(e, true); }
  if (token !== HOME.token) return;
  HOME.urls.forEach(u => URL.revokeObjectURL(u));
  HOME.urls = [];
  const grid = $('#home-grid');
  grid.innerHTML = '';
  $('#home-empty').hidden = cards.length > 0;
  for (const c of cards) {
    const el = document.createElement('div');
    el.className = 'home-card' + (c.open ? ' open' : '');
    el.setAttribute('role', 'listitem');
    el.tabIndex = 0;
    el.dataset.path = c.path;
    el.innerHTML = '<div class="pic"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l4.5-2.5z"/></svg></div><div class="meta"><strong></strong><span></span></div><button class="more" aria-label="More for this project" title="Rename, duplicate, delete">⋯</button>';
    el.querySelector('strong').textContent = c.name;
    el.querySelector('.meta span').textContent = [c.open ? 'Open now' : ago(c.modified), c.length ? fmtLen(c.length) : ''].filter(Boolean).join(' · ');
    if (c.picture) {
      invoke('project_picture', { path: c.path }).then(bytes => {
        if (token !== HOME.token) return;
        const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
        HOME.urls.push(url);
        const img = document.createElement('img');
        img.alt = '';
        img.src = url;
        el.querySelector('.pic').replaceChildren(img);
      }).catch(() => {});
    }
    const menu = e => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); showMenu(e.type === 'contextmenu' ? e.clientX : r.left, e.type === 'contextmenu' ? e.clientY : r.bottom + 4, projectMenu(c, el)); };
    el.querySelector('.more').addEventListener('click', menu);
    el.addEventListener('contextmenu', menu);
    el.addEventListener('click', e => { if (!e.target.closest('.more, input')) openFromHome(c); });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === el) openFromHome(c); });
    grid.appendChild(el);
  }
}
function projectMenu(c, el) {
  return [
    { id: 'open', label: c.open ? 'Back to editing' : 'Open', fn: () => openFromHome(c) },
    { id: 'rename', label: 'Rename', fn: () => renameInline(el.querySelector('strong'), c.name, name => renameProject(c.path, name)) },
    { id: 'duplicate', label: 'Duplicate', fn: async () => {
      try { await invoke('duplicate_project', { path: c.path }); toast(`Made a copy of ${c.name}`); renderHome(); } catch (e) { toast(e, true); }
    } },
    { id: 'reveal', label: 'Show in folder', fn: () => invoke('reveal', { path: c.path }).catch(e => toast(e, true)) },
    '-',
    { id: 'delete', label: 'Move to the Recycle Bin', disabled: c.open, fn: async () => {
      try { await invoke('delete_project', { path: c.path }); toast(`${c.name} moved to the Recycle Bin`); renderHome(); } catch (e) { toast(e, true); }
    } },
  ];
}
async function openFromHome(c) {
  if (c.open) { hideHome(); return; }
  const tl = await run('open_project', { path: c.path });
  if (tl) { resetView(); apply(tl, { fit: true }); hideHome(); }
}
/** Turns `el`'s text into a box to type a new name in; Enter keeps it, Esc puts it back. */
function renameInline(el, current, done) {
  const box = document.createElement('input');
  box.type = 'text';
  box.className = 'rename';
  box.value = current;
  box.maxLength = 80;
  box.setAttribute('aria-label', 'New name');
  el.replaceWith(box);
  box.focus(); box.select();
  let finished = false;
  const finish = keep => {
    if (finished) return;
    finished = true;
    box.replaceWith(el);
    const name = box.value.trim();
    if (keep && name && name !== current) done(name);
  };
  box.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  box.addEventListener('blur', () => finish(true));
  box.addEventListener('click', e => e.stopPropagation());
}
async function renameProject(path, name) {
  try {
    await invoke('rename_project', { path, name });
    const tl = await invoke('timeline');
    S.tl.project = tl.project;
    renderProject();
    if (homeOpen()) renderHome();
  } catch (e) { toast(e, true); }
}
/** The project name in the top bar: rename it, Save as, or go to every project. */
async function projectNameMenu() {
  if (!has()) { showHome(); return; }
  const r = $('#project-name').getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, [
    { id: 'rename', label: 'Rename', fn: async () => {
      // the first save gives it a file to rename
      if (!S.tl.project.path) await saveNow();
      if (!S.tl.project.path) return;
      renameInline($('#project-name'), projectName(), name => renameProject(S.tl.project.path, name));
    } },
    { id: 'save-as', label: 'Save as…', keys: 'save-as', fn: () => saveProjectAs() },
    '-',
    { id: 'projects', label: 'All projects', keys: 'projects', fn: () => showHome() },
  ]);
}
async function saveProjectAs() {
  if (!has()) return;
  await flushSave();
  try {
    const p = await invoke('save_project_as');
    if (p) { S.tl.project = p; renderProject(); toast(`Saved as ${projectName()}`); }
  } catch (e) { toast(e, true); }
}
document.addEventListener('keydown', e => {
  if (homeOpen() && e.key === 'Escape' && has() && !MENU.el && !typingTarget(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); hideHome(); }
}, true);

/* ---------- the canvas's shape ---------- */
const RATIOS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] };
function ratioName(w, h) {
  let best = '16:9', err = Infinity;
  for (const [name, [a, b]] of Object.entries(RATIOS)) {
    const e = Math.abs(Math.log((w / Math.max(1, h)) / (a / b)));
    if (e < err) { err = e; best = name; }
  }
  return best;
}
async function setRatio(name) {
  const [a, b] = RATIOS[name] || RATIOS['16:9'];
  // keep the short side (1080 stays 1080) and make both sides even
  const short = Math.min(S.tl.width, S.tl.height);
  const even = v => Math.max(16, Math.round(v / 2) * 2);
  const [w, h] = a >= b ? [even(short * a / b), even(short)] : [even(short), even(short * b / a)];
  const tl = await edit('set_canvas', { width: w, height: h });
  $('#ratio').blur();
  if (tl) offerRemake();
}
