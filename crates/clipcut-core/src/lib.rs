//! ClipCut's engine façade: the FilmCraft engine operations the ClipCut desktop app calls.
//!
//! The app (`apps/clipcut`, Tauri) keeps one [`Studio`] and turns its interface's requests into
//! these calls: open a clip as a sequence, render a preview frame at any time and size, hand the
//! audio thread a [`AudioFeed`] that mixes the sequence, and run exports as background jobs.
//! Everything goes through the engine's own commands (`file.import`, `file.newSequence`,
//! `file.exportMedia`, `jobs.cancel`), so the result is what the engine itself would produce.
//!
//! No UI toolkit, window or audio device here: those belong to the app.

#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable)]

mod ai_denoise;
mod animations;
mod beats;
mod captions;
mod channels;
mod clipboard;
mod colour;
mod colour_check;
mod cutouts;
mod ducking;
mod exporting;
mod fill;
mod framing;
mod graphics;
mod key;
mod keyframes;
mod lanes;
mod linkage;
mod markers;
mod media_check;
mod mixer;
mod narration;
mod preview;
mod props;
mod ramps;
mod replace;
mod returns;
mod scenes;
mod scopes;
mod shuttle;
mod timeline;
mod timing;
mod titles;
mod tracks;
mod transitions;
mod trimming;
mod voice;
mod wsola;

use std::sync::Arc;

use filmcraft_engine::Session;
use filmcraft_engine::media_pool::PoolProvider;
use filmcraft_project::{ItemId, Project};
use filmcraft_time::Tick;
use serde::Serialize;
use serde_json::{Value, json};

pub use animations::{ANIMATIONS_IN, ANIMATIONS_OUT, AnimView, TextAnimations, text_animations};
pub use captions::{
    CaptionStyleView, CaptionView, CaptionsView, ModelView, TranscribeJob, WordView, caption_presets, download_model, remove_caption_style, save_caption_style,
    saved_caption_styles, speech_models,
};
pub use channels::{ChannelLevels, ChannelsView};
pub use colour::{ADJUST, ColourView, looks};
pub use colour_check::{ColourReport, ColourVideo, Saturation, colour_check};
pub use ducking::DUCK_DB;
pub use exporting::{ExportChoice, LOUDNESS_LUFS, VideoFormat, video_formats};
pub use graphics::{GRAPHIC_FILE, GRAPHIC_SOUND, read_graphic};
pub use key::KeyView;
pub use keyframes::{ANIMATABLE, KeyTrack};
pub use markers::{Chapters, MARKER_COLOUR, MarkerView};
pub use mixer::{Level, Meters, MixView};
pub use narration::{NarrationVoice, download_voices, natural_voices_size, next_voiceover_path, speak, voiceover_voices};
pub use preview::{
    FrameFeed, GpuRendererFactory, MediaProbe, QUALITIES, drawn_counts, gpu_drawing, gpu_usable, preview_scale, set_gpu_drawing, set_gpu_renderer,
};
pub use props::{ClipProps, PEAKS_PER_SECOND, Peaks, TextProps};
pub use replace::Replaced;
pub use scenes::SceneScan;
pub use scopes::SCOPES;
pub use shuttle::Stretcher;
pub use timeline::{ClipView, Keep, LaneView, MediaView, ProjectView, TimelineView, heavy};
pub use timing::FREEZE_SECONDS;
pub use titles::{MY_TITLES, TitleView};
pub use tracks::SoundTrack;
pub use transitions::{DEFAULT_SECONDS as TRANSITION_SECONDS, TRANSITIONS, TransitionPresetView, TransitionView, transition_presets, transition_previews};
pub use voice::{Voice, VoiceView};

/// What went wrong, in words the app can show as they are.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Engine(String),
    #[error("no clip is open yet: open a video first")]
    NothingOpen,
    #[error("{0}")]
    Invalid(String),
}

pub type Result<T> = std::result::Result<T, Error>;

fn engine(e: impl std::fmt::Display) -> Error {
    Error::Engine(e.to_string())
}

/// The open sequence, as the interface shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SequenceInfo {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_seconds: f64,
    /// Frames in the sequence (at `fps`).
    pub frames: i64,
    pub sample_rate: u32,
}

/// A rendered preview frame: `rgba` is `w × h × 4` bytes, straight (not premultiplied), over black.
pub struct Frame {
    pub w: u32,
    pub h: u32,
    pub rgba: Vec<u8>,
}

