//! ClipCut desktop app: a Tauri window whose interface (`ui/`, HTML and JS) calls the commands
//! below, which drive the FilmCraft engine through `clipcut-core`.
//!
//! `ClipCut <file>` starts a new project with that clip; otherwise the last project reopens. `ClipCut --self-test <in> <out> <report.json>`
//! opens, previews, mixes and exports without a window and writes what happened to the report
//! (`--caption-test` does the same for auto-captions with a real speech model, and
//! `--verify-update` checks a release's update signature against the app's key):
//! the Windows build runs it in CI, so the packaged engine is tested on Windows itself.

// No console window behind the app in release builds on Windows
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ahead;
mod captioning;
mod check;
mod cutout;
mod editing;
mod graphics;
mod markers;
mod narration;
mod playback;
mod projects;
mod scenes;
mod updates;

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use clipcut_core::{JobStatus, Studio};
use tauri::ipc::Response;
use tauri_plugin_dialog::DialogExt;

/// Video, audio and still formats the engine imports (the picker's filter; anything else can still
/// be dropped on the window and gets a clear error if the engine can't read it).
pub(crate) const OPEN_EXTENSIONS: &[&str] =
    &["mp4", "mov", "m4v", "mkv", "webm", "avi", "mxf", "mts", "m2ts", "ts", "mpg", "mpeg", "wav", "mp3", "m4a", "aac", "flac", "png", "jpg", "jpeg"];

pub(crate) struct App {
    pub(crate) studio: Arc<Mutex<Studio>>,
    pub(crate) player: Arc<Mutex<playback::Player>>,
    /// Files named on the command line, added by the interface once it has loaded (once: a
    /// reload of the page doesn't add them again).
    pub(crate) startup_files: Mutex<Vec<String>>,
    /// Waveforms already worked out, by media item.
    pub(crate) peaks: Arc<Mutex<std::collections::HashMap<(u64, usize), Arc<Vec<u8>>>>>,
    /// Graphics from the Graphics tab being rendered.
    pub(crate) graphics: graphics::Jobs,
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Runs `f` off the main thread (rendering and decoding must not freeze the window).
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("the task stopped unexpectedly: {e}"))?
}

/// The frame at `seconds`, at most `max_width` wide, as 8 bytes of header (width, height: u32
/// little-endian) followed by RGBA pixels. `scrub` while the playhead is dragged: a picture near
/// `seconds` that is quick to get stands in (the engine's scrubbing hint), and the page asks
/// again without it when the drag stops.
#[tauri::command]
async fn frame(seconds: f64, max_width: u32, quality: Option<String>, scrub: Option<bool>, app: tauri::State<'_, App>) -> Result<Response, String> {
    let (studio, player) = (app.studio.clone(), app.player.clone());
    let quality = quality.unwrap_or_else(|| "auto".into());
    let max_width = max_width.clamp(16, 7680);
    blocking(move || {
        // while playing, the frame rendered ahead (the project stays free for everything else)
        let ahead = lock(&player).ahead().filter(|a| a.max_width == max_width && a.quality == quality);
        let f = match ahead.and_then(|a| a.frame(seconds)) {
            Some(f) => f,
            None => std::sync::Arc::new(
                filmcraft_media::cancel::with_scrub(scrub == Some(true), || lock(&studio).preview_frame(seconds, max_width, &quality))
                    .map_err(|e| e.to_string())?,
            ),
        };
        let mut out = Vec::with_capacity(8 + f.rgba.len());
        out.extend_from_slice(&f.w.to_le_bytes());
        out.extend_from_slice(&f.h.to_le_bytes());
        out.extend_from_slice(&f.rgba);
        Ok(Response::new(out))
    })
    .await
}

/// Media item `item`'s picture at `seconds` into the media (thumbnails and filmstrips), in the same
/// layout as [`frame`]. The session stays free while it renders.
#[tauri::command]
async fn thumb(item: u64, seconds: f64, max_width: u32, app: tauri::State<'_, App>) -> Result<Response, String> {
    let th = lock(&app.studio).thumbs();
    blocking(move || {
        let f = th.frame(item, seconds, max_width.clamp(16, 1920)).map_err(|e| e.to_string())?;
        let mut out = Vec::with_capacity(8 + f.rgba.len());
        out.extend_from_slice(&f.w.to_le_bytes());
        out.extend_from_slice(&f.h.to_le_bytes());
        out.extend_from_slice(&f.rgba);
        Ok(Response::new(out))
    })
    .await
}

