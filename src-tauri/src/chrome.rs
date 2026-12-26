//! Window chrome: custom title bar, maximize / fullscreen state, and window placement
//! persistence (see `winstate`).

use crate::winstate::{self, Rect as WRect, SavedWindow};
use crate::AppState;
use parking_lot::Mutex;
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Window};

/// Height of the header of the window (logical px): the section, the search, the talk, the profile and the buttons.
pub const TITLEBAR_H: f64 = 44.0;
pub const DEFAULT_SIZE: (f64, f64) = (1280.0, 820.0);
pub const MIN_SIZE: (f64, f64) = (900.0, 600.0);

#[derive(Default)]
pub struct Chrome {
    saved: Mutex<SavedWindow>,
    last_write: Mutex<Option<Instant>>,
    /// Fullscreen from the last session, applied on the first show (tray start).
    fullscreen_on_show: Mutex<bool>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub maximized: bool,
    pub fullscreen: bool,
    pub focused: bool,
    pub compact: bool,
    /// Compact for lack of room: the button of the menu has nothing to switch.
    pub narrow: bool,
    pub theme: String,
}

pub fn narrow(window: &Window) -> bool {
    window.inner_size().ok().zip(window.scale_factor().ok()).is_some_and(|(size, scale)| crate::narrow(size.to_logical::<f64>(scale).width))
}

pub fn info(app: &AppHandle) -> WindowInfo {
    let state = app.state::<AppState>();
    let mut theme = state.settings.lock().theme.clone();
    if theme == "system" {
        // "Как на сайте": the colors of the system only until the site has told its own.
        theme = state.site_theme.lock().clone().unwrap_or(theme);
    }
    let chosen = state.settings.lock().sidebar_compact;
    match app.get_window("main") {
        Some(w) => WindowInfo {
            compact: chosen || narrow(&w),
            narrow: narrow(&w),
            maximized: w.is_maximized().unwrap_or(false),
            fullscreen: w.is_fullscreen().unwrap_or(false),
            focused: w.is_focused().unwrap_or(false),
            theme,
        },
        None => WindowInfo { maximized: false, fullscreen: false, focused: false, compact: chosen, narrow: false, theme },
    }
}

pub fn is_fullscreen(app: &AppHandle) -> bool {
    app.get_window("main").and_then(|w| w.is_fullscreen().ok()).unwrap_or(false)
}

/// Tells the title bar and the shell about maximize / fullscreen / focus.
pub fn broadcast(app: &AppHandle) {
    let i = info(app);
    let _ = app.emit_to("titlebar", "window-state", &i);
    let _ = app.emit_to("shell", "window-state", &i);
}

fn work_areas(w: &Window) -> Vec<WRect> {
    let mut v: Vec<WRect> = Vec::new();
    let primary = w.primary_monitor().ok().flatten();
    let mut push = |m: &tauri::Monitor| {
        let a = m.work_area();
        let r = WRect { x: a.position.x, y: a.position.y, w: a.size.width, h: a.size.height };
        if !v.contains(&r) {
            v.push(r);
        }
    };
    if let Some(p) = &primary {
        push(p);
    }
    for m in w.available_monitors().unwrap_or_default() {
        push(&m);
    }
    v
}

/// Applies the remembered (or first-launch) placement to the still hidden window.
pub fn restore(app: &AppHandle, w: &Window) {
    let chrome = app.state::<Chrome>();
    let dir = app.state::<AppState>().data_dir.clone();
    let saved = winstate::load(&dir);
    let scale = w.primary_monitor().ok().flatten().map(|m| m.scale_factor()).unwrap_or(1.0);
    let def = ((DEFAULT_SIZE.0 * scale) as u32, (DEFAULT_SIZE.1 * scale) as u32);
    let min = ((MIN_SIZE.0 * scale) as u32, (MIN_SIZE.1 * scale) as u32);
    if let Some(r) = winstate::place(saved.normal, &work_areas(w), def, min) {
        let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
        let _ = w.set_size(PhysicalSize::new(r.w, r.h));
    }
    if saved.maximized || saved.fullscreen {
        // on a hidden window this only sets the flag; Windows shows it maximized
        let _ = w.maximize();
    }
    *chrome.fullscreen_on_show.lock() = saved.fullscreen;
    *chrome.saved.lock() = saved;
}

/// Called after the window became visible (startup or from the tray).
pub fn after_show(app: &AppHandle) {
    let chrome = app.state::<Chrome>();
    let fs = std::mem::take(&mut *chrome.fullscreen_on_show.lock());
    if fs {
        set_fullscreen(app, true);
    }
}

/// Tracks the normal rectangle and the maximized / fullscreen flags.
pub fn track(app: &AppHandle, persist_now: bool) {
    let Some(w) = app.get_window("main") else { return };
    let chrome = app.state::<Chrome>();
    let visible = w.is_visible().unwrap_or(false);
    let minimized = w.is_minimized().unwrap_or(false);
    if !visible || minimized {
        if persist_now {
            write(app);
        }
        return;
    }
    let maximized = w.is_maximized().unwrap_or(false);
    let fullscreen = w.is_fullscreen().unwrap_or(false);
    {
        let mut s = chrome.saved.lock();
        s.maximized = maximized;
        s.fullscreen = fullscreen;
        if !maximized && !fullscreen {
            if let (Ok(p), Ok(sz)) = (w.outer_position(), w.inner_size()) {
                s.normal = Some(WRect { x: p.x, y: p.y, w: sz.width, h: sz.height });
            }
        }
    }
    let due = chrome.last_write.lock().is_none_or(|t| t.elapsed() > Duration::from_secs(2));
    if persist_now || due {
        write(app);
    }
}

pub fn write(app: &AppHandle) {
    let chrome = app.state::<Chrome>();
    let dir = app.state::<AppState>().data_dir.clone();
    let s = chrome.saved.lock().clone();
    winstate::save(&dir, &s);
    *chrome.last_write.lock() = Some(Instant::now());
}

pub fn set_fullscreen(app: &AppHandle, on: bool) {
    let Some(w) = app.get_window("main") else { return };
    if w.is_fullscreen().unwrap_or(false) == on {
        return;
    }
    let _ = w.set_fullscreen(on);
    crate::layout(app);
    broadcast(app);
    track(app, true);
}

pub fn toggle_fullscreen(app: &AppHandle) {
    let on = !is_fullscreen(app);
    set_fullscreen(app, on);
}

/// Title bar / shell actions.
pub fn control(app: &AppHandle, action: &str) -> Result<(), String> {
    let w = app.get_window("main").ok_or("нет окна")?;
    match action {
        "minimize" => w.minimize().map_err(|e| e.to_string())?,
        "toggleMaximize" => {
            if w.is_fullscreen().unwrap_or(false) {
                set_fullscreen(app, false);
            } else if w.is_maximized().unwrap_or(false) {
                w.unmaximize().map_err(|e| e.to_string())?;
            } else {
                w.maximize().map_err(|e| e.to_string())?;
            }
        }
        "toggleFullscreen" => toggle_fullscreen(app),
        "exitFullscreen" => set_fullscreen(app, false),
        // goes through CloseRequested: hides to the tray or quits, per settings
        "close" => w.close().map_err(|e| e.to_string())?,
        _ => return Err("неизвестное действие".into()),
    }
    Ok(())
}
