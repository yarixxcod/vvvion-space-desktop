use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use url::{Host, Url};

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Routing {
    All,
    #[default]
    RegionalDirect,
    BlockedOnly,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Capture {
    /// WinINet system proxy. Other apps can bypass it.
    #[default]
    SystemProxy,
    /// TUN adapter. Needs an elevated helper and a per-machine install.
    Tun,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub routing: Routing,
    pub direct: String,
    pub proxy: String,
    pub block: String,
    pub doh: String,
    pub fragment: bool,
    pub autoconnect: bool,
    pub reconnect: bool,
    pub up_mbps: u32,
    pub down_mbps: u32,
    pub urltest_minutes: u16,
    pub capture: Capture,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            routing: Routing::RegionalDirect,
            direct: String::new(),
            proxy: String::new(),
            block: String::new(),
            doh: String::new(),
            fragment: false,
            autoconnect: false,
            reconnect: true,
            up_mbps: 0,
            down_mbps: 0,
            urltest_minutes: 3,
            capture: Capture::SystemProxy,
        }
    }
}

fn addresses(input: &str) -> Result<(Vec<String>, Vec<String>), &'static str> {
    if input.len() > 16_384 {
        return Err("Список правил слишком длинный");
    }
    let mut domains = Vec::new();
    let mut ips = Vec::new();
    for value in input
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|s| !s.is_empty())
    {
        if domains.len() + ips.len() >= 250 {
            return Err("Слишком много правил маршрутизации");
        }
        if let Ok(network) = value.parse::<ipnet::IpNet>() {
            ips.push(network.to_string());
            continue;
        }
        match Host::parse(value.trim_start_matches('.'))
            .map_err(|_| "Укажите правильный домен или IP/CIDR")?
        {
            Host::Ipv4(ip) => ips.push(format!("{ip}/32")),
            Host::Ipv6(ip) => ips.push(format!("{ip}/128")),
            Host::Domain(domain)
                if domain.contains('.')
                    && domain
                        .bytes()
                        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'.')) =>
            {
                domains.push(domain.trim_end_matches('.').into());
            }
            _ => return Err("Укажите правильный домен или IP/CIDR"),
        }
    }
    Ok((domains, ips))
}

impl Settings {
    pub fn check(&self) -> Result<(), &'static str> {
        for source in [&self.direct, &self.proxy, &self.block] {
            addresses(source)?;
        }
        if !self.doh.is_empty() {
            self.doh_server()?;
        }
        if !(1..=120).contains(&self.urltest_minutes) {
            return Err("Интервал проверки от 1 до 120 минут");
        }
        if self.up_mbps > 100_000 || self.down_mbps > 100_000 {
            return Err("Укажите скорость до 100 000 Мбит/с");
        }
        Ok(())
    }

    fn doh_server(&self) -> Result<Value, &'static str> {
        if self.doh.len() > 2048 {
            return Err("URL DoH слишком длинный");
        }
        let url = Url::parse(&self.doh).map_err(|_| "Укажите HTTPS URL сервера DoH")?;
        if url.scheme() != "https"
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("Укажите HTTPS URL сервера DoH");
        }
        Ok(
            json!({"type":"https","tag":"dns-vpn","server":url.host_str().unwrap_or_default().trim_matches(['[',']']),
            "server_port":url.port().unwrap_or(443),"path":if url.path() == "/" { "/dns-query" } else { url.path() },
            "domain_resolver":"dns-direct","detour":"proxy"}),
        )
    }

    pub(crate) fn configure(&self, data: &mut Value, folder: &Path) -> Result<(), &'static str> {
        self.check()?;
        let mut rules = vec![
            json!({"domain_suffix":["vvvion.space"],"outbound":"direct"}),
            json!({"action":"sniff"}),
            json!({"protocol":"dns","action":"hijack-dns"}),
            json!({"ip_is_private":true,"outbound":"direct"}),
        ];
        for (source, target) in [
            (&self.block, "reject"),
            (&self.direct, "direct"),
            (&self.proxy, "proxy"),
        ] {
            let (domains, ips) = addresses(source)?;
            for (field, values) in [("domain_suffix", domains), ("ip_cidr", ips)] {
                if values.is_empty() {
                    continue;
                }
                let mut rule = if target == "reject" {
                    json!({"action":"reject"})
                } else {
                    json!({"outbound":target})
                };
                rule[field] = json!(values);
                rules.push(rule);
            }
        }
        let (sets, target, final_outbound): (&[&str], _, _) = match self.routing {
            Routing::All => (&[], "proxy", "proxy"),
            Routing::RegionalDirect => (
                &["geosite-category-ru", "geoip-ru", "geoip-kz"],
                "direct",
                "proxy",
            ),
            Routing::BlockedOnly => (
                &["geosite-ru-blocked", "geoip-ru-blocked"],
                "proxy",
                "direct",
            ),
        };
        if matches!(self.routing, Routing::RegionalDirect) {
            rules.push(json!({"domain_suffix":["ru","рф","xn--p1ai","kz"],"outbound":"direct"}));
        }
        if !sets.is_empty() {
            let files = sets.iter().map(|tag| {
                json!({"type":"local","tag":tag,"format":"binary","path":folder.join(format!("{tag}.srs"))})
            }).collect::<Vec<_>>();
            data["route"]["rule_set"] = json!(files);
            rules.push(json!({"rule_set":sets,"outbound":target}));
        }
        data["route"]["rules"] = json!(rules);
        data["route"]["final"] = json!(final_outbound);

        if !self.doh.is_empty() {
            data["dns"]["servers"] =
                json!([{"type":"local","tag":"dns-direct"}, self.doh_server()?]);
            data["dns"]["final"] = json!("dns-vpn");
            data["dns"]["rules"] =
                json!([{"domain_suffix":["vvvion.space"],"server":"dns-direct"}]);
        }
        if let Some(outbounds) = data["outbounds"].as_array_mut() {
            for outbound in outbounds {
                match outbound["type"].as_str() {
                    Some("urltest") => {
                        outbound["interval"] = json!(format!("{}m", self.urltest_minutes))
                    }
                    Some("hysteria2") => {
                        if self.up_mbps > 0 {
                            outbound["up_mbps"] = json!(self.up_mbps);
                        }
                        if self.down_mbps > 0 {
                            outbound["down_mbps"] = json!(self.down_mbps);
                        }
                    }
                    Some("vless") if self.fragment && outbound["tls"]["enabled"] == true => {
                        outbound["tls"]["record_fragment"] = json!(true);
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }
}
