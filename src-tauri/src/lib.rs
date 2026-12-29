//! VVVion Space Desktop: one window, two webviews.
//!
//! * `shell` — the trusted local UI (sidebar, VVVion Torrents, downloads, settings),
//!   bundled into the app. Only it can call the privileged commands.
//! * `titlebar` — the custom window caption (drag, minimize / maximize / close,
//!   fullscreen), same local bundle, window controls only.
//! * `site`  — https://vvvion.space itself, with the user's normal cookie session.
//!   It gets NO privileged commands: only `site_bridge`, a tiny allow-list
//!   (shortcuts, media state, "open this .torrent in VVVion Torrents").

mod app_settings;
mod autoupdate;
mod chrome;
mod commands;
mod desk;
#[cfg(target_os = "linux")]
mod peer;
mod downloads;
#[cfg_attr(not(windows), allow(dead_code))]
mod legacy;
mod nav;
mod taskbar;
mod vpn;
mod winstate;
mod wire;
#[cfg(windows)]
mod jump_list;
#[cfg(windows)]
mod windows_webview;
#[cfg(target_os = "linux")]
mod linux_view;

use app_settings::AppSettings;
use downloads::Downloads;
use nav::{NavDecision, OpenRequest};
use parking_lot::Mutex;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{DownloadEvent, NewWindowResponse, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, RunEvent, WebviewUrl, WindowEvent};
#[cfg(not(target_os = "linux"))]
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use vvvion_torrent::Engine;

const SIDEBAR_WIDE: f64 = 216.0;
const SIDEBAR_COMPACT: f64 = 64.0;
/// In a window narrower than this the site needs the room more than the names of the sections do.
const SIDEBAR_ROOM: f64 = 1040.0;

/// There is no room for the names of the sections, whatever the person has chosen.
pub fn narrow(width: f64) -> bool {
    width < SIDEBAR_ROOM
}
/// Only icons in the side menu, by choice or for lack of room.
fn compact(chosen: bool, width: f64) -> bool {
    chosen || narrow(width)
}
fn sidebar_width(chosen: bool, width: f64) -> f64 {
    if compact(chosen, width) { SIDEBAR_COMPACT } else { SIDEBAR_WIDE }
}

/// Script injected into vvvion.space pages (main frame only). It never reads cookies
/// or page data; it only forwards a few user gestures to the desktop shell.
const SITE_INIT_JS: &str = include_str!("site-init.js");

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    pub playing: bool,
    pub title: String,
    pub artist: String,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub settings: Mutex<AppSettings>,
    pub engine: tokio::sync::OnceCell<Arc<Engine>>,
    pub vpn: tokio::sync::OnceCell<tokio::sync::Mutex<vpn::Service>>,
    pub(crate) vpn_account_request: Mutex<vpn::account::SyncRequest>,
    pub vpn_import: Mutex<Option<(String, Option<String>)>>,
    pub engine_error: Mutex<Option<String>>,
    pub downloads: Downloads,
    pub pending: Mutex<Vec<OpenRequest>>,
    pub shell_ready: AtomicBool,
    /// "site" while a site section is shown, "native" for torrents/downloads/settings.
    pub mode: Mutex<String>,
    pub media: Mutex<MediaState>,
    pub site_theme: Mutex<Option<String>>,
    pub quitting: AtomicBool,
    pub tray_hint_shown: AtomicBool,
    /// A page of the site has started at least once in this session.
    pub site_seen: AtomicBool,
    pub unread: std::sync::atomic::AtomicU32,
}

impl AppState {
    pub fn save_settings(&self) {
        let s = self.settings.lock();
        if let Err(e) = s.save(&self.data_dir) {
            tracing::warn!("cannot save settings: {e:#}");
        }
    }
}

pub fn default_downloads_dir() -> PathBuf {
    dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("VVVion")
}

