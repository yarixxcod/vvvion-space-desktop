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
    /// Check vvvion.space for updates (published on GitHub) and install them automatically.
    pub check_updates: bool,
    /// Folder for files downloaded from the site (Диск, attachments, music…).
    pub downloads_dir: PathBuf,
    /// Notify when a site download finishes.
    pub notify_downloads: bool,
    /// Last site path, restored on start.
    pub last_path: String,
    pub sidebar_compact: bool,
    /// Global shortcut that opens a new question from any program. Empty = off.
    pub quick_key: String,
    /// Download progress on the taskbar button.
    pub taskbar_progress: bool,
}

/// The offered shortcuts; anything else from the settings file is ignored.
pub const QUICK_KEYS: &[&str] = &["Ctrl+Alt+Space", "Ctrl+Shift+Space", "Alt+Shift+V"];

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
            quick_key: QUICK_KEYS[0].into(),
            taskbar_progress: true,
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
        if !self.quick_key.is_empty() && !QUICK_KEYS.contains(&self.quick_key.as_str()) {
            self.quick_key = QUICK_KEYS[0].into();
        }
        self.last_path = crate::nav::safe_site_path(&self.last_path).unwrap_or_else(|| "/".into());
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_of_an_older_version_keep_working() {
        let old: AppSettings = serde_json::from_str(r#"{"closeToTray":false,"zoom":1.2}"#).unwrap();
        let old = old.normalized();
        assert!(!old.close_to_tray && old.taskbar_progress);
        assert_eq!(old.quick_key, QUICK_KEYS[0]);
        let off = AppSettings { quick_key: String::new(), ..Default::default() }.normalized();
        assert_eq!(off.quick_key, "", "switched off stays off");
        let odd = AppSettings { quick_key: "Win+L".into(), ..Default::default() }.normalized();
        assert_eq!(odd.quick_key, QUICK_KEYS[0]);
    }
}
