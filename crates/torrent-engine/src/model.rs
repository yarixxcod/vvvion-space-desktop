use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TorrentStatus {
    /// Waiting for metadata from peers (magnet link).
    Metadata,
    /// Waiting in the download queue.
    Queued,
    Downloading,
    /// Hash-checking existing data.
    Checking,
    Seeding,
    Paused,
    /// Finished and not seeding.
    Completed,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentView {
    pub id: usize,
    pub info_hash: String,
    pub name: String,
    pub status: TorrentStatus,
    /// 0.0..=1.0 of the selected files.
    pub progress: f64,
    pub total_bytes: u64,
    pub downloaded_bytes: u64,
    pub uploaded_bytes: u64,
    pub ratio: f64,
    pub download_bps: u64,
    pub upload_bps: u64,
    pub peers: u32,
    pub seeds: u32,
    pub eta_secs: Option<u64>,
    pub output_folder: PathBuf,
    pub error: Option<String>,
    pub added_at: i64,
    pub completed_at: Option<i64>,
    pub file_count: usize,
    pub private: bool,
    pub queue_position: u64,
    pub finished: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileView {
    pub index: usize,
    pub path: String,
    pub length: u64,
    pub downloaded: u64,
    pub selected: bool,
    pub high_priority: bool,
    pub risky: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerView {
    pub ip: std::net::IpAddr,
    pub port: u16,
    pub client: Option<String>,
    pub country: Option<String>,
    pub download_bps: Option<u64>,
    pub upload_bps: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentDetails {
    pub peer_list: Vec<PeerView>,
    #[serde(flatten)]
    pub torrent: TorrentView,
    pub files: Vec<FileView>,
    pub trackers_hint: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFile {
    pub index: usize,
    pub path: String,
    pub length: u64,
    pub risky: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentPreview {
    pub preview_id: String,
    pub info_hash: String,
    pub name: String,
    pub total_bytes: u64,
    pub file_count: usize,
    pub files: Vec<PreviewFile>,
    pub private: bool,
    pub already_added: bool,
    pub default_folder: PathBuf,
    pub free_space: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddRequest {
    pub preview_id: String,
    pub folder: PathBuf,
    /// Indices of files to download. Empty = all.
    #[serde(default)]
    pub selected: Vec<usize>,
    /// Indices to download before the rest.
    #[serde(default)]
    pub high_priority: Vec<usize>,
    #[serde(default)]
    pub start_paused: bool,
    /// Extra peers to connect to (e.g. a LAN seeder). Not exposed to the web UI.
    #[serde(skip)]
    pub initial_peers: Vec<std::net::SocketAddr>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub info_hash: String,
    pub name: String,
    pub total_bytes: u64,
    pub folder: PathBuf,
    pub added_at: i64,
    pub completed_at: Option<i64>,
    pub removed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSummary {
    pub total: usize,
    pub downloading: usize,
    pub seeding: usize,
    pub download_bps: u64,
    pub upload_bps: u64,
    pub dht_enabled: bool,
    pub listen_port: Option<u16>,
    pub effective_download_limit_kib: u32,
    pub effective_upload_limit_kib: u32,
    pub schedule_active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum EngineEvent {
    Completed { info_hash: String, name: String, folder: PathBuf },
    Error { info_hash: String, name: String, message: String },
}
