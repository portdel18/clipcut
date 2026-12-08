//! Files with several sound tracks (OBS recordings, phones with a second track): every track comes
//! in on its own lane, linked to the picture, without overwriting what those lanes hold; only the
//! first plays until the person turns the others on; each draws its own waveform; edits keep them
//! in step.

use std::path::PathBuf;
use std::process::Command;

use clipcut_core::{ClipView, Studio};
use filmcraft_testkit::fixtures::{fixtures_dir, generate};
use filmcraft_testkit::oracle::ffmpeg_or_skip;

fn make(name: &str, args: &[&str]) -> Option<PathBuf> {
    let ff = ffmpeg_or_skip("clipcut-core tracks")?;
    let out = fixtures_dir("clipcut-core").join(format!("tracks-{name}"));
    let ok = generate(&out, |tmp| Command::new(&ff).args(["-v", "error", "-y"]).args(args).arg(tmp).status().is_ok_and(|s| s.success()));
    ok.or_else(|| panic!("ffmpeg couldn't make {name}"))
}

/// A 2 s picture with a quiet first sound track (the "mix") and a louder second one.
fn two_tracks() -> Option<PathBuf> {
    make(
        "two.mp4",
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=30:duration=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2:sample_rate=48000",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=880:duration=2:sample_rate=48000",
            "-filter_complex",
            "[1:a]volume=0.1[a1];[2:a]volume=0.9[a2]",
            "-map",
            "0:v",
            "-map",
            "[a1]",
            "-map",
            "[a2]",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
        ],
    )
}

fn one_track() -> Option<PathBuf> {
    make(
        "one.mp4",
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=30:duration=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=330:duration=2:sample_rate=48000",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
        ],
    )
}

fn music() -> Option<PathBuf> {
    make("music.wav", &["-f", "lavfi", "-i", "sine=frequency=220:duration=6:sample_rate=48000"])
}

fn peak(s: &Studio, seconds: f64) -> f32 {
    let feed = s.audio_feed().unwrap();
    let at = (seconds * f64::from(feed.sample_rate)) as i64;
    feed.mix(at, feed.sample_rate as usize / 10).iter().fold(0f32, |m, v| m.max(v.abs()))
}

fn sounds_of(s: &Studio, item: u64) -> Vec<ClipView> {
    let mut v: Vec<ClipView> = s.timeline().clips.into_iter().filter(|c| c.item == item && c.kind == "audio").collect();
    v.sort_by(|a, b| a.start.total_cmp(&b.start).then(a.sound_track.map(|t| t.n).cmp(&b.sound_track.map(|t| t.n))));
    v
}

#[test]
fn further_tracks_come_in_off_on_their_own_lanes_and_can_be_turned_on() {
    let Some(two) = two_tracks() else { return };
    let mut s = Studio::new();
    let item = s.add_clip(two.to_str().unwrap()).unwrap();
    let snd = sounds_of(&s, item);
    assert_eq!(snd.len(), 2, "a clip per sound track");
    let (first, second) = (&snd[0], &snd[1]);
    assert_eq!((first.track.as_str(), first.on, first.sound_track.map(|t| (t.n, t.of))), ("A1", true, Some((1, 2))));
    assert_eq!((second.track.as_str(), second.on, second.sound_track.map(|t| (t.n, t.of))), ("A2", false, Some((2, 2))));
    let pic = s.timeline().clips.into_iter().find(|c| c.track == "V1").unwrap();
    assert!(pic.on && pic.sound_track.is_none());
    assert_eq!(second.link, pic.link, "linked to its picture");
    // only the quiet first track plays
    let quiet = peak(&s, 1.0);
    // (ffmpeg's sine is 1/8 of full scale: the tracks peak at 0.0125 and 0.1125)
    assert!(quiet < 0.03, "the first track alone: {quiet}");
    s.set_clip_on(second.id, true).unwrap();
    let loud = peak(&s, 1.0);
    assert!(loud > 0.09, "the second track on: {loud}");
    s.set_clip_on(first.id, false).unwrap();
    let alone = peak(&s, 1.0);
    assert!((alone - 0.1125).abs() < 0.03, "the second track alone: {alone}");
    s.set_clip_on(first.id, true).unwrap();
    assert!(sounds_of(&s, item)[1].on);
    s.undo().unwrap();
    s.undo().unwrap();
    s.undo().unwrap();
    assert!(!sounds_of(&s, item)[1].on, "each switch is one undo step");
    assert!(s.set_clip_on(pic.id, false).is_err(), "only sound clips are turned off");
    // each track draws its own waveform
    let (p0, p1) = (s.peaks(item, 0).unwrap().compute(), s.peaks(item, 1).unwrap().compute());
    let top = |p: &[u8]| p.iter().copied().max().unwrap_or(0);
    assert!(top(&p0) < 10 && top(&p1) > 20, "track 1 quiet ({}), track 2 loud ({})", top(&p0), top(&p1));
    assert!(s.peaks(item, 7).unwrap().compute().is_empty(), "a track the file doesn't have draws nothing");
}

