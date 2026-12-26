//! What the site tells about itself, and what the header, the side menu, the tray and the ring of a call do with it.
//! The site only describes its state; every button here leads to one of a few fixed actions.

use crate::{commands, layout, set_mode, show_main, AppState};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::MenuItem;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, UserAttentionType, Webview, WebviewUrl, WebviewWindow, Wry};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Person {
    pub name: String,
    pub image: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Bars {
    pub tab: String,
    pub title: String,
    pub back: bool,
    pub unread: u32,
    pub admin: bool,
    pub search: bool,
    pub me: Option<Person>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Call {
    pub id: String,
    pub phase: String,
    pub name: String,
    pub image: Option<String>,
    pub video: bool,
    /// Milliseconds since 1970: when the talk began.
    pub since: Option<f64>,
    pub microphone: bool,
}

fn clip(text: &str, most: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(most).collect::<String>().trim().to_string()
}

/// Only a picture of a profile on the site itself.
fn face(image: Option<String>) -> Option<String> {
    image.filter(|path| {
        path.len() <= 200 && path.starts_with("/api/avatar/") && path.chars().all(|c| c.is_ascii_alphanumeric() || "/_-?=.%".contains(c)) && !path.contains("..")
    })
}

impl Bars {
    pub fn clean(self) -> Self {
        Self {
            tab: self.tab.chars().filter(char::is_ascii_lowercase).take(20).collect(),
            title: clip(&self.title, 60),
            unread: self.unread.min(999),
            me: self.me.map(|me| Person { name: clip(&me.name, 60), image: face(me.image) }).filter(|me| !me.name.is_empty()),
            ..self
        }
    }
}

impl Call {
    pub fn clean(self) -> Option<Self> {
        if !matches!(self.phase.as_str(), "incoming" | "dialing" | "connecting" | "talking" | "weak") {
            return None;
        }
        let name = clip(&self.name, 80);
        Some(Self { id: clip(&self.id, 64), name: if name.is_empty() { "Участник".into() } else { name }, image: face(self.image), ..self })
    }
    fn rings(&self) -> bool {
        self.phase == "incoming"
    }
}

/// The rows of the menu of the tray whose words change.
#[derive(Clone)]
pub struct TrayRows {
    pub messages: MenuItem<Wry>,
    pub track: MenuItem<Wry>,
    pub play: MenuItem<Wry>,
    pub next: MenuItem<Wry>,
    pub prev: MenuItem<Wry>,
    pub vpn: MenuItem<Wry>,
    pub updates: MenuItem<Wry>,
}

#[derive(Default)]
pub struct Desk {
    bars: Mutex<Option<Bars>>,
    call: Mutex<Option<Call>>,
    rows: Mutex<Option<TrayRows>>,
    pub vpn: AtomicBool,
    told: Mutex<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct TrayState {
    pub unread: u32,
    pub vpn: bool,
}

pub fn set_bars(app: &AppHandle, bars: Option<Bars>) {
    let next = bars.map(Bars::clean);
    {
        let desk = app.state::<Desk>();
        let mut now = desk.bars.lock();
        if *now == next {
            return;
        }
        *now = next.clone();
    }
    for part in ["titlebar", "shell"] {
        let _ = app.emit_to(part, "site-bars", &next);
    }
    refresh_tray(app);
}

pub fn set_call(app: &AppHandle, call: Option<Call>) {
    let next = call.and_then(Call::clean);
    let (rings, rang) = {
        let desk = app.state::<Desk>();
        let mut now = desk.call.lock();
        if *now == next {
            return;
        }
        let rang = now.as_ref().is_some_and(Call::rings);
        *now = next.clone();
        (next.as_ref().is_some_and(Call::rings), rang)
    };
    for part in ["titlebar", "call"] {
        let _ = app.emit_to(part, "site-call", &next);
    }
    if rings && !rang && !in_front(app) {
        ring(app, true);
        if let Some(window) = app.get_window("main") {
            let _ = window.request_user_attention(Some(UserAttentionType::Critical));
        }
    } else if rang && !rings {
        ring(app, false);
        if let Some(window) = app.get_window("main") {
            let _ = window.request_user_attention(None);
        }
    }
}

/// The page has started anew: nothing it said before is true any more.
pub fn forget(app: &AppHandle) {
    set_call(app, None);
    set_bars(app, None);
}

/// The person looks at the site right now.
pub fn in_front(app: &AppHandle) -> bool {
    let shown = app
        .get_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
    shown && app.state::<AppState>().mode.lock().as_str() == "site"
}

/// The person came to the window by themselves: the page rings there, the small window is not needed.
pub fn settle(app: &AppHandle) {
    if in_front(app) && app.get_webview_window("call").is_some_and(|w| w.is_visible().unwrap_or(false)) {
        ring(app, false);
    }
}

const RING: (f64, f64) = (360.0, 150.0);

fn build_ring(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let window = tauri::WebviewWindowBuilder::new(app, "call", WebviewUrl::App("call.html".into()))
        .initialization_script("Object.freeze(Object.prototype);")
        .on_navigation(|url| {
            matches!(url.scheme(), "tauri") || url.host_str() == Some("tauri.localhost") || (cfg!(debug_assertions) && url.host_str() == Some("localhost"))
        })
        .title("Входящий звонок")
        .inner_size(RING.0, RING.1)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        // The person may be typing somewhere else: the keyboard stays there.
        .focused(false)
        .visible(false)
        .build()?;
    let kept = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = kept.hide();
        }
    });
    Ok(window)
}

