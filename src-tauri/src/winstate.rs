//! Window placement that survives restarts: maximized / fullscreen / normal rectangle.
//!
//! The first launch (or the first launch after upgrading from 0.2.2 and older, whose
//! state file is ignored) opens maximized. Afterwards the last state is restored, and
//! the normal rectangle is clamped into the work area of the monitor it overlaps most,
//! so the window is never off-screen after a monitor, resolution or DPI change.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FILE: &str = "window.json";
/// Bumped when the meaning of the file changes; older files are ignored.
pub const FORMAT: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl Rect {
    fn right(&self) -> i64 {
        self.x as i64 + self.w as i64
    }
    fn bottom(&self) -> i64 {
        self.y as i64 + self.h as i64
    }
    fn overlap(&self, o: &Rect) -> i64 {
        let w = self.right().min(o.right()) - (self.x as i64).max(o.x as i64);
        let h = self.bottom().min(o.bottom()) - (self.y as i64).max(o.y as i64);
        if w <= 0 || h <= 0 {
            0
        } else {
            w * h
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindow {
    pub format: u32,
    /// Normal (restored) rectangle in physical pixels: outer position + inner size.
    pub normal: Option<Rect>,
    pub maximized: bool,
    pub fullscreen: bool,
}

impl Default for SavedWindow {
    /// First launch: maximized, no remembered rectangle.
    fn default() -> Self {
        Self { format: FORMAT, normal: None, maximized: true, fullscreen: false }
    }
}

fn path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

pub fn load(dir: &Path) -> SavedWindow {
    std::fs::read(path(dir))
        .ok()
        .and_then(|b| serde_json::from_slice::<SavedWindow>(&b).ok())
        .filter(|s| s.format == FORMAT)
        .map(|mut s| {
            if s.normal.is_some_and(|r| r.w < 200 || r.h < 150 || r.w > 32_000 || r.h > 32_000) {
                s.normal = None;
            }
            s
        })
        .unwrap_or_default()
}

pub fn save(dir: &Path, s: &SavedWindow) {
    let Ok(data) = serde_json::to_vec_pretty(s) else { return };
    let tmp = dir.join(format!("{FILE}.tmp"));
    if std::fs::write(&tmp, data).is_ok() {
        let _ = std::fs::rename(&tmp, path(dir));
    }
}

/// Picks where the normal (restored) window goes.
///
/// * `saved` — remembered rectangle, if any;
/// * `work_areas` — work areas (screen minus taskbar) of all monitors, physical pixels,
///   the primary monitor first;
/// * `default` — size for the first launch (physical, already scaled for the primary
///   monitor), centred on the primary work area;
/// * `min` — minimum inner size (physical).
pub fn place(saved: Option<Rect>, work_areas: &[Rect], default: (u32, u32), min: (u32, u32)) -> Option<Rect> {
    let primary = *work_areas.first()?;
    let (target, wanted) = match saved {
        Some(r) => {
            let best = work_areas.iter().copied().max_by_key(|m| r.overlap(m)).filter(|m| r.overlap(m) > 0);
            (best.unwrap_or(primary), r)
        }
        None => {
            let (w, h) = default;
            let x = primary.x as i64 + (primary.w as i64 - w as i64) / 2;
            let y = primary.y as i64 + (primary.h as i64 - h as i64) / 2;
            (primary, Rect { x: x as i32, y: y as i32, w, h })
        }
    };
    let w = wanted.w.clamp(min.0.min(target.w), target.w.max(1));
    let h = wanted.h.clamp(min.1.min(target.h), target.h.max(1));
    let max_x = target.right() - w as i64;
    let max_y = target.bottom() - h as i64;
    let x = (wanted.x as i64).clamp(target.x as i64, max_x.max(target.x as i64));
    let y = (wanted.y as i64).clamp(target.y as i64, max_y.max(target.y as i64));
    Some(Rect { x: x as i32, y: y as i32, w, h })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FHD: Rect = Rect { x: 0, y: 0, w: 1920, h: 1032 }; // 1080p minus taskbar
    const RIGHT_4K: Rect = Rect { x: 1920, y: 0, w: 3840, h: 2088 };

    #[test]
    fn first_launch_is_maximized_and_centered() {
        let s = SavedWindow::default();
        assert!(s.maximized && !s.fullscreen && s.normal.is_none());
        let r = place(None, &[FHD], (1280, 820), (900, 600)).unwrap();
        assert_eq!(r, Rect { x: 320, y: 106, w: 1280, h: 820 });
    }

    #[test]
    fn off_screen_window_comes_back_to_primary() {
        let gone = Rect { x: 5000, y: 3000, w: 1200, h: 800 };
        let r = place(Some(gone), &[FHD], (1280, 820), (900, 600)).unwrap();
        assert!(r.x >= 0 && r.right() <= 1920 && r.y >= 0 && r.bottom() <= 1032);
        assert_eq!((r.w, r.h), (1200, 800));
    }

    #[test]
    fn partly_visible_window_is_pulled_inside_its_monitor() {
        let half = Rect { x: 1500, y: -200, w: 1000, h: 700 };
        let r = place(Some(half), &[FHD, RIGHT_4K], (1280, 820), (900, 600)).unwrap();
        // overlaps the 1080p monitor more (420x500 vs 580x500? -> 4K side is larger)
        assert!(r.y >= 0);
        let m = if r.x >= 1920 { RIGHT_4K } else { FHD };
        assert!(r.x >= m.x && r.right() <= m.right() && r.bottom() <= m.bottom());
    }

    #[test]
    fn too_big_for_new_monitor_is_shrunk() {
        let huge = Rect { x: 0, y: 0, w: 3800, h: 2000 };
        let r = place(Some(huge), &[FHD], (1280, 820), (900, 600)).unwrap();
        assert_eq!(r, Rect { x: 0, y: 0, w: 1920, h: 1032 });
    }

    #[test]
    fn tiny_monitor_never_breaks_minimum_logic() {
        let small = Rect { x: 0, y: 0, w: 800, h: 560 };
        let r = place(Some(Rect { x: 10, y: 10, w: 1000, h: 700 }), &[small], (1280, 820), (900, 600)).unwrap();
        assert_eq!(r, small);
    }

    #[test]
    fn stays_on_second_monitor() {
        let on4k = Rect { x: 2500, y: 300, w: 1600, h: 1000 };
        assert_eq!(place(Some(on4k), &[FHD, RIGHT_4K], (1280, 820), (900, 600)), Some(on4k));
    }

    #[test]
    fn old_or_broken_files_mean_first_launch() {
        let dir = std::env::temp_dir().join(format!("vv-winstate-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(FILE), br#"{"format":0,"normal":null,"maximized":false,"fullscreen":false}"#).unwrap();
        assert_eq!(load(&dir), SavedWindow::default());
        std::fs::write(dir.join(FILE), b"garbage").unwrap();
        assert_eq!(load(&dir), SavedWindow::default());
        let s = SavedWindow { format: FORMAT, normal: Some(Rect { x: 1, y: 2, w: 1000, h: 700 }), maximized: false, fullscreen: true };
        save(&dir, &s);
        assert_eq!(load(&dir), s);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
