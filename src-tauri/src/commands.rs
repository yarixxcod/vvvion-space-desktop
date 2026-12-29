//! Tauri commands. Everything except `site_bridge` is callable only from the
//! bundled shell webview (checked here AND by the capability files).

use crate::app_settings::AppSettings;
use crate::nav::{self, OpenRequest};
use crate::{handle_open, layout, set_mode, AppState, MediaState};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use vvvion_torrent::model::*;
use vvvion_torrent::settings::TorrentSettings;
use vvvion_torrent::Engine;

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    format!("{e:#}")
}

pub(crate) fn shell_only(w: &Webview) -> CmdResult<()> {
    if w.label() != "shell" {
        return Err("forbidden".into());
    }
    Ok(())
}

fn engine(state: &AppState) -> CmdResult<Arc<Engine>> {
    if let Some(e) = state.engine.get() {
        return Ok(e.clone());
    }
    Err(state.engine_error.lock().clone().unwrap_or_else(|| "торрент-движок ещё запускается".into()))
}

// ------------------------------------------------------------------ site bridge

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum SiteAction {
    Shortcut { key: String },
    TorrentFile { name: String, data: String },
    Path { path: String },
    Appearance { theme: String },
    Media { playing: bool, title: String, artist: String },
    /// A site notification (new message, AI answer ready…) shown as a Windows notification.
    Notify {
        #[serde(default)]
        id: String,
        title: String,
        #[serde(default)]
        body: String,
        #[serde(default, rename = "onlyWhenBackground")]
        only_when_background: bool,
        /// Site path to open when the notification is clicked.
        #[serde(default)]
        url: String,
    },
    /// The page has started: the site is reachable.
    Ready,
    /// Unread messages, shown on the taskbar button.
    Badge { count: u32 },
    /// «Проверить обновления» in the account settings of the site.
    CheckUpdates,
    /// The section, its title, unread messages and the person: the header and the side menu show them.
    Bars { state: Option<crate::desk::Bars> },
    /// A call between people, for the header and the ring over other windows.
    Call { state: Option<crate::desk::Call> },
    /// Linux only: the page passes the letters of a call to the engine of the program.
    Peer { op: serde_json::Value },
    /// The site hands a magnet link to VVVion Torrents (opens the preview dialog only).
    Magnet { uri: String },
    VpnAccount { challenge: String, response: crate::vpn::account::Response },
    VpnImport { url: String, name: Option<String> },
}

/// At most 6 site notifications per 30 seconds: a page bug cannot spam the desktop.
fn notify_allowed() -> bool {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    static TIMES: Mutex<Vec<Instant>> = Mutex::new(Vec::new());
    let mut t = TIMES.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    t.retain(|x| now.duration_since(*x) < Duration::from_secs(30));
    if t.len() >= 6 {
        return false;
    }
    t.push(now);
    true
}

fn clip(s: &str, n: usize) -> String {
    s.chars().filter(|c| !c.is_control() || *c == '\n').take(n).collect()
}

fn display_name(name: &str) -> String {
    let cleaned: String = name.chars().filter(|c| !c.is_control()).take(120).collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() { "торрент".into() } else { cleaned.to_string() }
}

/// Same id inside a short window is one notification. An empty id is never deduped.
fn duplicate_notification(id: &str) -> bool {
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    static SEEN: Mutex<VecDeque<(String, Instant)>> = Mutex::new(VecDeque::new());
    let id = id.trim();
    if id.is_empty() {
        return false;
    }
    let id = clip(id, 80);
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    seen.retain(|(_, at)| now.duration_since(*at) < Duration::from_secs(120));
    if seen.iter().any(|(known, _)| known == &id) {
        return true;
    }
    seen.push_back((id, now));
    if seen.len() > 64 {
        seen.pop_front();
    }
    false
}

fn decode_base64(value: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    let compact: String = value.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    base64::engine::general_purpose::STANDARD
        .decode(&compact)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&compact))
        .ok()
}

pub fn valid_magnet(uri: &str) -> bool {
    let l = uri.trim();
    l.len() <= 8192 && l.get(..20).is_some_and(|p| p.eq_ignore_ascii_case("magnet:?xt=urn:btih:"))
}

