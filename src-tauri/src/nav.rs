//! URL policy for the site webview and parsing of things opened from Windows
//! (magnet links, .torrent files, vvvion:// links).

use std::path::PathBuf;
use url::Url;

pub const SITE_ORIGIN: &str = "https://vvvion.space";
pub const SITE_HOST: &str = "vvvion.space";

/// Hosts the site legitimately navigates to at the top level during sign-in
/// (the Grok auth broker and its upstream Google / X providers).
const AUTH_HOSTS: &[&str] = &[
    "auth.grok.me",
    "grok.com",
    "accounts.grok.com",
    "accounts.google.com",
    "x.com",
    "api.x.com",
    "twitter.com",
    "api.twitter.com",
];

#[derive(Debug, PartialEq, Eq)]
pub enum NavDecision {
    /// Load inside the site webview.
    Allow,
    /// Open in the user's default browser instead.
    External(Url),
    /// Hand the magnet link to VVVion Torrents.
    Magnet(String),
    /// Block silently (javascript:, file:, unknown schemes…).
    Deny,
}

pub fn is_site(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && matches!(url.host_str(), Some(SITE_HOST) | Some("www.vvvion.space"))
}

fn host_matches(host: &str, allowed: &str) -> bool {
    host == allowed || host.ends_with(&format!(".{allowed}"))
}

pub fn decide(url: &Url) -> NavDecision {
    match url.scheme() {
        "https" => {
            let host = url.host_str().unwrap_or("");
            if is_site(url) || AUTH_HOSTS.iter().any(|h| host_matches(host, h)) {
                NavDecision::Allow
            } else {
                NavDecision::External(url.clone())
            }
        }
        "http" => NavDecision::External(url.clone()),
        "about" | "blob" | "data" => {
            if url.as_str() == "about:blank" || url.scheme() == "blob" {
                NavDecision::Allow
            } else {
                NavDecision::Deny
            }
        }
        "magnet" => NavDecision::Magnet(url.to_string()),
        "mailto" | "tel" | "tg" => NavDecision::External(url.clone()),
        _ => NavDecision::Deny,
    }
}

/// A file of the site in a new tab (a PDF, a picture) must not replace the site itself.
pub fn is_site_file(url: &Url) -> bool {
    is_site(url) && url.path().starts_with("/api/") && !url.path().starts_with("/api/auth/")
}

/// Only plain same-site paths: "/c/chat", "/chat/abc?x=1". No scheme, no "//", no backslashes.
pub fn safe_site_path(path: &str) -> Option<String> {
    let p = path.trim();
    if p.is_empty() || p.len() > 500 || !p.starts_with('/') || p.starts_with("//") {
        return None;
    }
    if p.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\' || c == '<' || c == '>' || c == '"' || c == '`') {
        return None;
    }
    if p.contains("://") {
        return None;
    }
    let url = Url::parse(&format!("{SITE_ORIGIN}{p}")).ok()?;
    if url.path() == "/api" || url.path().starts_with("/api/") {
        return None;
    }
    if url.path().trim_end_matches('/') == "/c/chat" {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("place", "chat");
        query.extend_pairs(url.query_pairs().filter(|(key, _)| key != "place"));
        return Some(format!("/?{}", query.finish()));
    }
    Some(p.to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub enum OpenRequest {
    Magnet(String),
    TorrentFile(PathBuf),
    SitePath(String),
    VpnImport(VpnImport),
    /// The rows of the menu of the icon: a new question and the panels of the program.
    Ask,
    Panel(&'static str),
}

#[derive(PartialEq, Eq)]
pub struct VpnImport {
    pub url: String,
    pub name: Option<String>,
}

impl std::fmt::Debug for VpnImport {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("VpnImport { .. }")
    }
}

impl VpnImport {
    pub fn new(url: String, name: Option<String>) -> Option<Self> {
        crate::vpn::vpn_url(&url).then(|| Self {
            url,
            name: name.map(|name| vvvion_vpn::label(&name)),
        })
    }
}

pub fn vpn_import_allowed() -> bool {
    rate_limit(&IMPORT_TIMES, 3, 30)
}

/// At most 3 external browser opens per 10 seconds from the site webview.
pub fn external_open_allowed() -> bool {
    rate_limit(&EXTERNAL_TIMES, 3, 10)
}

fn rate_limit(slot: &parking_lot::Mutex<Vec<std::time::Instant>>, limit: usize, window_secs: u64) -> bool {
    use std::time::{Duration, Instant};
    let mut times = slot.lock();
    let now = Instant::now();
    times.retain(|time| now.duration_since(*time) < Duration::from_secs(window_secs));
    if times.len() >= limit {
        return false;
    }
    times.push(now);
    true
}

static IMPORT_TIMES: parking_lot::Mutex<Vec<std::time::Instant>> = parking_lot::const_mutex(Vec::new());
static EXTERNAL_TIMES: parking_lot::Mutex<Vec<std::time::Instant>> = parking_lot::const_mutex(Vec::new());

fn parse_vpn_import(url: &Url) -> Option<VpnImport> {
    if url.path() != "/import" || url.fragment().is_some() || !url.username().is_empty()
        || url.password().is_some() || url.port().is_some() {
        return None;
    }
    let mut source = None;
    let mut title = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "url" if source.is_none() => source = Some(value.into_owned()),
            "name" if title.is_none() => title = Some(value.into_owned()),
            _ => return None,
        }
    }
    VpnImport::new(source?, title)
}

