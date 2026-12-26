//! The app button on the Windows taskbar: unread counter and download progress.

use crate::AppState;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Manager};
use vvvion_torrent::model::TorrentStatus;

#[cfg_attr(not(windows), allow(dead_code))]
pub const SIDE: u32 = 32;

/// 3 x 5 digits, one row per 3 bits. The last one is a plus sign.
#[cfg_attr(not(windows), allow(dead_code))]
const GLYPHS: [u16; 11] = [
    0b111_101_101_101_111, 0b010_110_010_010_111, 0b111_001_111_100_111, 0b111_001_111_001_111, 0b101_101_111_001_001, 0b111_100_111_001_111,
    0b111_100_111_101_111, 0b111_001_010_010_010, 0b111_101_111_101_111, 0b111_101_111_001_111, 0b000_010_111_010_000,
];

/// A red circle with a number, as RGBA pixels. Windows shows it at 16 px, so the digits are big.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn badge(count: u32) -> Vec<u8> {
    let side = SIDE as i32;
    let digits: Vec<usize> = match count {
        0..=9 => vec![count as usize],
        10..=99 => vec![(count / 10) as usize, (count % 10) as usize],
        _ => vec![9, 10],
    };
    let scale: i32 = if digits.len() == 1 { 4 } else { 3 };
    let width = digits.len() as i32 * 4 * scale - scale;
    let (left, top) = ((side - width) / 2, (side - 5 * scale) / 2);
    let mut out = vec![0u8; (SIDE * SIDE * 4) as usize];
    for y in 0..side {
        for x in 0..side {
            let (dx, dy) = (x as f32 - 15.5, y as f32 - 15.5);
            let cover = (16.0 - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0);
            let lit = digits.iter().enumerate().any(|(n, digit)| {
                let (gx, gy) = (x - left - n as i32 * 4 * scale, y - top);
                gx >= 0 && gy >= 0 && gx < 3 * scale && gy < 5 * scale
                    && GLYPHS[*digit] >> (14 - (gy / scale * 3 + gx / scale)) & 1 == 1
            });
            let at = ((y * side + x) * 4) as usize;
            out[at..at + 4].copy_from_slice(&if lit { [255, 255, 255, (cover * 255.0) as u8] } else { [214, 51, 65, (cover * 255.0) as u8] });
        }
    }
    out
}

pub fn set_badge(app: &AppHandle, count: u32) {
    let changed = app.state::<AppState>().unread.swap(count, Ordering::SeqCst) != count;
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = changed;
    // Docks that know the Unity launcher protocol: Ubuntu, KDE, Dash to Dock.
    #[cfg(target_os = "linux")]
    if let Some(window) = app.get_window("main").filter(|_| changed) {
        let _ = window.set_badge_count((count > 0).then_some(i64::from(count)));
    }
    #[cfg(windows)]
    if let Some(window) = app.get_window("main").filter(|_| changed) {
        let icon = (count > 0).then(|| tauri::image::Image::new_owned(badge(count), SIDE, SIDE));
        let _ = window.set_overlay_icon(icon);
    }
}

/// Percent of everything that is being downloaded now.
pub fn percent(items: impl Iterator<Item = (u64, u64)>) -> Option<u64> {
    let (done, total) = items.fold((0u64, 0u64), |sum, item| (sum.0.saturating_add(item.0.min(item.1)), sum.1.saturating_add(item.1)));
    (total > 0).then(|| (done as f64 / total as f64 * 100.0) as u64)
}

pub fn watch(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut shown = None;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            // A ready update has no event of its own.
            crate::desk::refresh_tray(&app);
            let state = app.state::<AppState>();
            let wanted = state.settings.lock().taskbar_progress;
            let now = if wanted {
                crate::autoupdate::percent(&app).or_else(|| {
                    let engine = state.engine.get()?;
                    percent(engine.list().into_iter().filter(|item| matches!(item.status, TorrentStatus::Downloading)).map(|item| (item.downloaded_bytes, item.total_bytes)))
                })
            } else {
                None
            };
            if now == shown {
                continue;
            }
            shown = now;
            if let Some(window) = app.get_window("main") {
                let _ = window.set_progress_bar(ProgressBarState {
                    status: Some(if now.is_some() { ProgressBarStatus::Normal } else { ProgressBarStatus::None }),
                    progress: now,
                });
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn badge_is_a_circle_with_white_digits() {
        for count in [1, 7, 42, 500] {
            let pixels = badge(count);
            assert_eq!(pixels.len(), (SIDE * SIDE * 4) as usize);
            assert_eq!(pixels[3], 0, "corners are clear");
            assert!(pixels.chunks(4).filter(|p| p[..3] == [255, 255, 255]).count() > 60, "{count}");
        }
        assert_ne!(badge(100), badge(99));
        assert_eq!(badge(100), badge(5000));
    }

    #[test]
    fn progress_counts_bytes_of_all_downloads() {
        assert_eq!(percent([(50, 100), (0, 100)].into_iter()), Some(25));
        assert_eq!(percent([(0, 0)].into_iter()), None);
        assert_eq!(percent([(300, 200)].into_iter()), Some(100));
    }
}