fn ring(app: &AppHandle, on: bool) {
    let app = app.clone();
    // A window cannot be made from inside a call of another webview.
    tauri::async_runtime::spawn(async move {
        let window = match app.get_webview_window("call") {
            Some(window) => window,
            None if !on => return,
            None => match build_ring(&app) {
                Ok(window) => window,
                Err(error) => {
                    tracing::warn!("ring: {error}");
                    return;
                }
            },
        };
        let still = app.state::<Desk>().call.lock().as_ref().is_some_and(Call::rings);
        if !on || !still {
            let _ = window.hide();
            return;
        }
        if let Ok(Some(monitor)) = window.primary_monitor() {
            let (area, scale) = (monitor.work_area(), monitor.scale_factor());
            let (width, height, gap) = ((RING.0 * scale) as i32, (RING.1 * scale) as i32, (16.0 * scale) as i32);
            let _ = window.set_position(PhysicalPosition::new(
                (area.position.x + area.size.width as i32 - width - gap).max(area.position.x),
                (area.position.y + area.size.height as i32 - height - gap).max(area.position.y),
            ));
        }
        let _ = window.show();
    });
}

fn dispatch(app: &AppHandle, event: &str, name: &str) {
    let Some(site) = app.get_webview("site") else { return };
    if site.url().is_ok_and(|url| crate::nav::is_site(&url)) {
        // Both words come from this file, never from a page.
        let _ = site.eval(format!("window.dispatchEvent(new CustomEvent('{event}',{{detail:{{name:'{name}',value:''}}}}))"));
    }
}

fn to_site(app: &AppHandle) {
    set_mode(app, "site");
    if let Some(site) = app.get_webview("site") {
        let _ = site.set_focus();
    }
}

#[tauri::command]
pub fn header_action(app: AppHandle, webview: Webview, action: String) -> Result<(), String> {
    if !matches!(webview.label(), "titlebar" | "call") {
        return Err("forbidden".into());
    }
    let state = app.state::<AppState>();
    match action.as_str() {
        "menu" if app.get_window("main").is_some_and(|window| crate::chrome::narrow(&window)) => {}
        "menu" => {
            {
                let mut settings = state.settings.lock();
                settings.sidebar_compact = !settings.sidebar_compact;
            }
            state.save_settings();
            layout(&app);
            crate::chrome::broadcast(&app);
            let settings = state.settings.lock().clone();
            let _ = app.emit_to("shell", "settings-changed", settings);
        }
        "back" => {
            let panel = state.mode.lock().as_str() == "native";
            let inner = app.state::<Desk>().bars.lock().as_ref().is_some_and(|bars| bars.back);
            to_site(&app);
            if panel {
            } else if inner {
                dispatch(&app, "vv-native-act", "back");
            } else if let Some(site) = app.get_webview("site") {
                let _ = site.eval("history.back()");
            }
        }
        "reload" => commands::reload(&app),
        "search" => {
            to_site(&app);
            dispatch(&app, "vv-native-act", "search");
        }
        "account" => {
            let known = app.state::<Desk>().bars.lock().as_ref().is_some_and(|bars| bars.me.is_some());
            if known {
                to_site(&app);
                dispatch(&app, "vv-native-act", "account");
            } else {
                commands::navigate_site(&app, "/?desktop=account");
            }
        }
        "call-open" | "call-answer" | "call-answer-voice" => {
            show_main(&app);
            to_site(&app);
            dispatch(&app, "vv-call-act", action.trim_start_matches("call-"));
        }
        "call-end" => dispatch(&app, "vv-call-act", "end"),
        "call-microphone" => dispatch(&app, "vv-call-act", "microphone"),
        _ => return Err("неизвестное действие".into()),
    }
    Ok(())
}