/// An export job's state.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    pub id: u64,
    /// 0…1.
    pub progress: f64,
    pub eta_seconds: Option<f64>,
    pub finished: bool,
    /// Set when the job failed or was cancelled.
    pub error: Option<String>,
    pub status: String,
    /// What evening out the loudness found and did: the video's loudness before (LUFS) and the
    /// change made to reach the target (dB). `None` when the export didn't even it out.
    pub loudness: Option<(f64, f64)>,
}

/// Mixes the open sequence's sound for playback, on any thread: it holds a snapshot of the project,
/// so edits made after it was taken don't reach it (take a new one when the sequence changes).
pub struct AudioFeed {
    project: Arc<Project>,
    sequence: ItemId,
    provider: PoolProvider,
    /// Where the mixer leaves each strip's level as it plays (see [`AudioFeed::meters`]).
    live: Arc<filmcraft_render::mixer::LiveMix>,
    pub sample_rate: u32,
    /// Total samples in the sequence (per channel).
    pub length: i64,
}

impl AudioFeed {
    /// The levels the mixer leaves as this feed plays, readable from another thread.
    pub fn meters(&self) -> crate::mixer::Meters {
        let lanes = self.project.sequence(self.sequence).map(crate::mixer::strip_lanes).unwrap_or_default();
        crate::mixer::Meters { live: self.live.clone(), lanes }
    }

    /// `frames` stereo samples starting at sample `start` (sequence rate), interleaved L R L R.
    /// Past the end, or before the start, is silence.
    pub fn mix(&self, start: i64, frames: usize) -> Vec<f32> {
        let mut out = vec![0.0f32; frames.saturating_mul(2)];
        let Some(seq) = self.project.sequence(self.sequence) else { return out };
        let from = start.max(0);
        let skip = usize::try_from(from.saturating_sub(start)).unwrap_or(usize::MAX).min(frames);
        let left = usize::try_from(self.length.saturating_sub(from).max(0)).unwrap_or(0);
        let n = (frames - skip).min(left);
        if n == 0 {
            return out;
        }
        let mixed = filmcraft_render::mixer::mix_graph(&self.project, seq, from, n, &self.provider, Some(&self.live));
        let buf = filmcraft_render::audio::to_layout(mixed, filmcraft_audio_dsp::channels::Layout::Stereo, filmcraft_audio_dsp::channels::Mixdown::FrontRear);
        let (Some(l), Some(r)) = (buf.channels.first(), buf.channels.get(1).or(buf.channels.first())) else { return out };
        for i in 0..n {
            let o = (skip + i) * 2;
            if let (Some(a), Some(b), Some(dst)) = (l.get(i), r.get(i), out.get_mut(o..o + 2)) {
                dst[0] = *a;
                dst[1] = *b;
            }
        }
        out
    }
}

/// Renders media frames (not the program) for the Media panel and the timeline's filmstrips, on any
/// thread: like [`AudioFeed`] it holds a snapshot of the project, so it doesn't keep the session busy.
pub struct Thumbs {
    project: Arc<Project>,
    provider: ThumbProvider,
}

/// Each video file's own source for the filmstrips and the Media panel ([`Studio::thumbs`]),
/// opened once and kept for the session, with the path it was opened from.
type ThumbSources = Arc<std::sync::Mutex<std::collections::HashMap<ItemId, (String, Option<filmcraft_media::SharedSource>)>>>;
/// Most files kept open for thumbnails (the pool trims an idle one's decoder and frames anyway).
const MOST_THUMB_SOURCES: usize = 32;

/// The pool's sources, except that a video without a proxy is read through a source of its own:
/// a thumbnail is a jump to another moment of the file, and on the source the player reads it
/// moved the player's decoder there (and its full-size pictures pushed the player's out of the
/// cache), so the next picture the player wanted meant going back to a keyframe. The 0.4.10
/// report: 17 such jumps in two seconds, nothing from the cache, a third of the speed.
struct ThumbProvider {
    inner: PoolProvider,
    /// `None` for stills, which share the pool's sources.
    own: Option<ThumbSources>,
}