/// The only command the remote site may call.
#[tauri::command]
pub(crate) async fn site_bridge(app: AppHandle, webview: Webview, action: SiteAction) -> CmdResult<()> {
    if webview.label() != "site" {
        return Err("forbidden".into());
    }
    match webview.url() {
        Ok(u) if nav::is_site(&u) => {}
        _ => return Err("forbidden".into()),
    }
    let state = app.state::<AppState>();
    match action {
        SiteAction::Shortcut { key } => {
            const KEYS: &[&str] = &["Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4", "Ctrl+5", "Ctrl+6", "Ctrl+7", "Ctrl+8", "Ctrl+9", "Ctrl+Shift+T", "Ctrl+Shift+V", "Ctrl+Shift+D", "Ctrl+,"];
            if KEYS.contains(&key.as_str()) {
                let _ = app.emit_to("shell", "shortcut", key);
            } else if key == "F11" {
                crate::chrome::toggle_fullscreen(&app);
            } else if key == "Escape" {
                // only ever leaves fullscreen; sent when the page did not handle Esc itself
                crate::chrome::set_fullscreen(&app, false);
            }
        }
        SiteAction::TorrentFile { name, data } => {
            if data.len() > 22 * 1024 * 1024 {
                return Err("файл слишком большой".into());
            }
            let bytes = decode_base64(&data).ok_or("повреждённые данные")?;
            let engine = engine(&state)?;
            crate::show_main(&app);
            set_mode(&app, "native");
            let label = display_name(&name);
            match engine.preview_bytes(bytes.into()).await {
                Ok(p) => {
                    let _ = app.emit_to("shell", "torrent-preview", &p);
                }
                Err(e) => {
                    let _ = app.emit_to("shell", "toast", format!("Не удалось открыть «{label}»: {e:#}"));
                }
            }
        }
        SiteAction::Path { path } => {
            if let Some(p) = nav::safe_site_path(&path) {
                let account = p.strip_prefix("/?").is_some_and(|query| {
                    url::form_urlencoded::parse(query.as_bytes()).any(|(key, value)| key == "desktop" && value == "account")
                });
                if !account {
                    state.settings.lock().last_path = p.clone();
                }
                let _ = app.emit_to("shell", "site-path", p);
            }
        }
        SiteAction::Appearance { theme } => {
            if matches!(theme.as_str(), "light" | "dark") {
                let changed = state.site_theme.lock().replace(theme.clone()).as_ref() != Some(&theme);
                if changed {
                    let _ = app.emit_to("shell", "site-theme", theme);
                    // The title bar follows the site together with the panels.
                    crate::chrome::broadcast(&app);
                }
            }
        }
        SiteAction::Media { playing, title, artist } => {
            let m = MediaState { playing, title: title.chars().take(200).collect(), artist: artist.chars().take(200).collect() };
            if let Some(tray) = app.tray_by_id("main") {
                let tip = if m.title.is_empty() {
                    "VVVion Space".to_string()
                } else {
                    format!("{} {} — {}", if m.playing { "▶" } else { "⏸" }, m.title, m.artist).chars().take(120).collect()
                };
                let _ = tray.set_tooltip(Some(tip));
            }
            *state.media.lock() = m.clone();
            let _ = app.emit_to("shell", "media-state", &m);
            let _ = app.emit_to("tray", "media-state", &m);
            crate::desk::refresh_tray(&app);
        }
        SiteAction::Ready => {
            state.site_seen.store(true, Ordering::SeqCst);
            crate::desk::forget(&app);
            crate::wire::refresh_later(&app);
            #[cfg(target_os = "linux")]
            crate::peer::close();
        }
        SiteAction::Bars { state } => {
            crate::desk::set_bars(&app, state);
            crate::wire::refresh_later(&app);
        }
        SiteAction::Call { state } => crate::desk::set_call(&app, state),
        SiteAction::Peer { op } => {
            #[cfg(target_os = "linux")]
            crate::peer::take(&app, op)?;
            #[cfg(not(target_os = "linux"))]
            {
                let _ = op;
                return Err("звонки делает сам движок сайта".into());
            }
        }
        SiteAction::Badge { count } => crate::taskbar::set_badge(&app, count.min(100_000)),
        SiteAction::CheckUpdates => crate::open_updates(&app),
        SiteAction::Notify { id, title, body, only_when_background, url } => {
            let title = clip(title.trim(), 80);
            if title.is_empty() {
                return Err("пустой заголовок".into());
            }
            if duplicate_notification(&id) {
                return Ok(());
            }
            if only_when_background && crate::desk::in_window(&app) {
                // The person is here: a quiet card inside the window instead of a notification of the system.
                if !crate::desk::in_front(&app) {
                    let _ = app.emit_to("shell", "site-notice", serde_json::json!({ "title": title, "body": clip(body.trim(), 180), "path": nav::safe_site_path(&url) }));
                }
                return Ok(());
            }
            if !notify_allowed() {
                return Err("слишком много уведомлений".into());
            }
            let open = nav::safe_site_path(&url).map_or(crate::Open::Main, crate::Open::Site);
            crate::notify_open(&app, &title, &clip(body.trim(), 180), open);
        }
        SiteAction::VpnAccount { challenge, response } => {
            crate::vpn::account::receive(&app, &webview, challenge, response).await?;
        }
        SiteAction::VpnImport { url, name } => {
            let import = nav::VpnImport::new(url, name).ok_or("Некорректная ссылка подписки VVVion")?;
            if !nav::vpn_import_allowed() {
                return Err("Слишком много запросов импорта".into());
            }
            handle_open(&app, OpenRequest::VpnImport(import));
        }
        SiteAction::Magnet { uri } => {
            if !valid_magnet(&uri) {
                return Err("это не magnet-ссылка".into());
            }
            handle_open(&app, OpenRequest::Magnet(uri.trim().to_string()));
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ app

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub site: String,
    pub data_dir: PathBuf,
    pub platform: String,
    pub exe: PathBuf,
    /// Seconds since 1970 of the last answer about updates.
    pub update_checked_at: Option<i64>,
    /// A version whose installation did not go through.
    pub update_failed: Option<String>,
}

#[tauri::command]
pub fn shell_ready(app: AppHandle, webview: Webview) -> CmdResult<()> {
    shell_only(&webview)?;
    let state = app.state::<AppState>();
    state.shell_ready.store(true, Ordering::SeqCst);
    if let Some(theme) = state.site_theme.lock().clone() {
        let _ = app.emit_to("shell", "site-theme", theme);
    }
    let pending: Vec<OpenRequest> = std::mem::take(&mut *state.pending.lock());
    for r in pending {
        handle_open(&app, r);
    }
    Ok(())
}

#[tauri::command]
pub fn app_info(app: AppHandle, webview: Webview) -> CmdResult<AppInfo> {
    shell_only(&webview)?;
    Ok(AppInfo {
        version: app.package_info().version.to_string(),
        site: nav::SITE_ORIGIN.into(),
        data_dir: app.state::<AppState>().data_dir.clone(),
        platform: std::env::consts::OS.into(),
        exe: std::env::current_exe().unwrap_or_default(),
        update_checked_at: crate::autoupdate::checked_at(&app),
        update_failed: crate::autoupdate::failed(&app),
    })
}

#[tauri::command]
pub fn app_settings_get(webview: Webview, state: State<'_, AppState>) -> CmdResult<AppSettings> {
    shell_only(&webview)?;
    Ok(state.settings.lock().clone())
}

#[tauri::command]
pub fn app_settings_set(app: AppHandle, webview: Webview, settings: AppSettings) -> CmdResult<AppSettings> {
    shell_only(&webview)?;
    let state = app.state::<AppState>();
    let new = settings.normalized();
    if !new.downloads_dir.as_os_str().is_empty() && !new.downloads_dir.is_absolute() {
        return Err("папка загрузок должна быть абсолютным путём".into());
    }
    let old = state.settings.lock().clone();
    {
        let mut s = state.settings.lock();
        let last = s.last_path.clone();
        *s = new.clone();
        s.last_path = last;
    }
    if old.autostart != new.autostart {
        use tauri_plugin_autostart::ManagerExt;
        let r = if new.autostart { app.autolaunch().enable() } else { app.autolaunch().disable() };
        r.map_err(err)?;
    }
    if (old.zoom - new.zoom).abs() > f64::EPSILON {
        if let Some(site) = app.get_webview("site") {
            let _ = site.set_zoom(new.zoom);
        }
    }
    if old.theme != new.theme {
        crate::chrome::broadcast(&app);
    }
    if old.global_media_keys != new.global_media_keys {
        set_global_media_keys(&app, new.global_media_keys);
    }
    if old.quick_key != new.quick_key {
        if let Err(error) = set_quick_key(&app, &old.quick_key, &new.quick_key) {
            state.settings.lock().quick_key = String::new();
            state.save_settings();
            return Err(error);
        }
    }
    #[cfg(any(windows, target_os = "linux"))]
    if !old.magnet_handler && new.magnet_handler {
        use tauri_plugin_deep_link::DeepLinkExt;
        let _ = app.deep_link().register("magnet");
    }
    #[cfg(any(windows, target_os = "linux"))]
    if old.magnet_handler && !new.magnet_handler {
        use tauri_plugin_deep_link::DeepLinkExt;
        let _ = app.deep_link().unregister("magnet");
    }
    if old.sidebar_compact != new.sidebar_compact {
        layout(&app);
        crate::chrome::broadcast(&app);
    }
    state.save_settings();
    let out = state.settings.lock().clone();
    Ok(out)
}

pub fn set_global_media_keys(app: &AppHandle, on: bool) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut};
    let keys = [Code::MediaPlayPause, Code::MediaTrackNext, Code::MediaTrackPrevious];
    for k in keys {
        let sc = Shortcut::new(None, k);
        let r = if on { app.global_shortcut().register(sc) } else { app.global_shortcut().unregister(sc) };
        if let Err(e) = r {
            tracing::warn!("media key {k:?}: {e}");
        }
    }
}