#[tauri::command]
pub fn site_bars(app: AppHandle, webview: Webview) -> Result<Option<Bars>, String> {
    if !matches!(webview.label(), "titlebar" | "shell") {
        return Err("forbidden".into());
    }
    Ok(app.state::<Desk>().bars.lock().clone())
}

#[tauri::command]
pub fn site_call(app: AppHandle, webview: Webview) -> Result<Option<Call>, String> {
    if !matches!(webview.label(), "titlebar" | "call") {
        return Err("forbidden".into());
    }
    Ok(app.state::<Desk>().call.lock().clone())
}

fn tray_now(app: &AppHandle) -> TrayState {
    let desk = app.state::<Desk>();
    let unread = desk.bars.lock().as_ref().map_or(0, |bars| bars.unread);
    TrayState { unread, vpn: desk.vpn.load(Ordering::SeqCst) }
}

#[tauri::command]
pub fn tray_state(app: AppHandle, webview: Webview) -> Result<TrayState, String> {
    if webview.label() != "tray" {
        return Err("forbidden".into());
    }
    Ok(tray_now(&app))
}

pub fn keep_rows(app: &AppHandle, rows: TrayRows) {
    *app.state::<Desk>().rows.lock() = Some(rows);
    app.state::<Desk>().told.lock().clear();
    refresh_tray(app);
}

pub fn messages_row(unread: u32) -> String {
    if unread > 0 { format!("Сообщения ({})", if unread > 99 { "99+".into() } else { unread.to_string() }) } else { "Сообщения".into() }
}

/// The menu of the tray says the same on both systems: unread messages, the track, Connect and a ready update.
pub fn refresh_tray(app: &AppHandle) {
    let now = tray_now(app);
    let media = app.state::<AppState>().media.lock().clone();
    let ready = crate::autoupdate::has_ready(app);
    let key = format!("{now:?} {} {} {} {ready}", media.playing, media.title, media.artist);
    let desk = app.state::<Desk>();
    if std::mem::replace(&mut *desk.told.lock(), key.clone()) == key {
        return;
    }
    let _ = app.emit_to("tray", "tray-state", &now);
    let rows = desk.rows.lock().clone();
    if let Some(rows) = rows {
        let track = !media.title.is_empty();
        let _ = rows.messages.set_text(messages_row(now.unread));
        let _ = rows.vpn.set_text(if now.vpn { "Connect: подключён" } else { "Connect" });
        let _ = rows.updates.set_text(if ready { "Обновление готово" } else { "Обновления" });
        let _ = rows.track.set_text(if track { clip(&format!("{} {}", media.title, media.artist), 48) } else { "Музыка не играет".into() });
        let _ = rows.play.set_text(if media.playing { "Пауза" } else { "Играть" });
        for row in [&rows.play, &rows.next, &rows.prev] {
            let _ = row.set_enabled(track);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_describes_and_does_not_command() {
        let bars: Bars = serde_json::from_str(r#"{"v":1,"tab":"chat<script>","title":" Сообщения\n","unread":4000,"me":{"name":"Анна","image":"https://evil.example/x.png"},"later":true}"#).unwrap();
        let bars = bars.clean();
        assert_eq!((bars.tab.as_str(), bars.title.as_str(), bars.unread), ("chatscript", "Сообщения", 999));
        assert_eq!(bars.me, Some(Person { name: "Анна".into(), image: None }), "a picture only from the site");
        let good = Person { name: "Анна".into(), image: Some("/api/avatar/a-1?v=17".into()) };
        assert_eq!(Bars { me: Some(good.clone()), ..Default::default() }.clean().me, Some(good));
        assert_eq!(face(Some("/api/avatar/../../x".into())), None);
    }

    #[test]
    fn a_call_is_shown_only_in_known_phases() {
        let call = |phase: &str| Call { phase: phase.into(), name: "\u{7}".into(), ..Default::default() }.clean();
        assert!(call("incoming").is_some_and(|call| call.rings() && call.name == "Участник"));
        assert!(call("talking").is_some_and(|call| !call.rings()));
        assert!(call("over").is_none());
    }

    #[test]
    fn unread_messages_in_the_tray() {
        assert_eq!(messages_row(0), "Сообщения");
        assert_eq!(messages_row(3), "Сообщения (3)");
        assert_eq!(messages_row(500), "Сообщения (99+)");
    }
}