impl filmcraft_render::SourceProvider for ThumbProvider {
    fn source(&self, item: ItemId) -> Option<filmcraft_media::SharedSource> {
        if let Some(own) = &self.own
            && let Some((media, m, _)) = self.inner.project.resolve_media(item)
            && let filmcraft_project::MediaRef::File { path } = &m.media
            && m.info.kind == filmcraft_media::MediaKind::Movie
            && m.info.video.is_some()
            // a proxy (intra-only: every picture stands alone) costs the player nothing
            && !(self.inner.pool.use_proxies() && m.proxy.is_some())
        {
            let mut own = own.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some((p, src)) = own.get(&media)
                && p == path
            {
                if let Some(src) = src {
                    return Some(src.clone());
                }
            } else {
                if own.len() >= MOST_THUMB_SOURCES {
                    own.clear();
                }
                let src = self.inner.pool.own_source(&self.inner.project, media, &*self.inner.services);
                own.insert(media, (path.clone(), src.clone()));
                if let Some(src) = src {
                    return Some(src);
                }
            }
        }
        self.inner.source(item)
    }
}

impl Thumbs {
    /// Media item `item`'s picture at `seconds` into the media, at most `max_width` wide (never
    /// upscaled). Times are clamped to the media.
    pub fn frame(&self, item: u64, seconds: f64, max_width: u32) -> Result<Frame> {
        if !seconds.is_finite() {
            return Err(Error::Invalid("the time must be a number".into()));
        }
        let id = ItemId(item);
        let pi = self.project.item(id).ok_or_else(|| Error::Invalid(format!("there is no media {item}")))?;
        let (_, m, _) = self.project.resolve_media(id).ok_or_else(|| Error::Invalid(format!("{} has no picture", pi.name)))?;
        let v = m.info.video.as_ref().ok_or_else(|| Error::Invalid(format!("{} has no picture", pi.name)))?;
        let last = (pi.duration().seconds() - 1.0 / v.frame_rate.as_f64().max(1.0)).max(0.0);
        let t = Tick::from_seconds_f64(seconds.clamp(0.0, last));
        let scale = if v.width == 0 { 1.0 } else { (max_width.max(16) as f32 / v.width as f32).min(1.0) };
        let img = filmcraft_render::render_item(&self.project, id, t, scale, &self.provider)
            .ok_or_else(|| Error::Engine(format!("{} couldn't be read at {seconds:.2} s", pi.name)))?;
        let w = u32::try_from(img.w).map_err(engine)?;
        let h = u32::try_from(img.h).map_err(engine)?;
        Ok(Frame { w, h, rgba: img.over_black_rgba8() })
    }
}

/// One ClipCut window's engine session.
pub struct Studio {
    session: Session,
    /// The key and undo step of the last mergeable edit ([`Studio::set_props`] while a slider moves).
    merge: Option<(String, Arc<Project>)>,
    /// What made each graphic folder seen so far (see `graphics.rs`).
    graphics: std::sync::Mutex<std::collections::HashMap<std::path::PathBuf, Option<String>>>,
    /// The clips Ctrl+C copied (`clipboard.rs`).
    clipboard: clipboard::Copied,
    /// Lane clips follow the main-track clip they start on (`linkage.rs`).
    linkage: bool,
    /// The thumbnails' own sources ([`ThumbProvider`]).
    thumb_sources: ThumbSources,
}

impl Default for Studio {
    fn default() -> Self {
        Self::new()
    }
}

impl Studio {
    pub fn new() -> Self {
        // AI noise reduction, among the engine's audio effects
        ai_denoise::register();
        let mut session = Session::default();
        // a clip of another size fits the frame when it's added (CapCut-style), through its Scale,
        // so it stays sharp when zoomed in; the engine's own default leaves it at its pixel size
        session.prefs.media.default_media_scaling = "setToFrameSize".into();
        Self { session, merge: None, graphics: Default::default(), clipboard: Default::default(), linkage: true, thumb_sources: Default::default() }
    }

    /// The engine session, for operations this façade doesn't cover yet.
    pub fn session(&mut self) -> &mut Session {
        &mut self.session
    }

    /// Opens a media file as the project's only clip, in a new sequence that matches it (size,
    /// frame rate, sample rate). Replaces whatever was open.
    pub fn open_clip(&mut self, path: &str) -> Result<SequenceInfo> {
        if path.trim().is_empty() {
            return Err(Error::Invalid("choose a file to open".into()));
        }
        let r = self.session.execute("file.import", json!({"paths": [path], "replace": true})).map_err(engine)?;
        let item = r.get("items").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_u64);
        let Some(item) = item else {
            let why = r.get("errors").and_then(Value::as_array).map(|e| e.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; ")).unwrap_or_default();
            return Err(Error::Engine(if why.is_empty() { format!("{path} could not be opened") } else { why }));
        };
        let name = std::path::Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Sequence".into());
        self.first_track_plays(|s| s.session.execute("file.newSequence", json!({"fromItem": item, "name": name})).map(|_| ()).map_err(engine))?;
        self.info()
    }

