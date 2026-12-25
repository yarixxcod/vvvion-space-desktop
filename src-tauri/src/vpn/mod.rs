pub(crate) mod account;
pub mod commands;
mod listen;
mod proxy;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
mod runtime;
mod tun;
mod usage;
#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use serde::{Deserialize, Serialize};
    use std::io;
    use std::path::Path;
    pub fn restore_proxy(_: &Path) -> io::Result<()> {
        Ok(())
    }
    pub fn stop_bundled_core() {}
    pub fn proxy_summary() -> Option<String> { None }
    pub fn apply_proxy(_: &Path, _: u16) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub fn read_secure<T: for<'a> Deserialize<'a>>(_: &Path) -> io::Result<Option<T>> {
        Ok(None)
    }
    pub fn write_secure<T: Serialize>(_: &Path, _: &T) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }
}

use reqwest::Method;
use runtime::{direct_client, Session};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use vvvion_vpn::{label, parse, tag, Profile, Quota, Settings, MAX_BODY};

#[derive(Debug)]
pub struct Failure(&'static str);
impl From<Failure> for String {
    fn from(value: Failure) -> Self {
        value.0.into()
    }
}

type Result<T> = std::result::Result<T, Failure>;

fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Serialize)]
pub struct Status {
    connected: bool,
    reconnecting: bool,
    selected: String,
    active: Option<String>,
    uptime: u64,
    error: Option<&'static str>,
    mode: &'static str,
    phase: &'static str,
}

pub struct Service {
    path: PathBuf,
    profiles: Vec<Profile>,
    account: Option<Profile>,
    account_state: account::SyncState,
    account_detail: Option<&'static str>,
    session_account: bool,
    session_tags: Vec<String>,
    preview: Option<Profile>,
    session: Option<Session>,
    selected: String,
    active: Option<String>,
    error: Option<&'static str>,
    phase: &'static str,
    refresh_block: Option<Instant>,
    settings: Settings,
    retry: Option<(Instant, u32)>,
    last_refresh_scan: Instant,
    notices: std::collections::HashSet<String>,
    usage: usage::Meter,
}

pub fn recover(data_dir: &Path) -> Result<()> {
    // Windows ends the core together with the app by itself.
    #[cfg(target_os = "linux")]
    platform::stop_bundled_core();
    // Same predicate as `--restore-proxy`: if the user replaced our proxy, do not write it back.
    platform::restore_proxy(&data_dir.join("vpn/proxy-backup.bin"))
        .map_err(|_| Failure("Не удалось восстановить системный прокси"))
}

/// Roaming data directory Tauri uses for identifier `space.vvvion.desktop`.
pub fn app_data_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("space.vvvion.desktop")
}

