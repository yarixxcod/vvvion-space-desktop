//! Files downloaded from the site webview (Диск, attachments, music…). WebView2 does
//! the transfer; we pick a safe destination, keep a small list and notify on finish.

use parking_lot::Mutex;
use serde::Serialize;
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

#[derive(Default)]
pub struct Downloads {
    items: Mutex<Vec<SiteDownload>>,
    seq: Mutex<u64>,
}

/// Makes a file name safe for Windows and unique inside `dir`.
pub fn safe_destination(dir: &Path, suggested: &str) -> PathBuf {
    let base = suggested.rsplit(['/', '\\']).next().unwrap_or("download");
    let mut name: String = base
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    name = name.trim().trim_end_matches(['.', ' ']).to_string();
    if name.is_empty() || vvvion_torrent::sanitize::check_component(&name).is_err() {
        name = format!("download-{}", chrono_like_now());
    }
    let name: String = name.chars().take(180).collect();
    let mut candidate = dir.join(&name);
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name.clone(), String::new()),
    };
    let mut i = 1;
    while candidate.exists() && i < 10_000 {
        candidate = dir.join(format!("{stem} ({i}){ext}"));
        i += 1;
    }
    candidate
}

fn chrono_like_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

impl Downloads {
    pub fn start(&self, url: &str, path: PathBuf) -> u64 {
        let mut seq = self.seq.lock();
        *seq += 1;
        let id = *seq;
        let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let mut items = self.items.lock();
        items.push(SiteDownload {
            id,
            url: redact(url),
            risky: vvvion_torrent::sanitize::is_risky(&path),
            file_name,
            path,
            state: "active".into(),
            started_at: chrono_like_now(),
            finished_at: None,
        });
        if items.len() > 200 {
            let cut = items.len() - 200;
            items.drain(..cut);
        }
        id
    }

    /// Marks the most recent active download for `url` as finished.
    pub fn finish(&self, url: &str, path: Option<PathBuf>, success: bool) -> Option<SiteDownload> {
        let url = redact(url);
        let mut items = self.items.lock();
        let item = items.iter_mut().rev().find(|d| d.url == url && d.state == "active")?;
        item.state = if success { "done".into() } else { "failed".into() };
        item.finished_at = Some(chrono_like_now());
        if let Some(p) = path {
            if !p.as_os_str().is_empty() {
                item.file_name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                item.path = p;
            }
        }
        Some(item.clone())
    }

    pub fn list(&self) -> Vec<SiteDownload> {
        let mut v = self.items.lock().clone();
        v.reverse();
        v
    }

    pub fn get(&self, id: u64) -> Option<SiteDownload> {
        self.items.lock().iter().find(|d| d.id == id).cloned()
    }

    pub fn clear_finished(&self) {
        self.items.lock().retain(|d| d.state == "active");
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
        let a = safe_destination(&dir, "../../evil.txt");
        assert_eq!(a, dir.join("evil.txt"));
        std::fs::write(&a, b"x").unwrap();
        let b = safe_destination(&dir, "evil.txt");
        assert_eq!(b, dir.join("evil (1).txt"));
        let c = safe_destination(&dir, "CON");
        assert!(c.file_name().unwrap().to_string_lossy().starts_with("download-"));
        let d = safe_destination(&dir, "a:b?.mp3");
        assert_eq!(d, dir.join("a_b_.mp3"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn urls_are_redacted() {
        assert_eq!(redact("https://s3.example.com/f.mp3?X-Amz-Signature=secret#x"), "https://s3.example.com/f.mp3");
    }
}
