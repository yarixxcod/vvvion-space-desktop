//! Fully automatic updates served by vvvion.space.
//!
//! * check 30 s after start and then every 4 hours (if "Автоматические обновления" is on);
//! * download in the background — the updater plugin verifies the minisign signature
//!   against the public key in tauri.conf.json, an unsigned/forged build is rejected;
//! * install (NSIS, passive: small progress window, no questions) as soon as the app is
//!   idle: window hidden in the tray or minimized, and no music playing — or right away
//!   when the user presses "Перезапустить" or quits from the tray; the app restarts itself.
//!
//! Until the site serves the endpoint (404 / network error) the check simply does nothing.

use crate::{notify, AppState};
use parking_lot::Mutex;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const FIRST_CHECK: Duration = Duration::from_secs(30);
const EVERY: Duration = Duration::from_secs(4 * 60 * 60);
const IDLE_POLL: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct Pending {
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    busy: AtomicBool,
    installing: AtomicBool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReadyInfo {
    pub version: String,
    pub notes: Option<String>,
}

pub fn ready_info(app: &AppHandle) -> Option<ReadyInfo> {
    let p = app.state::<Pending>();
    let g = p.ready.lock();
    g.as_ref().map(|(u, _)| ReadyInfo { version: u.version.clone(), notes: u.body.clone() })
}

pub fn has_ready(app: &AppHandle) -> bool {
    app.state::<Pending>().ready.lock().is_some()
}

/// Background loop. Started once from setup (release builds only).
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            let enabled = app.state::<AppState>().settings.lock().check_updates;
            if enabled && !has_ready(&app) {
                match check_and_download(&app).await {
                    Ok(true) => {
                        wait_idle_then_install(&app).await;
                    }
                    Ok(false) => {}
                    Err(e) => tracing::info!("update check skipped: {e:#}"),
                }
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

/// Returns Ok(true) when a verified update is downloaded and waiting.
pub async fn check_and_download(app: &AppHandle) -> anyhow::Result<bool> {
    let pending = app.state::<Pending>();
    if pending.ready.lock().is_some() {
        return Ok(true);
    }
    if pending.busy.swap(true, Ordering::SeqCst) {
        return Ok(false);
    }
    let res = async {
        let Some(update) = app.updater()?.check().await? else {
            return Ok(false);
        };
        tracing::info!("update {} found, downloading", update.version);
        // `download` checks the signature before returning the bytes.
        let bytes = update.download(|_, _| {}, || {}).await?;
        let info = ReadyInfo { version: update.version.clone(), notes: update.body.clone() };
        *pending.ready.lock() = Some((update, bytes));
        let _ = app.emit_to("shell", "update-ready", &info);
        notify(
            app,
            &format!("Обновление VVVion Space {}", info.version),
            "Скачано и проверено. Установится само, когда приложение будет свёрнуто, или нажмите «Перезапустить».",
        );
        anyhow::Ok(true)
    }
    .await;
    pending.busy.store(false, Ordering::SeqCst);
    res
}

fn idle(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    if state.media.lock().playing {
        return false;
    }
    match app.get_window("main") {
        Some(w) => !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false),
        None => true,
    }
}

async fn wait_idle_then_install(app: &AppHandle) {
    loop {
        if !has_ready(app) {
            return;
        }
        if idle(app) {
            // give a short grace period so a quick restore of the window cancels it
            tokio::time::sleep(Duration::from_secs(20)).await;
            if idle(app) {
                if let Err(e) = install_now(app).await {
                    tracing::warn!("auto install failed: {e:#}");
                }
                return;
            }
        }
        tokio::time::sleep(IDLE_POLL).await;
    }
}

/// Saves torrents, stops the engine, runs the installer (the process exits and the
/// installer restarts the app). Returns only on failure.
pub async fn install_now(app: &AppHandle) -> anyhow::Result<()> {
    let pending = app.state::<Pending>();
    if pending.installing.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let taken = pending.ready.lock().take();
    let Some((update, bytes)) = taken else {
        pending.installing.store(false, Ordering::SeqCst);
        anyhow::bail!("обновление ещё не скачано");
    };
    let state = app.state::<AppState>();
    state.save_settings();
    if let Some(engine) = state.engine.get() {
        let _ = tokio::time::timeout(Duration::from_secs(6), engine.shutdown()).await;
    }
    match update.install(&bytes) {
        Ok(()) => {
            // Windows never gets here (the plugin exits the process); other platforms restart.
            app.restart();
        }
        Err(e) => {
            *pending.ready.lock() = Some((update, bytes));
            pending.installing.store(false, Ordering::SeqCst);
            Err(e.into())
        }
    }
}
