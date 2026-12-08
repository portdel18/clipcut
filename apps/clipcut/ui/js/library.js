/* ClipCut interface: the library: Media (proxies, Check playback, Check colour), Audio, Text styles. */
'use strict';

/* ---------- library: media, audio and text ---------- */
async function importClips() {
  let paths;
  try { paths = await invoke('pick_clips'); } catch (e) { toast(e, true); return; }
  if (paths && paths.length) await addPaths(paths);
}
async function addPaths(paths) {
  toast(paths.length > 1 ? `Adding ${paths.length} files…` : 'Adding…');
  const r = await run('add_clips', () => ({ paths, seconds: S.t }));
  if (!r) return;
  apply(r.timeline);
  if (r.errors.length) toast(r.errors.join('\n'), true);
  else $('#toast').hidden = true;
}
/** Audio tab: music and voiceovers go on a sound lane at the playhead. */
async function importSound() {
  let paths;
  try { paths = await invoke('pick_clips'); } catch (e) { toast(e, true); return; }
  if (!paths || !paths.length) return;
  // an empty project starts with the sound (pictures and titles go over it)
  if (!has()) { await addPaths(paths); return; }
  const r = await run('import_media', { paths });
  if (!r) return;
  apply(r.timeline);
  for (const item of r.items) await addToLane(item, S.t);
  if (r.errors.length) toast(r.errors.join('\n'), true);
}
const addToLane = (item, seconds) => make('add_to_lane', { item, seconds });

let mediaSig = '';
const mediaThumbs = new Map();   // item → canvas
function renderMedia() {
  const media = S.tl.media;
  renderProxies();
  const sig = JSON.stringify(media.map(m => [m.item, m.name, m.duration, m.proxy, m.unreadable]));
  if (sig === mediaSig) return;
  mediaSig = sig;
  const list = $('#media-list'), sounds = $('#audio-list');
  list.innerHTML = '';
  sounds.innerHTML = '';
  for (const m of media) {
    const card = document.createElement('div');
    const video = m.kind !== 'audio';
    card.className = 'media-card' + (video ? '' : ' audio');
    card.dataset.item = m.item;
    card.title = m.path;
    card.innerHTML = (video ? '<canvas width="240" height="135"></canvas>' : `<div class="sound">${ICON.music}</div>`)
      + `<button class="add">${ICON.plus}</button>`
      + '<div class="meta"><span></span><span class="dur"></span></div>';
    card.querySelector('.meta span').textContent = m.name;
    if (video && !m.unreadable) {
      const st = document.createElement('button');
      st.className = 'still';
      st.innerHTML = ICON.camera;
      st.title = `Take a still of ${m.name}: for Thumbnails or as a PNG`;
      st.setAttribute('aria-label', st.title);
      st.addEventListener('pointerdown', e => e.stopPropagation());
      st.addEventListener('click', e => { e.stopPropagation(); openStill(m.item, Math.min(1, m.duration / 2)); });
      card.appendChild(st);
    }
    if (m.proxy) { const b = document.createElement('span'); b.className = 'proxy-tag'; b.textContent = 'Proxy'; b.title = 'Has a small copy for smooth playback'; card.appendChild(b); }
    if (m.unreadable) { const b = document.createElement('span'); b.className = 'proxy-tag bad'; b.textContent = 'No picture'; b.title = m.unreadable; card.title = `${m.path}\n${m.unreadable}`; card.appendChild(b); }
    card.querySelector('.dur').textContent = fmtLen(m.duration);
    const add = card.querySelector('.add');
    add.title = video ? 'Add to the end of the main track' : 'Add below the main track, at the playhead';
    add.setAttribute('aria-label', `Add ${m.name}`);
    add.addEventListener('click', e => { e.stopPropagation(); video ? appendMedia(m.item) : addSoundAtPlayhead(m.item); });
    card.addEventListener('pointerdown', e => { if (!e.target.closest('.add, .still') && e.button === 0) startMediaDrag(m, e); });
    card.addEventListener('dblclick', () => video ? appendMedia(m.item) : addSoundAtPlayhead(m.item));
    card.addEventListener('contextmenu', e => {
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [video
        ? { id: 'append', label: 'Add to the end of the main track', fn: () => appendMedia(m.item) }
        : { id: 'add-sound', label: 'Add at the playhead', fn: () => addSoundAtPlayhead(m.item) }]);
    });
    if (video) { paintMediaThumb(m, card.querySelector('canvas')); list.appendChild(card); } else sounds.appendChild(card);
  }
  if (!sounds.children.length) sounds.innerHTML = '<p class="hint">No sound imported yet.</p>';
}
/* Proxies: small copies of the videos for smooth playback (exports use the originals). Heavy
   videos (4K, 1080p at 60 fps...: MediaView.heavy) get theirs by themselves, one at a time, each
   used as soon as it is made, unless "Make them by themselves" is off (clipcut.autoProxies). */
