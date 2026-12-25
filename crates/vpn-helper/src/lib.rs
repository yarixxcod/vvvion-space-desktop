//! Message schema for the elevated TUN helper.
//!
//! The desktop app may send only `start` (a generated sing-box config), `stop`
//! and `status`. The helper refuses executable paths, process outbounds and
//! anything that is not the TUN shape it knows how to launch.

use serde::Serialize;
use serde_json::Value;
use std::path::Path;

pub const MAX_MESSAGE: usize = 1_500_000;

#[derive(Debug, PartialEq)]
pub enum Request {
    Start { config: Value },
    Stop,
    Status,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub ok: bool,
    pub running: bool,
    pub message: &'static str,
}

impl Reply {
    pub fn ok(running: bool) -> Self {
        Self { ok: true, running, message: "" }
    }

    pub fn err(message: &'static str) -> Self {
        Self { ok: false, running: false, message }
    }
}

/// The core next to the helper.
pub const CORE: &str = if cfg!(windows) { "sing-box.exe" } else { "sing-box" };

/// Check the installed binaries, rules, and every parent up to the drive root.
pub fn install_blocks_tun(path: &Path) -> bool {
    if !helper_path_is_machine_install(path) {
        return true;
    }
    let Some(folder) = path.parent() else { return true };
    let rules = folder.join("vpn-rules");
    let mut assets = vec![path.to_path_buf(), folder.join(CORE), rules.clone()];
    if cfg!(windows) {
        assets.push(folder.join("vvvion-space-desktop.exe"));
    }
    assets.iter().any(|asset| {
        let Ok(canonical) = asset.canonicalize() else { return true };
        users_can_write(asset, true) || users_can_write(&canonical, true)
            || asset.ancestors().skip(1).any(|parent| users_can_write(parent, false))
            || canonical.ancestors().skip(1).any(|parent| users_can_write(parent, false))
    }) || rule_tags().iter().any(|tag| {
        let rule = rules.join(format!("{tag}.srs"));
        let Ok(canonical) = rule.canonicalize() else { return true };
        users_can_write(&rule, true) || users_can_write(&canonical, true)
            || canonical.ancestors().skip(1).any(|parent| users_can_write(parent, false))
    })
}

#[cfg_attr(not(windows), allow(dead_code))]
fn unsafe_access_mask(asset: bool) -> u32 {
    // On ancestors, creating another file or subdirectory does not let a user
    // replace the existing child. Deleting children or changing ACLs does.
    const DELETE_OR_CONTROL: u32 = 0x40 | 0x1_0000 | 0x4_0000 | 0x8_0000 | 0x1000_0000;
    const WRITE_CONTENT: u32 = 0x2 | 0x4 | 0x10 | 0x100 | 0x4000_0000;
    DELETE_OR_CONTROL | if asset { WRITE_CONTENT } else { 0 }
}

/// Everything on the way belongs to root and only root may write there.
#[cfg(unix)]
fn users_can_write(path: &Path, _asset: bool) -> bool {
    use std::os::unix::fs::MetadataExt;
    path.metadata().map_or(true, |meta| meta.uid() != 0 || meta.mode() & 0o022 != 0)
}

#[cfg(not(any(windows, unix)))]
fn users_can_write(_path: &Path, _asset: bool) -> bool {
    true
}