/// The offered shortcuts for a new question.
fn quick_shortcut(name: &str) -> Option<tauri_plugin_global_shortcut::Shortcut> {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
    let (modifiers, key) = match name {
        "Ctrl+Alt+Space" => (Modifiers::CONTROL | Modifiers::ALT, Code::Space),
        "Ctrl+Shift+Space" => (Modifiers::CONTROL | Modifiers::SHIFT, Code::Space),
        "Alt+Shift+V" => (Modifiers::ALT | Modifiers::SHIFT, Code::KeyV),
        _ => return None,
    };
    Some(Shortcut::new(Some(modifiers), key))
}

pub fn set_quick_key(app: &AppHandle, old: &str, new: &str) -> CmdResult<()> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if let Some(shortcut) = quick_shortcut(old) {
        let _ = app.global_shortcut().unregister(shortcut);
    }
    let Some(shortcut) = quick_shortcut(new) else { return Ok(()) };
    app.global_shortcut().register(shortcut).map_err(|error| {
        tracing::warn!("quick key {new}: {error}");
        format!("Сочетание {new} занято другой программой. Выберите другое.")
    })
}

/// The shortcut from any program: a new question, or hide the window if it is already in front.
pub fn quick_ask(app: &AppHandle) {
    let Some(window) = app.get_window("main") else { return };
    let front = window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    if front {
        let _ = window.minimize();
        return;
    }
    crate::show_main(app);
    ask(app);
}