/// Positions the two webviews. The site webview is never hidden (so music keeps
/// playing); native panels are drawn by the shell webview on top of it.
pub fn layout(app: &AppHandle) {
    let Some(win) = app.get_window("main") else { return };
    let (Ok(size), Ok(scale)) = (win.inner_size(), win.scale_factor()) else { return };
    let size = size.to_logical::<f64>(scale);
    let state = app.state::<AppState>();
    let native = state.mode.lock().as_str() == "native";
    let sidebar = sidebar_width(state.settings.lock().sidebar_compact, size.width);
    // fullscreen hides the title bar; otherwise everything starts below it
    let top = if win.is_fullscreen().unwrap_or(false) { 0.0 } else { chrome::TITLEBAR_H };
    #[cfg(target_os = "linux")]
    linux_view::layout(&win, linux_view::Shape { native, sidebar: sidebar as i32, top: top as i32 });
    if cfg!(target_os = "linux") {
        return;
    }
    let body = (size.height - top).max(1.0);
    if let Some(bar) = app.get_webview("titlebar") {
        if top > 0.0 {
            let _ = bar.set_bounds(Rect {
                position: LogicalPosition::new(0.0, 0.0).into(),
                size: LogicalSize::new(size.width.max(1.0), top).into(),
            });
            let _ = bar.show();
        } else {
            let _ = bar.hide();
        }
    }
    if let Some(site) = app.get_webview("site") {
        let _ = site.set_bounds(Rect {
            position: LogicalPosition::new(sidebar, top).into(),
            size: LogicalSize::new((size.width - sidebar).max(1.0), body).into(),
        });
    }
    if let Some(shell) = app.get_webview("shell") {
        let w = if native { size.width } else { sidebar };
        let _ = shell.set_bounds(Rect {
            position: LogicalPosition::new(0.0, top).into(),
            size: LogicalSize::new(w.max(1.0), body).into(),
        });
        if native {
            let _ = shell.set_focus();
        }
    }
}

pub fn set_mode(app: &AppHandle, mode: &str) {
    let state = app.state::<AppState>();
    *state.mode.lock() = if mode == "native" { "native".into() } else { "site".into() };
    layout(app);
    let _ = app.emit_to("shell", "mode-changed", mode);
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        chrome::after_show(app);
    }
}

/// Routes an "open" request (magnet / .torrent / vvvion:// path) to the shell UI.
pub fn handle_open(app: &AppHandle, req: OpenRequest) {
    let state = app.state::<AppState>();
    {
        let mut pending = state.pending.lock();
        if !state.shell_ready.load(Ordering::SeqCst) {
            pending.push(req);
            return;
        }
    }
    show_main(app);
    match req {
        OpenRequest::Magnet(m) => {
            set_mode(app, "native");
            let _ = app.emit_to("shell", "open-magnet", m);
        }
        OpenRequest::TorrentFile(p) => {
            set_mode(app, "native");
            let _ = app.emit_to("shell", "open-torrent-file", p);
        }
        OpenRequest::VpnImport(import) => {
            *state.vpn_import.lock() = Some((import.url, import.name));
            set_mode(app, "native");
            let _ = app.emit_to("shell", "show-panel", "vpn");
            let _ = app.emit_to("shell", "vpn-import", ());
        }
        OpenRequest::SitePath(p) => commands::open_path(app, &p),
        OpenRequest::Ask => commands::ask(app),
        OpenRequest::Panel(panel) => {
            set_mode(app, "native");
            let _ = app.emit_to("shell", "show-panel", panel);
        }
    }
}

/// Where a click on a notification leads.
#[derive(Clone, Debug)]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub(crate) enum Open {
    Main,
    Site(String),
    Panel(&'static str),
}

pub(crate) fn notify(app: &AppHandle, title: &str, body: &str) {
    notify_open(app, title, body, Open::Main);
}