#[cfg(windows)]
fn users_can_write(path: &Path, asset: bool) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Security::{
        CreateWellKnownSid, EqualSid, GetAce, GetAclInformation, GetFileSecurityW, GetSecurityDescriptorDacl,
        WinAuthenticatedUserSid, WinBuiltinUsersSid, WinInteractiveSid, WinWorldSid, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION,
        AclSizeInformation, DACL_SECURITY_INFORMATION, PSID,
    };
    unsafe {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut needed = 0_u32;
        let _ = GetFileSecurityW(wide.as_ptr(), DACL_SECURITY_INFORMATION, std::ptr::null_mut(), 0, &mut needed);
        if needed == 0 || needed > 1024 * 1024 {
            return true;
        }
        let mut sd = vec![0_u32; (needed as usize).div_ceil(4)];
        if GetFileSecurityW(wide.as_ptr(), DACL_SECURITY_INFORMATION, sd.as_mut_ptr().cast(), needed, &mut needed) == 0 {
            return true;
        }
        let mut present = 0_i32;
        let mut acl: *mut ACL = std::ptr::null_mut();
        let mut defaulted = 0_i32;
        if GetSecurityDescriptorDacl(sd.as_mut_ptr().cast(), &mut present, &mut acl, &mut defaulted) == 0 || present == 0 || acl.is_null() {
            return true;
        }
        let mut info = ACL_SIZE_INFORMATION::default();
        if GetAclInformation(
            acl,
            (&mut info as *mut ACL_SIZE_INFORMATION).cast(),
            std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        ) == 0
        {
            return true;
        }
        let mut sids = [[0_u32; 17]; 4];
        for (sid, kind) in sids.iter_mut().zip([WinBuiltinUsersSid, WinAuthenticatedUserSid, WinWorldSid, WinInteractiveSid]) {
            let mut size = std::mem::size_of_val(sid) as u32;
            if CreateWellKnownSid(kind, std::ptr::null_mut(), sid.as_mut_ptr().cast(), &mut size) == 0 {
                return true;
            }
        }
        let write = unsafe_access_mask(asset);
        for index in 0..info.AceCount {
            let mut ace = std::ptr::null_mut();
            if GetAce(acl, index, &mut ace) == 0 || ace.is_null() {
                return true;
            }
            let header = &*(ace as *const ACE_HEADER);
            if header.AceFlags & 0x08 != 0 {
                continue; // INHERIT_ONLY_ACE has no effect on this object.
            }
            match header.AceType {
                0 => {}
                5 | 9 | 11 => return true, // Unsupported access-allowed ACE forms.
                _ => continue,
            }
            let allowed = &*(ace as *const ACCESS_ALLOWED_ACE);
            if (allowed.Mask & write) == 0 {
                continue;
            }
            let sid = (ace as *const u8).add(std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart)) as PSID;
            if sids.iter().any(|candidate| EqualSid(sid, candidate.as_ptr() as PSID) != 0) {
                return true;
            }
        }
        false
    }
}

/// The only command-line argument the helper accepts.
pub fn valid_pipe_name(value: &str) -> bool {
    let Some(rest) = value.strip_prefix(r"\\.\pipe\vvvion-") else {
        return false;
    };
    rest.len() == 32 && rest.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The helper name is fixed. The installation location is checked by ACL.
pub fn helper_path_is_machine_install(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str())
        .is_some_and(|name| if cfg!(windows) { name.eq_ignore_ascii_case("vvvion-vpn-helper.exe") } else { name == "vvvion-vpn-helper" })
}

pub fn decode(bytes: &[u8]) -> Result<Request, &'static str> {
    if bytes.is_empty() || bytes.len() > MAX_MESSAGE {
        return Err("size");
    }
    let value: Value = serde_json::from_slice(bytes).map_err(|_| "schema")?;
    let object = value.as_object().ok_or("schema")?;
    let op = object.get("op").and_then(Value::as_str).ok_or("schema")?;
    match op {
        "stop" | "status" if object.len() == 1 => {
            Ok(if op == "stop" { Request::Stop } else { Request::Status })
        }
        "start" if object.len() == 2 && object.contains_key("config") => {
            let config = object.get("config").cloned().ok_or("schema")?;
            let rules = std::env::current_exe().map_err(|_| "rejected")?.with_file_name("vpn-rules");
            validate_config(&config, &rules)?;
            Ok(Request::Start { config })
        }
        _ => Err("schema"),
    }
}

