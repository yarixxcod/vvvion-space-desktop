use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use vvvion_vpn::{config, parse, Capture, Routing, SessionConfig, Settings};

fn binary() -> Option<PathBuf> {
    let configured = std::env::var_os("VVVION_TEST_SING_BOX").map(PathBuf::from);
    if cfg!(windows) {
        return configured.or_else(|| {
            Some(
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../../src-tauri/binaries/sing-box-x86_64-pc-windows-msvc.exe"),
            )
        });
    }
    configured
}

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn start(action: &str, binary: &Path, config: &serde_json::Value) -> Process {
    let mut process = Process(
        Command::new(binary)
            .args([action, "-c", "stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap(),
    );
    let mut input = process.0.stdin.take().unwrap();
    serde_json::to_writer(&mut input, config).unwrap();
    drop(input);
    process
}

#[test]
fn validates_real_kernel_config() {
    let Some(binary) = binary() else { return };
    // Public example hosts and dummy authentication values, never contact the nodes.
    let links = "vless://00000000-0000-0000-0000-000000000001@example.org:443?security=reality&flow=xtls-rprx-vision&sni=example.org&fp=chrome&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=00112233\n\
    vless://00000000-0000-0000-0000-000000000002@example.org:443?security=tls&type=websocket&path=%2Fexample%3Fed%3D2048&host=example.org&alpn=http%2F1.1\n\
    vless://00000000-0000-0000-0000-000000000003@example.org:443?security=tls&type=grpc&serviceName=example\n\
    vless://00000000-0000-0000-0000-000000000004@example.org:443?security=tls&type=http-upgrade&path=%2Fexample&host=example.org\n\
    hy2://example:demo@example.org:443,20000-30000?obfs=salamander&obfsPassword=example-password&hop-interval=15s&sni=example.org&pinSHA256=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    let mut profile = parse(links).unwrap();
    assert_eq!(profile.nodes.len(), 5);
    profile.id = "fixture".into();
    let rules = std::env::var_os("VVVION_TEST_RULES").map_or_else(
        || PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/sidecar/vpn-rules"),
        PathBuf::from,
    );
    for routing in [Routing::All, Routing::RegionalDirect, Routing::BlockedOnly] {
        for fragment in [false, true] {
            let settings = Settings {
                routing,
                fragment,
                doh: "https://dns.quad9.net/dns-query".into(),
                direct: "example.net 198.51.100.0/24".into(),
                proxy: "example.org".into(),
                block: "blocked.example".into(),
                ..Settings::default()
            };
            let config = config(
                std::slice::from_ref(&profile),
                &settings,
                SessionConfig {
                    mixed: 19820,
                    controller: 19821,
                    secret: "ci-test-secret",
                    selected: if fragment { "n-fixture-0" } else { "auto" },
                    rules_dir: &rules,
                },
            )
            .unwrap();
            assert!(start("check", &binary, &config).0.wait().unwrap().success());
        }
    }
    for routing in [Routing::All, Routing::RegionalDirect, Routing::BlockedOnly] {
        let tun_settings = Settings {
            routing,
            fragment: false,

            direct: "example.net 198.51.100.0/24".into(),
            proxy: "example.org".into(),
            block: "blocked.example".into(),
            capture: Capture::Tun,
            ..Settings::default()
        };
        let tun = config(
            std::slice::from_ref(&profile),
            &tun_settings,
            SessionConfig {
                mixed: 19820,
                controller: 19821,
                secret: "ci-test-secret",
                selected: "auto",
                rules_dir: &rules,
            },
        )
        .unwrap();
        assert_eq!(tun["inbounds"][0]["type"], "tun");
        assert!(start("check", &binary, &tun).0.wait().unwrap().success());
    }
}

fn request(port: u16, path: &str, streaming: bool) -> std::io::Result<String> {
    let mut socket = TcpStream::connect(("127.0.0.1", port))?;
    socket.set_read_timeout(Some(Duration::from_secs(3)))?;
    write!(socket, "GET /{path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer ci-test-secret\r\nConnection: close\r\n\r\n")?;
    let mut response = String::new();
    if streaming {
        let mut buf = [0; 512];
        for _ in 0..5 {
            let count = socket.read(&mut buf)?;
            response.push_str(&String::from_utf8_lossy(&buf[..count]));
            if count == 0 || response.contains("\"down\"") {
                break;
            }
        }
    } else {
        socket.read_to_string(&mut response)?;
    }
    Ok(response)
}

#[test]
fn local_controller_smoke() {
    let Some(binary) = binary() else { return };
    let mixed = TcpListener::bind("127.0.0.1:0").unwrap();
    let controller = TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy_port = mixed.local_addr().unwrap().port();
    let port = controller.local_addr().unwrap().port();
    let settings = serde_json::json!({
        "inbounds":[{"type":"mixed","listen":"127.0.0.1","listen_port":proxy_port}],
        "outbounds":[{"type":"direct","tag":"direct"}],
        "experimental":{"clash_api":{"external_controller":format!("127.0.0.1:{port}"),"secret":"ci-test-secret"}}
    });
    drop((controller, mixed));
    let mut running = start("run", &binary, &settings);
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        assert!(Instant::now() < deadline && running.0.try_wait().unwrap().is_none());
        if request(port, "version", false)
            .is_ok_and(|value| value.contains("200 OK") && value.contains("1.14.5"))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let traffic = request(port, "traffic", true).unwrap();
    assert!(traffic.contains("200 OK") && traffic.contains("\"down\""));
}
