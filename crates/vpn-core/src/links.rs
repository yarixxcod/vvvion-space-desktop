use super::{label, Node};
use base64::{engine::general_purpose as b64, Engine};
use percent_encoding::percent_decode_str;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use url::Url;

type Fields = HashMap<String, String>;

fn decode(value: &str) -> Option<String> {
    percent_decode_str(value)
        .decode_utf8()
        .ok()
        .map(|s| s.into_owned())
}

fn normalize_pin(raw: &str) -> Option<String> {
    let compact: String = raw.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    let hex = compact.replace(':', "");
    let bytes = if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        (0..64)
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
            .collect::<Option<Vec<_>>>()?
    } else {
        b64::STANDARD
            .decode(&compact)
            .or_else(|_| b64::STANDARD_NO_PAD.decode(&compact))
            .ok()?
    };
    (bytes.len() == 32).then(|| b64::STANDARD.encode(bytes))
}

fn make_node(
    kind: &str,
    name: &str,
    host: &str,
    port: u16,
    password: &str,
    fields: &Fields,
) -> Option<Node> {
    let get = |key: &str| fields.get(key).map_or("", String::as_str);
    let hy = kind == "hysteria2";
    let network = if hy {
        "udp"
    } else {
        match get("type") {
            "" | "none" | "raw" => "tcp",
            "websocket" => "ws",
            "http-upgrade" => "httpupgrade",
            s => s,
        }
    };
    let transport = if network == "tcp" && get("headerType") == "http" {
        "http"
    } else {
        network
    };
    let mut node = Node {
        name: label(if name.is_empty() { host } else { name }),
        kind: if hy {
            "Hysteria2"
        } else if get("security") == "reality" && get("flow") == "xtls-rprx-vision" {
            "VLESS · Reality · Vision"
        } else if get("security") == "reality" {
            "VLESS · Reality"
        } else {
            "VLESS"
        }
        .into(),
        transport: transport.into(),
        warning: None,
        outbound: None,
    };
    if port == 0 || host.is_empty() || host.chars().any(char::is_control) {
        return None;
    }
    let mut output = json!({"type":kind,"server":host.trim_matches(['[', ']']),"server_port":port});
    if hy {
        if password.is_empty() {
            return None;
        }
        output["password"] = json!(password);
        if !get("obfs").is_empty() {
            if !matches!(get("obfs"), "salamander" | "gecko") || get("obfs-password").is_empty() {
                return unsupported(node, "Неподдерживаемый или неполный obfs");
            }
            output["obfs"] = json!({"type":get("obfs"),"password":get("obfs-password")});
        }
        if !get("mport").is_empty() {
            let ports = get("mport")
                .split(',')
                .map(|part| {
                    let part = part.trim();
                    let (a, b) = part.split_once(['-', ':']).unwrap_or((part, part));
                    let first = a.parse::<u16>().ok()?;
                    let last = b.parse::<u16>().ok()?;
                    (first > 0 && first <= last).then(|| format!("{first}:{last}"))
                })
                .collect::<Option<Vec<_>>>()?;
            output.as_object_mut()?.remove("server_port");
            output["server_ports"] = json!(ports);
            let interval = get("hopInterval");
            output["hop_interval"] = json!(if interval.is_empty() { "30s" } else { interval });
        }
        for key in ["up", "down"] {
            if let Ok(rate) = get(key).parse::<u32>() {
                if rate > 0 {
                    output[format!("{key}_mbps")] = json!(rate);
                }
            }
        }
    } else {
        let id = uuid::Uuid::parse_str(password).ok()?;
        output["uuid"] = json!(id.to_string());
        if !matches!(get("encryption"), "" | "none") {
            return unsupported(node, "Ядро не поддерживает это шифрование VLESS");
        }
        if !matches!(
            transport,
            "tcp" | "ws" | "grpc" | "http" | "httpupgrade" | "quic"
        ) {
            return unsupported(node, "Ядро не поддерживает этот транспорт");
        }
        let security = get("security");
        if !matches!(security, "" | "none" | "tls" | "reality") {
            return unsupported(node, "Ядро не поддерживает этот режим TLS");
        }
        match get("flow") {
            "" => {}
            "xtls-rprx-vision" if transport == "tcp" && matches!(security, "tls" | "reality") => {
                output["flow"] = json!(get("flow"));
            }
            _ => return unsupported(node, "XTLS Vision требует TCP с TLS или Reality"),
        }
        if transport != "tcp" {
            let mut value = json!({"type":transport});
            if transport == "grpc" {
                if get("mode") == "multi" {
                    return unsupported(node, "Ядро не поддерживает режим gRPC multi");
                }
                value["service_name"] = json!(get("serviceName"));
            } else if matches!(transport, "ws" | "http" | "httpupgrade") {
                let mut path = get("path").to_owned();
                if transport == "ws" {
                    let mut data = get("ed").to_owned();
                    let mut header = get("eh").to_owned();
                    // Xray subscription URLs may put the byte limit in the WS path query.
                    if let Some((base, query)) = path.split_once('?') {
                        let mut remaining = url::form_urlencoded::Serializer::new(String::new());
                        let mut stripped = false;
                        for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
                            if key == "ed" {
                                if data.is_empty() {
                                    data = value.into_owned();
                                    if header.is_empty() {
                                        header = "Sec-WebSocket-Protocol".into();
                                    }
                                }
                                stripped = true;
                            } else {
                                remaining.append_pair(&key, &value);
                            }
                        }
                        if stripped {
                            let remaining = remaining.finish();
                            path = if remaining.is_empty() {
                                base.into()
                            } else {
                                format!("{base}?{remaining}")
                            };
                        }
                    }
                    if !data.is_empty() {
                        let Ok(limit) = data.parse::<u32>() else {
                            return unsupported(node, "Неверный размер ранних данных WebSocket");
                        };
                        if limit > 0 {
                            value["max_early_data"] = json!(limit);
                            if !header.is_empty() {
                                value["early_data_header_name"] = json!(header);
                            }
                        }
                    }
                }
                if !path.is_empty() {
                    value["path"] = json!(path);
                }
                if !get("host").is_empty() {
                    match transport {
                        "http" => value["host"] = json!(get("host").split(',').collect::<Vec<_>>()),
                        "httpupgrade" => value["host"] = json!(get("host")),
                        _ => value["headers"] = json!({"Host":get("host")}),
                    }
                }
            }
            output["transport"] = value;
        }
    }

    if hy || matches!(get("security"), "tls" | "reality") {
        let sni = if get("sni").is_empty() {
            host.trim_matches(['[', ']'])
        } else {
            get("sni")
        };
        let mut tls = json!({"enabled":true,"server_name":sni});
        let insecure = matches!(get("insecure"), "1" | "true");
        if !hy && !get("alpn").is_empty() {
            tls["alpn"] = json!(get("alpn")
                .split(',')
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .collect::<Vec<_>>());
        }
        if hy {
            tls["alpn"] = json!(["h3"]);
            if let Some(raw) = fields.get("pinSHA256") {
                let Some(pins) = raw
                    .split(',')
                    .map(normalize_pin)
                    .collect::<Option<Vec<_>>>()
                else {
                    return unsupported(
                        node,
                        "Неверный SHA-256: ожидается 32 байта в hex или base64",
                    );
                };
                tls["certificate_public_key_sha256"] = json!(pins);
            }
        }
        if insecure && tls.get("certificate_public_key_sha256").is_none() {
            tls["insecure"] = json!(true);
            node.warning = Some("Проверка сертификата отключена в профиле".into());
        }
        if get("security") == "reality" {
            if get("pbk").is_empty() {
                return None;
            }
            tls["reality"] = json!({"enabled":true,"public_key":get("pbk"),"short_id":get("sid")});
            tls["utls"] = json!({"enabled":true,"fingerprint":if get("fp").is_empty() {"chrome"} else {get("fp")}});
        } else if !hy && !get("fp").is_empty() {
            tls["utls"] = json!({"enabled":true,"fingerprint":get("fp")});
        }
        output["tls"] = tls;
    }
    node.outbound = Some(output);
    Some(node)
}