const PX = { busy: false, job: null, item: null, auto: true, tried: new Set(), hevc: undefined, held: false, checking: false };
try { PX.auto = localStorage.getItem('clipcut.autoProxies') !== 'off'; } catch (_) { /* default */ }
/* The player draws on the graphics card when it can (as exports do), unless turned off
   (clipcut.gpuDrawing). `gpu_drawing` answers null when no graphics card can. */
let gpuDraw = null;
async function setGpuDrawing(on) {
  try { gpuDraw = await invoke('gpu_drawing', { on }); } catch (_) { gpuDraw = null; }
  if (on !== undefined) try { localStorage.setItem('clipcut.gpuDrawing', on ? 'on' : 'off'); } catch (_) { /* remembered for this session */ }
  $('#gpu-draw-row').hidden = gpuDraw === null;
  $('#gpu-draw').checked = !!gpuDraw;
  if (on !== undefined && !S.playing && has()) showFrame(S.t);
}
const mediaName = item => (S.tl.media.find(m => m.item === item) || {}).name || 'the video';
function renderProxies() {
  const videos = S.tl.media.filter(m => m.kind === 'video');
  $('#proxies').hidden = !videos.length;
  if (!videos.length) return;
  const have = videos.filter(m => m.proxy).length;
  $('#proxy-use').checked = S.tl.proxies;
  $('#proxy-use').disabled = !have;
  $('#proxy-auto').checked = PX.auto;
  $('#proxy-make').disabled = PX.busy || have === videos.length;
  if (!PX.busy) {
    const heavy = videos.filter(m => m.heavy && !m.proxy).length;
    $('#proxy-note').textContent = have === videos.length ? 'Every video has a proxy.'
      : have ? `${have} of ${videos.length} videos have a proxy.`
      : heavy ? 'These videos are big (4K or 60 fps): they play smoothly from proxies, small copies made in the background.'
      : 'Big or 4K videos play more smoothly from proxies: small copies made in the background.';
  }
  hevcHint(videos);
  autoProxies();
}
/** Says so when HEVC video can't be decoded by this computer's graphics card (Windows without
 *  Microsoft's HEVC Video Extensions): it then plays from the processor, far too slowly at 4K. */
async function hevcHint(videos) {
  const el = $('#proxy-hevc');
  const hevc = videos.some(m => m.codec === 'hevc');
  if (hevc && PX.hevc === undefined) {
    PX.hevc = null;
    try { PX.hevc = await invoke('hevc_hardware'); } catch (_) { PX.hevc = null; }
  }
  el.hidden = !(hevc && PX.hevc === false);
}
/** Starts the next heavy video's proxy when nothing else is being made. */
function autoProxies() {
  if (!PX.auto || PX.busy) return;
  const next = S.tl.media.find(m => m.kind === 'video' && m.heavy && !m.proxy && !m.unreadable && !PX.tried.has(m.item));
  if (next) makeProxies([next.item], true);
}
async function makeProxies(items, auto = false) {
  if (PX.busy) return;
  const missing = items || S.tl.media.filter(m => m.kind === 'video' && !m.proxy).map(m => m.item);
  if (!missing.length) return;
  // taken before the first await: a redraw meanwhile must not start another
  PX.busy = true;
  missing.forEach(i => PX.tried.add(i));
  PX.item = missing.length === 1 ? missing[0] : null;
  try { PX.job = await invoke('make_proxies', { items: missing }); } catch (e) {
    PX.busy = false;
    PX.item = null;
    if (!auto) toast(e, true);
    return;
  }
  $('#proxy-bar').hidden = false;
  renderProxies();
  const what = PX.item != null ? `a proxy of ${mediaName(PX.item)}` : 'proxies';
  let ok = false;
  for (;;) {
    await sleep(400);
    let st = null;
    try { st = await invoke('export_status', { job: PX.job }); } catch (_) { /* keep waiting */ }
    if (!st) break;
    // the processor goes to playback (and the playback check): the proxy waits meanwhile
    const hold = S.playing || PX.checking;
    if (hold !== PX.held && !st.finished) {
      PX.held = hold;
      invoke('pause_job', { job: PX.job, on: hold }).catch(() => {});
    }
    $('#proxy-bar').firstChild.style.width = (st.progress * 100).toFixed(1) + '%';
    $('#proxy-note').textContent = st.finished ? ''
      : hold ? `Making ${what} waits while the video plays (${Math.floor(st.progress * 100)}% done)`
      : `Making ${what} so it plays smoothly… ${Math.floor(st.progress * 100)}%`;
    if (st.finished) {
      ok = !st.error;
      if (st.error) toast(/cancel/i.test(st.error) ? 'The proxies were cancelled.' : `The proxy could not be made: ${st.error}`, true);
      break;
    }
  }
  PX.job = null;
  PX.item = null;
  PX.held = false;
  PX.busy = false;
  $('#proxy-bar').hidden = true;
  const tl = await invoke('poll_jobs').catch(() => null);
  if (tl) {
    // made proxies are used straight away
    apply(tl);
    if (ok && !S.tl.proxies) await edit('set_proxies', { on: true });
    // another one already started (the redraw above), or about to
    const waiting = PX.busy || (PX.auto && S.tl.media.some(m => m.kind === 'video' && m.heavy && !m.proxy && !PX.tried.has(m.item)));
    if (ok && !waiting) toast('Proxies made: the videos now play smoothly from them. Exports still use the originals.');
  }
  renderProxies();
}
/* Check playback: on this computer, which decoder each video gets (the graphics card or the
   processor, and why), how fast it decodes and how fast its drive reads it (check.rs). The
   report can be copied to send along. */