/// Opens an empty chat with the cursor in the question field.
pub fn ask(app: &AppHandle) {
    set_mode(app, "native");
    let _ = app.emit_to("shell", "ask", ());
}

/// An address of the site from a link, a notification or the tray. The bundled UI draws most sections itself
/// and sends the rest to the page (`site_go`).
pub fn open_path(app: &AppHandle, path: &str) {
    let Some(path) = nav::safe_site_path(path) else { return };
    if app.state::<AppState>().shell_ready.load(Ordering::SeqCst) {
        let _ = app.emit_to("shell", "open-path", path);
    } else {
        app.state::<AppState>().pending.lock().push(OpenRequest::SitePath(path));
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

pub async fn check_update_inner(app: &AppHandle) -> anyhow::Result<Option<UpdateInfo>> {
    let update = crate::autoupdate::look(app).await?;
    Ok(update.map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone(), date: u.date.map(|d| d.to_string()) }))
}

#[tauri::command]
pub async fn app_check_update(app: AppHandle, webview: Webview) -> CmdResult<Option<UpdateInfo>> {
    shell_only(&webview)?;
    check_update_inner(&app).await.map_err(|e| {
        tracing::warn!("update check: {e:#}");
        "Не удалось проверить обновления. Проверьте интернет и попробуйте ещё раз.".to_string()
    })
}

