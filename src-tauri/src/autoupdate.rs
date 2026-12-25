//! Fully automatic updates. A release published on GitHub reaches the site within ten
//! minutes (the repository is closed, so the site passes the file on), the app asks the site.
//!
//! * check 20 s after start and then every hour (if "Автоматические обновления" is on);
//! * download in the background — the updater plugin verifies the minisign signature
//!   against the public key in tauri.conf.json, an unsigned/forged build is rejected;
//! * install (NSIS, passive: small progress window, no questions) as soon as the app is
//!   idle: hidden or minimized, with no music or active downloads. The user can
//!   also install explicitly. The app restarts after installation.
//!
//! Until the site serves the endpoint (404 / network error) the check simply does nothing.

use crate::AppState;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex as AsyncMutex;
use vvvion_torrent::model::TorrentStatus;

const FIRST_CHECK: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(60 * 60);
/// After an installation that did not happen (the Windows prompt was refused) nobody is asked again this long.
const REST_AFTER_FAILURE: i64 = 24 * 60 * 60;
const IDLE_POLL: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct Pending {
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    progress: Mutex<Option<DownloadProgress>>,
    downloading: AsyncMutex<()>,
    installing: AsyncMutex<()>,
    checked: Mutex<Option<i64>>,
    failed: Mutex<Option<Attempt>>,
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

/// Written right before the installer starts, because the program exits at once and
/// cannot see whether the installation went through.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Attempt {
    pub version: String,
    pub at: i64,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Nothing,
    Updated(String),
    Failed(Attempt),
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn attempt_file(dir: &Path) -> std::path::PathBuf {
    dir.join("update-attempt.json")
}

/// "1.10.0" against "1.9.0" by numbers. An unreadable version is never newer.
pub fn newer(next: &str, current: &str) -> bool {
    let parse = |text: &str| -> Option<Vec<u64>> {
        let core = text.trim().trim_start_matches('v').split(['-', '+']).next()?;
        let parts: Option<Vec<u64>> = core.split('.').map(|part| part.parse().ok()).collect();
        parts.filter(|parts| parts.len() == 3)
    };
    matches!((parse(next), parse(current)), (Some(next), Some(current)) if next > current)
}

/// What became of the last installation, judged by the version that is running now.
pub fn settle(dir: &Path, current: &str) -> Outcome {
    let file = attempt_file(dir);
    let Some(attempt) = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Attempt>(&bytes).ok()) else { return Outcome::Nothing };
    if newer(&attempt.version, current) {
        return Outcome::Failed(attempt);
    }
    let _ = std::fs::remove_file(file);
    Outcome::Updated(current.to_string())
}

/// Called once at start: tells about a finished update and remembers a failed one.
pub fn after_start(app: &AppHandle) {
    let current = app.package_info().version.to_string();
    let dir = app.state::<AppState>().data_dir.clone();
    match settle(&dir, &current) {
        Outcome::Nothing => {}
        Outcome::Updated(version) => crate::notify_open(app, &format!("VVVion Space обновлён до {version}"), "Что нового — в настройках, раздел «Обновления».", crate::Open::Panel("updates")),
        Outcome::Failed(attempt) => {
            tracing::warn!("update to {} was not installed", attempt.version);
            *app.state::<Pending>().failed.lock() = Some(attempt);
        }
    }
}

pub fn failed(app: &AppHandle) -> Option<String> {
    app.state::<Pending>().failed.lock().as_ref().map(|attempt| attempt.version.clone())
}

pub fn checked_at(app: &AppHandle) -> Option<i64> {
    *app.state::<Pending>().checked.lock()
}

/// Percent for the taskbar while an update is being downloaded.
pub fn percent(app: &AppHandle) -> Option<u64> {
    let active = progress(app).filter(|active| active.phase == "downloading")?;
    active.total.filter(|total| *total > 0).map(|total| (active.downloaded.min(total) as f64 / total as f64 * 100.0) as u64)
}

/// Asks for a release strictly newer than the running one. The site answers by this rule
/// too; a mistake on either side must never offer people the version they already have.
pub async fn look(app: &AppHandle) -> anyhow::Result<Option<Update>> {
    let update = app.updater()?.check().await?;
    *app.state::<Pending>().checked.lock() = Some(now());
    let current = app.package_info().version.to_string();
    Ok(update.filter(|update| newer(&update.version, &current)))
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
                    let refused = app.state::<Pending>().failed.lock().as_ref().is_some_and(|attempt| now() - attempt.at < REST_AFTER_FAILURE);
                    if !refused && idle(&app) {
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
        let Some(update) = look(app).await? else {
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
        crate::notify_open(
            app,
            &format!("Обновление VVVion Space {}", info.version),
            "Скачано и проверено. Нажмите, чтобы установить.",
            crate::Open::Panel("updates"),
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
        // Linux asks for the password at every installation, so a person starts it.
        && !cfg!(target_os = "linux")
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
    let attempt = Attempt { version: update.version.clone(), at: now() };
    let file = attempt_file(&state.data_dir);
    if let Err(error) = serde_json::to_vec(&attempt).map_err(std::io::Error::other).and_then(|bytes| std::fs::write(&file, bytes)) {
        tracing::warn!("cannot note the update attempt: {error}");
    }
    match update.install(&bytes) {
        Ok(()) => {
            // Windows never gets here (the plugin exits the process); other platforms restart.
            app.restart();
        }
        Err(e) => {
            *pending.failed.lock() = Some(attempt);
            *pending.ready.lock() = Some((update, bytes));
            Err(e.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_installed_version_is_never_an_update() {
        assert!(newer("0.5.0", "0.4.4"));
        assert!(newer("0.10.0", "0.9.9"));
        assert!(newer("v1.0.0", "0.9.9"));
        for (next, current) in [("0.5.0", "0.5.0"), ("v0.5.0", "0.5.0"), ("0.5.0+build", "0.5.0"), ("0.4.4", "0.5.0"), ("", "0.5.0"), ("latest", "0.5.0"), ("0.6", "0.5.0")] {
            assert!(!newer(next, current), "{next} against {current}");
        }
    }

    #[test]
    fn an_installation_is_judged_by_the_running_version() {
        let dir = std::env::temp_dir().join(format!("vv-update-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(settle(&dir, "0.5.0"), Outcome::Nothing);
        let attempt = Attempt { version: "0.5.0".into(), at: 5 };
        std::fs::write(attempt_file(&dir), serde_json::to_vec(&attempt).unwrap()).unwrap();
        assert_eq!(settle(&dir, "0.4.4"), Outcome::Failed(attempt));
        assert_eq!(settle(&dir, "0.5.0"), Outcome::Updated("0.5.0".into()));
        assert_eq!(settle(&dir, "0.5.0"), Outcome::Nothing, "told once");
        std::fs::write(attempt_file(&dir), b"broken").unwrap();
        assert_eq!(settle(&dir, "0.5.0"), Outcome::Nothing);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
