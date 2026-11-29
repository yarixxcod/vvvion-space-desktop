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

/// TUN stays off unless the helper is a per-machine Program Files binary
/// whose DACL does not let Users or Authenticated Users write it.
/// ACL failures are fail-closed (treated as writable).
pub fn install_blocks_tun(path: &Path) -> bool {
    !helper_path_is_machine_install(path) || users_can_write(path)
}

#[cfg(not(windows))]
fn users_can_write(_path: &Path) -> bool {
    true
}

#[cfg(windows)]
fn users_can_write(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Security::{
        CreateWellKnownSid, EqualSid, GetAce, GetAclInformation, GetFileSecurityW, GetSecurityDescriptorDacl,
        WinAuthenticatedUserSid, WinBuiltinUsersSid, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION,
        AclSizeInformation, DACL_SECURITY_INFORMATION, PSID,
    };
    unsafe {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut needed = 0_u32;
        let _ = GetFileSecurityW(wide.as_ptr(), DACL_SECURITY_INFORMATION, std::ptr::null_mut(), 0, &mut needed);
        if needed == 0 || needed > 1024 * 1024 {
            return true;
        }
        let mut sd = vec![0_u8; needed as usize];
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
        let mut users = [0_u8; 68];
        let mut auth = [0_u8; 68];
        let mut users_len = users.len() as u32;
        let mut auth_len = auth.len() as u32;
        if CreateWellKnownSid(WinBuiltinUsersSid, std::ptr::null_mut(), users.as_mut_ptr().cast(), &mut users_len) == 0
            || CreateWellKnownSid(WinAuthenticatedUserSid, std::ptr::null_mut(), auth.as_mut_ptr().cast(), &mut auth_len) == 0
        {
            return true;
        }
        const WRITE: u32 = 0x2 | 0x4 | 0x10 | 0x100 | 0x1_0000 | 0x4_0000 | 0x8_0000 | 0x1000_0000 | 0x4000_0000;
        for index in 0..info.AceCount {
            let mut ace = std::ptr::null_mut();
            if GetAce(acl, index, &mut ace) == 0 || ace.is_null() {
                return true;
            }
            let header = &*(ace as *const ACE_HEADER);
            if header.AceType != 0 {
                continue;
            }
            let allowed = &*(ace as *const ACCESS_ALLOWED_ACE);
            if (allowed.Mask & WRITE) == 0 {
                continue;
            }
            let sid = (ace as *const u8).add(std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart)) as PSID;
            if EqualSid(sid, users.as_ptr() as PSID) != 0 || EqualSid(sid, auth.as_ptr() as PSID) != 0 {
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

/// TUN is allowed only for a per-machine install under Program Files.
pub fn helper_path_is_machine_install(path: &Path) -> bool {
    let text = path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    let under_program_files = text.contains("\\program files\\") || text.contains("\\program files (x86)\\");
    let per_user = text.contains("\\appdata\\local\\") || text.contains("\\appdata\\roaming\\");
    under_program_files && !per_user && text.ends_with("\\vvvion-vpn-helper.exe")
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
            validate_config(&config)?;
            Ok(Request::Start { config })
        }
        _ => Err("schema"),
    }
}

fn validate_config(config: &Value) -> Result<(), &'static str> {
    let object = config.as_object().ok_or("schema")?;
    for key in object.keys() {
        if !matches!(key.as_str(), "log" | "inbounds" | "outbounds" | "route" | "dns" | "experimental") {
            return Err("schema");
        }
    }
    let inbounds = config["inbounds"].as_array().ok_or("schema")?;
    if inbounds.len() != 1 || inbounds[0]["type"] != "tun" || inbounds[0]["interface_name"] != "VVVion" {
        return Err("schema");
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

fn contains_forbidden(value: &Value) -> bool {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if matches!(key.as_str(), "command" | "executable" | "process" | "args" | "dialer") {
                    return true;
                }
                if key == "path" {
                    let Some(path) = child.as_str() else { return true };
                    if path.contains("..") || path.contains(':') && !path.to_ascii_lowercase().ends_with(".srs") {
                        return true;
                    }
                    let name = path.rsplit(['\\', '/']).next().unwrap_or(path);
                    if !name.ends_with(".srs") || name.contains("..") {
                        return true;
                    }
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
        let raw = include_str!("../../../src-tauri/sidecar/sing-box.lock.json");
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
            "route":{"final":"direct","rule_set":[{"type":"local","tag":"geoip-ru","format":"binary","path":"vpn-rules\\geoip-ru.srs"}]},
            "dns":{"final":"dns-direct","servers":[{"type":"local","tag":"dns-direct"}]},
            "experimental":{"clash_api":{"external_controller":"127.0.0.1:9","secret":"x"}}
        }}"#.into()
    }

    #[test]
    fn pipe_name_and_install_path() {
        assert!(valid_pipe_name(r"\\.\pipe\vvvion-0123456789abcdef0123456789abcdef"));
        assert!(!valid_pipe_name(r"\\.\pipe\vvvion-0123456789ABCDEF0123456789abcdef"));
        assert!(!valid_pipe_name(r"\\.\pipe\vvvion-short"));
        assert!(!valid_pipe_name(r"C:\pipe\vvvion-0123456789abcdef0123456789abcdef"));
        assert!(helper_path_is_machine_install(Path::new(r"C:\Program Files\VVVion Space\vvvion-vpn-helper.exe")));
        assert!(!helper_path_is_machine_install(Path::new(r"C:\Users\me\AppData\Local\VVVion Space\vvvion-vpn-helper.exe")));
        assert!(!helper_path_is_machine_install(Path::new(r"C:\Program Files\VVVion Space\sing-box.exe")));
        assert!(install_blocks_tun(Path::new(r"C:\Users\me\AppData\Local\VVVion Space\vvvion-vpn-helper.exe")));
        #[cfg(not(windows))]
        assert!(install_blocks_tun(Path::new(r"C:\Program Files\VVVion Space\vvvion-vpn-helper.exe")));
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
        let escape = tun_config().replace("geoip-ru.srs", r"..\\sing-box.exe");
        assert!(matches!(decode(escape.as_bytes()), Err("rejected")));
        assert!(matches!(decode(&vec![b' '; MAX_MESSAGE + 1]), Err("size")));
        assert_eq!(expected_core_sha256().len(), 64);
    }
}