/// "Перезапустить и обновить": installs the already downloaded update, or checks,
/// downloads (signature verified) and installs right away.
#[tauri::command]
pub async fn app_install_update(app: AppHandle, webview: Webview) -> CmdResult<()> {
    shell_only(&webview)?;
    if !crate::autoupdate::check_and_download(&app).await.map_err(err)? {
        return Err("У вас уже последняя версия".into());
    }
    crate::autoupdate::install_now(&app).await.map_err(err)
}

/// The update that is downloaded and waiting for install, if any.
#[tauri::command]
pub fn app_update_ready(app: AppHandle, webview: Webview) -> CmdResult<Option<crate::autoupdate::ReadyInfo>> {
    update_ui_only(&webview)?;
    Ok(crate::autoupdate::ready_info(&app))
}

fn update_ui_only(webview: &Webview) -> CmdResult<()> {
    if matches!(webview.label(), "shell" | "titlebar" | "tray") {
        Ok(())
    } else {
        Err("forbidden".into())
    }
}

#[tauri::command]
pub fn app_update_progress(app: AppHandle, webview: Webview) -> CmdResult<Option<crate::autoupdate::DownloadProgress>> {
    update_ui_only(&webview)?;
    Ok(crate::autoupdate::progress(&app))
}

#[tauri::command]
pub fn tray_action(app: AppHandle, webview: Webview, action: String) -> CmdResult<()> {
    if webview.label() != "tray" {
        return Err("forbidden".into());
    }
    crate::tray_action(&app, &action)
}

#[tauri::command]
pub fn app_quit(app: AppHandle, webview: Webview) -> CmdResult<()> {
    shell_only(&webview)?;
    crate::quit(&app);
    Ok(())
}

#[tauri::command]
pub async fn app_pick_folder(app: AppHandle, webview: Webview, start: Option<PathBuf>) -> CmdResult<Option<PathBuf>> {
    shell_only(&webview)?;
    let mut d = app.dialog().file().set_title("Выберите папку");
    if let Some(s) = start.filter(|s| s.is_dir()) {
        d = d.set_directory(s);
    }
    Ok(d.blocking_pick_folder().and_then(|p| p.into_path().ok()))
}

// ------------------------------------------------------------------ site navigation

pub fn navigate_site(app: &AppHandle, path: &str) {
    let Some(p) = nav::safe_site_path(path) else { return };
    set_mode(app, "site");
    if let Some(site) = app.get_webview("site") {
        let on_site = site.url().map(|u| nav::is_site(&u)).unwrap_or(false);
        if on_site {
            let js = serde_json::to_string(&p).unwrap_or_else(|_| "\"/\"".into());
            let _ = site.eval(format!(
                "(function(p){{try{{if(typeof window.__vvvionNavigate==='function'){{window.__vvvionNavigate(p);}}else{{location.assign(p);}}}}catch(e){{location.assign(p);}}}})({js})"
            ));
        } else if let Ok(u) = format!("{}{}", nav::SITE_ORIGIN, p).parse() {
            let _ = site.navigate(u);
        }
        let _ = site.set_focus();
    }
}

#[tauri::command]
pub fn site_go(app: AppHandle, webview: Webview, path: String) -> CmdResult<()> {
    shell_only(&webview)?;
    if nav::safe_site_path(&path).is_none() {
        return Err("недопустимый путь".into());
    }
    navigate_site(&app, &path);
    Ok(())
}

