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
    Some(p.to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub enum OpenRequest {
    Magnet(String),
    TorrentFile(PathBuf),
    SitePath(String),
}

/// Parses command-line arguments Windows passes when the user opens a magnet link,
/// a .torrent file or a vvvion:// link.
pub fn parse_args<I: IntoIterator<Item = String>>(args: I) -> Vec<OpenRequest> {
    let mut out = Vec::new();
    for a in args.into_iter().skip(1) {
        let a = a.trim().trim_matches('"').to_string();
        if a.is_empty() || a.starts_with("--") {
            continue;
        }
        let lower = a.to_ascii_lowercase();
        if lower.starts_with("magnet:?") {
            if a.len() <= 8192 {
                out.push(OpenRequest::Magnet(a));
            }
        } else if lower.starts_with("vvvion://") {
            // vvvion://open/c/chat -> /c/chat
            if let Ok(u) = Url::parse(&a) {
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

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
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
        assert_eq!(safe_site_path("/c/chat"), Some("/c/chat".into()));
        assert_eq!(safe_site_path("/chat/abc?x=1"), Some("/chat/abc?x=1".into()));
        assert_eq!(safe_site_path("//evil.com"), None);
        assert_eq!(safe_site_path("https://evil.com"), None);
        assert_eq!(safe_site_path("/a\\b"), None);
        assert_eq!(safe_site_path("/api/auth/sign-out"), None);
        assert_eq!(safe_site_path("/api?x=1"), None);
        assert_eq!(safe_site_path("/c/%2e%2e/api/auth/sign-out"), None);
        assert_eq!(safe_site_path("/x\"onload"), None);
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
    }
}
