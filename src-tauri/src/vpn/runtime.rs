use super::{platform, Failure, Result};
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use uuid::Uuid;

pub struct Session {
    child: Option<Child>,
    helper: Option<super::tun::Helper>,
    #[cfg(windows)]
    _job: Option<std::os::windows::io::OwnedHandle>,
    /// Held with write-sharing denied so the verified sing-box.exe cannot be
    /// replaced between the hash check and process start.
    _core_lock: Option<std::fs::File>,
    proxy_backup: Option<PathBuf>,
    pub client: Client,
    pub endpoint: String,
    secret: String,
    proxy_port: u16,
    pub tun: bool,
    pub running_since: Instant,
    previous: Option<(Instant, u64, u64)>,
}

#[derive(Deserialize)]
struct Manifest {
    exe_sha256: String,
}

#[derive(Serialize, Default)]
pub struct Traffic {
    pub upload: u64,
    pub download: u64,
    pub up: u64,
    pub down: u64,
}

fn open_core(path: &Path) -> Result<std::fs::File> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Read and delete may be shared; write may not. Held across the hash and CreateProcess.
        const FILE_SHARE_READ: u32 = 0x0000_0001;
        const FILE_SHARE_DELETE: u32 = 0x0000_0004;
        return std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .open(path)
            .map_err(|_| Failure("Ядро VPN отсутствует в установке"));
    }
    #[cfg(not(windows))]
    std::fs::File::open(path).map_err(|_| Failure("Ядро VPN отсутствует в установке"))
}

