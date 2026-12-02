use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Speed limits that apply only during a time window of the day (local time).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SpeedSchedule {
    pub enabled: bool,
    /// Hour 0..=23 when the window starts (inclusive).
    pub start_hour: u8,
    /// Hour 0..=23 when the window ends (exclusive). If end <= start the window wraps midnight.
    pub end_hour: u8,
    /// KiB/s, 0 = unlimited.
    pub download_limit_kib: u32,
    pub upload_limit_kib: u32,
}

impl Default for SpeedSchedule {
    fn default() -> Self {
        Self { enabled: false, start_hour: 9, end_hour: 18, download_limit_kib: 1024, upload_limit_kib: 256 }
    }
}

impl SpeedSchedule {
    pub fn is_active_at(&self, hour: u8) -> bool {
        if !self.enabled {
            return false;
        }
        let (s, e) = (self.start_hour % 24, self.end_hour % 24);
        if s == e {
            return true; // whole day
        }
        if s < e {
            hour >= s && hour < e
        } else {
            hour >= s || hour < e
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TorrentSettings {
    /// Default folder for new downloads.
    pub download_dir: PathBuf,
    /// How many torrents may download at the same time. 0 = unlimited.
    pub max_active_downloads: u32,
    /// Global limits, KiB/s. 0 = unlimited.
    pub download_limit_kib: u32,
    pub upload_limit_kib: u32,
    pub schedule: SpeedSchedule,
    /// Keep seeding after a download is complete.
    pub seed_after_complete: bool,
    /// Stop seeding when upload/download reaches this ratio. 0 = no limit.
    pub seed_ratio_limit: f64,
    /// Disables DHT and LSD for every torrent (private torrents never use them anyway).
    /// Needs an engine restart.
    pub privacy_mode: bool,
    /// Listen for and make uTP connections in addition to TCP. Needs restart.
    pub enable_utp: bool,
    /// Ask the router for a port forward via UPnP. Needs restart.
    pub enable_upnp: bool,
    /// Incoming port, 0 = random. Needs restart.
    pub listen_port: u16,
    /// Max peer connections per torrent.
    pub peer_limit: u32,
    pub preferred_countries: Vec<String>,
    pub undesired_countries: Vec<String>,
    /// Show a Windows notification when a download finishes.
    pub notify_on_complete: bool,
    /// Send outgoing torrent traffic through the local VPN SOCKS inbound.
    /// If VPN is down, torrents are paused instead of connecting directly.
    pub via_vpn: bool,
}

impl Default for TorrentSettings {
    fn default() -> Self {
        Self {
            download_dir: PathBuf::new(),
            max_active_downloads: 3,
            download_limit_kib: 0,
            upload_limit_kib: 0,
            schedule: SpeedSchedule::default(),
            seed_after_complete: true,
            seed_ratio_limit: 2.0,
            privacy_mode: false,
            enable_utp: true,
            enable_upnp: false,
            listen_port: 0,
            peer_limit: 128,
            preferred_countries: Vec::new(),
            undesired_countries: Vec::new(),
            notify_on_complete: true,
            via_vpn: false,
        }
    }
}

impl TorrentSettings {
    /// Clamp everything to sane ranges so a broken settings file can't hurt.
    pub fn normalized(mut self) -> Self {
        self.max_active_downloads = self.max_active_downloads.min(50);
        self.peer_limit = self.peer_limit.clamp(5, 500);
        for countries in [&mut self.preferred_countries, &mut self.undesired_countries] {
            countries.retain_mut(|code| {
                code.make_ascii_uppercase();
                code.len() == 2 && code.bytes().all(|b| b.is_ascii_uppercase())
            });
            countries.sort_unstable();
            countries.dedup();
        }
        self.undesired_countries.retain(|c| !self.preferred_countries.contains(c));
        self.schedule.start_hour %= 24;
        self.schedule.end_hour %= 24;
        if !self.seed_ratio_limit.is_finite() || self.seed_ratio_limit < 0.0 {
            self.seed_ratio_limit = 0.0;
        }
        self.seed_ratio_limit = self.seed_ratio_limit.min(1000.0);
        self
    }

    /// Effective (download, upload) limits in KiB/s for the given local hour. 0 = unlimited.
    pub fn effective_limits(&self, hour: u8) -> (u32, u32) {
        if self.schedule.is_active_at(hour) {
            (self.schedule.download_limit_kib, self.schedule.upload_limit_kib)
        } else {
            (self.download_limit_kib, self.upload_limit_kib)
        }
    }

    /// Settings that require recreating the librqbit session.
    pub fn needs_restart(&self, other: &Self) -> bool {
        self.privacy_mode != other.privacy_mode
            || self.enable_utp != other.enable_utp
            || self.enable_upnp != other.enable_upnp
            || self.listen_port != other.listen_port
            || self.peer_limit != other.peer_limit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_window() {
        let s = SpeedSchedule { enabled: true, start_hour: 9, end_hour: 18, ..Default::default() };
        assert!(s.is_active_at(9));
        assert!(s.is_active_at(17));
        assert!(!s.is_active_at(18));
        assert!(!s.is_active_at(3));
        let night = SpeedSchedule { enabled: true, start_hour: 22, end_hour: 6, ..Default::default() };
        assert!(night.is_active_at(23));
        assert!(night.is_active_at(2));
        assert!(!night.is_active_at(12));
        let off = SpeedSchedule { enabled: false, ..night };
        assert!(!off.is_active_at(23));
    }

    #[test]
    fn effective_limits_follow_schedule() {
        let mut t = TorrentSettings { download_limit_kib: 0, upload_limit_kib: 100, ..Default::default() };
        t.schedule = SpeedSchedule { enabled: true, start_hour: 9, end_hour: 18, download_limit_kib: 500, upload_limit_kib: 50 };
        assert_eq!(t.effective_limits(10), (500, 50));
        assert_eq!(t.effective_limits(20), (0, 100));
    }

    #[test]
    fn normalization_clamps() {
        let t = TorrentSettings { peer_limit: 100_000, seed_ratio_limit: f64::NAN, max_active_downloads: 999, ..Default::default() }.normalized();
        assert_eq!(t.peer_limit, 500);
        assert_eq!(t.seed_ratio_limit, 0.0);
        assert_eq!(t.max_active_downloads, 50);
    }

    #[test]
    fn partial_json_uses_defaults() {
        let t: TorrentSettings = serde_json::from_str(r#"{"maxActiveDownloads":1}"#).unwrap();
        assert_eq!(t.max_active_downloads, 1);
        assert!(t.seed_after_complete);
    }
}