#[test]
fn further_tracks_never_overwrite_a_lane() {
    let (Some(one), Some(two), Some(music)) = (one_track(), two_tracks(), music()) else { return };
    let mut s = Studio::new();
    s.add_clip(one.to_str().unwrap()).unwrap();
    let m = s.import(music.to_str().unwrap()).unwrap();
    s.add_to_lane(m, 0.0).unwrap();
    let lane_of_music = s.timeline().clips.into_iter().find(|c| c.item == m).unwrap().track;
    assert_eq!(lane_of_music, "A2");
    // the two-track clip lands at 2 s, where the music plays on A2
    let item = s.add_clip(two.to_str().unwrap()).unwrap();
    let tl = s.timeline();
    let musics: Vec<&ClipView> = tl.clips.iter().filter(|c| c.item == m).collect();
    assert_eq!(musics.len(), 1, "the music is in one piece");
    assert!((musics[0].start - 0.0).abs() < 1e-6 && (musics[0].end - 6.0).abs() < 1e-3, "and plays from 0 to 6 s: {:?}", (musics[0].start, musics[0].end));
    let snd = sounds_of(&s, item);
    assert_eq!(snd.len(), 2);
    assert_eq!(snd[0].track, "A1");
    assert_ne!(snd[1].track, musics[0].track, "track 2 on a lane of its own");
    assert!((snd[1].start - 2.0).abs() < 1e-6 && !snd[1].on);
    // undo takes the whole clip away again, its lanes' clips too
    s.undo().unwrap();
    assert!(sounds_of(&s, item).is_empty());
    assert_eq!(s.timeline().clips.iter().filter(|c| c.item == m).count(), 1);

    // as an overlay on a lane, beside clips already on the lanes below
    let o = s.import(two.to_str().unwrap()).unwrap();
    s.add_to_lane(o, 0.5).unwrap();
    let tl = s.timeline();
    assert_eq!(tl.clips.iter().filter(|c| c.item == m).count(), 1, "the music is still whole");
    let snd = sounds_of(&s, o);
    assert_eq!(snd.len(), 2);
    assert!(snd[0].on && !snd[1].on);
    for c in &snd {
        let others = tl.clips.iter().filter(|x| x.track == c.track && x.id != c.id && x.end > c.start && x.start < c.end).count();
        assert_eq!(others, 0, "{} shares its lane", c.track);
    }
}

#[test]
fn further_tracks_stay_in_step_through_edits() {
    let Some(two) = two_tracks() else { return };
    let mut s = Studio::new();
    s.add_clip(two.to_str().unwrap()).unwrap();
    let item = s.add_clip(two.to_str().unwrap()).unwrap();
    s.split(1.0, &[]).unwrap();
    let first = s.timeline().clips.into_iter().find(|c| c.track == "V1" && c.start < 0.5).unwrap().id;
    s.delete(&[first]).unwrap();
    let tl = s.timeline();
    for v in tl.clips.iter().filter(|c| c.track == "V1") {
        let mut tracks: Vec<&ClipView> = tl.clips.iter().filter(|c| c.kind == "audio" && c.link == v.link).collect();
        tracks.sort_by_key(|c| c.sound_track.map(|t| t.n));
        assert_eq!(tracks.len(), 2, "both tracks with each picture");
        for c in tracks {
            assert!(
                (c.start - v.start).abs() < 1e-6 && (c.end - v.end).abs() < 1e-6 && (c.source_in - v.source_in).abs() < 1e-6,
                "{} in step with its picture",
                c.track
            );
        }
    }
    let _ = item;
}