pub fn reload(app: &AppHandle) {
    if let Some(site) = app.get_webview("site") {
        let on_site = site.url().map(|u| nav::is_site(&u)).unwrap_or(false);
        if on_site {
            let _ = site.eval("location.reload()");
        } else {
            let last = app.state::<AppState>().settings.lock().last_path.clone();
            if let Ok(u) = format!("{}{}", nav::SITE_ORIGIN, last).parse() {
                let _ = site.navigate(u);
            }
        }
    }
    set_mode(app, "site");
}

#[tauri::command]
pub fn set_view_mode(app: AppHandle, webview: Webview, mode: String) -> CmdResult<()> {
    shell_only(&webview)?;
    set_mode(&app, &mode);
    Ok(())
}

/// Window buttons of the custom title bar (and F11 / Esc from the shell).
#[tauri::command]
pub fn window_control(app: AppHandle, webview: Webview, action: String) -> CmdResult<()> {
    if !matches!(webview.label(), "titlebar" | "shell") {
        return Err("forbidden".into());
    }
    if action == "showUpdates" {
        crate::open_updates(&app);
        return Ok(());
    }
    crate::chrome::control(&app, &action)
}

#[tauri::command]
pub fn window_state(app: AppHandle, webview: Webview) -> CmdResult<crate::chrome::WindowInfo> {
    if !matches!(webview.label(), "titlebar" | "shell") {
        return Err("forbidden".into());
    }
    Ok(crate::chrome::info(&app))
}

pub fn media_action(app: &AppHandle, action: &str) {
    let action = match action {
        "toggle" | "play" | "pause" | "nexttrack" | "previoustrack" => action,
        _ => return,
    };
    if let Some(site) = app.get_webview("site") {
        let _ = site.eval(format!("window.__vvDesktopMedia && window.__vvDesktopMedia('{action}')"));
    }
}

#[tauri::command]
pub fn media_control(app: AppHandle, webview: Webview, action: String) -> CmdResult<()> {
    shell_only(&webview)?;
    media_action(&app, &action);
    Ok(())
}

#[tauri::command]
pub fn media_state(webview: Webview, state: State<'_, AppState>) -> CmdResult<MediaState> {
    if webview.label() != "tray" {
        shell_only(&webview)?;
    }
    Ok(state.media.lock().clone())
}

// ------------------------------------------------------------------ site downloads

#[tauri::command]
pub fn downloads_list(webview: Webview, state: State<'_, AppState>) -> CmdResult<Vec<crate::downloads::SiteDownload>> {
    shell_only(&webview)?;
    Ok(state.downloads.list())
}

#[tauri::command]
pub fn downloads_open(app: AppHandle, webview: Webview, id: u64) -> CmdResult<()> {
    shell_only(&webview)?;
    let d = app.state::<AppState>().downloads.get(id).ok_or("не найдено")?;
    if d.state != "done" {
        return Err("файл ещё недоступен".into());
    }
    if d.risky {
        // never launch executables automatically; show them in Explorer instead
        return app.opener().reveal_item_in_dir(&d.path).map_err(err);
    }
    app.opener().open_path(d.path.to_string_lossy(), None::<&str>).map_err(err)
}

#[tauri::command]
pub fn downloads_reveal(app: AppHandle, webview: Webview, id: u64) -> CmdResult<()> {
    shell_only(&webview)?;
    let d = app.state::<AppState>().downloads.get(id).ok_or("не найдено")?;
    app.opener().reveal_item_in_dir(&d.path).map_err(err)
}

#[tauri::command]
pub fn downloads_clear(webview: Webview, state: State<'_, AppState>) -> CmdResult<()> {
    shell_only(&webview)?;
    state.downloads.clear_finished();
    Ok(())
}

// ------------------------------------------------------------------ torrents

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub ready: bool,
    pub error: Option<String>,
}

#[tauri::command]
pub fn torrent_engine_status(webview: Webview, state: State<'_, AppState>) -> CmdResult<EngineStatus> {
    shell_only(&webview)?;
    Ok(EngineStatus { ready: state.engine.get().is_some(), error: state.engine_error.lock().clone() })
}

