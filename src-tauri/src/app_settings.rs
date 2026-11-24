//! Desktop shell settings (window/tray/autostart/zoom). Stored in AppData as JSON.
//! Never contains secrets: the VVVion session lives in WebView2's own cookie store.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    /// Closing the window hides it to the tray instead of quitting.
    pub close_to_tray: bool,
    /// Start hidden in the tray (used by autostart).
    pub start_minimized: bool,
    pub autostart: bool,
    /// "system" | "dark" | "light" for the native panels.
    pub theme: String,
    /// Site zoom, 0.5..=2.0.
    pub zoom: f64,
    /// Register as the handler for magnet: links.
    pub magnet_handler: bool,
    /// Global media keys (Play/Pause, Next, Prev) control the site player even when
    /// the window is not focused. Off by default: WebView2 already reacts to media
    /// keys through the system media overlay, and two handlers would double-toggle.
    pub global_media_keys: bool,
    /// Check vvvion.space for updates and install them automatically.
    pub check_updates: bool,
    /// Folder for files downloaded from the site (Диск, attachments, music…).
    pub downloads_dir: PathBuf,
    /// Notify when a site download finishes.
    pub notify_downloads: bool,
    /// Last site path, restored on start.
    pub last_path: String,
    pub sidebar_compact: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            start_minimized: false,
            autostart: false,
            theme: "system".into(),
            zoom: 1.0,
            magnet_handler: true,
            global_media_keys: false,
            check_updates: true,
            downloads_dir: PathBuf::new(),
            notify_downloads: true,
            last_path: "/".into(),
            sidebar_compact: false,
        }
    }
}

impl AppSettings {
    pub fn normalized(mut self) -> Self {
        if !self.zoom.is_finite() {
            self.zoom = 1.0;
        }
        self.zoom = self.zoom.clamp(0.5, 2.0);
        if !matches!(self.theme.as_str(), "system" | "dark" | "light") {
            self.theme = "system".into();
        }
        if crate::nav::safe_site_path(&self.last_path).is_none() {
            self.last_path = "/".into();
        }
        self
    }

    pub fn load(dir: &Path) -> Self {
        std::fs::read(dir.join("settings.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<AppSettings>(&b).ok())
            .unwrap_or_default()
            .normalized()
    }

    pub fn save(&self, dir: &Path) -> anyhow::Result<()> {
        std::fs::create_dir_all(dir)?;
        let tmp = dir.join("settings.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(tmp, dir.join("settings.json"))?;
        Ok(())
    }
}
