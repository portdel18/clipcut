//! Files with several sound tracks: OBS recordings (the whole mix on the first, then each source
//! on its own), phones and cameras that record a second track. The engine places one sound clip
//! per track, on the lanes right below the first, all linked to the picture. ClipCut makes room
//! for them first (they would otherwise overwrite what those lanes hold there), and only the
//! first track plays at first: the others come in turned off (`enabled`), since playing an OBS
//! mix together with its sources doubles every sound. Each can be turned on in the Sound panel.

use filmcraft_project::{ItemId, Project, TrackItem};
use filmcraft_time::{Tick, TimeRange};
use serde::Serialize;
use serde_json::json;

use crate::lanes::{Lane, is_free, lane_name};
use crate::{Error, Result, Studio, engine};

/// Which of its media's sound tracks a sound clip plays, for media with more than one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct SoundTrack {
    /// 1 for the first.
    pub n: usize,
    pub of: usize,
}

/// The sound track sound clip `i` plays, when its media has several.
pub(crate) fn sound_track(p: &Project, i: &TrackItem) -> Option<SoundTrack> {
    let of = p.resolve_media(i.item).map_or(0, |(_, m, _)| m.info.audio_streams.len());
    (of > 1).then_some(SoundTrack { n: i.audio_stream.saturating_add(1), of })
}

impl Studio {
    /// Before placing media `item` with its first sound track on sound lane `index` over
    /// `[start, end)`: when a lane its further tracks fill is taken there, empty lanes go in right
    /// below `index` for them.
    pub(crate) fn room_for_tracks(&mut self, item: u64, index: usize, start: Tick, end: Tick) -> Result<()> {
        let range = TimeRange::new(Tick::ZERO, Tick(end.0.saturating_sub(start.0).max(1)));
        let n = self.session.placement_lanes(ItemId(item), range, false, true).1;
        if n <= 1 {
            return Ok(());
        }
        let q = self.session.active_sequence().ok_or(Error::NothingOpen)?;
        let have = q.audio_tracks.len();
        let taken = (index + 1..index + n).any(|k| k < have && !is_free(q, Lane::Audio, k, start, end, &[]));
        if !taken {
            return Ok(());
        }
        let added =
            self.session.execute("sequence.addTracks", json!({"video": 0, "audio": n - 1, "audioAfter": lane_name(Lane::Audio, index)})).map_err(engine)?;
        let ids: Vec<u64> = added.get("audio").and_then(|a| a.as_array()).map(|a| a.iter().filter_map(|v| v.as_u64()).collect()).unwrap_or_default();
        for id in ids {
            self.session.execute("timeline.setTrack", json!({"track": id, "syncLock": false})).map_err(engine)?;
        }
        Ok(())
    }

    /// Runs `place`, then turns off the sound clips it placed from media's second and later
    /// sound tracks.
    pub(crate) fn first_track_plays<R>(&mut self, place: impl FnOnce(&mut Self) -> Result<R>) -> Result<R> {
        let before: std::collections::HashSet<u64> =
            self.session.active_sequence().map(|q| q.audio_tracks.iter().flat_map(|t| t.items.iter().map(|i| i.id.0)).collect()).unwrap_or_default();
        let r = place(self)?;
        let extra: Vec<u64> = self
            .session
            .active_sequence()
            .map(|q| {
                q.audio_tracks
                    .iter()
                    .flat_map(|t| t.items.iter())
                    .filter(|i| i.audio_stream > 0 && i.enabled && !before.contains(&i.id.0))
                    .map(|i| i.id.0)
                    .collect()
            })
            .unwrap_or_default();
        if !extra.is_empty() {
            self.session
                .edit_sequence("Add Clip", |q, _, _| {
                    for t in &mut q.audio_tracks {
                        for i in t.items.iter_mut().filter(|i| extra.contains(&i.id.0)) {
                            i.enabled = false;
                        }
                    }
                    Ok(())
                })
                .map_err(engine)?;
        }
        Ok(r)
    }

    /// Plays sound clip `clip`, or turns it off (it stays on the timeline, silent). One undo step.
    pub fn set_clip_on(&mut self, clip: u64, on: bool) -> Result<()> {
        let q = self.session.active_sequence().ok_or(Error::NothingOpen)?;
        let found = q.audio_tracks.iter().flat_map(|t| t.items.iter()).any(|i| i.id.0 == clip);
        if !found {
            return Err(Error::Invalid("only a sound clip can be turned off".into()));
        }
        self.group(if on { "Turn Sound On" } else { "Turn Sound Off" }, |s| {
            s.session
                .edit_sequence(if on { "Turn Sound On" } else { "Turn Sound Off" }, |q, _, _| {
                    for t in &mut q.audio_tracks {
                        for i in t.items.iter_mut().filter(|i| i.id.0 == clip) {
                            i.enabled = on;
                        }
                    }
                    Ok(())
                })
                .map_err(engine)
        })
    }
}
