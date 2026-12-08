//! Crop, flip and blur on a picture clip: the engine's effects, there only while they do something.

use std::path::PathBuf;
use std::process::Command;

use clipcut_core::Studio;
use filmcraft_testkit::fixtures::{fixtures_dir, generate};
use filmcraft_testkit::oracle::ffmpeg_or_skip;
use serde_json::json;

/// Red on the left half, blue on the right.
fn clip() -> Option<PathBuf> {
    let ff = ffmpeg_or_skip("clipcut-core framing")?;
    let out = fixtures_dir("clipcut-core").join("framing-red-blue.mp4");
    generate(&out, |tmp| {
        Command::new(&ff)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:size=160x180:rate=30:duration=2"])
            .args(["-f", "lavfi", "-i", "color=c=blue:size=160x180:rate=30:duration=2"])
            .args(["-filter_complex", "[0:v][1:v]hstack", "-c:v", "libx264", "-pix_fmt", "yuv420p"])
            .arg(tmp)
            .status()
            .is_ok_and(|s| s.success())
    })
}

fn pixel(s: &Studio, x: usize, y: usize) -> [u8; 3] {
    let f = s.frame(1.0, 320).unwrap();
    let k = (y * f.w as usize + x) * 4;
    [f.rgba[k], f.rgba[k + 1], f.rgba[k + 2]]
}

#[test]
fn crop_flip_and_blur_change_the_picture_and_go_away_at_zero() {
    let Some(path) = clip() else { return };
    let mut s = Studio::new();
    s.add_clip(path.to_str().unwrap()).unwrap();
    let v = s.timeline().clips.iter().find(|c| c.track == "V1").unwrap().id;
    let framing = |s: &Studio| s.timeline().clips.iter().find(|c| c.id == v).unwrap().props.framing.clone().unwrap();
    let red = |p: [u8; 3]| p[0] > 180 && p[2] < 80;
    let blue = |p: [u8; 3]| p[2] > 180 && p[0] < 80;
    assert_eq!(framing(&s), Default::default());
    assert!(red(pixel(&s, 40, 90)) && blue(pixel(&s, 280, 90)));

    // a crop: the left quarter is gone (black over black), the rest as it was
    s.set_framing(&[v], &json!({"left": 25}), Some("crop-left")).unwrap();
    s.set_framing(&[v], &json!({"left": 30}), Some("crop-left")).unwrap();
    assert_eq!(s.timeline().undo_label.as_deref(), Some("Crop"));
    assert_eq!(framing(&s).left, 30.0);
    assert!(pixel(&s, 40, 90).iter().all(|c| *c < 30), "{:?}", pixel(&s, 40, 90));
    assert!(red(pixel(&s, 130, 90)));
    // the drag was one undo step
    s.undo().unwrap();
    assert_eq!(framing(&s).left, 0.0);
    s.redo().unwrap();
    // opposite sides never meet
    s.set_framing(&[v], &json!({"top": 90, "bottom": 90}), None).unwrap();
    let f = framing(&s);
    assert!(f.top + f.bottom <= 95.0 + 1e-9, "{f:?}");
    // all sides back to 0: the whole picture again
    s.set_framing(&[v], &json!({"left": 0, "top": 0, "right": 0, "bottom": 0}), None).unwrap();
    assert_eq!(framing(&s), Default::default());
    assert!(red(pixel(&s, 40, 90)));

    // flipped left to right: blue on the left
    s.set_framing(&[v], &json!({"flipH": true}), None).unwrap();
    assert!(framing(&s).flip_h);
    assert!(blue(pixel(&s, 40, 90)) && red(pixel(&s, 280, 90)));
    // blurred: the middle, where the colours meet, is a mix of both
    s.set_framing(&[v], &json!({"blur": 60}), None).unwrap();
    assert_eq!(framing(&s).blur, 60.0);
    let mid = pixel(&s, 160, 90);
    assert!(mid[0] > 40 && mid[2] > 40, "{mid:?}");
    s.set_framing(&[v], &json!({"flipH": false, "blur": 0}), None).unwrap();
    assert_eq!(framing(&s), Default::default());
    assert!(red(pixel(&s, 40, 90)));

    // hostile values are refused; nothing selected is an error
    assert!(s.set_framing(&[v], &json!({"left": "a lot"}), None).is_err());
    assert!(s.set_framing(&[], &json!({"left": 10}), None).is_err());
}
