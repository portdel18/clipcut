//! Crop, flip and blur for picture clips (CapCut's Crop, Mirror and Blur): the engine's Crop,
//! Horizontal Flip, Vertical Flip and Gaussian Blur effects on the clip, each there only while it
//! does something. They work on the clip's own picture, before its position, scale and rotation,
//! so a cropped clip can still be moved and scaled, and they follow every edit of the clip.

use filmcraft_project::{ClipId, TrackItem};
use serde::Serialize;
use serde_json::{Value, json};

use crate::{Error, Result, Studio, engine};

const CROP: &str = "crop";
const FLIP_H: &str = "horizontal_flip";
const FLIP_V: &str = "vertical_flip";
const BLUR: &str = "gaussian_blur";
/// The crop's sides, as the engine names them.
const SIDES: [&str; 4] = ["left", "top", "right", "bottom"];

/// A picture clip's crop, flips and blur.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FramingView {
    /// How much of each side is cut off, 0…100 % of the clip's picture.
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    /// Mirrored left to right, upside down.
    pub flip_h: bool,
    pub flip_v: bool,
    /// How soft the picture is, 0 (sharp) … 100.
    pub blur: f64,
}

impl FramingView {
    fn cropped(&self) -> bool {
        [self.left, self.top, self.right, self.bottom].iter().any(|v| *v > 0.0)
    }
}

/// Picture clip `i`'s crop, flips and blur.
pub(crate) fn framing_of(i: &TrackItem) -> FramingView {
    let on = |id: &str| i.effects.iter().find(|e| e.effect == id && e.enabled);
    let f = |id: &str, p: &str| on(id).and_then(|e| e.param(p)).and_then(|p| p.value.as_f64()).filter(|v| v.is_finite()).unwrap_or(0.0);
    FramingView {
        left: f(CROP, "left"),
        top: f(CROP, "top"),
        right: f(CROP, "right"),
        bottom: f(CROP, "bottom"),
        flip_h: on(FLIP_H).is_some(),
        flip_v: on(FLIP_V).is_some(),
        blur: f(BLUR, "blurriness"),
    }
}

/// A number in `v[key]` when there is one, or an error naming the setting.
fn number(v: &Value, key: &str) -> Result<Option<f64>> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(x) => x.as_f64().filter(|f| f.is_finite()).map(Some).ok_or_else(|| Error::Invalid(format!("{key} must be a number"))),
    }
}

impl Studio {
    /// Changes the crop, flips and blur of `clips` (their pictures): any of `left`, `top`,
    /// `right`, `bottom` (0…100 %), `flipH`, `flipV` (true or false) and `blur` (0…100) in
    /// `change`. Calls with the same `merge` key (a dragged slider) are one undo step.
    pub fn set_framing(&mut self, clips: &[u64], change: &Value, merge: Option<&str>) -> Result<()> {
        let pictures = self.pictures_of(clips)?;
        if pictures.is_empty() {
            return Err(Error::Invalid("select a video or picture clip to crop, flip or blur".into()));
        }
        if !change.is_object() {
            return Err(Error::Invalid("nothing to change".into()));
        }
        let sides: Vec<(&str, Option<f64>)> = SIDES.iter().map(|s| number(change, s).map(|v| (*s, v))).collect::<Result<_>>()?;
        let blur = number(change, "blur")?;
        let flip = |k: &str| change.get(k).and_then(Value::as_bool);
        let (flip_h, flip_v) = (flip("flipH"), flip("flipV"));
        let label = if blur.is_some() {
            "Blur"
        } else if flip_h.is_some() || flip_v.is_some() {
            "Flip"
        } else {
            "Crop"
        };
        self.group_merge(label, merge, |s| {
            for c in &pictures {
                let q = s.session.active_sequence().ok_or(Error::NothingOpen)?;
                let Some((_, item)) = q.find_item(ClipId(*c)) else { continue };
                let mut now = framing_of(item);
                for (side, v) in &sides {
                    if let Some(v) = v {
                        let v = v.clamp(0.0, 95.0);
                        match *side {
                            "left" => now.left = v,
                            "top" => now.top = v,
                            "right" => now.right = v,
                            _ => now.bottom = v,
                        }
                    }
                }
                // opposite sides never meet: what is left is at least 5 % of the picture
                for (a, b) in [(&mut now.left, &mut now.right), (&mut now.top, &mut now.bottom)] {
                    let over = *a + *b - 95.0;
                    if over > 0.0 {
                        *b = (*b - over).max(0.0);
                    }
                }
                if sides.iter().any(|(_, v)| v.is_some()) {
                    let values = [now.left, now.top, now.right, now.bottom];
                    s.keep_effect(*c, CROP, now.cropped(), &SIDES.iter().zip(values).map(|(p, v)| (*p, json!(v))).collect::<Vec<_>>())?;
                }
                if let Some(on) = flip_h {
                    s.keep_effect(*c, FLIP_H, on, &[])?;
                }
                if let Some(on) = flip_v {
                    s.keep_effect(*c, FLIP_V, on, &[])?;
                }
                if let Some(b) = blur {
                    let b = b.clamp(0.0, 100.0);
                    // the edges repeat rather than fading to black
                    s.keep_effect(*c, BLUR, b > 0.0, &[("blurriness", json!(b)), ("repeat_edge", json!(true))])?;
                }
            }
            Ok(())
        })
    }

    /// Puts effect `effect` on clip `clip` with `params` when `on`, or takes it off.
    fn keep_effect(&mut self, clip: u64, effect: &str, on: bool, params: &[(&str, Value)]) -> Result<()> {
        let q = self.session.active_sequence().ok_or(Error::NothingOpen)?;
        let at = q.find_item(ClipId(clip)).and_then(|(_, i)| i.effects.iter().position(|e| e.effect == effect));
        match (on, at) {
            (false, Some(index)) => {
                self.session.execute("effects.remove", json!({"clip": clip, "index": index})).map_err(engine)?;
            }
            (false, None) => {}
            (true, at) => {
                if at.is_none() {
                    self.session.execute("effects.apply", json!({"clips": [clip], "effect": effect})).map_err(engine)?;
                }
                for (param, v) in params {
                    self.session.execute("effects.setParam", json!({"clip": clip, "effect": effect, "param": param, "value": v})).map_err(engine)?;
                }
            }
        }
        Ok(())
    }
}
