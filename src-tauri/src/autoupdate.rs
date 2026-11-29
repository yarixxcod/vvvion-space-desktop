//! Fully automatic updates served by vvvion.space.
//!
//! * check 30 s after start and then every 4 hours (if "Автоматические обновления" is on);
//! * download in the background — the updater plugin verifies the minisign signature
//!   against the public key in tauri.conf.json, an unsigned/forged build is rejected;
//! * install (NSIS, passive: small progress window, no questions) as soon as the app is
//!   idle: hidden or minimized, with no music or active downloads. The user can
//!   also install explicitly. The app restarts after installation.
//!
//! Until the site serves the endpoint (404 / network error) the check simply does nothing.

use crate::{notify, AppState};
use parking_lot::Mutex;
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex as AsyncMutex;
use vvvion_torrent::model::TorrentStatus;

const FIRST_CHECK: Duration = Duration::from_secs(30);
const EVERY: Duration = Duration::from_secs(4 * 60 * 60);
const IDLE_POLL: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct Pending {
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    progress: Mutex<Option<DownloadProgress>>,
    downloading: AsyncMutex<()>,
    installing: AsyncMutex<()>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReadyInfo {
    pub version: String,
    pub notes: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    version: String,
    phase: &'static str,
    downloaded: u64,
    total: Option<u64>,
    bytes_per_second: u64,
}

pub fn progress(app: &AppHandle) -> Option<DownloadProgress> {
    app.state::<Pending>().progress.lock().clone()
}

fn report(app: &AppHandle, progress: Option<DownloadProgress>) {
    *app.state::<Pending>().progress.lock() = progress.clone();
    for label in ["shell", "titlebar", "tray"] {
        let _ = app.emit_to(label, "update-progress", &progress);
    }
}

pub fn ready_info(app: &AppHandle) -> Option<ReadyInfo> {
    let p = app.state::<Pending>();
    let g = p.ready.lock();
    g.as_ref().map(|(u, _)| ReadyInfo { version: u.version.clone(), notes: u.body.clone() })
}

pub fn has_ready(app: &AppHandle) -> bool {
    app.state::<Pending>().ready.lock().is_some()
}

pub fn automatic_enabled(app: &AppHandle) -> bool {
    app.state::<AppState>().settings.lock().check_updates
}

pub async fn wait_for_install(app: &AppHandle) {
    let pending = app.state::<Pending>();
    let _guard = pending.installing.lock().await;
}

/// Background loop. Started once from setup (release builds only).
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        let mut next_check = tokio::time::Instant::now();
        loop {
            if automatic_enabled(&app) {
                if has_ready(&app) {
                    if idle(&app) {
                        // Let a quick restore of the window cancel automatic installation.
                        tokio::time::sleep(Duration::from_secs(20)).await;
                        if let Err(e) = install(&app, true).await {
                            tracing::warn!("auto install failed: {e:#}");
                            tokio::time::sleep(EVERY).await;
                        }
                    }
                } else if tokio::time::Instant::now() >= next_check {
                    next_check = tokio::time::Instant::now() + EVERY;
                    if let Err(e) = check_and_download(&app).await {
                        tracing::info!("update check skipped: {e:#}");
                    }
                }
            }
            tokio::time::sleep(IDLE_POLL).await;
        }
    });
}

/// Returns Ok(true) when a verified update is downloaded and waiting.
pub async fn check_and_download(app: &AppHandle) -> anyhow::Result<bool> {
    let pending = app.state::<Pending>();
    let _download = pending.downloading.lock().await;
    let _install = pending.installing.lock().await;
    if pending.ready.lock().is_some() {
        return Ok(true);
    }
    let res = async {
        let Some(update) = app.updater()?.check().await? else {
            return Ok(false);
        };
        tracing::info!("update {} found, downloading", update.version);
        // `download` checks the signature before returning the bytes.
        let mut progress = DownloadProgress {
            version: update.version.clone(),
            phase: "downloading",
            downloaded: 0,
            total: None,
            bytes_per_second: 0,
        };
        report(app, Some(progress.clone()));
        let mut sample_at = Instant::now();
        let mut sample_bytes = 0;
        let bytes = update.download(
            |chunk, total| {
                progress.downloaded = progress.downloaded.saturating_add(chunk as u64);
                progress.total = total;
                let elapsed = sample_at.elapsed();
                if elapsed >= Duration::from_millis(250) || total == Some(progress.downloaded) {
                    progress.bytes_per_second = ((progress.downloaded - sample_bytes) as f64
                        / elapsed.as_secs_f64().max(0.001)) as u64;
                    sample_at = Instant::now();
                    sample_bytes = progress.downloaded;
                    report(app, Some(progress.clone()));
                }
            },
            || {
                if let Some(mut active) = self::progress(app) {
                    active.phase = "verifying";
                    report(app, Some(active));
                }
            },
        ).await?;
        let info = ReadyInfo { version: update.version.clone(), notes: update.body.clone() };
        *pending.ready.lock() = Some((update, bytes));
        for label in ["shell", "titlebar", "tray"] {
            let _ = app.emit_to(label, "update-ready", &info);
        }
        notify(
            app,
            &format!("Обновление VVVion Space {}", info.version),
            "Скачано и проверено. Для установки нажмите «Перезапустить» в приложении.",
        );
        anyhow::Ok(true)
    }
    .await;
    if res.is_err() {
        if let Some(mut active) = progress(app) {
            active.phase = "failed";
            report(app, Some(active));
        }
    } else {
        report(app, None);
    }
    res
}

fn idle(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let hidden = app.get_window("main").is_none_or(|w| {
        !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false)
    });
    hidden
        && !state.media.lock().playing
        && !state.downloads.has_active()
        && state.engine.get().is_none_or(|engine| {
            !engine.list().iter().any(|torrent| {
                matches!(
                    torrent.status,
                    TorrentStatus::Metadata | TorrentStatus::Checking | TorrentStatus::Downloading
                )
            })
        })
}

/// Saves torrents, stops the engine, runs the installer (the process exits and the
/// installer restarts the app). Returns only on failure.
pub async fn install_now(app: &AppHandle) -> anyhow::Result<()> {
    install(app, false).await
}

async fn install(app: &AppHandle, automatic: bool) -> anyhow::Result<()> {
    let pending = app.state::<Pending>();
    let _install = pending.installing.lock().await;
    if automatic && (!automatic_enabled(app) || !idle(app)) {
        return Ok(());
    }
    let taken = pending.ready.lock().take();
    let Some((update, bytes)) = taken else {
        if automatic {
            return Ok(());
        }
        anyhow::bail!("обновление ещё не скачано");
    };
    let state = app.state::<AppState>();
    state.save_settings();
    crate::vpn::commands::shutdown(app).await;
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
            Err(e.into())
        }
    }
}