#[tauri::command]
fn play(from: f64, max_width: Option<u32>, quality: Option<String>, speed: Option<f64>, app: tauri::State<'_, App>) -> Result<(), String> {
    let speed = speed.filter(|v| v.is_finite()).unwrap_or(1.0).clamp(0.25, 8.0);
    let quality = quality.unwrap_or_else(|| "auto".into());
    let max_width = max_width.unwrap_or(960).clamp(16, 7680);
    let (feed, end, frames) = {
        let s = lock(&app.studio);
        (s.audio_feed().map_err(|e| e.to_string())?, s.info().map_err(|e| e.to_string())?.duration_seconds, s.frame_feed(max_width, &quality).ok())
    };
    // about 30 pictures a second at any speed and frame rate (a 60 fps video shows every other
    // frame while it plays): faster, the picture shows every second, third... frame
    let step = frames.as_ref().map_or(1, |f| ahead::render_step(speed, f.fps()));
    // decoding is one frame at a time, so a few workers are enough: while one decodes, the others
    // finish the frames before (2 or 3, leaving a core for the sound and the window)
    let cores = std::thread::available_parallelism().map(usize::from).unwrap_or(2);
    let ahead = frames.map(|f| ahead::Ahead::start(f, from, cores.saturating_sub(1).clamp(2, 3), step, speed >= ahead::QUICK_FROM, max_width, &quality));
    lock(&app.player).play(feed, from, end, speed, ahead);
    Ok(())
}

/// Turns the player's drawing on the graphics card on or off (`on`), and says whether it draws
/// there now: `None` when no graphics card can.
#[tauri::command]
fn gpu_drawing(on: Option<bool>) -> Option<bool> {
    if let Some(on) = on {
        clipcut_core::set_gpu_drawing(on);
    }
    clipcut_core::gpu_usable().then(clipcut_core::gpu_drawing)
}

#[tauri::command]
fn pause(app: tauri::State<'_, App>) -> playback::State {
    let mut p = lock(&app.player);
    p.stop();
    p.state()
}

/// The Media Foundation capability report (adapter, decoders, the GPU's profiles) on Windows.
fn decoder_caps() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        std::panic::catch_unwind(filmcraft_platform::media_foundation::capabilities).ok()
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Check colour: how saturated each video is as recorded, as a standard SDR conversion shows it
/// and as the player shows it (`clipcut_core::colour_check`).
#[tauri::command]
async fn colour_check(max_width: Option<u32>, handle: tauri::AppHandle, app: tauri::State<'_, App>) -> Result<clipcut_core::ColourReport, String> {
    let (probes, feed) = {
        let s = lock(&app.studio);
        (s.media_probes(8), s.frame_feed(max_width.unwrap_or(960).clamp(16, 7680), "auto").ok())
    };
    let version = handle.package_info().version.to_string();
    blocking(move || {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| clipcut_core::colour_check(&probes, feed.as_ref(), &version)))
            .map_err(|_| "the colour check failed; please try again".to_string())
    })
    .await
}

/// Check playback: which decoder each video gets and why, its decoding speed and its drive's,
/// measured here (a few seconds a video, at most 8 videos).
#[tauri::command]
async fn playback_check(max_width: Option<u32>, handle: tauri::AppHandle, app: tauri::State<'_, App>) -> Result<check::Report, String> {
    // the player as it is now: its size, at automatic quality
    let (probes, feed) = {
        let s = lock(&app.studio);
        (s.media_probes(8), s.frame_feed(max_width.unwrap_or(960).clamp(16, 7680), "auto").ok())
    };
    // the installed version (the release stamps it), not the crate's
    let version = handle.package_info().version.to_string();
    blocking(move || {
        let caps = decoder_caps();
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check::run(&probes, caps.as_deref(), &version, feed.as_ref())))
            .map_err(|_| "the playback check failed; please try again".to_string())
    })
    .await
}

/// Holds a background job (a proxy being made) while `on`, so it doesn't compete with playback.
#[tauri::command]
fn pause_job(job: u64, on: bool, app: tauri::State<'_, App>) -> bool {
    lock(&app.studio).pause_job(job, on)
}