/// Parses command-line arguments Windows passes when the user opens a magnet link,
/// a .torrent file or a vvvion:// link.
pub fn parse_args<I: IntoIterator<Item = String>>(args: I) -> Vec<OpenRequest> {
    let mut out = Vec::new();
    for a in args.into_iter().skip(1) {
        let mut a = a.trim().trim_matches('"').to_string();
        // The Linux desktop names a file by its address.
        if a.starts_with("file:///") {
            let Some(path) = Url::parse(&a).ok().and_then(|url| url.to_file_path().ok()) else { continue };
            a = path.to_string_lossy().into_owned();
        }
        if a.is_empty() || a.starts_with("--") {
            continue;
        }
        let lower = a.to_ascii_lowercase();
        if lower.starts_with("magnet:?") {
            if a.len() <= 8192 {
                out.push(OpenRequest::Magnet(a));
            }
        } else if lower.starts_with("vvvion://") {
            // vvvion://open/c/chat -> /?place=chat
            if let Ok(u) = Url::parse(&a) {
                if u.host_str() == Some("vpn") {
                    if a.len() <= 1024 {
                        if let Some(import) = parse_vpn_import(&u) {
                            out.push(OpenRequest::VpnImport(import));
                        }
                    }
                    continue;
                }
                if let Some(row) = match u.host_str() {
                    Some("ask") => Some(OpenRequest::Ask),
                    Some("messages") if u.path().len() < 2 => Some(OpenRequest::SitePath("/?place=chat".into())),
                    Some("torrents") => Some(OpenRequest::Panel("torrents")),
                    Some("connect") => Some(OpenRequest::Panel("vpn")),
                    _ => None,
                } {
                    out.push(row);
                    continue;
                }
                let path = match u.host_str() {
                    Some("open") | None => u.path().to_string(),
                    Some(h) => format!("/{h}{}", u.path()),
                };
                let full = match u.query() {
                    Some(q) => format!("{path}?{q}"),
                    None => path,
                };
                if let Some(p) = safe_site_path(&full) {
                    out.push(OpenRequest::SitePath(p));
                }
            }
        } else if lower.ends_with(".torrent") {
            let p = PathBuf::from(&a);
            if p.is_absolute() {
                out.push(OpenRequest::TorrentFile(p));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_of_the_site_are_told_from_its_pages() {
        for (address, file) in [("https://vvvion.space/api/disk/abc", true), ("https://vvvion.space/?place=disk", false), ("https://vvvion.space/api/auth/callback/x", false), ("https://vvvion.space/c/feed", false), ("https://example.com/api/disk/abc", false)] {
            assert_eq!(is_site_file(&Url::parse(address).unwrap()), file, "{address}");
        }
    }

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn vpn_import_deep_link_is_restricted_and_redacted() {
        let token = "test-only-token-012345";
        let url = format!("https://vvvion.space/api/vpn/{token}");
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("url", &url);
        let link = format!("vvvion://vpn/import?{}", query.finish());
        let parsed = parse_args(["vvvion".into(), link.clone()]);
        assert!(matches!(&parsed[..], [OpenRequest::VpnImport(import)] if import.url == url));
        assert!(!format!("{parsed:?}").contains(token));
        assert!(parse_args(["vvvion".into(), format!("{link}&url=other")]).is_empty());
        assert!(parse_args(["vvvion".into(), "vvvion://vpn/open?url=https://example.org".into()]).is_empty());
    }

    #[test]
    fn external_opens_are_rate_limited() {
        assert!(external_open_allowed());
        assert!(external_open_allowed());
        assert!(external_open_allowed());
        assert!(!external_open_allowed());
    }

    #[test]
    fn auth_hosts_are_in_app_not_external() {
        assert_eq!(decide(&u("https://accounts.google.com/o/oauth2/v2/auth")), NavDecision::Allow);
        assert_eq!(decide(&u("https://x.com/i/flow/login")), NavDecision::Allow);
        assert!(matches!(decide(&u("https://example.com/out")), NavDecision::External(_)));
    }

    #[test]
    fn site_and_auth_are_allowed() {
        assert_eq!(decide(&u("https://vvvion.space/c/chat")), NavDecision::Allow);
        assert_eq!(decide(&u("https://auth.grok.me/oauth2/authorize?x=1")), NavDecision::Allow);
        assert_eq!(decide(&u("https://accounts.google.com/o/oauth2")), NavDecision::Allow);
    }

    #[test]
    fn other_sites_open_externally() {
        assert!(matches!(decide(&u("https://youtube.com/watch?v=1")), NavDecision::External(_)));
        assert!(matches!(decide(&u("http://vvvion.space/")), NavDecision::External(_)));
        assert!(matches!(decide(&u("https://vvvion.space.evil.com/")), NavDecision::External(_)));
        assert!(matches!(decide(&u("https://evilvvvion.space/")), NavDecision::External(_)));
        assert!(matches!(decide(&u("https://vvvion.space:8443/")), NavDecision::External(_)));
    }

    #[test]
    fn dangerous_schemes_are_denied() {
        assert_eq!(decide(&u("javascript:alert(1)")), NavDecision::Deny);
        assert_eq!(decide(&u("file:///C:/Windows/System32")), NavDecision::Deny);
        assert_eq!(decide(&u("ms-settings:privacy")), NavDecision::Deny);
        assert!(matches!(decide(&u("magnet:?xt=urn:btih:abc")), NavDecision::Magnet(_)));
    }

    #[test]
    fn site_paths() {
        assert_eq!(safe_site_path("/c/chat"), Some("/?place=chat".into()));
        assert_eq!(safe_site_path("/c/chat?place=shop&lang=ru"), Some("/?place=chat&lang=ru".into()));
        assert_eq!(safe_site_path("/chat/abc?x=1"), Some("/chat/abc?x=1".into()));
        assert_eq!(safe_site_path("//evil.com"), None);
        assert_eq!(safe_site_path("https://evil.com"), None);
        assert_eq!(safe_site_path("/a\\b"), None);
        assert_eq!(safe_site_path("/api/auth/sign-out"), None);
        assert_eq!(safe_site_path("/api?x=1"), None);
        assert_eq!(safe_site_path("/c/%2e%2e/api/auth/sign-out"), None);
        assert_eq!(safe_site_path("/x\"onload"), None);
    }

    #[cfg(not(windows))]
    #[test]
    fn a_file_opened_from_a_linux_folder() {
        let opened = parse_args(vec!["app".into(), "file:///home/me/%D0%BC%D0%BE%D0%B9%20%D1%84%D0%B0%D0%B9%D0%BB.torrent".into(), "file:///home/me/photo.png".into()]);
        assert_eq!(opened, vec![OpenRequest::TorrentFile("/home/me/мой файл.torrent".into())]);
    }

    #[test]
    fn args_parsing() {
        #[cfg(windows)]
        let file = "C:\\Users\\me\\Downloads\\debian.torrent";
        #[cfg(not(windows))]
        let file = "/home/me/debian.torrent";
        let r = parse_args(vec![
            "app.exe".to_string(),
            "--minimized".into(),
            "magnet:?xt=urn:btih:e75a1a6b922815d64cfa9b8904208d3a85143495".into(),
            file.into(),
            "relative.torrent".into(),
            "vvvion://open/c/feed".into(),
            "vvvion://open//evil.com".into(),
        ]);
        assert_eq!(r.len(), 3);
        assert!(matches!(r[0], OpenRequest::Magnet(_)));
        assert!(matches!(r[1], OpenRequest::TorrentFile(_)));
        assert_eq!(r[2], OpenRequest::SitePath("/c/feed".into()));
        let rows = parse_args(["app".into(), "vvvion://ask".into(), "vvvion://torrents".into(), "vvvion://messages".into()]);
        assert_eq!(rows, [OpenRequest::Ask, OpenRequest::Panel("torrents"), OpenRequest::SitePath("/?place=chat".into())]);
    }
}
