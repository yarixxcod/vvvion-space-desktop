mod links;
mod settings;

pub use settings::{Capture, Routing, Settings};
use std::path::Path;

use base64::{engine::general_purpose as b64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const MAX_BODY: usize = 2 * 1024 * 1024;
pub const MAX_NODES: usize = 500;
pub const SITE_PREFIX: &str = "https://vvvion.space/api/vpn/";

pub fn valid_site_url(value: &str) -> bool {
    value.strip_prefix(SITE_PREFIX).is_some_and(|token| {
        (20..=80).contains(&token.len())
            && token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}

pub fn label(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect()
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Node {
    pub name: String,
    pub kind: String,
    pub transport: String,
    pub warning: Option<String>,
    pub outbound: Option<Value>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Quota {
    pub upload: Option<u64>,
    pub download: Option<u64>,
    pub total: Option<u64>,
    pub expire: Option<u64>,
}

impl Quota {
    pub fn parse(text: &str) -> Self {
        let mut q = Self::default();
        for pair in text.split(';') {
            let Some((key, value)) = pair.split_once('=') else {
                continue;
            };
            let number = value.trim().parse().ok();
            match key.trim() {
                "upload" => q.upload = number,
                "download" => q.download = number,
                "total" => q.total = number,
                "expire" => q.expire = number.filter(|n| *n != 0),
                _ => {}
            }
        }
        q
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub source: Option<String>,
    pub quota: Quota,
    pub nodes: Vec<Node>,
    pub interval: u64,
    pub updated: u64,
}

#[derive(Serialize)]
pub struct NodeView<'a> {
    name: &'a str,
    kind: &'a str,
    transport: &'a str,
    warning: &'a Option<String>,
    supported: bool,
}

#[derive(Serialize)]
pub struct ProfileView<'a> {
    id: &'a str,
    name: &'a str,
    quota: &'a Quota,
    nodes: Vec<NodeView<'a>>,
    updated: u64,
    subscription: bool,
}

impl Profile {
    pub fn view(&self) -> ProfileView<'_> {
        ProfileView {
            id: &self.id,
            name: &self.name,
            quota: &self.quota,
            nodes: self
                .nodes
                .iter()
                .map(|node| NodeView {
                    name: &node.name,
                    kind: &node.kind,
                    transport: &node.transport,
                    warning: &node.warning,
                    supported: node.outbound.is_some(),
                })
                .collect(),
            updated: self.updated,
            subscription: self.source.is_some(),
        }
    }
}

pub fn parse(body: &str) -> Result<Profile, &'static str> {
    if body.len() > MAX_BODY {
        return Err("Подписка больше 2 МБ");
    }
    let input = body.trim().trim_start_matches('\u{feff}');
    let mut profile = Profile {
        id: String::new(),
        name: "Импорт".into(),
        source: None,
        quota: Quota::default(),
        nodes: Vec::new(),
        interval: 3600,
        updated: 0,
    };
    let json_input = input.starts_with(['{', '[']);
    if json_input
        || input
            .lines()
            .any(|line| line.trim_start().starts_with("proxies:"))
    {
        let parsed: Value = if json_input {
            serde_json::from_str(input).map_err(|_| "Некорректный JSON")?
        } else {
            serde_yaml::from_str(input).map_err(|_| "Некорректный YAML")?
        };
        let entries = parsed
            .as_array()
            .map(Vec::as_slice)
            .or_else(|| {
                parsed
                    .get("outbounds")
                    .or_else(|| parsed.get("proxies"))
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
            })
            .or_else(|| parsed.get("type").map(|_| std::slice::from_ref(&parsed)))
            .ok_or("В подписке нет списка серверов")?;
        if entries.len() > MAX_NODES {
            return Err("В подписке больше 500 узлов");
        }
        profile.nodes = entries.iter().filter_map(links::from_object).collect();
        if profile.nodes.is_empty() {
            return Err("В подписке нет узлов VLESS или Hysteria2");
        }
        return Ok(profile);
    }

    let decoded;
    let plain = if input.starts_with('#') || input.contains("://") || input.is_empty() {
        input
    } else {
        let compact: String = input.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        let bytes = [
            b64::STANDARD,
            b64::STANDARD_NO_PAD,
            b64::URL_SAFE,
            b64::URL_SAFE_NO_PAD,
        ]
        .iter()
        .find_map(|alphabet| alphabet.decode(&compact).ok())
        .ok_or("Не удалось разобрать подписку")?;
        decoded = String::from_utf8(bytes).map_err(|_| "Подписка должна быть в UTF-8")?;
        decoded.trim_start_matches('\u{feff}')
    };
    let mut metadata = false;
    for line in plain.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(comment) = line.strip_prefix('#') {
            if let Some((key, value)) = comment.split_once(':') {
                match key.trim() {
                    "profile-title" => {
                        profile.name = label(value.trim());
                        metadata = true;
                    }
                    "subscription-userinfo" => {
                        profile.quota = Quota::parse(value);
                        metadata = true;
                    }
                    "profile-update-interval" => {
                        if let Ok(hours) = value.trim().parse::<u64>() {
                            profile.interval = hours.clamp(1, 720) * 3600;
                        }
                    }
                    _ => {}
                }
            }
            continue;
        }
        if let Some(node) = links::parse_link(line) {
            if profile.nodes.len() == MAX_NODES {
                return Err("В подписке больше 500 узлов");
            }
            profile.nodes.push(node);
        }
    }
    if profile.nodes.is_empty() && !metadata {
        return Err("В подписке нет узлов VLESS или Hysteria2");
    }
    Ok(profile)
}

pub fn tag(profile: &Profile, index: usize) -> String {
    format!("n-{}-{index}", profile.id)
}

pub struct SessionConfig<'a> {
    pub mixed: u16,
    pub controller: u16,
    pub secret: &'a str,
    pub selected: &'a str,
    pub rules_dir: &'a Path,
}

