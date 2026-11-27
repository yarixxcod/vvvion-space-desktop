//! Files downloaded from the site webview (Диск, attachments, music…). WebView2 does
//! the transfer; we pick a safe destination, keep a small list and notify on finish.

use parking_lot::Mutex;
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteDownload {
    pub id: u64,
    pub url: String,
    pub file_name: String,
    pub path: PathBuf,
    /// "active" | "done" | "failed"
    pub state: String,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub risky: bool,
}

struct DownloadEntry {
    item: SiteDownload,
    url_hash: u64,
}

#[derive(Default)]
struct DownloadState {
    entries: Vec<DownloadEntry>,
    seq: u64,
}

#[derive(Default)]
pub struct Downloads(Mutex<DownloadState>);

fn url_hash(url: &str) -> u64 {
    let mut hash = DefaultHasher::new();
    url.hash(&mut hash);
    hash.finish()
}

/// Creates a Windows-safe file name. The extension survives length limiting.
fn safe_name(suggested: &str) -> (String, String) {
    let base = suggested.rsplit(['/', '\\']).next().unwrap_or("download");
    let name: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && e.encode_utf16().count() <= 32 => (s, format!(".{e}")),
        _ => (name, String::new()),
    };
    let mut units = 0;
    let stem: String = stem
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 180 - ext.encode_utf16().count()
        })
        .collect();
    let stem = stem.trim_end_matches(['.', ' ']);
    if stem.is_empty() || vvvion_torrent::sanitize::check_component(&format!("{stem}{ext}")).is_err() {
        (format!("download-{}", chrono_like_now()), ext)
    } else {
        (stem.to_owned(), ext)
    }
}

fn chrono_like_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn same_path(left: &Path, right: &Path) -> bool {
    if cfg!(windows) {
        left.to_string_lossy().to_lowercase() == right.to_string_lossy().to_lowercase()
    } else {
        left == right
    }
}

impl Downloads {
    /// Reserves a destination while holding the same lock used to register the download.
    pub fn start(&self, url: &str, dir: &Path, suggested: &str) -> Option<PathBuf> {
        let (stem, ext) = safe_name(suggested);
        let mut state = self.0.lock();
        let path = (0..10_000)
            .map(|i| {
                if i == 0 {
                    dir.join(format!("{stem}{ext}"))
                } else {
                    dir.join(format!("{stem} ({i}){ext}"))
                }
            })
            .find(|candidate| {
                !state.entries.iter().any(|entry| {
                    entry.item.state == "active" && same_path(candidate, &entry.item.path)
                }) && std::fs::symlink_metadata(candidate).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            })?;
        state.seq += 1;
        let item = SiteDownload {
            id: state.seq,
            url: redact(url),
            risky: vvvion_torrent::sanitize::is_risky(&path),
            file_name: path.file_name()?.to_string_lossy().into_owned(),
            path: path.clone(),
            state: "active".into(),
            started_at: chrono_like_now(),
            finished_at: None,
        };
        state.entries.push(DownloadEntry { item, url_hash: url_hash(url) });
        Some(path)
    }

    pub fn finish(&self, url: &str, path: Option<PathBuf>, success: bool) -> Option<SiteDownload> {
        let mut state = self.0.lock();
        let hash = url_hash(url);
        let mut candidates = state.entries.iter_mut().filter(|entry| {
            entry.item.state == "active" && entry.url_hash == hash
        });
        let entry = match path {
            Some(p) if !p.as_os_str().is_empty() => {
                candidates.find(|entry| same_path(&entry.item.path, &p))
            }
            // WebView2 provides no path for an interrupted download.
            _ => candidates.next(),
        }?;
        entry.item.state = if success { "done".into() } else { "failed".into() };
        entry.item.finished_at = Some(chrono_like_now());
        let finished = entry.item.clone();
        let mut excess = state.entries.iter().filter(|entry| entry.item.state != "active").count().saturating_sub(200);
        state.entries.retain(|entry| {
            if excess > 0 && entry.item.state != "active" {
                excess -= 1;
                return false;
            }
            true
        });
        Some(finished)
    }

    pub fn has_active(&self) -> bool {
        self.0.lock().entries.iter().any(|entry| entry.item.state == "active")
    }

    pub fn list(&self) -> Vec<SiteDownload> {
        self.0.lock().entries.iter().rev().map(|entry| entry.item.clone()).collect()
    }

    pub fn get(&self, id: u64) -> Option<SiteDownload> {
        self.0.lock().entries.iter().find(|entry| entry.item.id == id).map(|entry| entry.item.clone())
    }

    pub fn clear_finished(&self) {
        self.0.lock().entries.retain(|entry| entry.item.state == "active");
    }
}

/// Download URLs may carry signed tokens (S3 presigned links). Keep only origin + path.
fn redact(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(mut u) => {
            u.set_query(None);
            u.set_fragment(None);
            let _ = u.set_username("");
            let _ = u.set_password(None);
            u.to_string()
        }
        Err(_) => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn destination_is_safe_and_unique() {
        let dir = std::env::temp_dir().join(format!("vv-dl-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let downloads = Downloads::default();
        let url = "https://example.com/f?signature=one";
        let other = "https://example.com/f?signature=two";
        let a = downloads.start(url, &dir, "../../evil.txt").unwrap();
        assert_eq!(a, dir.join("evil.txt"));
        let b = downloads.start(url, &dir, "evil.txt").unwrap();
        assert_eq!(b, dir.join("evil (1).txt"));
        let c = downloads.start(other, &dir, "CON").unwrap();
        assert!(c.file_name().unwrap().to_string_lossy().starts_with("download-"));
        let d = downloads.start(url, &dir, "a:b?.mp3").unwrap();
        assert_eq!(d, dir.join("a_b_.mp3"));
        let second = downloads.finish(url, Some(b), true).unwrap();
        assert_eq!(second.file_name, "evil (1).txt");
        let failed = downloads.finish(other, None, false).unwrap();
        assert_eq!(failed.path, c);
        assert_eq!(downloads.finish(url, Some(a.clone()), true).unwrap().path, a);
        std::fs::write(&a, b"x").unwrap();
        assert_ne!(downloads.start(url, &dir, "evil.txt").unwrap(), a);
        let long_name = format!("{}.torrent", "😀".repeat(135));
        let (stem, ext) = safe_name(&long_name);
        assert!(stem.encode_utf16().count() + ext.encode_utf16().count() <= 180);
        assert_eq!(ext, ".torrent");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn urls_are_redacted() {
        assert_eq!(redact("https://s3.example.com/f.mp3?X-Amz-Signature=secret#x"), "https://s3.example.com/f.mp3");
    }
}
