use crate::model::HistoryEntry;
use crate::settings::TorrentSettings;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Our own per-torrent bookkeeping (librqbit keeps pieces/fastresume itself).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TorrentMeta {
    pub name: String,
    pub added_at: i64,
    pub completed_at: Option<i64>,
    pub queue_pos: u64,
    /// The user pressed pause.
    pub user_paused: bool,
    /// Paused by the queue (too many active downloads).
    pub queued: bool,
    /// Seeding was stopped by the ratio/seeding policy.
    pub seeding_stopped: bool,
    /// The user explicitly resumed seeding of a finished torrent; ignore the ratio rule.
    pub force_seed: bool,
    pub notified: bool,
    /// Full user selection when a high-priority phase is running.
    pub pending_selection: Option<Vec<usize>>,
    pub high_priority: Vec<usize>,
    pub trackers: Vec<String>,
    pub error_notified: bool,
    /// Paused because "Торренты через VPN" is on and VPN is not connected.
    pub vpn_held: bool,
    /// Risky files in this torrent already received a Zone.Identifier stream.
    pub motw_marked: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PersistState {
    pub version: u32,
    pub settings: TorrentSettings,
    pub torrents: HashMap<String, TorrentMeta>,
    pub history: Vec<HistoryEntry>,
    pub next_queue_pos: u64,
}

pub fn state_path(dir: &Path) -> PathBuf {
    dir.join("vvvion-torrents.json")
}

pub fn load(dir: &Path) -> PersistState {
    let path = state_path(dir);
    match std::fs::read(&path) {
        Ok(bytes) if bytes.len() < 32 * 1024 * 1024 => match serde_json::from_slice::<PersistState>(&bytes) {
            Ok(mut s) => {
                s.settings = s.settings.normalized();
                s
            }
            Err(e) => {
                tracing::warn!("torrent state file is corrupted, starting fresh: {e}");
                let _ = std::fs::rename(&path, path.with_extension("json.broken"));
                PersistState::default()
            }
        },
        _ => PersistState::default(),
    }
}

/// Atomic write: temp file + rename, so a crash never leaves a half-written file.
pub fn save(dir: &Path, state: &PersistState) -> anyhow::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = state_path(dir);
    let tmp = path.with_extension("json.tmp");
    let mut s = state.clone();
    if s.history.len() > 500 {
        let cut = s.history.len() - 500;
        s.history.drain(..cut);
    }
    std::fs::write(&tmp, serde_json::to_vec_pretty(&s)?)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}