pub(crate) fn notify_open(app: &AppHandle, title: &str, body: &str, open: Open) {
    #[cfg(windows)]
    {
        let target = app.clone();
        let shown = tauri_winrt_notification::Toast::new(&app.config().identifier)
            .title(title)
            .text1(body)
            .on_activated(move |_| {
                let (app, open) = (target.clone(), open.clone());
                let _ = target.run_on_main_thread(move || follow(&app, open));
                Ok(())
            })
            .show();
        match shown {
            Ok(()) => return,
            Err(error) => tracing::warn!("notification: {error}"),
        }
    }
    #[cfg(target_os = "linux")]
    {
        let (app, title) = (app.clone(), title.to_owned());
        // The text of a notification is markup on Linux.
        let body = body.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        // The answer comes when the person clicks or the notification goes away.
        std::thread::spawn(move || {
            let shown = notify_rust::Notification::new()
                .appname("VVVion Space")
                .icon("vvvion-space-desktop")
                .hint(notify_rust::Hint::DesktopEntry("VVVion Space".into()))
                .summary(&title)
                .body(&body)
                .action("default", "Открыть")
                .show();
            match shown {
                Ok(handle) => handle.wait_for_action(|action| {
                    if action == "default" {
                        let target = app.clone();
                        let _ = app.run_on_main_thread(move || follow(&target, open));
                    }
                }),
                Err(error) => tracing::warn!("notification: {error}"),
            }
        });
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = open;
    #[cfg(not(target_os = "linux"))]
    let _ = app.notification().builder().title(title).body(body).show();
}

#[cfg(any(windows, target_os = "linux"))]
fn follow(app: &AppHandle, open: Open) {
    show_main(app);
    match open {
        Open::Main => {}
        Open::Site(path) => commands::open_path(app, &path),
        Open::Panel(panel) => {
            set_mode(app, "native");
            let _ = app.emit_to("shell", "show-panel", panel);
        }
    }
}

pub(crate) fn open_updates(app: &AppHandle) {
    show_main(app);
    set_mode(app, "native");
    let _ = app.emit_to("shell", "show-panel", "updates");
}

fn tray_action(app: &AppHandle, action: &str) -> Result<(), String> {
    if !matches!(action, "media-toggle" | "media-next" | "media-prev") {
        if let Some(window) = app.get_webview_window("tray") {
            let _ = window.hide();
        }
    }
    match action {
        "hide" => {}
        "open" => show_main(app),
        "ask" => {
            show_main(app);
            commands::ask(app);
        }
        "messages" => {
            show_main(app);
            commands::open_path(app, "/?place=chat");
        }
        "vpn" | "torrents" | "downloads" | "settings" => {
            show_main(app);
            set_mode(app, "native");
            let _ = app.emit_to("shell", "show-panel", action);
        }
        "updates" => open_updates(app),
        "fullscreen" => {
            show_main(app);
            chrome::toggle_fullscreen(app);
        }
        "media-toggle" => commands::media_action(app, "toggle"),
        "media-next" => commands::media_action(app, "nexttrack"),
        "media-prev" => commands::media_action(app, "previoustrack"),
        "quit" => quit(app),
        _ => return Err("Неизвестное действие трея".into()),
    }
    Ok(())
}

#[cfg(windows)]
const TRAY_WIDTH: f64 = 320.0;
#[cfg(windows)]
const TRAY_HEIGHT: f64 = 446.0;

#[cfg(windows)]
fn build_tray_popup(app: &AppHandle) -> tauri::Result<()> {
    let popup = tauri::WebviewWindowBuilder::new(app, "tray", WebviewUrl::App("tray.html".into()))
        .initialization_script("Object.freeze(Object.prototype);")
        .on_navigation(|url| {
            matches!(url.scheme(), "tauri" | wire::SCHEME)
            || url.host_str() == Some("vvmedia.localhost")
                || url.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions) && url.host_str() == Some("localhost"))
        })
        .title("Меню VVVion Space")
        .inner_size(TRAY_WIDTH, TRAY_HEIGHT)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .build()?;
    let window = popup.clone();
    popup.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => { let _ = window.hide(); }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = window.hide();
        }
        _ => {}
    });
    Ok(())
}

