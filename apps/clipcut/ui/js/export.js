/* ClipCut interface: export. */
'use strict';

/* ---------- export ---------- */
/** Where the video goes: TikTok, YouTube… Resolves to the choice, or null when cancelled. */
function pickExport(choices, formats) {
  const dlg = $('#export-pick'), box = $('#export-choices');
  // the video format: H.264, or H.265 / AV1 where the graphics card encodes them (remembered)
  const fsel = $('#export-format');
  let fmt = 'h264';
  try { fmt = localStorage.getItem('clipcut.exportFormat') || fmt; } catch (_) {}
  if (!formats.some(f => f.id === fmt)) fmt = 'h264';
  fsel.innerHTML = '';
  for (const f of formats) { const o = document.createElement('option'); o.value = f.id; o.textContent = f.name; fsel.appendChild(o); }
  fsel.value = fmt;
  // the sizes follow the format: its share of H.264's bitrate for the picture, the sound (AAC,
  // 320 kb/s) as it is
  const sizeText = b => { const mb = b / 1e6; return mb >= 1000 ? `about ${(mb / 1000).toFixed(1)} GB` : mb >= 10 ? `about ${mb.toFixed(0)} MB` : `about ${mb.toFixed(1)} MB`; };
  const sized = c => {
    const f = formats.find(x => x.id === fmt);
    if (c.ext !== 'mp4' || !f || f.share === 1) return c.detail;
    const sound = 320e3 / 8 * dur();
    return c.detail.replace(/about [\d.]+ [MG]B$/, sizeText(sound + Math.max(0, c.bytes - sound) * f.share));
  };
  const fmtNote = () => {
    const f = formats.find(x => x.id === fsel.value);
    $('#export-format-note').textContent = f ? f.detail : '';
    for (const b of box.children) { const c = choices.find(x => `export-${x.id}` === b.id); if (c) b.lastChild.textContent = sized(c); }
  };
  fsel.onchange = () => { fmt = fsel.value; try { localStorage.setItem('clipcut.exportFormat', fmt); } catch (_) {} fmtNote(); fsel.blur(); };
  let want = 'project';
  try { want = localStorage.getItem('clipcut.export') || want; } catch (_) {}
  if (!choices.some(c => c.id === want)) want = choices[0].id;
  box.innerHTML = '';
  // "Even out the loudness": as each choice starts (on for the platforms), or as the person last
  // left it for that choice
  const loudKey = id => `clipcut.loudness.${id}`;
  const loudFor = c => { try { const v = localStorage.getItem(loudKey(c.id)); if (v === 'on' || v === 'off') return v === 'on'; } catch (_) {} return !!c.loudnessOn; };
  const note = () => {
    const c = choices.find(x => x.id === want);
    $('#export-note').textContent = (c && c.note) || '';
    $('#export-loud-row').hidden = !(c && c.loudness);
    // only video goes in another format, and only where there is a choice
    const fmts = !!(c && c.ext === 'mp4') && formats.length > 1;
    $('#export-format-row').hidden = $('#export-format-note').hidden = !fmts;
    if (c) $('#export-loud').checked = c.loudness && loudFor(c);
  };
  $('#export-loud').onchange = e => { try { localStorage.setItem(loudKey(want), e.target.checked ? 'on' : 'off'); } catch (_) {} };
  for (const c of choices) {
    const b = document.createElement('button');
    b.className = 'choice';
    b.id = `export-${c.id}`;
    b.setAttribute('role', 'radio');
    b.innerHTML = '<b></b><span></span>';
    b.firstChild.textContent = c.name;
    b.lastChild.textContent = sized(c);
    b.addEventListener('click', () => { want = c.id; b.focus(); for (const x of box.children) x.setAttribute('aria-checked', String(x === b)); note(); });
    b.addEventListener('dblclick', () => $('#export-go').click());
    b.setAttribute('aria-checked', String(c.id === want));
    box.appendChild(b);
  }
  fmtNote();
  note();
  return new Promise(done => {
    $('#export-go').onclick = () => {
      try { localStorage.setItem('clipcut.export', want); } catch (_) {}
      dlg.close();
      const c = choices.find(x => x.id === want);
      done(c && { ...c, evenLoudness: c.loudness && $('#export-loud').checked, format: c.ext === 'mp4' ? fmt : 'h264' });
    };
    $('#export-pick-cancel').onclick = () => { dlg.close(); done(null); };
    dlg.oncancel = () => done(null);
    dlg.showModal();
    box.querySelector('[aria-checked="true"]').focus();
  });
}
async function exportClip() {
  if (!has()) return;
  if (S.playing) await pause();
  await flushSave();
  let choices;
  try { choices = await invoke('export_choices'); } catch (e) { toast(e, true); return; }
  let formats = [{ id: 'h264', name: 'H.264', detail: 'Plays everywhere', share: 1 }];
  try { formats = await invoke('export_formats'); } catch (_) { /* H.264 only */ }
  const choice = await pickExport(choices, formats);
  if (!choice) return;
  let path;
  try {
    path = await invoke('pick_export_path', { name: projectName(), ext: choice.ext });
  } catch (e) { toast(e, true); return; }
  if (!path) return;
  const dlg = $('#export-dlg');
  $('#export-title').textContent = `Exporting: ${choice.name}`;
  $('#export-path').textContent = path;
  $('#export-reveal').onclick = () => invoke('reveal', { path }).catch(e => toast(e, true));
  $('#export-close').onclick = () => dlg.close();
  // the graphics card's encoder first; if it fails partway, once more with ClipCut's own encoder
  for (const hardware of [true, false]) {
    const outcome = await runExport(path, choice, hardware, dlg);
    if (outcome !== 'gpu-failed') break;
    // the encoder's own words, without the advice to turn it off (ClipCut just did), kept in the
    // problems log too, so they can be sent along
    const why = cap(String(GPU_FAIL.reason || '').replace(/\s*\((?:turn )?Export ▸ Hardware encoding off[^)]*\)/gi, '').replace(/;?\s*turn Export ▸ Hardware encoding off.*$/i, '').trim());
    const log = await invoke('note_problem', { what: 'hardware video encoder', detail: GPU_FAIL.reason || '' }).catch(() => null);
    const as264 = choice.format && choice.format !== 'h264' ? ' as H.264 (only the graphics card encodes H.265 and AV1)' : '';
    toast(`The graphics card's video encoder stopped (${why || 'no reason given'}), so ClipCut is exporting again with its own encoder${as264} (slower).${log ? ` The details are in ${log}.` : ''}`, true);
  }
  $('#export-cancel').hidden = true;
  $('#export-close').hidden = false;
}
const fmtSecs = s => s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
/** Where an export's time went, from the counters before and after it: what drew and encoded the
    pictures, and the slowest stages (worth sending along when an export is slow). */