/// Installer/uninstaller entry: no window, no logs of proxy values.
pub fn restore_for_uninstall() -> i32 {
    platform::stop_bundled_core();
    match recover(&app_data_dir()) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

impl Service {
    pub fn load(data: &Path) -> Result<Self> {
        let path = data.join("vpn");
        let profiles = platform::read_secure(&path.join("store.bin"))
            .map_err(|_| Failure("Не удалось открыть хранилище VPN"))?
            .unwrap_or_default();
        let settings = platform::read_secure(&path.join("settings.bin"))
            .map_err(|_| Failure("Не удалось прочитать настройки VPN"))?
            .unwrap_or_default();
        let usage = usage::Meter::open(path.join("usage.json"));
        Ok(Self {
            path,
            usage,
            profiles,
            account: None,
            account_state: account::SyncState::default(),
            account_detail: None,
            session_account: false,
            session_tags: Vec::new(),
            preview: None,
            session: None,
            selected: "auto".into(),
            active: None,
            error: None,
            phase: "off",
            refresh_block: None,
            settings,
            retry: None,
            last_refresh_scan: Instant::now(),
            notices: Default::default(),
        })
    }

    fn commit(&mut self, profiles: Vec<Profile>) -> Result<()> {
        platform::write_secure(&self.path.join("store.bin"), &profiles)
            .map_err(|_| Failure("Не удалось сохранить профили VPN"))?;
        self.profiles = profiles;
        Ok(())
    }

    fn set_settings(&mut self, settings: Settings) -> Result<()> {
        if self.session.is_some() {
            return Err(Failure("Отключите VPN для изменения настроек"));
        }
        settings.check().map_err(Failure)?;
        platform::write_secure(&self.path.join("settings.bin"), &settings)
            .map_err(|_| Failure("Не удалось сохранить настройки VPN"))?;
        if !settings.reconnect {
            self.retry = None;
        }
        self.settings = settings;
        Ok(())
    }

    async fn auto_refresh(&mut self) -> Option<Value> {
        if self.session.is_some()
            || self.retry.is_some()
            || self.last_refresh_scan.elapsed() < Duration::from_secs(60)
        {
            return None;
        }
        self.last_refresh_scan = Instant::now();
        let now = unix_time();
        let id = self
            .profiles
            .iter()
            .filter(|p| p.source.is_some() && now.saturating_sub(p.updated) >= p.interval)
            .min_by_key(|p| p.updated)
            .map(|p| p.id.clone())?;
        self.refresh(&id).await.ok()
    }

    fn subscription_notices(&mut self) -> Vec<(&'static str, &'static str)> {
        let now = unix_time();
        let mut messages = Vec::new();
        for profile in self.account.iter().chain(&self.profiles) {
            if let Some(expire) = profile.quota.expire.filter(|expire| *expire > now) {
                let remaining = expire - now;
                let threshold = if remaining <= 86_400 {
                    Some((1, "Подписка истекает в течение суток"))
                } else if remaining <= 259_200 {
                    Some((3, "Подписка истекает в течение трёх дней"))
                } else {
                    None
                };
                if let Some((days, message)) = threshold {
                    if self
                        .notices
                        .insert(format!("{}:{expire}:{days}", profile.id))
                    {
                        messages.push(("Срок действия VPN", message));
                    }
                }
            }
            if let (Some(up), Some(down), Some(total)) = (
                profile.quota.upload,
                profile.quota.download,
                profile.quota.total,
            ) {
                if total > 0 {
                    let share = u128::from(up.saturating_add(down)) * 100 / u128::from(total);
                    let threshold = if share >= 95 {
                        Some((95, "Израсходовано 95% квоты или больше"))
                    } else if share >= 80 {
                        Some((80, "Израсходовано 80% квоты или больше"))
                    } else {
                        None
                    };
                    if let Some((percent, message)) = threshold {
                        if self.notices.insert(format!(
                            "{}:{total}:{}:{percent}",
                            profile.id,
                            profile.quota.expire.unwrap_or(0)
                        )) {
                            messages.push(("Квота VPN", message));
                        }
                    }
                }
            }
        }
        messages
    }
}

impl Service {
    async fn load_profile(&mut self, text: &str, name: Option<&str>) -> Result<Profile> {
        let text = text.trim();
        let mut profile = if text.starts_with("https://") && !text.contains(char::is_whitespace) {
            if text.len() > 8192 {
                return Err(Failure("URL подписки слишком длинный"));
            }
            let url = url::Url::parse(text).map_err(|_| Failure("Некорректный URL подписки"))?;
            if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
                return Err(Failure("URL подписки содержит запрещённые поля"));
            }
            if self
                .refresh_block
                .is_some_and(|until| Instant::now() < until)
            {
                return Err(Failure("Сервер ограничил запросы. Повторите позже."));
            }
            let mut response = direct_client(20)?
                .get(url)
                .header(
                    "user-agent",
                    concat!(
                        "VVVionDesktop/",
                        env!("CARGO_PKG_VERSION"),
                        " sing-box/1.14.5"
                    ),
                )
                .send()
                .await
                .map_err(|_| Failure("Не удалось загрузить подписку"))?;
            if response.status().as_u16() == 429 {
                let delay = response
                    .headers()
                    .get("retry-after")
                    .and_then(|h| h.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(60)
                    .clamp(30, 3600);
                self.refresh_block = Some(Instant::now() + Duration::from_secs(delay));
                return Err(Failure("Сервер ограничил запросы. Повторите позже."));
            }
            if !response.status().is_success() {
                return Err(Failure("Сервер отклонил запрос подписки"));
            }
            if response
                .content_length()
                .is_some_and(|size| size > MAX_BODY as u64)
            {
                return Err(Failure("Подписка больше 2 МБ"));
            }
            let headers = response.headers().clone();
            let mut body = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| Failure("Не удалось прочитать подписку"))?
            {
                if body.len() + chunk.len() > MAX_BODY {
                    return Err(Failure("Подписка больше 2 МБ"));
                }
                body.extend_from_slice(&chunk);
            }
            let body =
                std::str::from_utf8(&body).map_err(|_| Failure("Подписка должна быть в UTF-8"))?;
            let header = |key: &str| headers.get(key).and_then(|value| value.to_str().ok());
            let mut parsed = match parse(body) {
                Ok(parsed) => parsed,
                Err(_) if body.trim().is_empty() && header("subscription-userinfo").is_some() => {
                    parse("#profile-title: Подписка").map_err(Failure)?
                }
                Err(reason) => return Err(Failure(reason)),
            };
            if let Some(value) = header("subscription-userinfo") {
                parsed.quota = Quota::parse(value);
            }
            if let Some(value) =
                header("profile-update-interval").and_then(|s| s.parse::<u64>().ok())
            {
                parsed.interval = value.clamp(1, 720) * 3600;
            }
            if let Some(value) = header("profile-title") {
                parsed.name = label(value);
            }
            parsed.source = Some(text.into());
            parsed
        } else if text.starts_with("http://") {
            return Err(Failure("Для подписок требуется HTTPS"));
        } else {
            parse(text).map_err(Failure)?
        };
        if let Some(name) = name {
            let name = label(name.trim());
            if !name.is_empty() {
                profile.name = name;
            }
        }
        profile.id = Uuid::new_v4().simple().to_string();
        profile.updated = unix_time();
        Ok(profile)
    }

    fn list(&self) -> Value {
        json!(self
            .active_profiles()
            .map(Profile::view)
            .collect::<Vec<_>>())
    }

    async fn preview(&mut self, text: &str, name: Option<&str>) -> Result<Value> {
        self.preview = None;
        let profile = self.load_profile(text, name).await?;
        let view = json!(profile.view());
        self.preview = Some(profile);
        Ok(view)
    }

    async fn import(&mut self, id: &str, connect: bool) -> Result<Value> {
        let profile = self
            .preview
            .as_ref()
            .filter(|p| p.id == id)
            .cloned()
            .ok_or(Failure("Сначала откройте предпросмотр"))?;
        let mut profiles = self.profiles.clone();
        let previous_id = profile
            .source
            .as_ref()
            .and_then(|url| {
                profiles
                    .iter()
                    .find(|other| other.source.as_ref() == Some(url))
            })
            .map(|p| p.id.clone());
        if previous_id.is_some() && self.session.is_some() {
            return Err(Failure("Отключите VPN перед заменой подписки"));
        }
        let mut profile = profile;
        if let Some(previous_id) = previous_id {
            if let Some(previous) = profiles.iter_mut().find(|p| p.id == previous_id) {
                profile.id = previous_id;
                *previous = profile.clone();
            }
        } else {
            profiles.push(profile.clone());
        }
        if profiles.iter().map(|p| p.nodes.len()).sum::<usize>() > vvvion_vpn::MAX_NODES
            || profiles.len() > 100
        {
            return Err(Failure("Достигнут лимит профилей или серверов"));
        }
        self.commit(profiles)?;
        self.preview = None;
        if connect {
            if let Some(index) = profile
                .nodes
                .iter()
                .position(|node| node.outbound.is_some())
            {
                self.connect(tag(&profile, index)).await?;
            }
        }
        Ok(self.list())
    }

    async fn refresh(&mut self, id: &str) -> Result<Value> {
        if self.session.is_some() {
            return Err(Failure("Отключите VPN перед обновлением подписки"));
        }
        let index = self
            .profiles
            .iter()
            .position(|p| p.id == id)
            .ok_or(Failure("Подписка не найдена"))?;
        let old = self.profiles[index].clone();
        let source = old
            .source
            .as_deref()
            .ok_or(Failure("У профиля нет URL подписки"))?;
        let mut updated = self.load_profile(source, Some(&old.name)).await?;
        updated.id = old.id;
        let mut profiles = self.profiles.clone();
        profiles[index] = updated;
        if profiles.iter().map(|p| p.nodes.len()).sum::<usize>() > vvvion_vpn::MAX_NODES {
            return Err(Failure("Достигнут лимит серверов"));
        }
        self.commit(profiles)?;
        Ok(self.list())
    }

    fn remove(&mut self, id: &str) -> Result<Value> {
        if self.session.is_some() {
            return Err(Failure("Отключите VPN перед удалением профиля"));
        }
        let mut profiles = self.profiles.clone();
        profiles.retain(|p| p.id != id);
        self.commit(profiles)?;
        self.usage.forget(id);
        Ok(self.list())
    }

    fn rename(&mut self, id: &str, name: &str) -> Result<Value> {
        let name = label(name.trim());
        if name.is_empty() {
            return Err(Failure("Введите название профиля"));
        }
        let mut profiles = self.profiles.clone();
        profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or(Failure("Профиль не найден"))?
            .name = name;
        self.commit(profiles)?;
        Ok(self.list())
    }

    async fn connect(&mut self, selected: String) -> Result<Status> {
        self.check_alive();
        self.retry = None;
        if self.session.is_some() {
            return self.select(selected).await;
        }
        let backup = self.path.join("proxy-backup.bin");
        platform::restore_proxy(&backup)
            .map_err(|_| Failure("Не удалось восстановить системный прокси"))?;
        self.error = None;
        self.phase = if self.settings.capture == vvvion_vpn::Capture::Tun { "elevating" } else { "connecting" };
        let profiles = self.active_profiles().cloned().collect::<Vec<_>>();
        let started = if self.settings.capture == vvvion_vpn::Capture::Tun {
            Session::start_tun(&profiles, &selected, &self.settings).await
        } else {
            Session::start(&profiles, Some(&backup), &selected, &self.settings).await
        };
        match started {
            Ok(session) => {
                self.session_tags = self.node_tags();
                self.phase = "up";
                self.usage.begin();
                self.session = Some(session);
                self.session_account = self
                    .account
                    .as_ref()
                    .is_some_and(|p| p.nodes.iter().any(|n| n.outbound.is_some()));
                self.active = None;
                self.selected = selected;
                Ok(self.status())
            }
            Err(e) => {
                self.phase = match e.0 {
                    "Отказано в доступе. VPN не включён. Можно использовать системный прокси." => "denied",
                    "Каталог установки должен быть доступен для записи только администраторам" => "unavailable",
                    _ => "error",
                };
                self.error = Some(e.0);
                Err(e)
            }
        }
    }

    fn check_alive(&mut self) {
        if self
            .session
            .as_mut()
            .is_some_and(|session| !session.alive())
        {
            self.error = Some(match self.disconnect() {
                Ok(()) => "Connect отключился после завершения ядра",
                Err(error) => error.0,
            });
            if self.settings.reconnect {
                self.retry = Some((Instant::now() + Duration::from_secs(2), 0));
            }
        }
    }

    async fn retry_connection(&mut self) -> bool {
        let Some((deadline, attempts)) = self.retry else {
            return false;
        };
        if Instant::now() < deadline {
            return false;
        }
        let selected = self.selected.clone();
        if self.connect(selected).await.is_err() && attempts < 5 {
            self.retry = Some((
                Instant::now() + Duration::from_secs(4 << attempts),
                attempts + 1,
            ));
        }
        true
    }

    fn status(&self) -> Status {
        Status {
            connected: self.session.is_some(),
            reconnecting: self.retry.is_some(),
            selected: self.selected.clone(),
            active: self.active.clone(),
            uptime: self
                .session
                .as_ref()
                .map_or(0, |s| s.running_since.elapsed().as_secs()),
            error: self.error,
            mode: if self.settings.capture == vvvion_vpn::Capture::Tun { "tun" } else { "systemProxy" },
            phase: if self.retry.is_some() {
                "reconnecting"
            } else if self.session.is_some() {
                "up"
            } else {
                self.phase
            },
        }
    }

    /// Counts the traffic of the configs. The open Connect screen does it more often by itself.
    async fn meter(&mut self) {
        let Some(session) = &self.session else { return };
        if let Ok(values) = data(session.request(Method::GET, "connections").timeout(Duration::from_secs(2))).await {
            self.usage.observe(&values, unix_time());
        }
    }

    pub(crate) fn account_view(&self) -> account::AccountView {
        account::AccountView {
            state: self.account_state,
            message: self.account_detail,
        }
    }

    pub fn disconnect(&mut self) -> Result<()> {
        self.usage.save();
        self.retry = None;
        self.session_account = false;
        self.session_tags.clear();
        self.active = None;
        self.error = None;
        self.phase = "off";
        if let Some(mut session) = self.session.take() {
            session.stop()?;
        }
        platform::restore_proxy(&self.path.join("proxy-backup.bin"))
            .map_err(|_| Failure("Не удалось восстановить системный прокси"))
    }

    async fn select(&mut self, selected: String) -> Result<Status> {
        if selected != "auto" && !self.node_tags().iter().any(|tag| tag == &selected) {
            return Err(Failure("Сервер больше не доступен"));
        }
        if let Some(session) = &self.session {
            if selected != "auto" && !self.session_tags.contains(&selected) {
                return Err(Failure("Переподключите VPN, чтобы выбрать новый сервер"));
            }
            check(
                session
                    .request(Method::PUT, "proxies/proxy")
                    .json(&json!({"name":selected})),
            )
            .await?;
        }
        self.active = None;
        self.selected = selected;
        Ok(self.status())
    }

    pub fn socks_port(&self) -> Option<u16> {
        self.session.as_ref().filter(|session| !session.tun).map(|session| session.proxy_port())
    }

    pub fn captures_all(&self) -> bool {
        self.session.as_ref().is_some_and(|session| session.tun)
    }

    fn node_tags(&self) -> Vec<String> {
        self.active_profiles()
            .flat_map(|p| {
                p.nodes
                    .iter()
                    .enumerate()
                    .filter(|(_, n)| n.outbound.is_some())
                    .map(move |(i, _)| tag(p, i))
            })
            .collect()
    }

    async fn latency(&mut self, tags: &[String]) -> Result<Value> {
        let known = self.node_tags();
        if tags.is_empty() || tags.len() > 8 || tags.iter().any(|tag| !known.contains(tag)) {
            return Err(Failure("Выберите до восьми доступных серверов"));
        }
        let temporary;
        let session = match &self.session {
            Some(session) if tags.iter().all(|tag| self.session_tags.contains(tag)) => session,
            _ => {
                let profiles = self.active_profiles().cloned().collect::<Vec<_>>();
                temporary = Session::start(&profiles, None, "auto", &self.settings).await?;
                &temporary
            }
        };
        let mut requests = tokio::task::JoinSet::new();
        for id in tags {
            let request = session
                .request(Method::GET, &format!("proxies/{id}/delay"))
                .query(&[
                    ("url", "https://www.gstatic.com/generate_204"),
                    ("timeout", "5000"),
                ]);
            let id = id.clone();
            requests.spawn(async move {
                let result = data(request)
                    .await
                    .ok()
                    .and_then(|value| value["delay"].as_u64());
                (id, json!(result))
            });
        }
        let mut result = serde_json::Map::new();
        while let Some(Ok((id, value))) = requests.join_next().await {
            result.insert(id, value);
        }
        Ok(Value::Object(result))
    }

    async fn diagnostics(&mut self, selected: &str) -> Result<Value> {
        let (profile, node) = self
            .active_profiles()
            .find_map(|profile| {
                profile
                    .nodes
                    .iter()
                    .enumerate()
                    .find(|(index, node)| {
                        node.outbound.is_some() && tag(profile, *index) == selected
                    })
                    .map(|(_, node)| (profile, node))
            })
            .ok_or(Failure("Выберите доступный сервер"))?;
        let outbound = node
            .outbound
            .as_ref()
            .ok_or(Failure("Выберите доступный сервер"))?;
        let probe_settings = Settings {
            routing: vvvion_vpn::Routing::All,
            fragment: self.settings.fragment,
            up_mbps: self.settings.up_mbps,
            down_mbps: self.settings.down_mbps,
            ..Settings::default()
        };
        let tcp = if outbound["type"] == "vless" {
            let host = outbound["server"].as_str().unwrap_or_default();
            let port = outbound["server_port"].as_u64().unwrap_or(443) as u16;
            Some(
                tokio::time::timeout(
                    Duration::from_secs(4),
                    tokio::net::TcpStream::connect((host, port)),
                )
                .await
                .is_ok_and(|result| result.is_ok()),
            )
        } else {
            None
        };
        let session = Session::start(
            std::slice::from_ref(profile),
            None,
            selected,
            &probe_settings,
        )
        .await?;
        let latency = data(
            session
                .request(Method::GET, &format!("proxies/{selected}/delay"))
                .query(&[
                    ("url", "https://www.gstatic.com/generate_204"),
                    ("timeout", "5000"),
                ]),
        )
        .await
        .ok()
        .and_then(|response| response["delay"].as_u64());
        let probe = session.probe_client()?;
        let dns = check(probe.get("https://dns.google/resolve?name=example.org&type=A"))
            .await
            .ok();
        let dns = if let Some(response) = dns {
            response
                .json::<Value>()
                .await
                .is_ok_and(|value| value["Status"] == 0 && value["Answer"].is_array())
        } else {
            false
        };
        let mut bytes = 0;
        if let Ok(mut result) =
            check(probe.get("https://speed.cloudflare.com/__down?bytes=102400")).await
        {
            while bytes < 102_400 {
                let Ok(Some(chunk)) = result.chunk().await else {
                    break;
                };
                bytes += chunk.len();
            }
        }
        Ok(json!({"tcp":tcp,"latency":latency,"dns":dns,"received":bytes.min(102_400),"wininet":platform::proxy_summary()}))
    }

    async fn snapshot(&mut self, connections: bool) -> Result<Value> {
        self.check_alive();
        let Some(session) = &mut self.session else {
            return Ok(
                json!({"status":self.status(),"traffic":runtime::Traffic::default(),"connections":[],"usage":self.usage.view(unix_time())}),
            );
        };
        if let Ok(proxy) = data(session.request(
            Method::GET,
            if self.selected == "auto" {
                "proxies/auto"
            } else {
                "proxies/proxy"
            },
        ))
        .await
        {
            self.active = proxy["now"]
                .as_str()
                .filter(|s| s.starts_with("n-"))
                .map(str::to_owned);
        }
        let values = data(session.request(Method::GET, "connections")).await?;
        let traffic = session.traffic(&values);
        self.usage.observe(&values, unix_time());
        let list = if connections {
            values["connections"].as_array().into_iter().flatten().take(250).map(|c| {
            json!({"id":c["id"],"host":label(c["metadata"]["host"].as_str().filter(|s| !s.is_empty())
                .or_else(|| c["metadata"]["destinationIP"].as_str()).unwrap_or_default()),
                "chains":c["chains"],"rule":c["rule"],"upload":c["upload"],"download":c["download"],"start":c["start"]})
        }).collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        Ok(json!({"status":self.status(),"traffic":traffic,"connections":list,"usage":self.usage.view(unix_time())}))
    }
}

async fn check(request: reqwest::RequestBuilder) -> Result<reqwest::Response> {
    request
        .send()
        .await
        .ok()
        .filter(|response| response.status().is_success())
        .ok_or(Failure("Ядро VPN не ответило на запрос"))
}

async fn data(request: reqwest::RequestBuilder) -> Result<Value> {
    check(request)
        .await?
        .json()
        .await
        .map_err(|_| Failure("Ядро VPN вернуло некорректный ответ"))
}

pub fn vpn_url(value: &str) -> bool {
    vvvion_vpn::valid_site_url(value)
}

#[cfg(test)]
mod hook_tests {
    #[test]
    fn nsis_hooks_restore_proxy_before_install_and_uninstall() {
        let text = include_str!("../../windows/hooks.nsh");
        assert!(text.contains("NSIS_HOOK_PREINSTALL"));
        assert!(text.contains("NSIS_HOOK_PREUNINSTALL"));
        assert!(text.contains("--restore-proxy"));
        assert!(text.contains("vvvion-space-desktop.exe"));
    }
}