#[tauri::command]
pub async fn torrent_preview_magnet(webview: Webview, state: State<'_, AppState>, magnet: String) -> CmdResult<TorrentPreview> {
    shell_only(&webview)?;
    engine(&state)?.preview_magnet(&magnet).await.map_err(err)
}

#[tauri::command]
pub async fn torrent_preview_file(webview: Webview, state: State<'_, AppState>, path: PathBuf) -> CmdResult<TorrentPreview> {
    shell_only(&webview)?;
    let is_torrent = path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("torrent")).unwrap_or(false);
    if !is_torrent || !path.is_absolute() {
        return Err("нужен файл .torrent".into());
    }
    engine(&state)?.preview_file(&path).await.map_err(err)
}

#[tauri::command]
pub async fn torrent_pick_file(app: AppHandle, webview: Webview) -> CmdResult<Option<TorrentPreview>> {
    shell_only(&webview)?;
    let picked = app
        .dialog()
        .file()
        .set_title("Открыть .torrent")
        .add_filter("Торрент-файлы", &["torrent"])
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok());
    let Some(path) = picked else { return Ok(None) };
    let state = app.state::<AppState>();
    engine(&state)?.preview_file(&path).await.map(Some).map_err(err)
}

#[tauri::command]
pub async fn torrent_add(webview: Webview, state: State<'_, AppState>, request: AddRequest) -> CmdResult<TorrentView> {
    shell_only(&webview)?;
    engine(&state)?.add(request).await.map_err(err)
}

#[tauri::command]
pub fn torrent_list(webview: Webview, state: State<'_, AppState>) -> CmdResult<Vec<TorrentView>> {
    shell_only(&webview)?;
    Ok(engine(&state)?.list())
}

#[tauri::command]
pub fn torrent_summary(webview: Webview, state: State<'_, AppState>) -> CmdResult<EngineSummary> {
    shell_only(&webview)?;
    Ok(engine(&state)?.summary())
}

#[tauri::command]
pub fn torrent_details(webview: Webview, state: State<'_, AppState>, id: usize) -> CmdResult<TorrentDetails> {
    shell_only(&webview)?;
    engine(&state)?.details(id).map_err(err)
}

#[tauri::command]
pub async fn torrent_pause(webview: Webview, state: State<'_, AppState>, id: usize) -> CmdResult<()> {
    shell_only(&webview)?;
    engine(&state)?.pause(id).await.map_err(err)
}

#[tauri::command]
pub async fn torrent_resume(webview: Webview, state: State<'_, AppState>, id: usize) -> CmdResult<()> {
    shell_only(&webview)?;
    engine(&state)?.resume(id).await.map_err(err)
}

/// `delete_files` must be confirmed by the user in a separate dialog (UI side).
#[tauri::command]
pub async fn torrent_remove(webview: Webview, state: State<'_, AppState>, id: usize, delete_files: bool, confirmed: bool) -> CmdResult<()> {
    shell_only(&webview)?;
    if delete_files && !confirmed {
        return Err("удаление файлов требует подтверждения".into());
    }
    engine(&state)?.remove(id, delete_files).await.map_err(err)
}

#[tauri::command]
pub async fn torrent_recheck(webview: Webview, state: State<'_, AppState>, id: usize) -> CmdResult<()> {
    shell_only(&webview)?;
    engine(&state)?.recheck(id).await.map_err(err)
}

#[tauri::command]
pub async fn torrent_set_files(webview: Webview, state: State<'_, AppState>, id: usize, selected: Vec<usize>, high_priority: Vec<usize>) -> CmdResult<()> {
    shell_only(&webview)?;
    engine(&state)?.set_files(id, selected, high_priority).await.map_err(err)
}

#[tauri::command]
pub fn torrent_move(webview: Webview, state: State<'_, AppState>, id: usize, direction: String) -> CmdResult<()> {
    shell_only(&webview)?;
    engine(&state)?.move_in_queue(id, &direction).map_err(err)
}

#[tauri::command]
pub async fn torrent_set_seeding(webview: Webview, state: State<'_, AppState>, id: usize, on: bool) -> CmdResult<()> {
    shell_only(&webview)?;
    engine(&state)?.set_seeding(id, on).await.map_err(err)
}