fn unsupported(mut node: Node, reason: &str) -> Option<Node> {
    node.warning = Some(reason.into());
    Some(node)
}

pub fn parse_link(line: &str) -> Option<Node> {
    if line.len() > 8192 {
        return None;
    }
    let (scheme, tail) = line.split_once("://")?;
    let kind = match scheme.to_ascii_lowercase().as_str() {
        "vless" => "vless",
        "hy2" | "hysteria2" => "hysteria2",
        _ => return None,
    };
    let end = tail.find(['/', '?', '#']).unwrap_or(tail.len());
    let (userinfo, authority) = tail[..end].rsplit_once('@')?;
    let mut hopping = None;
    let authority = match authority.rsplit_once(':') {
        Some((host, ports)) if kind == "hysteria2" && ports.contains([',', '-']) => {
            hopping = Some(ports);
            format!("{host}:443")
        }
        _ => authority.into(),
    };
    let url = Url::parse(&format!("https://{authority}{}", &tail[end..])).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let mut fields: Fields = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    // Form decoding changes literal '+' to space. SPKI pins use standard base64.
    if let Some(query) = url.query() {
        for field in query.split('&') {
            if let Some((key, value)) = field.split_once('=') {
                if decode(key)?.as_str() == "pinSHA256" {
                    fields.insert("pinSHA256".into(), decode(value)?);
                }
            }
        }
    }
    if let Some(ports) = hopping {
        fields.insert("mport".into(), ports.into());
    }
    for (preferred, alias) in [
        ("insecure", "allowInsecure"),
        ("obfs-password", "obfsPassword"),
        ("hopInterval", "hop-interval"),
        ("mport", "ports"),
        ("ed", "maxEarlyData"),
        ("eh", "earlyDataHeaderName"),
    ] {
        if let Some(value) = fields.get(alias).cloned() {
            fields.entry(preferred.into()).or_insert(value);
        }
    }
    make_node(
        kind,
        &decode(url.fragment().unwrap_or_default())?,
        url.host_str()?,
        url.port().unwrap_or(443),
        &decode(userinfo)?,
        &fields,
    )
}