async function checkPlayback() {
  const dlg = $('#check-dlg');
  const body = $('#check-body');
  $('#check-title').textContent = 'Playback check';
  body.innerHTML = '<p class="meta">Testing each video on this computer: a few seconds each…</p>';
  $('#check-copy').disabled = true;
  $('#check-text').value = '';
  if (!dlg.open) dlg.showModal();
  if (S.playing) await pause();
  PX.checking = true;
  let r = null;
  try { r = await invoke('playback_check', { maxWidth: previewWidth() }); } catch (e) { body.innerHTML = ''; const p = document.createElement('p'); p.className = 'meta'; p.textContent = String(e); body.appendChild(p); }
  PX.checking = false;
  pumpThumbs();
  if (!r) return;
  body.innerHTML = '';
  for (const v of r.videos) {
    const h = document.createElement('h3');
    h.textContent = `${v.ok ? '✓' : '✗'} ${v.name}`;
    h.className = v.ok ? 'ok' : 'bad';
    body.appendChild(h);
    const ul = document.createElement('ul');
    for (const f of v.findings) { const li = document.createElement('li'); li.textContent = f; ul.appendChild(li); }
    body.appendChild(ul);
  }
  if (!r.videos.length) body.innerHTML = '<p class="meta">There are no videos in this project to check.</p>';
  $('#check-text').value = r.text;
  $('#check-copy').disabled = false;
}
/* Check colour: each video's saturation as recorded, as a standard SDR conversion shows it and
   as the player shows it (colour_check.rs), with the report to copy. */
async function checkColour() {
  const dlg = $('#check-dlg');
  const body = $('#check-body');
  $('#check-title').textContent = 'Colour check';
  body.innerHTML = '<p class="meta">Measuring each video at three moments…</p>';
  $('#check-copy').disabled = true;
  $('#check-text').value = '';
  if (!dlg.open) dlg.showModal();
  if (S.playing) await pause();
  let r = null;
  try { r = await invoke('colour_check', { maxWidth: previewWidth() }); } catch (e) { body.innerHTML = ''; const p = document.createElement('p'); p.className = 'meta'; p.textContent = String(e); body.appendChild(p); }
  if (!r) return;
  body.innerHTML = '';
  for (const v of r.videos) {
    const h = document.createElement('h3');
    h.textContent = v.name;
    body.appendChild(h);
    const ul = document.createElement('ul');
    for (const f of v.findings) { const li = document.createElement('li'); li.textContent = f; ul.appendChild(li); }
    body.appendChild(ul);
  }
  if (!r.videos.length) body.innerHTML = '<p class="meta">There are no videos in this project to check.</p>';
  const pre = document.createElement('pre');
  pre.className = 'check-pre';
  pre.textContent = r.text;
  body.appendChild(pre);
  $('#check-text').value = r.text;
  $('#check-copy').disabled = false;
}
async function copyCheck() {
  const box = $('#check-text');
  try { await navigator.clipboard.writeText(box.value); toast('The report is copied: paste it in your message.'); return; } catch (_) { /* below */ }
  box.hidden = false;
  box.select();
  try { document.execCommand('copy'); toast('The report is copied: paste it in your message.'); } catch (_) { toast('Select the report and copy it with Ctrl+C.', true); }
}