/// Whether this computer's graphics card can decode HEVC (H.265) video: on Windows that needs
/// a Media Foundation HEVC decoder (Microsoft's HEVC Video Extensions) and a GPU that lists HEVC.
/// `None` where ClipCut can't tell (other systems); without it, 4K HEVC decodes on the processor.
#[tauri::command]
async fn hevc_hardware() -> Option<bool> {
    #[cfg(target_os = "windows")]
    {
        let caps = tauri::async_runtime::spawn_blocking(decoder_caps).await.ok().flatten()?;
        Some(hevc_listed(&caps))
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Whether Media Foundation's capability report (`media_foundation::capabilities`) lists an HEVC
/// decoder and the GPU's HEVC profile.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn hevc_listed(caps: &str) -> bool {
    let line = |name: &str| caps.lines().find_map(|l| l.strip_prefix(name)).map(|v| v.trim().to_string());
    line("HEVC decoder MFTs:").is_some_and(|v| !v.is_empty() && v != "none") && line("DXVA HEVC Main:").as_deref() == Some("true")
}

#[tauri::command]
fn playback(app: tauri::State<'_, App>) -> playback::State {
    lock(&app.player).state()
}

#[tauri::command]
fn seek(seconds: f64, app: tauri::State<'_, App>) {
    let mut p = lock(&app.player);
    p.stop();
    p.set_position(seconds);
}

#[tauri::command]
async fn pick_export_path(name: String, ext: Option<String>, handle: tauri::AppHandle) -> Result<Option<String>, String> {
    blocking(move || {
        let stem: String = name.chars().filter(|c| !"\\/:*?\"<>|".contains(*c)).collect();
        let ext = ext.as_deref().filter(|e| matches!(*e, "mov" | "wav")).unwrap_or("mp4");
        let (kind, title) = match ext {
            "mov" => ("QuickTime (ProRes)", "Export the master"),
            "wav" => ("Sound only (WAV)", "Export the sound"),
            _ => ("MP4 video (H.264)", "Export video"),
        };
        let f = handle
            .dialog()
            .file()
            .set_title(title)
            .set_file_name(format!("{}.{ext}", if stem.trim().is_empty() { "ClipCut export" } else { stem.trim() }))
            .add_filter(kind, &[ext])
            .blocking_save_file();
        Ok(f.and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
fn export(path: String, app: tauri::State<'_, App>) -> Result<u64, String> {
    lock(&app.studio).export(&path).map_err(|e| e.to_string())
}

/// The ways to export the video as it is now (TikTok, YouTube…).
#[tauri::command]
fn export_choices(app: tauri::State<'_, App>) -> Result<Vec<clipcut_core::ExportChoice>, String> {
    lock(&app.studio).export_choices().map_err(|e| e.to_string())
}

/// The video formats this computer exports: H.264, and H.265 / AV1 where its graphics card
/// encodes them. Asking the card the first time can take a moment, so not on the main thread.
#[tauri::command]
async fn export_formats() -> Result<Vec<clipcut_core::VideoFormat>, String> {
    blocking(|| Ok(clipcut_core::video_formats())).await
}

#[tauri::command]
fn export_as(
    path: String,
    choice: String,
    hardware: Option<bool>,
    loudness: Option<bool>,
    format: Option<String>,
    app: tauri::State<'_, App>,
) -> Result<u64, String> {
    lock(&app.studio).export_in(&path, &choice, hardware.unwrap_or(true), loudness, format.as_deref().unwrap_or("h264")).map_err(|e| e.to_string())
}

/// Pictures the graphics card's encoder has encoded in this run (read before and after an export:
/// whether it encoded that one).
#[tauri::command]
fn hardware_frames() -> u64 {
    filmcraft_export::hw_encode_stats().frames
}

/// The export counters of this run, read before and after an export to say where its time went:
/// pictures the graphics card encoded and composited, those composited on the processor, and each
/// stage's time in milliseconds.
#[tauri::command]
fn export_counters() -> serde_json::Value {
    let gpu = filmcraft_export::gpu_render_stats();
    let stages: serde_json::Map<String, serde_json::Value> =
        filmcraft_export::stage_times().into_iter().map(|(s, ns)| (s.name().to_string(), serde_json::json!(ns / 1_000_000))).collect();
    serde_json::json!({
        "hardwareFrames": filmcraft_export::hw_encode_stats().frames,
        "gpuFrames": gpu.frames,
        "cpuFrames": gpu.fallbacks,
        "stages": stages,
    })
}

#[tauri::command]
fn export_status(job: u64, app: tauri::State<'_, App>) -> Option<JobStatus> {
    lock(&app.studio).job(job)
}

#[tauri::command]
fn cancel_export(job: u64, app: tauri::State<'_, App>) -> Result<(), String> {
    lock(&app.studio).cancel(job).map_err(|e| e.to_string())
}

/// The most the problems log keeps (older lines go first).
const PROBLEMS_MAX: usize = 256 * 1024;

/// Writes a problem the interface worked around (`what`: what failed, `detail`: its own words) to
/// `problems.log` in ClipCut's log folder, with the time and version, so it can be sent along with a
/// report. Returns the file's path.
#[tauri::command]
fn note_problem(what: String, detail: String, handle: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let dir = handle.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    let path = dir.join("problems.log");
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let clip = |s: &str, n: usize| s.chars().take(n).collect::<String>().replace(['\r', '\n'], " ");
    let line = format!("[{secs} ClipCut {}] {}: {}\n", env!("CARGO_PKG_VERSION"), clip(&what, 200), clip(&detail, 4000));
    let mut text = std::fs::read_to_string(&path).unwrap_or_default();
    text.push_str(&line);
    if text.len() > PROBLEMS_MAX {
        let mut cut = text.len() - PROBLEMS_MAX;
        while !text.is_char_boundary(cut) {
            cut += 1;
        }
        text = text.split_off(cut);
    }
    std::fs::write(&path, text).map_err(|e| format!("Couldn't write {}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Shows `path` in the system's file manager.
#[tauri::command]
fn reveal(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    let r = if cfg!(target_os = "windows") {
        std::process::Command::new("explorer").arg(format!("/select,{}", p.display())).spawn()
    } else if cfg!(target_os = "macos") {
        std::process::Command::new("open").arg("-R").arg(p).spawn()
    } else {
        std::process::Command::new("xdg-open").arg(p.parent().unwrap_or(p)).spawn()
    };
    r.map(|_| ()).map_err(|e| format!("couldn't open the folder: {e}"))
}

/// The GPU export renderer (as in FilmCraft's CLI): exports composite on the GPU where they can and
/// fall back to the CPU reference renderer elsewhere.
struct GpuFrameRenderer(filmcraft_gpu::ExportRenderer);

impl filmcraft_export::FrameRenderer for GpuFrameRenderer {
    fn render(
        &mut self,
        project: &filmcraft_project::Project,
        seq: filmcraft_project::ItemId,
        t: filmcraft_time::Tick,
        opts: filmcraft_render::RenderOptions,
        sources: &dyn filmcraft_render::SourceProvider,
    ) -> Option<filmcraft_render::Image> {
        self.0.render(project, seq, t, opts, sources)
    }

    fn caps(&self) -> filmcraft_render::plan::DeviceCaps {
        self.0.caps()
    }

    fn render_rgba8(
        &mut self,
        project: &filmcraft_project::Project,
        seq: filmcraft_project::ItemId,
        t: filmcraft_time::Tick,
        opts: filmcraft_render::RenderOptions,
        sources: &dyn filmcraft_render::SourceProvider,
    ) -> Option<(usize, usize, Vec<u8>)> {
        self.0.render_rgba8(project, seq, t, opts, sources)
    }

    fn render_nv12(
        &mut self,
        project: &filmcraft_project::Project,
        seq: filmcraft_project::ItemId,
        t: filmcraft_time::Tick,
        opts: filmcraft_render::RenderOptions,
        sources: &dyn filmcraft_render::SourceProvider,
    ) -> Option<(usize, usize, Vec<u8>)> {
        self.0.render_nv12(project, seq, t, opts, sources)
    }
}

fn register_engine_accelerators() {
    // the engine's notes (why a hardware decoder declined a video) for Check playback
    check::keep_log();
    // Hardware video decoding (Media Foundation on Windows), with FilmCraft's decoders behind it
    let _ = filmcraft_platform::register();
    filmcraft_export::register_frame_renderer(gpu_renderer);
    // the player draws on the graphics card too: the same picture an export makes
    clipcut_core::set_gpu_renderer(gpu_renderer);
}

/// A renderer on the graphics card, for exports and the player. One is built at a time: building
/// one checks its pipelines inside wgpu error scopes, a stack the renderers share on the one
/// device, so two at once (the player's workers, or an export starting while the player plays)
/// pop each other's scopes and wgpu panics.
fn gpu_renderer() -> Option<Box<dyn filmcraft_export::FrameRenderer>> {
    static BUILDING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = BUILDING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    filmcraft_gpu::ExportRenderer::new().map(|r| Box::new(GpuFrameRenderer(r)) as Box<dyn filmcraft_export::FrameRenderer>)
}

/// `--self-test <in> <out> <report.json>`: the engine path of the packaged app, without a window.
fn self_test(input: &str, output: &str, report: &str) -> i32 {
    let t0 = std::time::Instant::now();
    let mut steps = serde_json::Map::new();
    let result = (|| -> Result<(), String> {
        let mut s = Studio::new();
        let info = s.open_clip(input).map_err(|e| format!("open: {e}"))?;
        steps.insert("info".into(), serde_json::to_value(&info).unwrap_or_default());
        let f = s.frame(info.duration_seconds / 2.0, 640).map_err(|e| format!("frame: {e}"))?;
        let lit = f.rgba.chunks(4).filter(|p| p.iter().take(3).map(|v| u32::from(*v)).sum::<u32>() > 60).count();
        steps.insert("frame".into(), serde_json::json!({"w": f.w, "h": f.h, "litPixels": lit}));
        let feed = s.audio_feed().map_err(|e| format!("audio: {e}"))?;
        let peak = feed.mix(feed.length / 2, 4096).iter().fold(0f32, |m, v| m.max(v.abs()));
        steps.insert("audioPeak".into(), serde_json::json!(peak));
        let job = s.export(output).map_err(|e| format!("export: {e}"))?;
        let started = std::time::Instant::now();
        let st = loop {
            let st = s.job(job).ok_or("export: the job disappeared")?;
            if st.finished {
                break st;
            }
            if started.elapsed().as_secs() > 900 {
                return Err(format!("export: still at {:.0}% after 15 minutes", st.progress * 100.0));
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        if let Some(e) = st.error {
            return Err(format!("export: {e}"));
        }
        let bytes = std::fs::metadata(output).map(|m| m.len()).unwrap_or(0);
        steps.insert("export".into(), serde_json::json!({"bytes": bytes, "seconds": started.elapsed().as_secs_f64()}));
        let back = Studio::new().open_clip(output).map_err(|e| format!("reopen export: {e}"))?;
        steps.insert("exported".into(), serde_json::to_value(&back).unwrap_or_default());
        if bytes == 0 || lit == 0 {
            return Err("the export or the preview frame came out empty".into());
        }
        Ok(())
    })();
    steps.insert("ok".into(), serde_json::json!(result.is_ok()));
    steps.insert("error".into(), serde_json::json!(result.as_ref().err()));
    steps.insert("totalSeconds".into(), serde_json::json!(t0.elapsed().as_secs_f64()));
    let text = serde_json::to_string_pretty(&serde_json::Value::Object(steps)).unwrap_or_default();
    let wrote = std::fs::write(report, &text).is_ok();
    println!("{text}");
    if result.is_ok() && wrote { 0 } else { 1 }
}

/// `--export-test <in> <out> <report.json> <hardware|software>`: a TikTok-size export of `in` as
/// the Export dialog makes it, the graphics card's encoder allowed or not; the report says how long
/// it took, how many pictures the hardware path encoded, and what the file reopens as (CI compares
/// the two).
fn export_test(input: &str, output: &str, report: &str, mode: &str) -> i32 {
    let t0 = std::time::Instant::now();
    let mut steps = serde_json::Map::new();
    let result = (|| -> Result<(), String> {
        let mut s = Studio::new();
        s.add_clip(input).map_err(|e| format!("add: {e}"))?;
        let info = s.info().map_err(|e| e.to_string())?;
        s.set_canvas(info.width, info.height).map_err(|e| e.to_string())?;
        let frames0 = filmcraft_export::hw_encode_stats().frames;
        let gpu0 = filmcraft_export::gpu_render_stats();
        let started = std::time::Instant::now();
        let job = s.export_as_with(output, "social", mode == "hardware", None).map_err(|e| format!("export: {e}"))?;
        loop {
            let st = s.job(job).ok_or("export: the job disappeared")?;
            if st.finished {
                if let Some(e) = st.error {
                    return Err(format!("export: {e}"));
                }
                break;
            }
            if started.elapsed().as_secs() > 1800 {
                return Err("export: still running after 30 minutes".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let secs = started.elapsed().as_secs_f64();
        let back = Studio::new().open_clip(output).map_err(|e| format!("reopen export: {e}"))?;
        let frames = back.frames as f64;
        steps.insert("seconds".into(), serde_json::json!(secs));
        steps.insert("fps".into(), serde_json::json!(frames / secs.max(1e-6)));
        steps.insert("hardwareFrames".into(), serde_json::json!(filmcraft_export::hw_encode_stats().frames - frames0));
        let gpu = filmcraft_export::gpu_render_stats();
        steps.insert("gpuFrames".into(), serde_json::json!(gpu.frames - gpu0.frames));
        steps.insert("cpuFrames".into(), serde_json::json!(gpu.fallbacks - gpu0.fallbacks));
        steps.insert("stagesMs".into(), export_counters()["stages"].clone());
        steps.insert("exported".into(), serde_json::to_value(&back).unwrap_or_default());
        Ok(())
    })();
    steps.insert("mode".into(), serde_json::json!(mode));
    steps.insert("ok".into(), serde_json::json!(result.is_ok()));
    steps.insert("error".into(), serde_json::json!(result.as_ref().err()));
    steps.insert("totalSeconds".into(), serde_json::json!(t0.elapsed().as_secs_f64()));
    let text = serde_json::to_string_pretty(&serde_json::Value::Object(steps)).unwrap_or_default();
    let wrote = std::fs::write(report, &text).is_ok();
    println!("{text}");
    if result.is_ok() && wrote { 0 } else { 1 }
}

fn main() {
    register_engine_accelerators();
    let args: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    if args.first().map(String::as_str) == Some("--self-test") {
        let get = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
        std::process::exit(self_test(get(1), get(2), get(3)));
    }
    if args.first().map(String::as_str) == Some("--export-test") {
        let get = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
        std::process::exit(export_test(get(1), get(2), get(3), get(4)));
    }
    if args.first().map(String::as_str) == Some("--model-test") {
        let get = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
        std::process::exit(cutout::model_test(get(1), get(2)));
    }
    if args.first().map(String::as_str) == Some("--caption-test") {
        let get = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
        std::process::exit(captioning::caption_test(get(1), get(2), get(3), get(4), get(5)));
    }
    if args.first().map(String::as_str) == Some("--verify-update") {
        let get = |i: usize| args.get(i).map(String::as_str).unwrap_or("");
        std::process::exit(updates::verify_update(get(1), get(2), get(3)));
    }
    let mut studio = Studio::new();
    // For checking the Captions tab without a speech model (tests, CI, agents): every clip is heard
    // saying this transcript (JSON, as a project file stores one).
    if let Some(j) = std::env::var_os("CLIPCUT_TEST_TRANSCRIPT").and_then(|p| std::fs::read_to_string(p).ok())
        && let Err(e) = studio.hear(&j)
    {
        eprintln!("CLIPCUT_TEST_TRANSCRIPT: {e}");
    }
    let app = App {
        studio: Arc::new(Mutex::new(studio)),
        player: Arc::new(Mutex::new(playback::Player::default())),
        peaks: Arc::default(),
        graphics: graphics::Jobs::default(),
        startup_files: Mutex::new(args.into_iter().filter(|a| !a.starts_with("--")).collect()),
    };
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    if let Some(updater) = updates::plugin() {
        builder = builder.plugin(updater);
    }
    let built = builder
        .manage(app)
        .setup(|app| {
            // the window is made here (`create: false` in tauri.conf.json) to let the touchpad's
            // pinch through on Windows: WebView2 turns a pinch into the Ctrl + wheel events the
            // timeline zooms with only while its own zoom is on (wry ties IsPinchZoomEnabled to
            // it). The page stops the page itself from zooming (`noPageZoom` in ui/js/wiring.js). Elsewhere
            // the setting would add Tauri's own zoom keys, so it stays off.
            let config = app.config().app.windows.first().cloned().ok_or("tauri.conf.json has no window")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.zoom_hotkeys_enabled(cfg!(windows)).build()?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { .. } => editing::save_on_close(tauri::Manager::app_handle(window)),
            // the files Graphics may ask for (graphics::dropped_file)
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                if let Some(app) = tauri::Manager::try_state::<App>(window) {
                    *lock(&app.graphics.dropped) = paths.clone();
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            frame,
            thumb,
            play,
            pause,
            gpu_drawing,
            playback,
            seek,
            pick_export_path,
            export,
            export_status,
            export_choices,
            export_formats,
            export_as,
            hardware_frames,
            export_counters,
            cancel_export,
            reveal,
            note_problem,
            updates::check_update,
            updates::install_update,
            updates::open_releases,
            updates::update_test,
            graphics::dropped_file,
            graphics::still_source,
            cutout::cutout_model,
            graphics::cutout_clip,
            graphics::put_background_back,
            graphics::still_png,
            graphics::save_still,
            graphics::save_graphic_file,
            graphics::write_graphic_file,
            editing::timeline,
            editing::set_colour,
            editing::set_channels,
            editing::channel_levels,
            editing::freeze,
            editing::set_reverse,
            editing::set_ramp,
            markers::add_marker,
            markers::edit_marker,
            markers::delete_marker,
            markers::chapters,
            editing::set_keep_pitch,
            editing::set_key,
            editing::set_fill,
            editing::set_framing,
            editing::set_voice,
            editing::pick_colour,
            editing::set_look,
            editing::reset_colour,
            editing::colour_everywhere,
            editing::looks,
            editing::look_previews,
            editing::scope,
            editing::set_mixer,
            editing::meters,
            editing::trim_to,
            editing::nudge,
            editing::slip,
            editing::roll,
            editing::text_animations,
            editing::set_text_animation,
            editing::set_ducking,
            editing::mark_beats,
            editing::clear_beats,
            editing::toggle_beat,
            editing::titles,
            editing::title_thumbnail,
            editing::add_title,
            editing::title_controls,
            editing::set_title,
            editing::save_title,
            editing::remove_title,
            editing::make_proxies,
            hevc_hardware,
            playback_check,
            colour_check,
            pause_job,
            editing::poll_jobs,
            editing::set_proxies,
            editing::props_at,
            editing::toggle_keyframe,
            editing::delete_keyframes,
            editing::move_keyframes,
            editing::set_hold,
            editing::set_easing,
            graphics::graphic_begin,
            graphics::graphic_frame,
            graphics::graphic_audio,
            graphics::graphic_finish,
            graphics::graphic_abort,
            graphics::graphic_info,
            graphics::graphic_backdrop,
            editing::transition_presets,
            editing::transition_previews,
            editing::set_transition,
            editing::set_transition_length,
            editing::remove_transitions,
            editing::transition_everywhere,
            editing::pick_clips,
            editing::add_clips,
            editing::append_media,
            editing::start_with_sound,
            editing::insert_media,
            editing::split,
            editing::split_keep,
            editing::delete_clips,
            editing::trim,
            editing::reorder,
            editing::undo,
            editing::redo,
            editing::save_project,
            projects::list_projects,
            projects::rename_project,
            projects::duplicate_project,
            projects::delete_project,
            projects::save_project_as,
            projects::project_picture,
            editing::new_project,
            editing::pick_project,
            editing::open_project,
            editing::restore,
            editing::import_media,
            editing::add_to_lane,
            editing::add_text,
            editing::move_clip,
            editing::move_clips,
            editing::reorder_clips,
            editing::copy_clips,
            editing::paste_clips,
            editing::extract_audio,
            editing::unlink_sound,
            editing::set_clip_on,
            editing::set_linkage,
            editing::link_sound,
            editing::load_shortcuts,
            editing::save_shortcuts,
            editing::set_props,
            editing::set_canvas,
            editing::fit_clips,
            editing::set_lane,
            editing::fonts,
            editing::peaks,
            captioning::speech_models,
            captioning::cancel_captions,
            narration::voiceover_voices,
            narration::download_voices,
            narration::cancel_voices,
            narration::preview_voiceover,
            narration::add_voiceover,
            scenes::split_scenes,
            scenes::cancel_scenes,
            captioning::replace_words,
            captioning::auto_captions,
            captioning::words,
            captioning::cut_words,
            captioning::remove_fillers,
            captioning::remove_pauses,
            captioning::set_caption_text,
            captioning::delete_captions,
            captioning::retime_caption,
            captioning::set_caption_style,
            captioning::set_captions_on,
            captioning::caption_presets,
            captioning::save_caption_style,
            captioning::remove_caption_style,
            captioning::pick_captions_path,
            captioning::export_captions
        ])
        .run(tauri::generate_context!());
    if let Err(e) = built {
        eprintln!("ClipCut could not start: {e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::hevc_listed;

    /// The player's workers build their renderers at once (and an export may start meanwhile):
    /// wgpu panicked on mismatched error scopes before they were built one at a time.
    #[test]
    fn renderers_built_at_once_on_several_threads_dont_panic() {
        if super::gpu_renderer().is_none() {
            eprintln!("no GPU adapter: skipped");
            return;
        }
        for _ in 0..3 {
            std::thread::scope(|sc| {
                let built: Vec<_> = (0..4).map(|_| sc.spawn(|| super::gpu_renderer().is_some())).collect();
                for b in built {
                    assert!(matches!(b.join(), Ok(true)), "a renderer on each thread");
                }
            });
        }
    }

    /// The player's picture drawn on the graphics card matches the processor's (skipped without
    /// ffmpeg or a GPU; `FILMCRAFT_GPU_SOFTWARE=1` lets a software one, such as lavapipe, run it).
    #[test]
    fn the_player_draws_on_the_graphics_card_as_on_the_processor() {
        let dir = std::env::temp_dir().join(format!("clipcut-gpu-preview-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let clip = dir.join("clip.mp4");
        let made = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "gradients=size=640x360:rate=30:duration=1:speed=0.02", "-c:v", "libx264", "-pix_fmt", "yuv420p"])
            .arg(&clip)
            .status()
            .is_ok_and(|s| s.success());
        if !made {
            return;
        }
        if super::gpu_renderer().is_none() {
            eprintln!("no GPU adapter: skipped");
            return;
        }
        clipcut_core::set_gpu_renderer(super::gpu_renderer);
        let mut s = clipcut_core::Studio::new();
        s.add_clip(clip.to_str().unwrap()).unwrap();
        let feed = s.frame_feed(640, "full").unwrap();
        let (g0, _) = clipcut_core::drawn_counts();
        let gpu = feed.render(15, false).unwrap();
        let (g1, _) = clipcut_core::drawn_counts();
        let cpu = feed.render_as_exported(15).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(g1 > g0, "drawn on the graphics card");
        assert_eq!((gpu.w, gpu.h), (cpu.w, cpu.h));
        // against an export's picture on the processor, as the export's own GPU-against-CPU check
        // measures it: the player's 8-bit shortcut on the processor takes the half-size chroma
        // differently at sharp coloured edges, so the graphics card matches exports, not it
        let mut d: Vec<u8> = gpu.rgba.iter().zip(&cpu.rgba).map(|(a, b)| a.abs_diff(*b)).collect();
        d.sort_unstable();
        let mean = d.iter().map(|&x| f64::from(x)).sum::<f64>() / d.len().max(1) as f64;
        let p99 = d.get(d.len() * 99 / 100).copied().unwrap_or(0);
        eprintln!("mean difference {mean:.3}, 99th percentile {p99}");
        assert!(p99 <= 6 && mean < 1.5, "p99 {p99}, mean {mean:.3}");
    }

    #[test]
    fn hevc_needs_a_decoder_and_the_gpu_profile() {
        let report = |mfts: &str, main: bool| {
            format!(
                "adapter: Intel(R) UHD Graphics\nH.264 decoder MFTs: Microsoft H264 Video Decoder MFT\nHEVC decoder MFTs: {mfts}\nDXVA H.264 VLD: true\nDXVA HEVC Main: {main}\nDXVA HEVC Main 10: {main}\n"
            )
        };
        assert!(hevc_listed(&report("Microsoft H265 Video Decoder MFT", true)));
        assert!(!hevc_listed(&report("none", true)), "no HEVC Video Extensions");
        assert!(!hevc_listed(&report("Microsoft H265 Video Decoder MFT", false)), "a GPU without HEVC");
        assert!(!hevc_listed("no Media Foundation / Direct3D 11 video device: E_FAIL"));
        assert!(!hevc_listed(""));
    }
}
