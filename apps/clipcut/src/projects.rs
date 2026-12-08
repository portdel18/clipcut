//! The projects home screen: every project in `Documents\ClipCut` and the ones opened from
//! elsewhere, newest first, each with a picture of it; renaming, duplicating, Save As and moving
//! one to the Recycle Bin.
//!
//! Pictures and lengths are kept in the app's data folder (`Project pictures`, named by a hash of
//! the project's path), never beside the user's files. Renaming changes only the `.fcproj` file's
//! name: its folder holds Graphics, Voiceovers, Cut-outs and Proxies the project points at by
//! path, so the folder keeps its name.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tauri::Manager as _;

use crate::editing::{projects_root, safe_name};
use crate::{App, blocking, lock};

/// Projects opened from outside `Documents\ClipCut` that the home screen remembers.
const RECENT_MAX: usize = 30;
/// The folders ClipCut makes beside a project; a project folder holding only these (and the
/// project) goes to the Recycle Bin with it.
const OWN_FOLDERS: [&str; 4] = ["Graphics", "Voiceovers", "Cut-outs", "Proxies"];
/// How wide a project's picture is.
const PICTURE_WIDTH: u32 = 384;

/// A project on the home screen.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCard {
    pub path: String,
    pub name: String,
    /// When it was last saved, seconds since 1970.
    pub modified: u64,
    /// It has a picture (`project_picture` gives it).
    pub picture: bool,
    /// How long it is, seconds, when known.
    pub length: Option<f64>,
    /// The project open now.
    pub open: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Remembered {
    length: Option<f64>,
}

fn data_dir(handle: &tauri::AppHandle) -> Option<PathBuf> {
    handle.path().app_data_dir().ok()
}
fn recent_file(handle: &tauri::AppHandle) -> Option<PathBuf> {
    handle.path().app_config_dir().ok().map(|d| d.join("recent-projects.json"))
}
/// Where project `path`'s picture (`.png`) and length (`.json`) are kept.
fn picture_base(handle: &tauri::AppHandle, path: &Path) -> Option<PathBuf> {
    let key: String = Sha256::digest(path.to_string_lossy().as_bytes()).iter().take(12).map(|b| format!("{b:02x}")).collect();
    data_dir(handle).map(|d| d.join("Project pictures").join(key))
}

fn read_recent(handle: &tauri::AppHandle) -> Vec<String> {
    recent_file(handle)
        .and_then(|f| std::fs::read(f).ok())
        .filter(|b| b.len() < 256 * 1024)
        .and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok())
        .unwrap_or_default()
}
fn write_recent(handle: &tauri::AppHandle, list: &[String]) {
    let Some(f) = recent_file(handle) else { return };
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(f, serde_json::to_vec(list).unwrap_or_default());
}
/// Puts `path` first in the recent list (projects outside `Documents\ClipCut` are found this way).
pub(crate) fn note_recent(handle: &tauri::AppHandle, path: &str) {
    let mut list = read_recent(handle);
    list.retain(|p| p != path);
    list.insert(0, path.to_string());
    list.truncate(RECENT_MAX);
    write_recent(handle, &list);
}
fn forget_recent(handle: &tauri::AppHandle, path: &str) {
    let mut list = read_recent(handle);
    list.retain(|p| p != path);
    write_recent(handle, &list);
}

/// A `.fcproj` file that exists, or an error that says what to do.
fn project_file(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    let is_project = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("fcproj"));
    if !is_project || !p.is_file() {
        return Err("That project is no longer there. It may have been moved or deleted.".into());
    }
    Ok(p)
}