pub fn from_object(entry: &Value) -> Option<Node> {
    let map = entry.as_object()?;
    let get = |key: &str| map.get(key).and_then(Value::as_str).unwrap_or_default();
    let kind = match get("type") {
        "vless" => "vless",
        "hysteria2" | "hy2" => "hysteria2",
        _ => return None,
    };
    let tls = entry.get("tls").and_then(Value::as_object);
    let transport = entry.get("transport").and_then(Value::as_object);
    let at = |map: Option<&Map<String, Value>>, key: &str| {
        map.and_then(|m| m.get(key))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let json_reality = tls
        .and_then(|m| m.get("reality"))
        .and_then(Value::as_object);
    let clash_reality = entry.get("reality-opts").and_then(Value::as_object);
    let port = entry
        .get("server_port")
        .or_else(|| entry.get("port"))
        .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
        .map(u16::try_from)
        .transpose()
        .ok()?
        .unwrap_or(443);
    let mut fields = Fields::new();
    let mut set = |key: &str, values: &[String]| {
        if let Some(value) = values.iter().find(|v| !v.is_empty()) {
            fields.insert(key.into(), value.clone());
        }
    };
    set(
        "sni",
        &[
            at(tls, "server_name"),
            get("servername").into(),
            get("sni").into(),
        ],
    );
    set(
        "fp",
        &[
            at(
                tls.and_then(|m| m.get("utls")).and_then(Value::as_object),
                "fingerprint",
            ),
            get("client-fingerprint").into(),
        ],
    );
    set(
        "pbk",
        &[
            at(json_reality, "public_key"),
            at(clash_reality, "public-key"),
        ],
    );
    set(
        "sid",
        &[at(json_reality, "short_id"), at(clash_reality, "short-id")],
    );
    set("type", &[at(transport, "type"), get("network").into()]);
    set("encryption", &[get("encryption").into()]);
    let number = |value: Option<&Value>| {
        value
            .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned))
            .unwrap_or_default()
    };
    let ws = entry.get("ws-opts").and_then(Value::as_object);
    let upgrade = entry.get("http-upgrade-opts").and_then(Value::as_object);
    set(
        "path",
        &[at(transport, "path"), at(ws, "path"), at(upgrade, "path")],
    );
    set(
        "ed",
        &[
            number(transport.and_then(|m| m.get("max_early_data"))),
            number(ws.and_then(|m| m.get("max-early-data"))),
        ],
    );
    set(
        "eh",
        &[
            at(transport, "early_data_header_name"),
            at(ws, "early-data-header-name"),
        ],
    );
    set(
        "host",
        &[
            at(transport, "host"),
            at(upgrade, "host"),
            at(
                transport
                    .and_then(|m| m.get("headers"))
                    .and_then(Value::as_object),
                "Host",
            ),
            at(
                ws.and_then(|m| m.get("headers")).and_then(Value::as_object),
                "Host",
            ),
        ],
    );
    set(
        "serviceName",
        &[
            at(transport, "service_name"),
            at(
                entry.get("grpc-opts").and_then(Value::as_object),
                "grpc-service-name",
            ),
        ],
    );
    set("flow", &[get("flow").into()]);
    let obfs = entry.get("obfs").and_then(Value::as_object);
    set("obfs", &[at(obfs, "type"), get("obfs").into()]);
    set(
        "obfs-password",
        &[at(obfs, "password"), get("obfs-password").into()],
    );
    let ports = entry
        .get("server_ports")
        .and_then(Value::as_array)
        .map(|ports| {
            ports
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(",")
        })
        .unwrap_or_default();
    set("mport", &[ports, get("ports").into()]);
    set(
        "hopInterval",
        &[get("hop_interval").into(), get("hop-interval").into()],
    );
    if let Some(alpn) = tls
        .and_then(|m| m.get("alpn"))
        .or_else(|| entry.get("alpn"))
    {
        let alpn = alpn
            .as_array()
            .map(|values| {
                values
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(",")
            })
            .unwrap_or_else(|| alpn.as_str().unwrap_or_default().to_owned());
        set("alpn", &[alpn]);
    }
    for key in ["up", "down"] {
        let mbps = entry
            .get(format!("{key}_mbps"))
            .or_else(|| entry.get(key))
            .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_owned))
            .unwrap_or_default();
        set(
            key,
            &[mbps.split_whitespace().next().unwrap_or_default().into()],
        );
    }
    if let Some(value) = tls
        .and_then(|m| m.get("certificate_public_key_sha256"))
        .or_else(|| entry.get("pinSHA256"))
        .or_else(|| tls.and_then(|m| m.get("pinSHA256")))
    {
        let pins = match value {
            Value::String(pin) => pin.clone(),
            Value::Array(items) => items
                .iter()
                .map(|v| v.as_str().unwrap_or(""))
                .collect::<Vec<_>>()
                .join(","),
            _ => String::new(),
        };
        fields.insert("pinSHA256".into(), pins);
    }
    if fields.contains_key("pbk") {
        fields.insert("security".into(), "reality".into());
    } else if entry.get("tls").and_then(Value::as_bool) == Some(true)
        || tls.and_then(|m| m.get("enabled")).and_then(Value::as_bool) == Some(true)
    {
        fields.insert("security".into(), "tls".into());
    }
    if entry.get("skip-cert-verify").and_then(Value::as_bool) == Some(true)
        || tls.and_then(|m| m.get("insecure")).and_then(Value::as_bool) == Some(true)
    {
        fields.insert("insecure".into(), "true".into());
    }
    make_node(
        kind,
        if get("name").is_empty() {
            get("tag")
        } else {
            get("name")
        },
        get("server"),
        port,
        if kind == "vless" {
            get("uuid")
        } else {
            get("password")
        },
        &fields,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modern_transport_aliases_preserve_connection_options() {
        let vless = "VLESS://00000000-0000-0000-0000-000000000001@example.org:443";
        let raw = parse_link(&format!("{vless}?type=raw&security=tls&alpn=h2,http%2F1.1"))
            .unwrap()
            .outbound
            .unwrap();
        assert!(raw.get("transport").is_none());
        assert_eq!(raw["tls"]["alpn"], json!(["h2", "http/1.1"]));
        let ws = parse_link(&format!(
            "{vless}?type=websocket&path=%2Fws%3Fed%3D2048%26name%3Dtest"
        ))
        .unwrap()
        .outbound
        .unwrap();
        assert_eq!(ws["transport"]["path"], "/ws?name=test");
        assert_eq!(ws["transport"]["max_early_data"], 2048);
        assert_eq!(
            ws["transport"]["early_data_header_name"],
            "Sec-WebSocket-Protocol"
        );
        assert_eq!(from_object(&ws).unwrap().outbound.as_ref(), Some(&ws));
        let hopping = parse_link("hy2://secret@example.org?ports=443,2000-3000&hop-interval=15s")
            .unwrap()
            .outbound
            .unwrap();
        assert_eq!(hopping["server_ports"], json!(["443:443", "2000:3000"]));
        assert_eq!(hopping["hop_interval"], "15s");
    }

    #[test]
    fn vless_transports() {
        let prefix = "vless://00000000-0000-0000-0000-000000000001@[::1]:443";
        for (query, transport) in [
            ("type=grpc&serviceName=service&security=tls", "grpc"),
            ("type=ws&host=example.org&path=%2Fws", "ws"),
            ("type=tcp&headerType=http", "http"),
            (
                "security=reality&flow=xtls-rprx-vision&pbk=public&sid=1234&sni=example.org",
                "tcp",
            ),
        ] {
            let node = parse_link(&format!("{prefix}?{query}#%D0%90")).unwrap();
            assert_eq!(node.name, "А");
            assert_eq!(node.transport, transport);
            assert_eq!(node.outbound.unwrap()["server"], "::1");
        }
        assert!(parse_link(&format!("{prefix}?type=xhttp"))
            .unwrap()
            .outbound
            .is_none());
        assert!(parse_link("vless://broken").is_none());
    }

    #[test]
    fn hy2_pin_imports_match_and_fail_closed() {
        let encoded = b64::STANDARD.encode([251; 32]);
        let hex = ["fb"; 32].join(":");
        let base = "hy2://secret@example.org";
        let expected = parse_link(&format!("{base}?pinSHA256={hex}"))
            .unwrap()
            .outbound
            .unwrap();
        assert_eq!(
            expected["tls"]["certificate_public_key_sha256"],
            json!([encoded])
        );
        assert!(expected["tls"].get("insecure").is_none());
        assert_eq!(
            parse_link(&format!("{base}?pinSHA256={encoded}&insecure=1"))
                .unwrap()
                .outbound
                .as_ref(),
            Some(&expected)
        );
        assert_eq!(
            from_object(&expected).unwrap().outbound.as_ref(),
            Some(&expected)
        );
        assert!(parse_link(&format!("{base}?pinSHA256=bad&insecure=1"))
            .unwrap()
            .outbound
            .is_none());
        let plain = parse_link(base).unwrap().outbound.unwrap();
        assert!(plain["tls"].get("certificate_public_key_sha256").is_none());
        assert_eq!(
            parse_link(&format!("{base}?insecure=1"))
                .unwrap()
                .outbound
                .unwrap()["tls"]["insecure"],
            true
        );
    }

    #[test]
    fn hy2_ports_and_auth() {
        for link in ["hy2://user:pass@example.org:443,20000-30000?obfs=salamander&obfs-password=example",
            "hysteria2://user%3Apass@example.org:443?mport=443,20000-30000&obfs=salamander&obfs-password=example"] {
            let out = parse_link(link).unwrap().outbound.unwrap();
            assert_eq!(out["password"], "user:pass");
            assert_eq!(out["obfs"]["type"], "salamander");
            assert_eq!(out["server_ports"], json!(["443:443","20000:30000"]));
            assert!(out.get("server_port").is_none());
        }
    }
}