#[cfg(windows)]
fn show_tray_popup(app: &AppHandle, position: tauri::PhysicalPosition<f64>) {
    let Some(window) = app.get_webview_window("tray") else { return };
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    if let Ok(Some(monitor)) = window.monitor_from_point(position.x, position.y) {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let width = (TRAY_WIDTH * scale).round() as i32;
        let height = (TRAY_HEIGHT * scale).round() as i32;
        let x = (position.x as i32 - width / 2).clamp(
            area.position.x, (area.position.x + area.size.width as i32 - width).max(area.position.x),
        );
        let above = position.y as i32 - height - 8;
        let y = if above < area.position.y { position.y as i32 + 8 } else { above };
        let y = y.clamp(
            area.position.y, (area.position.y + area.size.height as i32 - height).max(area.position.y),
        );
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
    let _ = window.show();
    let _ = window.set_focus();
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let row = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    // The same rows in the same order as in the window of the tray on Windows (src/tray.tsx).
    let open = row("open", "Открыть VVVion Space")?;
    let track = MenuItem::with_id(app, "track", "Музыка не играет", false, None::<&str>)?;
    let (play, next, prev) = (row("media-toggle", "Играть")?, row("media-next", "Следующий трек")?, row("media-prev", "Предыдущий трек")?);
    let (ask, messages) = (row("ask", "Новый вопрос")?, row("messages", "Сообщения")?);
    let (vpn_item, torrents, downloads) = (row("vpn", "Connect")?, row("torrents", "Торренты")?, row("downloads", "Загрузки")?);
    let (settings, updates, quit_item) = (row("settings", "Настройки")?, row("updates", "Обновления")?, row("quit", "Выйти")?);
    let line = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[
        &open, &line()?, &track, &play, &next, &prev, &line()?, &ask, &messages, &vpn_item, &torrents, &downloads, &line()?, &settings, &updates, &quit_item,
    ])?;
    #[cfg(windows)]
    let popup_ready = build_tray_popup(app).map_err(|e| tracing::warn!("tray popup: {e}")).is_ok();
    #[cfg(not(windows))]
    let popup_ready = false;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("VVVion Space")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let _ = tray_action(app, event.id().as_ref());
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => {
                if let Some(window) = tray.app_handle().get_webview_window("tray") {
                    let _ = window.hide();
                }
                show_main(tray.app_handle());
            }
            #[cfg(windows)]
            TrayIconEvent::Click { button: MouseButton::Right, button_state: MouseButtonState::Up, position, .. } => {
                show_tray_popup(tray.app_handle(), position);
            }
            _ => {}
        });
    if !popup_ready {
        tray = tray.menu(&menu);
    }
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    if !popup_ready {
        desk::keep_rows(app, desk::TrayRows { messages, track, play, next, prev, vpn: vpn_item, updates });
    }
    Ok(())
}

/// Full exit: stop the torrent engine cleanly (saves resume data) and quit.
pub fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    state.save_settings();
    chrome::track(app, true);
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        #[cfg(target_os = "linux")]
        peer::close();
        vpn::commands::shutdown(&app2).await;
        if autoupdate::automatic_enabled(&app2) && autoupdate::has_ready(&app2) {
            notify(
                &app2,
                "Обновление скачано",
                "При выходе оно не ставится. Откройте приложение и нажмите «Перезапустить».",
            );
        }
        autoupdate::wait_for_install(&app2).await;
        let st = app2.state::<AppState>();
        if let Some(engine) = st.engine.get() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(6), engine.shutdown()).await;
        }
        app2.exit(0);
    });
}

/// Linux: the web engine has no WebRTC, so a small program next to this one carries the sound and the picture of a call.
fn own_calls() -> bool {
    #[cfg(target_os = "linux")]
    return peer::program().is_some();
    #[cfg(not(target_os = "linux"))]
    false
}