    /// The open sequence.
    pub fn info(&self) -> Result<SequenceInfo> {
        let q = self.session.active_sequence().ok_or(Error::NothingOpen)?;
        let st = &q.settings;
        let fps = st.frame_rate.as_f64();
        let dur = q.duration();
        let name = self.session.state.active_sequence.and_then(|id| self.session.project.item(id)).map(|i| i.name.clone()).unwrap_or_default();
        Ok(SequenceInfo {
            name,
            width: st.width,
            height: st.height,
            fps,
            duration_seconds: dur.seconds(),
            frames: st.frame_rate.frame_at(dur),
            sample_rate: st.sample_rate,
        })
    }

    /// The program frame at `seconds`, at most `max_width` pixels wide (never upscaled). Times
    /// outside the sequence are clamped to its first or last frame.
    pub fn frame(&self, seconds: f64, max_width: u32) -> Result<Frame> {
        let info = self.info()?;
        if !seconds.is_finite() {
            return Err(Error::Invalid("the time must be a number".into()));
        }
        let last = (info.duration_seconds - 1.0 / info.fps.max(1.0)).max(0.0);
        let t = Tick::from_seconds_f64(seconds.clamp(0.0, last));
        let scale = if info.width == 0 { 1.0 } else { (max_width.max(16) as f32 / info.width as f32).min(1.0) };
        let (img, _offline) = self.session.try_render_program_with_offline_at(scale, t).map_err(engine)?;
        let w = u32::try_from(img.w).map_err(engine)?;
        let h = u32::try_from(img.h).map_err(engine)?;
        Ok(Frame { w, h, rgba: img.over_black_rgba8() })
    }

    /// A mixer for the playback thread over the sequence as it is now.
    pub fn audio_feed(&self) -> Result<AudioFeed> {
        let id = self.session.state.active_sequence.ok_or(Error::NothingOpen)?;
        let q = self.session.project.sequence(id).ok_or(Error::NothingOpen)?;
        let sample_rate = q.settings.sample_rate.max(1);
        let length = q.duration().to_units_floor(sample_rate as i64);
        let provider = self.session.media.full_res_provider(self.session.project.clone(), self.session.services.clone());
        Ok(AudioFeed { project: self.session.project.clone(), sequence: id, provider, live: Arc::default(), sample_rate, length })
    }

    /// A frame renderer for media thumbnails over the project as it is now.
    pub fn thumbs(&self) -> Thumbs {
        Thumbs {
            project: self.session.project.clone(),
            provider: ThumbProvider {
                inner: self.session.media.provider(self.session.project.clone(), self.session.services.clone()),
                own: Some(self.thumb_sources.clone()),
            },
        }
    }

    /// [`Studio::thumbs`] from the original files, never their proxies: stills at full quality.
    pub fn stills(&self) -> Thumbs {
        Thumbs {
            project: self.session.project.clone(),
            provider: ThumbProvider { inner: self.session.media.full_res_provider(self.session.project.clone(), self.session.services.clone()), own: None },
        }
    }

    /// The picture a still at `seconds` comes from: clip `clip` (or the main track's clip there),
    /// as (media item, seconds into the media, a name for the still: the media's and the time).
    pub fn still_source(&self, seconds: f64, clip: Option<u64>) -> Result<(u64, f64, String)> {
        let t = self.frame_tick(seconds)?;
        let q = self.session.active_sequence().ok_or(Error::NothingOpen)?;
        let under = |i: &filmcraft_project::TrackItem| i.start <= t && t < i.end();
        let item = match clip {
            Some(c) => q
                .find_item(filmcraft_project::ClipId(c))
                .map(|(_, i)| i)
                .filter(|i| under(i))
                .ok_or_else(|| Error::Invalid("move the playhead over the clip to take a still of it".into()))?,
            None => q
                .video_tracks
                .first()
                .and_then(|tr| tr.items.iter().find(|i| under(i)))
                .ok_or_else(|| Error::Invalid("move the playhead over a clip on the main track to take a still".into()))?,
        };
        let pi = self.session.project.item(item.item).ok_or_else(|| Error::Invalid("that clip's media is missing".into()))?;
        if self.session.project.resolve_media(item.item).and_then(|(_, m, _)| m.info.video.as_ref()).is_none() {
            return Err(Error::Invalid(format!("{} has no picture to take a still of", pi.name)));
        }
        let at = item.source_time_at(t).seconds().max(0.0);
        let stem = std::path::Path::new(&pi.name).file_stem().and_then(|s| s.to_str()).unwrap_or("Still").to_string();
        let (m, sec) = ((at / 60.0).floor() as i64, at % 60.0);
        Ok((item.item.0, at, format!("{stem} {m:02}m{sec:05.2}s.png")))
    }