#[tauri::command]
pub fn torrent_open_folder(app: AppHandle, webview: Webview, id: usize) -> CmdResult<()> {
    shell_only(&webview)?;
    let state = app.state::<AppState>();
    let t = engine(&state)?.list().into_iter().find(|t| t.id == id).ok_or("торрент не найден")?;
    // opens the folder only; downloaded files are never executed automatically
    std::fs::create_dir_all(&t.output_folder).ok();
    app.opener().open_path(t.output_folder.to_string_lossy(), None::<&str>).map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentSettingsResult {
    pub settings: TorrentSettings,
    pub restart_required: bool,
}

#[tauri::command]
pub fn torrent_settings_get(webview: Webview, state: State<'_, AppState>) -> CmdResult<TorrentSettings> {
    shell_only(&webview)?;
    Ok(engine(&state)?.settings())
}

#[tauri::command]
pub async fn torrent_settings_set(app: AppHandle, webview: Webview, settings: TorrentSettings) -> CmdResult<TorrentSettingsResult> {
    shell_only(&webview)?;
    let state = app.state::<AppState>();
    let e = engine(&state)?;
    let restart_required = e.set_settings(settings).map_err(err)?;
    let (port, captured) = match state.vpn.get() {
        Some(vpn) => {
            let vpn = vpn.lock().await;
            (vpn.socks_port(), vpn.captures_all())
        }
        None => (None, false),
    };
    e.set_vpn_socks(port, captured).await.map_err(err)?;
    Ok(TorrentSettingsResult { settings: e.settings(), restart_required })
}

#[tauri::command]
pub fn torrent_history(webview: Webview, state: State<'_, AppState>) -> CmdResult<Vec<HistoryEntry>> {
    shell_only(&webview)?;
    Ok(engine(&state)?.history())
}

#[tauri::command]
pub fn torrent_clear_history(webview: Webview, state: State<'_, AppState>) -> CmdResult<()> {
    shell_only(&webview)?;
    engine(&state)?.clear_history();
    Ok(())
}

#[tauri::command]
pub fn torrent_free_space(webview: Webview, path: PathBuf) -> CmdResult<Option<u64>> {
    shell_only(&webview)?;
    Ok(vvvion_torrent::free_space(&path))
}

#[cfg(test)]
mod site_bridge_tests {
    use super::*;

    #[test]
    fn magnet_validation() {
        assert!(valid_magnet("magnet:?xt=urn:btih:43519d14444904f6015e1a0d92018068fb0a49fa&dn=x"));
        assert!(valid_magnet("MAGNET:?xt=urn:btih:abc"));
        assert!(!valid_magnet("https://example.com/a.torrent"));
        assert!(!valid_magnet("magnet:?dn=x"));
        assert!(!valid_magnet(&format!("magnet:?xt=urn:btih:{}", "a".repeat(9000))));
    }

    #[test]
    fn notify_payload_parses_and_clips() {
        let a: SiteAction = serde_json::from_str(r#"{"type":"notify","id":"msg:1","title":"Привет","body":"x","onlyWhenBackground":true}"#).unwrap();
        assert!(matches!(a, SiteAction::Notify { only_when_background: true, .. }));
        let m: SiteAction = serde_json::from_str(r#"{"type":"magnet","uri":"magnet:?xt=urn:btih:abc"}"#).unwrap();
        assert!(matches!(m, SiteAction::Magnet { .. }));
        assert_eq!(clip("a\u{0007}b\nc", 10), "ab\nc");
        assert_eq!(clip(&"я".repeat(100), 80).chars().count(), 80);
        assert_eq!(decode_base64("aGVsbG8=").as_deref(), Some(b"hello".as_slice()));
        assert_eq!(decode_base64("aGVs bG8").as_deref(), Some(b"hello".as_slice()));
        assert!(decode_base64("@@@@").is_none());
        assert_eq!(display_name("  setup.exe\u{0007} "), "setup.exe");
        assert_eq!(display_name("   "), "торрент");
        assert!(!duplicate_notification(""));
        assert!(!duplicate_notification("msg:1"));
        assert!(duplicate_notification("msg:1"));
    }
}