function exportDetail(a, b) {
  const d = k => (b[k] || 0) - (a[k] || 0);
  const gpu = d('gpuFrames'), cpu = d('cpuFrames'), hw = d('hardwareFrames');
  const drawn = gpu && !cpu ? 'Pictures drawn on the graphics card' : gpu ? `Pictures drawn on the graphics card (${cpu} on the processor)` : 'Pictures drawn on the processor';
  const enc = hw ? 'encoded on the graphics card' : "encoded by ClipCut's own encoder";
  const names = { render: 'drawing', encode: 'encoding', convert: 'colour conversion', audio: 'sound', mux: 'writing', wait: 'waiting for pictures' };
  const st = Object.entries(names).map(([k, n]) => [n, ((b.stages || {})[k] || 0) - ((a.stages || {})[k] || 0)]).filter(([, ms]) => ms >= 500).sort((x, y) => y[1] - x[1]);
  return `${drawn}, ${enc}.` + (st.length ? ` Time: ${st.map(([n, ms]) => `${n} ${fmtSecs(ms / 1000)}`).join(', ')}.` : '');
}
/** What evening out the loudness did, in a sentence (empty when it didn't run). */
function loudnessDetail(l) {
  if (!Array.isArray(l) || !l.every(Number.isFinite)) return '';
  const [lufs, gain] = l;
  const fmt = v => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(1)}`;
  if (Math.abs(gain) < 0.5) return ` Loudness: ${fmt(lufs)} LUFS, already about right.`;
  return ` Loudness: the video was ${fmt(lufs)} LUFS; it was made ${gain > 0 ? 'louder' : 'quieter'} by ${Math.abs(gain).toFixed(1)} dB.`;
}
/** Why the graphics card's encoder last failed (runExport's 'gpu-failed'). */
const GPU_FAIL = { reason: '' };
/** One export job, shown in the Export dialog: 'done', 'failed', 'cancelled', or 'gpu-failed'
 *  (the graphics card's encoder failed: worth trying again without it; GPU_FAIL says why). */
async function runExport(path, choice, hardware, dlg) {
  const before = await invoke('export_counters').catch(() => null);
  $('#export-detail').textContent = '';
  let job;
  try {
    job = await invoke('export_as', { path, choice: choice.id, hardware, loudness: !!choice.evenLoudness, format: choice.format || 'h264' });
  } catch (e) { toast(e, true); dlg.close(); return 'failed'; }
  $('#export-bar').style.width = '0';
  $('#export-meta').textContent = hardware ? 'Starting…' : "Starting again with ClipCut's own encoder…";
  $('#export-meta').className = 'meta';
  $('#export-cancel').hidden = false;
  $('#export-reveal').hidden = true;
  $('#export-close').hidden = true;
  $('#export-cancel').onclick = () => invoke('cancel_export', { job }).catch(() => {});
  if (!dlg.open) dlg.showModal();
  const t0 = performance.now();
  for (;;) {
    await sleep(250);
    let st;
    try { st = await invoke('export_status', { job }); } catch (e) { st = null; }
    if (!st) { $('#export-meta').textContent = 'The export stopped reporting progress.'; $('#export-meta').className = 'meta err'; return 'failed'; }
    $('#export-bar').style.width = (st.progress * 100).toFixed(1) + '%';
    const eta = st.etaSeconds != null ? ` · about ${Math.ceil(st.etaSeconds)} s left` : '';
    $('#export-meta').textContent = `${Math.floor(st.progress * 100)}%${eta}`;
    if (st.finished) {
      if (st.error) {
        const cancelled = /cancel/i.test(st.error);
        // the hardware encoders' errors say how to turn them off
        if (!cancelled && hardware && /Hardware encoding|NVENC|AMF|Media Foundation|MFT/i.test(st.error)) { GPU_FAIL.reason = st.error; return 'gpu-failed'; }
        $('#export-title').textContent = cancelled ? 'Export cancelled' : 'Export failed';
        $('#export-meta').textContent = cancelled ? 'Nothing was saved.' : cap(st.error);
        $('#export-meta').className = 'meta err';
        return cancelled ? 'cancelled' : 'failed';
      }
      const after = await invoke('export_counters').catch(() => null);
      const secs = (performance.now() - t0) / 1000;
      $('#export-title').textContent = 'Export finished';
      $('#export-bar').style.width = '100%';
      $('#export-meta').textContent = `Saved in ${fmtSecs(secs)}${dur() > 0 ? ` (${(dur() / secs).toFixed(1)}× the video's own speed)` : ''}.`;
      $('#export-detail').textContent = (before && after ? exportDetail(before, after) : '') + loudnessDetail(st.loudness);
      $('#export-meta').className = 'meta ok';
      $('#export-reveal').hidden = false;
      return 'done';
    }
  }
}