function setAutoProxies(on) {
  PX.auto = on;
  try { localStorage.setItem('clipcut.autoProxies', on ? 'on' : 'off'); } catch (_) { /* remembered for this session */ }
  renderProxies();
}

function addSoundAtPlayhead(item) {
  if (!has()) { edit('start_with_sound', { item }); return; }
  addToLane(item, S.t);
}
async function paintMediaThumb(m, c) {
  let src = mediaThumbs.get(m.item);
  if (!src) {
    try {
      src = toCanvas(toImage(await invoke('thumb', { item: m.item, seconds: Math.min(1, m.duration / 2), maxWidth: 240 })));
      mediaThumbs.set(m.item, src);
    } catch (e) { return; }  // the card keeps its black picture
  }
  drawCover(c.getContext('2d'), src, 0, 0, c.width, c.height);
}
/** Draws `src` filling the box, cropped to keep its shape. */
function drawCover(g, src, x, y, w, h) {
  const k = Math.max(w / src.width, h / src.height);
  const sw = w / k, sh = h / k;
  g.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, x, y, w, h);
}
async function appendMedia(item) {
  const tl = await edit('append_media', { item });
  if (tl) scrollToTime(dur());
}

/** Text tab: styles to start from (the same keys as the Properties panel's text settings). */
const TEXT_STYLES = [
  { name: 'Plain', css: '', style: () => ({}) },
  { name: 'Outline', css: '-webkit-text-stroke: 1.2px #000', style: () => ({ stroke: true, strokeColor: '#000000', strokeWidth: 8 }) },
  { name: 'Box', span: 'background: rgba(0,0,0,.8)', style: () => ({ background: true, backgroundColor: '#000000' }) },
  { name: 'Shadow', css: 'text-shadow: 2px 3px 4px #000', style: () => ({ shadow: true }) },
  { name: 'Caption', css: 'color: #ffd400; -webkit-text-stroke: 1.2px #000', style: () => ({ color: '#ffd400', stroke: true, strokeColor: '#000000', strokeWidth: 10, bold: true }) },
  { name: 'Title', css: 'font-size: 26px; font-weight: 900', style: () => ({ bold: true, size: Math.round(S.tl.height * 0.12) }) },
  { name: 'Strap', span: 'background: #c8102e', style: () => ({ background: true, backgroundColor: '#c8102e', bold: true }) },
  { name: 'Soft', css: 'color: #f4f0e6; font-weight: 400; font-family: Georgia, serif', style: () => ({ font: 'Noto Serif', color: '#f4f0e6' }) },
];
function renderTextStyles() {
  const box = $('#text-styles');
  for (const s of TEXT_STYLES) {
    const b = document.createElement('button');
    b.className = 'text-style';
    b.title = `Add ${s.name.toLowerCase()} text at the playhead`;
    b.innerHTML = `<span style="${s.span || ''}">${s.name}</span>`;
    if (s.css) b.querySelector('span').style.cssText += ';' + s.css;
    b.addEventListener('click', () => addText(s));
    box.appendChild(b);
  }
}
async function addText(s) {
  if (!has()) { toast('Add a video first: text goes over it.'); return; }
  const r = await make('add_text', () => ({ seconds: S.t, duration: 3, text: 'Add text', style: s.style() }));
  if (r) { const ta = $('#props textarea'); if (ta) { ta.focus(); ta.select(); } }
}
function showTab(id) {
  for (const t of ['media', 'audio', 'text', 'transitions', 'filters', 'mixer', 'captions', 'markers']) {
    $(`#tab-${t}`).setAttribute('aria-selected', String(t === id));
    $(`#panel-${t}`).hidden = t !== id;
  }
  if (id === 'captions') openCaptionsPanel();
  if (id === 'transitions') openTransitionsPanel();
  if (id === 'filters') renderFiltersPanel();
  if (id === 'mixer') { MX.sig = ''; renderMixer(); }
  if (id === 'text') renderTitles();
  if (id === 'audio' && !VO.voices) loadVoices();
  if (id === 'markers') { MK.sig = ''; renderMarkers(); }
}