fn validate_config(config: &Value, rules_dir: &Path) -> Result<(), &'static str> {
    let object = config.as_object().ok_or("schema")?;
    for key in object.keys() {
        if !matches!(key.as_str(), "log" | "inbounds" | "outbounds" | "route" | "dns" | "experimental") {
            return Err("schema");
        }
    }
    if config["log"] != serde_json::json!({"disabled": true}) {
        return Err("rejected");
    }
    let experimental = config["experimental"].as_object().filter(|map| map.len() == 1).ok_or("rejected")?;
    let clash = experimental.get("clash_api").and_then(Value::as_object).filter(|map| map.len() == 2).ok_or("rejected")?;
    let controller = clash.get("external_controller").and_then(Value::as_str)
        .and_then(|addr| addr.strip_prefix("127.0.0.1:"))
        .filter(|port| port.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|port| port.parse::<u16>().ok());
    let secret = clash.get("secret").and_then(Value::as_str).unwrap_or_default();
    if controller.is_none_or(|port| port == 0) || secret.is_empty() || secret.chars().count() > 128 {
        return Err("rejected");
    }
    let inbounds = config["inbounds"].as_array().ok_or("schema")?;
    if inbounds.len() != 1 || inbounds[0]["type"] != "tun" || inbounds[0]["interface_name"] != "VVVion" {
        return Err("schema");
    }
    let inbound = inbounds[0].as_object().ok_or("schema")?;
    if inbound.keys().any(|key| !matches!(key.as_str(),
        "type" | "tag" | "interface_name" | "address" | "mtu" | "auto_route" |
        "strict_route" | "stack" | "dns_mode" | "route_exclude_address"
    )) {
        return Err("rejected");
    }
    let servers = config["dns"]["servers"].as_array().ok_or("rejected")?;
    if servers.is_empty() || servers.iter().any(|server| !matches!(server["type"].as_str(), Some("local" | "https"))) {
        return Err("rejected");
    }
    if let Some(sets) = config["route"].get("rule_set") {
        validate_rule_sets(sets, rules_dir)?;
    }
    let outbounds = config["outbounds"].as_array().ok_or("schema")?;
    for outbound in outbounds {
        let kind = outbound["type"].as_str().ok_or("schema")?;
        if !matches!(kind, "direct" | "block" | "selector" | "urltest" | "vless" | "hysteria2" | "dns") {
            return Err("rejected");
        }
    }
    if contains_forbidden(config) {
        return Err("rejected");
    }
    Ok(())
}

fn rule_tags() -> &'static [String] {
    static TAGS: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    TAGS.get_or_init(|| {
        #[derive(serde::Deserialize)]
        struct Rule { name: String }
        let lock: Vec<Rule> = serde_json::from_str(include_str!("../../../src-tauri/sidecar/rules.lock.json"))
            .expect("valid bundled rules lock");
        lock.into_iter().map(|rule| rule.name.strip_suffix(".srs").expect("binary rule name").to_owned()).collect()
    })
}

fn validate_rule_sets(sets: &Value, rules_dir: &Path) -> Result<(), &'static str> {
    let sets = sets.as_array().ok_or("rejected")?;
    if sets.is_empty() {
        return Ok(());
    }
    let root = rules_dir.canonicalize().map_err(|_| "rejected")?;
    for rule in sets {
        let object = rule.as_object().filter(|map| map.len() == 4).ok_or("rejected")?;
        let tag = object.get("tag").and_then(Value::as_str).ok_or("rejected")?;
        let path = object.get("path").and_then(Value::as_str).map(Path::new).ok_or("rejected")?;
        if rule["type"] != "local" || rule["format"] != "binary" ||
            !rule_tags().iter().any(|known| known == tag) ||
            path.components().any(|component| matches!(component, std::path::Component::ParentDir))
        {
            return Err("rejected");
        }
        let canonical = path.canonicalize().map_err(|_| "rejected")?;
        if canonical != root.join(format!("{tag}.srs")) || !canonical.is_file() {
            return Err("rejected");
        }
    }
    Ok(())
}