fn site_webview(app: &AppHandle, url: url::Url) -> WebviewBuilder<tauri::Wry> {
    let nav_app = app.clone();
    let win_app = app.clone();
    let dl_app = app.clone();
    WebviewBuilder::new("site", WebviewUrl::External(url))
        .initialization_script(SITE_INIT_JS.replace("__VV_DESKTOP_VERSION__", &app.package_info().version.to_string()).replace("__VV_DESKTOP_PLATFORM__", std::env::consts::OS).replace("__VV_DESKTOP_PEER__", if own_calls() { "1" } else { "" }))
        .zoom_hotkeys_enabled(true)
        .disable_drag_drop_handler() // the site handles its own drag & drop uploads
        .on_navigation(move |url| match nav::decide(url) {
            NavDecision::Allow => true,
            NavDecision::External(u) => {
                if nav::external_open_allowed() {
                    let _ = nav_app.opener().open_url(u.as_str(), None::<&str>);
                }
                false
            }
            NavDecision::Magnet(m) => {
                handle_open(&nav_app, OpenRequest::Magnet(m));
                false
            }
            NavDecision::Deny => false,
        })
        .on_new_window(move |url, _features| {
            match nav::decide(&url) {
                // Site and sign-in hosts stay inside the site webview. window.open
                // during OAuth would otherwise lose the return path in an external browser.
                NavDecision::Allow if nav::is_site_file(&url) => open_viewer(&win_app, url),
                NavDecision::Allow => {
                    if let Some(site) = win_app.get_webview("site") {
                        let _ = site.navigate(url);
                    }
                }
                NavDecision::External(u) => {
                    if nav::external_open_allowed() {
                        let _ = win_app.opener().open_url(u.as_str(), None::<&str>);
                    }
                }
                NavDecision::Magnet(m) => handle_open(&win_app, OpenRequest::Magnet(m)),
                NavDecision::Deny => {}
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_wv, event| {
            let state = dl_app.state::<AppState>();
            match event {
                DownloadEvent::Requested { url, destination } => {
                    let dir = {
                        let s = state.settings.lock();
                        if s.downloads_dir.as_os_str().is_empty() { default_downloads_dir() } else { s.downloads_dir.clone() }
                    };
                    if std::fs::create_dir_all(&dir).is_err() {
                        return false;
                    }
                    let suggested = destination
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .or_else(|| url.path_segments().and_then(|mut s| s.next_back().map(|x| x.to_string())))
                        .unwrap_or_else(|| "download".into());
                    let Some(target) = state.downloads.start(url.as_str(), &dir, &suggested) else {
                        return false;
                    };
                    *destination = target;
                    let _ = dl_app.emit_to("shell", "downloads-changed", ());
                    true
                }
                DownloadEvent::Finished { url, path, success } => {
                    if let Some(item) = state.downloads.finish(url.as_str(), path, success) {
                        // A .torrent downloaded from the site opens in VVVion Torrents (preview
                        // dialog; nothing starts until the user confirms).
                        if success && item.path.extension().is_some_and(|e| e.eq_ignore_ascii_case("torrent")) {
                            handle_open(&dl_app, OpenRequest::TorrentFile(item.path.clone()));
                        }
                        if state.settings.lock().notify_downloads {
                            if success {
                                notify_open(&dl_app, "Файл скачан", &item.file_name, Open::Panel("downloads"));
                            } else {
                                notify_open(&dl_app, "Загрузка не удалась", &item.file_name, Open::Panel("downloads"));
                            }
                        }
                    }
                    let _ = dl_app.emit_to("shell", "downloads-changed", ());
                    true
                }
                _ => true,
            }
        })
}

/// A PDF or a picture opened "in a new tab": a window of its own with the same sign-in.
/// It has no access to the app: no capability names it.
fn open_viewer(app: &AppHandle, url: url::Url) {
    static NUMBER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let app = app.clone();
    // A window cannot be made from inside the callback of another webview.
    tauri::async_runtime::spawn(async move {
        let label = format!("viewer-{}", NUMBER.fetch_add(1, Ordering::SeqCst));
        let made = tauri::WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
            .title("Просмотр — VVVion Space")
            .inner_size(1000.0, 780.0)
            .on_navigation(|url| nav::is_site(url) || url.scheme() == "blob" || url.as_str() == "about:blank")
            .build();
        if let Err(error) = made {
            tracing::warn!("viewer: {error}");
        }
    });
}

/// Started without the internet (or before it came up), the site showed an error page until
/// someone pressed "Обновить". Try again until the first page answers.
fn revive_site(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let mut wait = 25;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
            if state.site_seen.load(Ordering::SeqCst) || state.quitting.load(Ordering::SeqCst) {
                return;
            }
            let path = state.settings.lock().last_path.clone();
            if let (Some(site), Ok(url)) = (app.get_webview("site"), format!("{}{path}", nav::SITE_ORIGIN).parse()) {
                let _ = site.navigate(url);
            }
            wait = (wait * 2).min(60);
        }
    });
}