/// Every project: the folders in `Documents\ClipCut` and the recent ones from elsewhere.
fn find_projects(root: &Path, recent: &[String]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    if let Ok(dirs) = std::fs::read_dir(root) {
        for d in dirs.flatten().map(|d| d.path()).filter(|d| d.is_dir()).take(5000) {
            if let Ok(files) = std::fs::read_dir(&d) {
                out.extend(
                    files.flatten().map(|f| f.path()).filter(|f| f.is_file() && f.extension().is_some_and(|e| e.eq_ignore_ascii_case("fcproj"))).take(20),
                );
            }
        }
    }
    for r in recent {
        let p = PathBuf::from(r);
        if p.is_file() && !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

fn card(handle: &tauri::AppHandle, path: &Path, open: Option<&str>) -> ProjectCard {
    let modified = std::fs::metadata(path).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
    let base = picture_base(handle, path);
    let picture = base.as_ref().is_some_and(|b| b.with_extension("png").is_file());
    let length = base
        .and_then(|b| std::fs::read(b.with_extension("json")).ok())
        .and_then(|b| serde_json::from_slice::<Remembered>(&b).ok())
        .and_then(|r| r.length)
        .filter(|l| l.is_finite() && *l >= 0.0);
    let path_text = path.to_string_lossy().into_owned();
    ProjectCard {
        name: path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        open: open == Some(path_text.as_str()),
        path: path_text,
        modified,
        picture,
        length,
    }
}

/// The open project's picture and length, kept for the home screen (a frame a tenth of the way
/// in, so not a black first frame). Nothing happens without a saved project.
pub(crate) fn keep_picture(handle: &tauri::AppHandle) {
    let Some(app) = handle.try_state::<App>() else { return };
    let (path, frame, length) = {
        let s = lock(&app.studio);
        let v = s.timeline();
        let Some(path) = v.project.path.clone().filter(|_| v.has_sequence) else { return };
        let length = v.duration;
        let at = (length * 0.1).clamp(0.0, 3.0);
        (path, s.frame(at, PICTURE_WIDTH), length)
    };
    let Some(base) = picture_base(handle, Path::new(&path)) else { return };
    if let Some(dir) = base.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(f) = frame
        && let Ok(png) = filmcraft_export::encode_png(f.rgba, f.w, f.h)
    {
        let _ = std::fs::write(base.with_extension("png"), png);
    }
    let _ = std::fs::write(base.with_extension("json"), serde_json::to_vec(&Remembered { length: Some(length) }).unwrap_or_default());
}

/// The home screen's projects, newest first (the open one's picture made fresh).
#[tauri::command]
pub async fn list_projects(handle: tauri::AppHandle, app: tauri::State<'_, App>) -> Result<Vec<ProjectCard>, String> {
    let open = lock(&app.studio).timeline().project.path;
    blocking(move || {
        keep_picture(&handle);
        let recent = read_recent(&handle);
        let mut cards: Vec<ProjectCard> = find_projects(&projects_root(&handle), &recent).iter().map(|p| card(&handle, p, open.as_deref())).collect();
        cards.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.name.cmp(&b.name)));
        Ok(cards)
    })
    .await
}

/// Project `path`'s picture, a PNG.
#[tauri::command]
pub async fn project_picture(path: String, handle: tauri::AppHandle) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        let png = picture_base(&handle, Path::new(&path)).map(|b| b.with_extension("png")).ok_or("no picture")?;
        std::fs::read(png).map(tauri::ipc::Response::new).map_err(|_| "no picture".to_string())
    })
    .await
}

/// Renames project `path` to `name` (its file; see the module notes). Returns the new path.
#[tauri::command]
pub async fn rename_project(path: String, name: String, handle: tauri::AppHandle, app: tauri::State<'_, App>) -> Result<String, String> {
    let studio = app.studio.clone();
    blocking(move || {
        let from = project_file(&path)?;
        let name = safe_name(&name);
        let to = from.with_file_name(format!("{name}.fcproj"));
        if to == from {
            return Ok(path);
        }
        if to.exists() {
            return Err(format!("There is already a project called “{name}” in that folder. Pick another name."));
        }
        let to_text = to.to_string_lossy().into_owned();
        let mut s = lock(&studio);
        if s.timeline().project.path.as_deref() == Some(path.as_str()) {
            // the open project: written under its new name, then the old file goes
            s.save_as(&to_text).map_err(|e| format!("The project couldn't be renamed: {e}"))?;
            std::fs::remove_file(&from).map_err(|e| format!("Renamed, but the old file couldn't be removed: {e}"))?;
            crate::editing::remember_project(&handle, &to_text);
        } else {
            std::fs::rename(&from, &to).map_err(|e| format!("The project couldn't be renamed: {e}. Check it isn't open in another program."))?;
        }
        drop(s);
        // its picture and its place in the recent list follow it
        if let (Some(a), Some(b)) = (picture_base(&handle, &from), picture_base(&handle, &to)) {
            for ext in ["png", "json"] {
                let _ = std::fs::rename(a.with_extension(ext), b.with_extension(ext));
            }
        }
        if read_recent(&handle).contains(&path) {
            forget_recent(&handle, &path);
            note_recent(&handle, &to_text);
        }
        Ok(to_text)
    })
    .await
}

/// A copy of project `path` in a folder of its own (`<name> copy`), which then opens nowhere: it
/// shows on the home screen. Returns its path.
#[tauri::command]
pub async fn duplicate_project(path: String, handle: tauri::AppHandle, app: tauri::State<'_, App>) -> Result<String, String> {
    let studio = app.studio.clone();
    blocking(move || {
        let from = project_file(&path)?;
        {
            // the open project: its latest edits go into the copy
            let mut s = lock(&studio);
            let v = s.timeline();
            if v.project.path.as_deref() == Some(path.as_str()) && v.project.dirty {
                s.save().map_err(|e| format!("The project couldn't be saved before copying: {e}"))?;
            }
        }
        let name = from.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Untitled".into());
        let to = crate::editing::new_project_path(&projects_root(&handle), &format!("{name} copy"));
        if let Some(dir) = to.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't make the copy's folder {}: {e}", dir.display()))?;
        }
        std::fs::copy(&from, &to).map_err(|e| format!("The project couldn't be copied: {e}. Check there's space on the drive."))?;
        if let (Some(a), Some(b)) = (picture_base(&handle, &from), picture_base(&handle, &to)) {
            for ext in ["png", "json"] {
                let _ = std::fs::copy(a.with_extension(ext), b.with_extension(ext));
            }
        }
        Ok(to.to_string_lossy().into_owned())
    })
    .await
}