    /// Starts exporting the whole sequence to `path` as a background job and returns its id. The
    /// format follows the extension: `.mp4` is H.264 with AAC, `.mov` ProRes, `.wav` sound only.
    pub fn export(&mut self, path: &str) -> Result<u64> {
        self.info()?;
        let format = format_for(path).ok_or_else(|| Error::Invalid(format!("{path}: save as .mp4, .mov or .wav")))?;
        // captions that show in the player are burnt into the picture too
        let r = self.session.execute("file.exportMedia", json!({"path": path, "format": format, "burnCaptions": self.burn_captions()})).map_err(engine)?;
        r.get("job").and_then(Value::as_u64).ok_or_else(|| Error::Engine("the export did not start".into()))
    }

    /// An export job's progress, or `None` for an unknown id.
    /// Holds background job `id` (a proxy being made) between frames while `on`, so it doesn't
    /// compete with playback; false lets it carry on. False when there is no such job.
    pub fn pause_job(&self, id: u64, on: bool) -> bool {
        let Some(j) = self.session.jobs.iter().find(|j| j.id == id) else { return false };
        j.progress.paused.store(on, std::sync::atomic::Ordering::Relaxed);
        true
    }

    pub fn job(&self, id: u64) -> Option<JobStatus> {
        let j = self.session.jobs.iter().find(|j| j.id == id)?;
        let v = j.to_json();
        let error = v.get("result").and_then(|r| r.get("error")).and_then(Value::as_str).map(str::to_string);
        Some(JobStatus {
            id,
            progress: v.get("progress").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 1.0),
            eta_seconds: v.get("etaSeconds").and_then(Value::as_f64),
            finished: v.get("finished").and_then(Value::as_bool).unwrap_or(false),
            error,
            status: v.get("status").and_then(Value::as_str).unwrap_or_default().to_string(),
            loudness: j
                .progress
                .loudness
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .filter(|r| r.measured_lufs.is_finite() && r.gain_db.is_finite())
                .map(|r| (r.measured_lufs, r.gain_db)),
        })
    }

    /// Asks a running export to stop; it finishes with an error saying it was cancelled.
    pub fn cancel(&mut self, id: u64) -> Result<()> {
        self.session.execute("jobs.cancel", json!({"job": id})).map(|_| ()).map_err(engine)
    }
}

/// The engine's export format for a file name, by extension.
pub fn format_for(path: &str) -> Option<&'static str> {
    let ext = std::path::Path::new(path).extension()?.to_string_lossy().to_ascii_lowercase();
    Some(match ext.as_str() {
        "mp4" | "m4v" => "h264",
        "mov" => "prores",
        "wav" => "wav",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_follow_the_extension() {
        assert_eq!(format_for("C:\\out\\clip.MP4"), Some("h264"));
        assert_eq!(format_for("a.mov"), Some("prores"));
        assert_eq!(format_for("a.wav"), Some("wav"));
        assert_eq!(format_for("a.mkv"), None);
        assert_eq!(format_for("noext"), None);
    }

    #[test]
    fn nothing_open_is_an_error_not_a_crash() {
        let mut s = Studio::new();
        assert!(matches!(s.info(), Err(Error::NothingOpen)));
        assert!(s.frame(1.0, 640).is_err());
        assert!(s.audio_feed().is_err());
        assert!(s.export("x.mp4").is_err());
        assert!(s.open_clip("   ").is_err());
        assert!(s.open_clip("/definitely/not/here.mp4").is_err());
        assert!(s.job(99).is_none());
    }
}