fn verified_binary() -> Result<(PathBuf, std::fs::File)> {
    #[cfg(not(target_os = "linux"))]
    let binary = std::env::current_exe().map_err(|_| Failure("Не найден каталог приложения"))?.with_file_name("sing-box.exe");
    #[cfg(target_os = "linux")]
    let binary = platform::core_dir().map_err(|_| Failure("Ядро VPN отсутствует в установке"))?.join("sing-box");
    let lock = if cfg!(target_os = "linux") { include_str!("../../sidecar/sing-box.linux.lock.json") } else { include_str!("../../sidecar/sing-box.lock.json") };
    let manifest: Manifest = serde_json::from_str(lock).map_err(|_| Failure("Повреждён манифест VPN"))?;
    let mut file = open_core(&binary)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 32 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| Failure("Не удалось прочитать ядро VPN"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    if hex::encode(hasher.finalize()) != manifest.exe_sha256 {
        return Err(Failure(
            "SHA-256 ядра VPN не совпадает. Переустановите приложение.",
        ));
    }
    Ok((binary, file))
}

fn launch(binary: &Path, action: &str) -> Result<Child> {
    let mut cmd = Command::new(binary);
    cmd.args([action, "-c", "stdin", "--disable-color"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(parent) = binary.parent() {
        cmd.current_dir(parent);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.spawn()
        .map_err(|_| Failure("Не удалось запустить ядро VPN"))
}

fn send_config(child: &mut Child, bytes: &[u8]) -> Result<()> {
    child
        .stdin
        .take()
        .ok_or(Failure("Конфигурация VPN недоступна"))?
        .write_all(bytes)
        .map_err(|_| Failure("Не удалось передать конфигурацию ядру VPN"))
}

async fn validate(binary: &Path, config: &[u8]) -> Result<()> {
    let mut child = launch(binary, "check")?;
    let sent = send_config(&mut child, config);
    let deadline = Instant::now() + Duration::from_secs(5);
    if sent.is_ok() {
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(code)) if code.success() => return Ok(()),
                Ok(Some(_)) => {
                    return Err(Failure(
                        "Ядро VPN отклонило конфигурацию. Проверьте параметры узлов.",
                    ))
                }
                Ok(None) => tokio::time::sleep(Duration::from_millis(50)).await,
                Err(_) => break,
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(Failure("Проверка конфигурации VPN не завершилась"))
}

pub fn direct_client(seconds: u64) -> Result<Client> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|_| Failure("Не удалось создать сетевой клиент VPN"))
}

impl Session {
    pub async fn start(
        profiles: &[vvvion_vpn::Profile],
        backup: Option<&Path>,
        selected: &str,
        settings: &vvvion_vpn::Settings,
    ) -> Result<Self> {
        if !cfg!(any(windows, target_os = "linux")) {
            return Err(Failure("Подключение VPN доступно в Windows и Linux"));
        }
        // This path is the loopback mixed inbound only. TUN is `start_tun`.
        // Latency and diagnostics reuse `start` and must not open an adapter.
        let mut proxy_settings = settings.clone();
        proxy_settings.capture = vvvion_vpn::Capture::SystemProxy;
        let settings = &proxy_settings;
        let (binary, core_lock) = verified_binary()?;
        let mixed = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|_| Failure("Нет локального порта для прокси"))?;
        let controller = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|_| Failure("Нет локального порта для управления VPN"))?;
        let port = |listener: &TcpListener| {
            listener
                .local_addr()
                .map(|address| address.port())
                .map_err(|_| Failure("Не удалось получить локальный порт"))
        };
        let proxy_port = port(&mixed)?;
        let controller_port = port(&controller)?;
        let secret = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let rules = binary.with_file_name("vpn-rules");
        let config = vvvion_vpn::config(
            profiles,
            settings,
            vvvion_vpn::SessionConfig {
                mixed: proxy_port,
                controller: controller_port,
                secret: &secret,
                selected,
                rules_dir: &rules,
            },
        )
        .map_err(Failure)?;
        let bytes = serde_json::to_vec(&config)
            .map_err(|_| Failure("Не удалось создать конфигурацию VPN"))?;
        validate(&binary, &bytes).await?;
        let client = direct_client(8)?;
        drop((mixed, controller));
        let child = launch(&binary, "run")?;
        #[cfg(windows)]
        let job = match platform::job(&child) {
            Ok(job) => job,
            Err(_) => {
                let mut child = child;
                let _ = child.kill();
                let _ = child.wait();
                return Err(Failure(
                    "Не удалось привязать ядро VPN к процессу приложения",
                ));
            }
        };
        let session = Self {
            child: Some(child),
            helper: None,
            #[cfg(windows)]
            _job: Some(job),
            proxy_backup: backup.map(Path::to_owned),
            _core_lock: Some(core_lock),
            client,
            endpoint: format!("http://127.0.0.1:{controller_port}"),
            secret,
            proxy_port,
            tun: false,
            running_since: Instant::now(),
            previous: None,
        };
        let mut session = session;
        let child = session.child.as_mut().ok_or(Failure("Не удалось запустить ядро VPN"))?;
        send_config(child, &bytes)?;
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if !session.alive() {
                return Err(Failure("Ядро VPN завершилось при запуске"));
            }
            if session
                .request(Method::GET, "version")
                .timeout(Duration::from_millis(300))
                .send()
                .await
                .is_ok_and(|response| response.status().is_success())
            {
                #[cfg(windows)]
                if !platform::mixed_listener_is(session.child.as_ref().map(|child| child.id()).unwrap_or(0), proxy_port) {
                    return Err(Failure(
                        "Локальный порт прокси занят другим процессом. Системный прокси не изменён.",
                    ));
                }
                if let Some(path) = backup {
                    platform::apply_proxy(path, proxy_port)
                        .map_err(|_| Failure(if cfg!(windows) { "Не удалось включить системный прокси Windows" } else { "Этот рабочий стол не дал включить системный прокси. Выберите в настройках Connect режим TUN." }))?;
                }
                session.running_since = Instant::now();
                return Ok(session);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Err(Failure("Ядро VPN не ответило при запуске"))
    }

    pub fn alive(&mut self) -> bool {
        if let Some(helper) = &mut self.helper {
            return helper.alive();
        }
        self.child.as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)))
    }

    pub fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("{}/{path}", self.endpoint))
            .bearer_auth(&self.secret)
    }

    pub fn stop(&mut self) -> Result<()> {
        if let Some(helper) = &mut self.helper {
            helper.stop();
        }
        if let Some(mut child) = self.child.take() {
            if matches!(child.try_wait(), Ok(None)) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Some(path) = self.proxy_backup.take() {
            platform::restore_proxy(&path)
                .map_err(|_| Failure("Не удалось восстановить системный прокси"))?;
        }
        Ok(())
    }

    pub fn proxy_port(&self) -> u16 {
        self.proxy_port
    }

    pub async fn start_tun(
        profiles: &[vvvion_vpn::Profile],
        selected: &str,
        settings: &vvvion_vpn::Settings,
    ) -> Result<Self> {
        if !cfg!(any(windows, target_os = "linux")) {
            return Err(Failure("Режим TUN доступен в Windows и Linux"));
        }
        let (binary, core_lock) = verified_binary()?;
        let controller = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| Failure("Нет локального порта для управления VPN"))?;
        let controller_port = controller.local_addr().map(|address| address.port()).map_err(|_| Failure("Не удалось получить локальный порт"))?;
        let secret = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let rules = binary.with_file_name("vpn-rules");
        let config = vvvion_vpn::config(
            profiles,
            settings,
            vvvion_vpn::SessionConfig { mixed: 0, controller: controller_port, secret: &secret, selected, rules_dir: &rules },
        )
        .map_err(Failure)?;
        let bytes = serde_json::to_vec(&config).map_err(|_| Failure("Не удалось создать конфигурацию VPN"))?;
        validate(&binary, &bytes).await?;
        drop(controller);
        let helper = super::tun::launch(&config).await?;
        let session = Self {
            child: None,
            helper: Some(helper),
            #[cfg(windows)]
            _job: None,
            proxy_backup: None,
            _core_lock: Some(core_lock),
            client: direct_client(8)?,
            endpoint: format!("http://127.0.0.1:{controller_port}"),
            secret,
            proxy_port: 0,
            tun: true,
            running_since: Instant::now(),
            previous: None,
        };
        let mut session = session;
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if !session.alive() {
                return Err(Failure("Ядро VPN завершилось при запуске"));
            }
            if session.request(Method::GET, "version").timeout(Duration::from_millis(300)).send().await.is_ok_and(|response| response.status().is_success()) {
                session.running_since = Instant::now();
                return Ok(session);
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        Err(Failure("Ядро VPN не ответило при запуске"))
    }

    pub fn probe_client(&self) -> Result<Client> {
        if self.tun {
            return direct_client(20);
        }
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{}", self.proxy_port))
            .map_err(|_| Failure("Некорректный адрес локального прокси"))?;
        Client::builder()
            .no_proxy()
            .proxy(proxy)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|_| Failure("Не удалось запустить диагностику VPN"))
    }

    pub fn traffic(&mut self, data: &Value) -> Traffic {
        let upload = data["uploadTotal"].as_u64().unwrap_or(0);
        let download = data["downloadTotal"].as_u64().unwrap_or(0);
        let now = Instant::now();
        let mut traffic = Traffic {
            upload,
            download,
            ..Traffic::default()
        };
        if let Some((time, previous_up, previous_down)) =
            self.previous.replace((now, upload, download))
        {
            let seconds = now.duration_since(time).as_secs_f64().max(0.1);
            traffic.up = (upload.saturating_sub(previous_up) as f64 / seconds) as u64;
            traffic.down = (download.saturating_sub(previous_down) as f64 / seconds) as u64;
        }
        traffic
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