fn contains_forbidden(value: &Value) -> bool {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if matches!(key.as_str(), "command" | "executable" | "process" | "args" | "dialer") {
                    return true;
                }
                if key == "type" && matches!(child.as_str(), Some("process" | "wireguard" | "ssh" | "socks" | "http" | "shadowsocks")) {
                    return true;
                }
                if contains_forbidden(child) {
                    return true;
                }
            }
            false
        }
        Value::Array(items) => items.iter().any(contains_forbidden),
        _ => false,
    }
}

pub fn expected_core_sha256() -> &'static str {
    use serde::Deserialize;
    use std::sync::OnceLock;
    #[derive(Deserialize)]
    struct Manifest {
        exe_sha256: String,
    }
    static SHA: OnceLock<String> = OnceLock::new();
    SHA.get_or_init(|| {
        let raw = if cfg!(target_os = "linux") {
            include_str!("../../../src-tauri/sidecar/sing-box.linux.lock.json")
        } else {
            include_str!("../../../src-tauri/sidecar/sing-box.lock.json")
        };
        serde_json::from_str::<Manifest>(raw).expect("sing-box.lock.json").exe_sha256
    })
    .as_str()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tun_config() -> String {
        r#"{"op":"start","config":{
            "log":{"disabled":true},
            "inbounds":[{"type":"tun","interface_name":"VVVion","address":["172.19.0.1/30"]}],
            "outbounds":[{"type":"direct","tag":"direct"},{"type":"vless","tag":"n-1","server":"example.org","server_port":443}],
            "route":{"final":"direct"},
            "dns":{"final":"dns-direct","servers":[{"type":"local","tag":"dns-direct"}]},
            "experimental":{"clash_api":{"external_controller":"127.0.0.1:9","secret":"x"}}
        }}"#.into()
    }

    #[test]
    fn ancestor_may_create_siblings_but_cannot_delete_children() {
        assert_eq!(unsafe_access_mask(false) & (0x2 | 0x4), 0);
        assert_ne!(unsafe_access_mask(true) & (0x2 | 0x4), 0);
        assert_ne!(unsafe_access_mask(false) & 0x40, 0);
        assert_ne!(unsafe_access_mask(false) & 0x4_0000, 0);
    }

    #[test]
    fn pipe_name_and_install_path() {
        assert!(valid_pipe_name(r"\\.\pipe\vvvion-0123456789abcdef0123456789abcdef"));
        assert!(!valid_pipe_name(r"\\.\pipe\vvvion-0123456789ABCDEF0123456789abcdef"));
        assert!(!valid_pipe_name(r"\\.\pipe\vvvion-short"));
        assert!(!valid_pipe_name(r"C:\pipe\vvvion-0123456789abcdef0123456789abcdef"));
        #[cfg(windows)]
        assert!(helper_path_is_machine_install(&Path::new("Apps").join("vvvion-vpn-helper.exe")));
        #[cfg(not(windows))]
        assert!(helper_path_is_machine_install(Path::new("/usr/lib/VVVion Space/vpn/vvvion-vpn-helper")));
        #[cfg(not(windows))]
        assert!(install_blocks_tun(Path::new("/tmp/vvvion-vpn-helper")), "a folder anyone can write to");
        assert!(!helper_path_is_machine_install(&Path::new("Apps").join("vvvion-vpn-helper.exe.bak")));
        assert!(!helper_path_is_machine_install(Path::new(r"C:\Program Files\VVVion Space\sing-box.exe")));
        assert!(install_blocks_tun(Path::new(r"C:\Users\me\AppData\Local\VVVion Space\vvvion-vpn-helper.exe")));
        #[cfg(not(windows))]
        assert!(install_blocks_tun(Path::new(r"C:\Program Files\VVVion Space\vvvion-vpn-helper.exe")));
    }

    #[test]
    fn validates_generated_config_and_rejects_extra_fields() {
        use serde_json::json;
        use vvvion_vpn::{Capture, Routing, SessionConfig, Settings, config, parse};
        let root = std::env::temp_dir().join(format!("vvvion-helper-test-{}", std::process::id()));
        let rules = root.join("vpn-rules");
        std::fs::create_dir_all(&rules).unwrap();
        for tag in rule_tags() {
            std::fs::write(rules.join(format!("{tag}.srs")), []).unwrap();
        }
        let outside = root.join("geoip-ru.srs");
        std::fs::write(&outside, []).unwrap();
        let fixture = parse("vless://00000000-0000-0000-0000-000000000001@example.org:443?security=tls&type=ws&path=%2Fexample&host=example.org").unwrap();
        let session = || SessionConfig { mixed: 0, controller: 19821, secret: "test", selected: "auto", rules_dir: &rules };
        for routing in [Routing::All, Routing::RegionalDirect, Routing::BlockedOnly] {
            let settings = Settings { capture: Capture::Tun, routing, ..Settings::default() };
            let config = config(std::slice::from_ref(&fixture), &settings, session()).unwrap();
            assert_eq!(validate_config(&config, &rules), Ok(()));
        }
        let settings = Settings { capture: Capture::Tun, ..Settings::default() };
        let baseline = config(&[fixture], &settings, session()).unwrap();
        for (path, value) in [
            (&["log", "output"][..], json!("unused-test-value")),
            (&["experimental", "clash_api", "external_ui"], json!("unused-test-value")),
            (&["experimental", "clash_api", "external_ui_download_url"], json!("https://example.invalid")),
            (&["experimental", "cache_file"], json!({})),
            (&["experimental", "clash_api", "external_controller"], json!("0.0.0.0:99")),
            (&["experimental", "clash_api", "secret"], json!("")),
        ] {
            let mut invalid = baseline.clone();
            let mut field = &mut invalid;
            for part in path {
                field = &mut field[*part];
            }
            *field = value;
            assert_eq!(validate_config(&invalid, &rules), Err("rejected"), "{path:?}");
        }

        let mut invalid = baseline.clone();
        invalid["inbounds"][0]["unused"] = json!(true);
        assert_eq!(validate_config(&invalid, &rules), Err("rejected"));
        let mut invalid = baseline.clone();
        invalid["route"]["rule_set"][1]["path"] = json!(outside);
        assert_eq!(validate_config(&invalid, &rules), Err("rejected"));
        let mut invalid = baseline.clone();
        invalid["route"]["rule_set"][0]["type"] = json!("remote");
        assert_eq!(validate_config(&invalid, &rules), Err("rejected"));
        let mut invalid = baseline;
        invalid["dns"]["servers"][0]["type"] = json!("udp");
        assert_eq!(validate_config(&invalid, &rules), Err("rejected"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn schema_rejects_junk_size_and_process_launchers() {
        assert!(matches!(decode(b"[]"), Err("schema")));
        assert!(matches!(decode(b"{\"op\":\"stop\",\"extra\":1}"), Err("schema")));
        assert!(matches!(decode(br#"{"op":"stop"}"#), Ok(Request::Stop)));
        assert!(matches!(decode(br#"{"op":"status"}"#), Ok(Request::Status)));
        assert!(decode(tun_config().as_bytes()).is_ok());
        let process = r#"{"op":"start","config":{"inbounds":[{"type":"tun","interface_name":"VVVion"}],"outbounds":[{"type":"process","command":"calc.exe"}]}}"#;
        assert!(matches!(decode(process.as_bytes()), Err("rejected")));
        assert!(matches!(decode(&vec![b' '; MAX_MESSAGE + 1]), Err("size")));
        assert_eq!(expected_core_sha256().len(), 64);
    }
}