fn local_webview(label: &str, page: &str) -> WebviewBuilder<tauri::Wry> {
    WebviewBuilder::new(label, WebviewUrl::App(page.into()))
        .initialization_script("Object.freeze(Object.prototype);")
        .on_navigation(|url| {
        // the bundled UI only; dev server only in debug builds
        matches!(url.scheme(), "tauri" | wire::SCHEME)
            || url.host_str() == Some("vvmedia.localhost")
            || url.host_str() == Some("tauri.localhost")
            || (cfg!(debug_assertions) && url.host_str() == Some("localhost"))
    })
}

fn start_engine(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let data = state.data_dir.join("torrents");
        let dl = dirs::download_dir().or_else(dirs::home_dir).unwrap_or_else(std::env::temp_dir).join("VVVion Torrents");
        match Engine::start(data, dl).await {
            Ok((engine, mut rx)) => {
                let _ = state.engine.set(engine.clone());
                let _ = app.emit_to("shell", "engine-ready", ());
                while let Some(ev) = rx.recv().await {
                    let settings = engine.settings();
                    match &ev {
                        vvvion_torrent::model::EngineEvent::Completed { name, .. } => {
                            if settings.notify_on_complete {
                                notify_open(&app, "Загрузка завершена", name, Open::Panel("torrents"));
                            }
                        }
                        vvvion_torrent::model::EngineEvent::Error { name, message, .. } => {
                            notify_open(&app, "Ошибка торрента", &format!("{name}: {message}"), Open::Panel("torrents"));
                        }
                    }
                    let _ = app.emit_to("shell", "torrent-event", &ev);
                }
            }
            Err(e) => {
                tracing::error!("torrent engine failed: {e:#}");
                *state.engine_error.lock() = Some(format!("{e:#}"));
                let _ = app.emit_to("shell", "engine-error", format!("{e:#}"));
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if std::env::args().any(|arg| arg == "--restore-proxy") {
        // No window, no Tauri. Used by the installers before an update and a removal.
        std::process::exit(vpn::restore_for_uninstall());
    }
    tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn,vvvion=info".into()))
        .init();

    let builder = tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(wire::SCHEME, wire::serve)
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let reqs = nav::parse_args(argv);
            if reqs.is_empty() {
                show_main(app);
            }
            for r in reqs {
                handle_open(app, r);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if shortcut.mods != Modifiers::empty() {
                        commands::quick_ask(app);
                        return;
                    }
                    match shortcut.key {
                        Code::MediaPlayPause => commands::media_action(app, "toggle"),
                        Code::MediaTrackNext => commands::media_action(app, "nexttrack"),
                        Code::MediaTrackPrevious => commands::media_action(app, "previoustrack"),
                        _ => {}
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            commands::site_bridge,
            wire::wire_session,
            wire::wire_call,
            wire::wire_bytes,
            wire::wire_send,
            wire::wire_form,
            wire::wire_stream,
            wire::wire_cancel,
            wire::wire_door,
            wire::wire_leave,
            wire::wire_save,
            wire::wire_proof,
            wire::wire_open,
            wire::wire_page,
            wire::wire_ring,
            commands::shell_ready,
            vpn::commands::vpn_list,
            vpn::commands::vpn_account_status,
            vpn::commands::vpn_sync_account,
            vpn::commands::vpn_preview,
            vpn::commands::vpn_import,
            vpn::commands::vpn_refresh,
            vpn::commands::vpn_remove,
            vpn::commands::vpn_rename,
            vpn::commands::vpn_usage_reset,
            vpn::commands::vpn_connect,
            vpn::commands::vpn_disconnect,
            vpn::commands::vpn_select,
            vpn::commands::vpn_snapshot,
            vpn::commands::vpn_check_latency,
            vpn::commands::vpn_close_connection,
            vpn::commands::vpn_settings,
            vpn::commands::vpn_save_settings,
            vpn::commands::vpn_diagnostics,
            commands::app_info,
            commands::app_settings_get,
            commands::app_settings_set,
            commands::app_check_update,
            commands::app_install_update,
            commands::app_update_ready,
            commands::app_update_progress,
            commands::tray_action,
            commands::app_quit,
            commands::app_pick_folder,
            commands::site_go,
            commands::set_view_mode,
            commands::window_control,
            commands::window_state,
            commands::media_control,
            commands::media_state,
            desk::header_action,
            desk::site_bars,
            desk::site_call,
            desk::tray_state,
            commands::downloads_list,
            commands::downloads_open,
            commands::downloads_reveal,
            commands::downloads_clear,
            commands::torrent_engine_status,
            commands::torrent_preview_magnet,
            commands::torrent_preview_file,
            commands::torrent_pick_file,
            commands::torrent_add,
            commands::torrent_list,
            commands::torrent_summary,
            commands::torrent_details,
            commands::torrent_pause,
            commands::torrent_resume,
            commands::torrent_remove,
            commands::torrent_recheck,
            commands::torrent_set_files,
            commands::torrent_move,
            commands::torrent_set_seeding,
            commands::torrent_open_folder,
            commands::torrent_settings_get,
            commands::torrent_settings_set,
            commands::torrent_history,
            commands::torrent_clear_history,
            commands::torrent_free_space,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("vvvion-space-desktop"));
            std::fs::create_dir_all(&data_dir).ok();
            let mut settings = AppSettings::load(&data_dir);
            if settings.downloads_dir.as_os_str().is_empty() {
                settings.downloads_dir = default_downloads_dir();
            }
            let args: Vec<String> = std::env::args().collect();
            let minimized = args.iter().any(|a| a == "--minimized") || settings.start_minimized;
            let opens = nav::parse_args(args);
            let start_path = settings.last_path.clone();
            let zoom = settings.zoom;
            let narrow = settings.sidebar_compact;
            let magnet_handler = settings.magnet_handler;
            let media_keys = settings.global_media_keys;
            let quick_key = settings.quick_key.clone();
            let autostart = settings.autostart;
            let downloads = Downloads::open(data_dir.join("downloads.json"));
            app.manage(autoupdate::Pending::default());
            app.manage(chrome::Chrome::default());
            app.manage(desk::Desk::default());
            app.manage(wire::Wire::new(&data_dir, &app.package_info().version.to_string()));
            if vpn::recover(&data_dir).is_err() {
                tracing::warn!("Could not restore VPN system proxy");
            }
            app.manage(AppState {
                data_dir,
                settings: Mutex::new(settings),
                engine: tokio::sync::OnceCell::new(),
                vpn: tokio::sync::OnceCell::new(),
                vpn_account_request: Mutex::new(vpn::account::SyncRequest::default()),
                vpn_import: Mutex::new(None),
                engine_error: Mutex::new(None),
                downloads,
                pending: Mutex::new(opens),
                shell_ready: AtomicBool::new(false),
                mode: Mutex::new("native".into()),
                media: Mutex::new(MediaState::default()),
                site_theme: Mutex::new(None),
                quitting: AtomicBool::new(false),
                tray_hint_shown: AtomicBool::new(false),
                site_seen: AtomicBool::new(false),
                unread: Default::default(),
            });

            let window = WindowBuilder::new(app, "main")
                .title("VVVion Space")
                .inner_size(chrome::DEFAULT_SIZE.0, chrome::DEFAULT_SIZE.1)
                .min_inner_size(chrome::MIN_SIZE.0, chrome::MIN_SIZE.1)
                // our own title bar; the shadow keeps Win11 rounded corners and the resize frame
                .decorations(false)
                .shadow(true)
                .visible(false)
                .build()?;
            // last size / position clamped to a visible monitor; maximized on the first launch
            chrome::restore(&handle, &window);
            let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
            let sidebar = sidebar_width(narrow, size.width);
            // The site starts blank so the UA is set before its first request.
            let start_url: url::Url = format!("{}{}", nav::SITE_ORIGIN, start_path)
                .parse()
                .expect("valid site url");
            #[cfg(any(windows, target_os = "linux"))]
            let initial_url = "about:blank".parse().expect("valid blank url");
            #[cfg(not(any(windows, target_os = "linux")))]
            let initial_url = start_url;
            // Site first, shell second: the shell is drawn on top of the site.
            let site = window.add_child(
                site_webview(&handle, initial_url),
                LogicalPosition::new(sidebar, chrome::TITLEBAR_H),
                LogicalSize::new(size.width - sidebar, size.height - chrome::TITLEBAR_H),
            )?;
            #[cfg(windows)]
            windows_webview::navigate_site(&site, start_url);
            let _ = site.set_zoom(zoom);
            let _shell = window.add_child(
                local_webview("shell", "index.html"),
                LogicalPosition::new(0.0, chrome::TITLEBAR_H),
                LogicalSize::new(sidebar, size.height - chrome::TITLEBAR_H),
            )?;
            let _titlebar = window.add_child(
                local_webview("titlebar", "titlebar.html"),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(size.width, chrome::TITLEBAR_H),
            )?;
            #[cfg(target_os = "linux")]
            {
                let shape = linux_view::Shape { native: true, sidebar: sidebar as i32, top: chrome::TITLEBAR_H as i32 };
                linux_view::stack(&window, [("site", &site), ("shell", &_shell), ("titlebar", &_titlebar)], shape)?;
                linux_view::open_site(&site, start_url);
            }
            layout(&handle);
            if !minimized {
                window.show()?;
                let _ = window.set_focus();
                chrome::after_show(&handle);
            }

            build_tray(&handle)?;
            #[cfg(windows)]
            if let Err(error) = jump_list::write(&handle.config().identifier) {
                tracing::warn!("jump list: {error}");
            }
            start_engine(&handle);
            vpn::commands::watch(&handle);
            taskbar::watch(&handle);
            revive_site(&handle);
            #[cfg(windows)]
            if !cfg!(debug_assertions) && legacy::clean() {
                notify(&handle, "Старая копия удалена", "На компьютере стояли две копии VVVion Space, и ярлык открывал прежнюю. Теперь осталась одна, новая.");
            }
            if autostart && !cfg!(debug_assertions) {
                // The entry keeps the path of the copy that made it. Write the current one.
                use tauri_plugin_autostart::ManagerExt;
                if let Err(error) = app.autolaunch().enable() {
                    tracing::warn!("autostart: {error}");
                }
            }
            if let Err(error) = commands::set_quick_key(&handle, "", &quick_key) {
                tracing::warn!("{error}");
            }
            autoupdate::after_start(&handle);

            #[cfg(any(windows, target_os = "linux"))]
            if magnet_handler {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    tracing::warn!("cannot register magnet handler: {e}");
                }
            }
            let _ = magnet_handler;
            if media_keys {
                commands::set_global_media_keys(&handle, true);
            }
            if !cfg!(debug_assertions) {
                autoupdate::start(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                let app = window.app_handle();
                layout(app);
                chrome::broadcast(app);
                chrome::track(app, false);
            }
            WindowEvent::Moved(_) => chrome::track(window.app_handle(), false),
            WindowEvent::Focused(focused) => {
                chrome::broadcast(window.app_handle());
                if *focused {
                    desk::settle(window.app_handle());
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                let app = window.app_handle();
                chrome::track(app, true);
                let state = app.state::<AppState>();
                if state.quitting.load(Ordering::SeqCst) {
                    return;
                }
                if state.settings.lock().close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    if !state.tray_hint_shown.swap(true, Ordering::SeqCst) {
                        notify(app, "VVVion Space работает в трее", if cfg!(target_os = "linux") { "Загрузки и музыка продолжаются. Если значка в трее нет, откройте программу ещё раз из меню приложений." } else { "Загрузки и музыка продолжаются. Выйти можно из меню значка в трее." });
                    }
                } else {
                    api.prevent_close();
                    quit(app);
                }
            }
            _ => {}
            }
        });

    let app = builder.build(tauri::generate_context!()).expect("failed to build VVVion Space Desktop");
    app.run(|app, event| {
        if let RunEvent::ExitRequested { api, code, .. } = &event {
            let state = app.state::<AppState>();
            if code.is_none() && !state.quitting.load(Ordering::SeqCst) {
                // last window hidden/closed: keep running in the tray
                api.prevent_exit();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_side_menu_gives_way_in_a_narrow_window() {
        assert_eq!(sidebar_width(false, 1280.0), SIDEBAR_WIDE);
        assert_eq!(sidebar_width(false, 960.0), SIDEBAR_COMPACT, "half of a full HD screen");
        assert_eq!(sidebar_width(true, 1920.0), SIDEBAR_COMPACT, "the choice of the person");
    }
}