pub fn config(
    profiles: &[Profile],
    settings: &Settings,
    session: SessionConfig<'_>,
) -> Result<Value, &'static str> {
    let SessionConfig {
        mixed,
        controller,
        secret,
        selected,
        rules_dir,
    } = session;
    let mut nodes = Vec::new();
    let mut tags = Vec::new();
    for profile in profiles {
        for (index, node) in profile.nodes.iter().enumerate() {
            if let Some(mut outbound) = node.outbound.clone() {
                let tag = tag(profile, index);
                outbound["tag"] = json!(tag);
                tags.push(tag);
                nodes.push(outbound);
            }
        }
    }
    if nodes.is_empty() {
        return Err("Сначала добавьте доступный сервер");
    }
    if selected != "auto" && !tags.iter().any(|tag| tag == selected) {
        return Err("Сервер больше не доступен");
    }
    let mut choices = vec!["auto".to_owned()];
    choices.extend(tags.iter().cloned());
    let mut outbounds = vec![
        json!({"type":"selector","tag":"proxy","outbounds":choices,"default":selected,"interrupt_exist_connections":true}),
        json!({"type":"urltest","tag":"auto","outbounds":tags,"url":"https://www.gstatic.com/generate_204","interval":"3m","tolerance":50}),
        json!({"type":"direct","tag":"direct"}),
    ];
    outbounds.extend(nodes);
    let inbound = if settings.capture == crate::settings::Capture::Tun {
        json!({
            "type": "tun",
            "tag": "tun-in",
            "interface_name": "VVVion",
            "address": ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
            "mtu": 1500,
            "auto_route": true,
            "strict_route": true,
            "stack": "mixed",
            "dns_mode": "hijack",
            "route_exclude_address": [
                "10.0.0.0/8",
                "172.16.0.0/12",
                "192.168.0.0/16",
                "169.254.0.0/16",
                "fc00::/7",
                "fe80::/10",
                "224.0.0.0/4",
                "ff00::/8"
            ]
        })
    } else {
        json!({"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":mixed})
    };
    let mut route = json!({"default_domain_resolver":"dns-direct"});
    if settings.capture == crate::settings::Capture::Tun {
        // The node host must resolve outside the tunnel, or the core loops into itself.
        route["auto_detect_interface"] = json!(true);
    }
    let mut config = json!({
        "log":{"disabled":true},
        "inbounds":[inbound],
        "outbounds":outbounds,
        "route":route,
        "dns":{"servers":[{"type":"local","tag":"dns-direct"}],"final":"dns-direct"},
        "experimental":{"clash_api":{"external_controller":format!("127.0.0.1:{controller}"),"secret":secret}}
    });
    settings.configure(&mut config, rules_dir)?;
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscription_and_quota() {
        let plain = "#profile-title: Test\n#subscription-userinfo: total=100; expire=0\n";
        for alphabet in [
            b64::STANDARD,
            b64::STANDARD_NO_PAD,
            b64::URL_SAFE,
            b64::URL_SAFE_NO_PAD,
        ] {
            let profile = parse(&alphabet.encode(plain)).unwrap();
            assert!(profile.nodes.is_empty());
            assert_eq!(profile.quota.upload, None);
            assert_eq!(profile.quota.total, Some(100));
            assert_eq!(profile.quota.expire, None);
        }
    }

    #[test]
    fn site_url_is_exact() {
        let token = "a".repeat(20);
        assert!(valid_site_url(&format!("{SITE_PREFIX}{token}")));
        for url in [
            format!("{SITE_PREFIX}{token}?x=1"),
            format!("{SITE_PREFIX}../{token}"),
            format!("http://vvvion.space/api/vpn/{token}"),
            format!("https://user@vvvion.space/api/vpn/{token}"),
            format!("https://evil.test/api/vpn/{token}"),
            format!("{SITE_PREFIX}{}", "a".repeat(81)),
        ] {
            assert!(!valid_site_url(&url));
        }
    }

    #[test]
    fn strips_arbitrary_json_options() {
        let p = parse(
            r#"{"outbounds":[{"type":"vless","server":"example.org","server_port":443,
            "uuid":"00000000-0000-0000-0000-000000000001","detour":"unexpected"}]}"#,
        )
        .unwrap();
        assert!(p.nodes[0]
            .outbound
            .as_ref()
            .unwrap()
            .get("detour")
            .is_none());
        assert!(!serde_json::to_string(&p.view())
            .unwrap()
            .contains("00000000"));
    }

    fn fixture() -> Profile {
        Profile {
            id: "fixture".into(),
            name: "Fixture".into(),
            source: None,
            quota: Quota::default(),
            interval: 3600,
            updated: 0,
            nodes: vec![Node {
                name: "n".into(),
                kind: "vless".into(),
                transport: "tcp".into(),
                warning: None,
                outbound: Some(json!({
                    "type": "vless",
                    "server": "example.org",
                    "server_port": 443,
                    "uuid": "00000000-0000-0000-0000-000000000001"
                })),
            }],
        }
    }

    #[test]
    fn tun_config_captures_both_stacks_and_keeps_lan_direct() {
        let profile = fixture();
        let settings = Settings {
            capture: Capture::Tun,
            routing: Routing::All,
            ..Settings::default()
        };
        let rules = Path::new("rules");
        let value = config(
            std::slice::from_ref(&profile),
            &settings,
            SessionConfig {
                mixed: 1,
                controller: 2,
                secret: "s",
                selected: "auto",
                rules_dir: rules,
            },
        )
        .unwrap();
        let inbound = &value["inbounds"][0];
        assert_eq!(inbound["type"], "tun");
        assert_eq!(inbound["interface_name"], "VVVion");
        assert_eq!(inbound["stack"], "mixed");
        assert_eq!(inbound["strict_route"], true);
        assert_eq!(inbound["auto_route"], true);
        assert_eq!(inbound["dns_mode"], "hijack");
        assert_eq!(inbound["mtu"], 1500);
        let addresses = inbound["address"].as_array().unwrap();
        assert!(addresses.iter().any(|a| a == "172.19.0.1/30"));
        assert!(addresses.iter().any(|a| a == "fdfe:dcba:9876::1/126"));
        let excluded = inbound["route_exclude_address"].to_string();
        for prefix in [
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
            "fc00::/7",
            "fe80::/10",
        ] {
            assert!(excluded.contains(prefix), "{prefix}");
        }
        assert_eq!(value["route"]["auto_detect_interface"], true);
        assert_eq!(value["route"]["default_domain_resolver"], "dns-direct");
        assert_eq!(value["route"]["final"], "proxy");
        assert!(value["inbounds"].to_string().contains("tun"));
        assert!(!value["inbounds"].to_string().contains("mixed-in"));
        let text = value.to_string();
        assert!(text.contains("vvvion.space"));
        assert!(!text.contains("wintun.dll"));
    }

    #[test]
    fn system_proxy_config_stays_on_loopback_mixed() {
        let profile = fixture();
        let settings = Settings {
            capture: Capture::SystemProxy,
            ..Settings::default()
        };
        let value = config(
            std::slice::from_ref(&profile),
            &settings,
            SessionConfig {
                mixed: 2080,
                controller: 9090,
                secret: "s",
                selected: "auto",
                rules_dir: Path::new("rules"),
            },
        )
        .unwrap();
        assert_eq!(value["inbounds"][0]["type"], "mixed");
        assert_eq!(value["inbounds"][0]["listen"], "127.0.0.1");
        assert_eq!(value["inbounds"][0]["listen_port"], 2080);
        assert!(value["route"].get("auto_detect_interface").is_none());
    }

    #[test]
    fn switching_capture_is_never_a_partial_overlap() {
        assert_ne!(Capture::SystemProxy, Capture::Tun);
        assert_eq!(Capture::default(), Capture::SystemProxy);
    }
}