/// Moves project `path` to the Recycle Bin, with its folder when that holds nothing of the
/// person's own (only ClipCut's Graphics, Voiceovers, Cut-outs and Proxies). The open project
/// can't be.
#[tauri::command]
pub async fn delete_project(path: String, handle: tauri::AppHandle, app: tauri::State<'_, App>) -> Result<(), String> {
    if lock(&app.studio).timeline().project.path.as_deref() == Some(path.as_str()) {
        return Err("That project is open. Open another one or start a new one first, then delete it.".into());
    }
    blocking(move || {
        let file = project_file(&path)?;
        let folder = file.parent().map(Path::to_path_buf);
        trash::delete(&file).map_err(|e| format!("The project couldn't be moved to the Recycle Bin: {e}"))?;
        if let Some(dir) = folder.filter(|d| folder_is_clipcuts(d)) {
            let _ = trash::delete(&dir);
        }
        if let Some(b) = picture_base(&handle, &file) {
            for ext in ["png", "json"] {
                let _ = std::fs::remove_file(b.with_extension(ext));
            }
        }
        forget_recent(&handle, &path);
        Ok(())
    })
    .await
}

/// Whether folder `dir` holds only what ClipCut made beside a project (no other project, none of
/// the person's own files).
fn folder_is_clipcuts(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.flatten().all(|e| {
        let name = e.file_name().to_string_lossy().into_owned();
        let is_dir = e.path().is_dir();
        (is_dir && OWN_FOLDERS.contains(&name.as_str())) || (!is_dir && (name.ends_with(".fcproj.bak") || name.ends_with(".fcproj.autosave")))
    })
}

/// Save As: the Save dialog, then the open project is saved there and stays open there.
#[tauri::command]
pub async fn save_project_as(handle: tauri::AppHandle, app: tauri::State<'_, App>) -> Result<Option<clipcut_core::ProjectView>, String> {
    use tauri_plugin_dialog::DialogExt as _;
    let studio = app.studio.clone();
    let name = lock(&studio).timeline().project.name;
    let root = projects_root(&handle);
    blocking(move || {
        let mut d = handle
            .dialog()
            .file()
            .set_title("Save the project as")
            .set_file_name(format!("{}.fcproj", safe_name(&name)))
            .add_filter("ClipCut project", &["fcproj"]);
        if root.is_dir() {
            d = d.set_directory(&root);
        }
        let Some(path) = d.blocking_save_file().and_then(|p| p.into_path().ok()) else { return Ok(None) };
        let path = if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("fcproj")) { path } else { path.with_extension("fcproj") };
        let text = path.to_string_lossy().into_owned();
        let mut s = lock(&studio);
        s.save_as(&text).map_err(|e| format!("The project couldn't be saved there: {e}"))?;
        crate::editing::remember_project(&handle, &text);
        note_recent(&handle, &text);
        Ok(Some(s.timeline().project))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_are_found_in_their_folders_and_from_the_recent_list() {
        let root = std::env::temp_dir().join(format!("clipcut-projects-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let a = root.join("Interview").join("Interview.fcproj");
        let b = root.join("Trailer").join("Trailer.fcproj");
        for p in [&a, &b] {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, b"{}").unwrap();
        }
        // not a project, and a folder with nothing in it
        std::fs::write(root.join("Interview").join("notes.txt"), b"x").unwrap();
        std::fs::create_dir_all(root.join("Empty")).unwrap();
        let elsewhere = std::env::temp_dir().join(format!("clipcut-elsewhere-{}.fcproj", std::process::id()));
        std::fs::write(&elsewhere, b"{}").unwrap();
        let recent = vec![elsewhere.to_string_lossy().into_owned(), a.to_string_lossy().into_owned(), "/gone/away.fcproj".to_string()];
        let mut found = find_projects(&root, &recent);
        found.sort();
        let mut want = vec![a.clone(), b.clone(), elsewhere.clone()];
        want.sort();
        assert_eq!(found, want);

        // a folder with only ClipCut's own folders goes with its project; one with anything else stays
        std::fs::create_dir_all(root.join("Trailer").join("Graphics")).unwrap();
        std::fs::remove_file(&b).unwrap();
        assert!(folder_is_clipcuts(&root.join("Trailer")));
        std::fs::remove_file(&a).unwrap();
        assert!(!folder_is_clipcuts(&root.join("Interview")), "notes.txt is the person's own");
        assert!(project_file(&a.to_string_lossy()).is_err());
        assert!(project_file(&root.join("Interview").join("notes.txt").to_string_lossy()).is_err());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_file(&elsewhere);
    }
}
