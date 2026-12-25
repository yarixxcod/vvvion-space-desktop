//! VVVion Torrents engine.
//!
//! A safe manager on top of [librqbit]: magnet / .torrent previews with metadata,
//! file selection, a download queue, seeding policy, speed schedule, file priority,
//! persistence across restarts and completion events. There is no HTTP API: the
//! engine is only reachable through Rust calls (Tauri commands in the desktop app).

mod geoip;
mod peers;
pub mod model;
pub mod motw;
pub mod network;
pub mod sanitize;
pub mod settings;
pub mod store;

use anyhow::{bail, Context, Result};
use bytes::Bytes;
use librqbit::api::TorrentIdOrHash;
use librqbit::dht::DhtPersistenceConfig;
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ConnectionOptions, DhtSessionConfig, ListenerMode, ListenerOptions,
    Magnet, Session, SessionOptions, SessionPersistenceConfig, TorrentStats, TorrentStatsState,
};
use model::*;
use network::{net_policy, socks_url, NetPolicy};
use parking_lot::Mutex;
use settings::TorrentSettings;
use std::collections::{HashMap, HashSet};
use std::net::{Ipv6Addr, SocketAddr};
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use store::{PersistState, TorrentMeta};
use tokio::sync::mpsc;

pub use librqbit;

/// Max size of a .torrent file we agree to parse.
pub const MAX_TORRENT_FILE: u64 = 16 * 1024 * 1024;
/// How long to wait for magnet metadata.
pub const METADATA_TIMEOUT: Duration = Duration::from_secs(120);

struct PreviewData {
    bytes: Bytes,
    trackers: Vec<String>,
    name: String,
    multi_file: bool,
    lengths: Vec<u64>,
    seen_peers: Vec<SocketAddr>,
    created: std::time::Instant,
}

pub struct Engine {
    inner: Mutex<Arc<Session>>,
    policy: Mutex<NetPolicy>,
    data_dir: PathBuf,
    state: Mutex<PersistState>,
    previews: Mutex<HashMap<String, PreviewData>>,
    events: mpsc::UnboundedSender<EngineEvent>,
    geo: Mutex<geoip::GeoIp>,
    peer_samples: Mutex<peers::PeerSamples>,
    preview_seq: AtomicU64,
    applied_limits: Mutex<(u32, u32)>,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn local_hour() -> u8 {
    use chrono::Timelike;
    chrono::Local::now().hour() as u8
}

fn kib(v: u32) -> Option<NonZeroU32> {
    NonZeroU32::new(v.saturating_mul(1024))
}

/// Finds the closest existing ancestor and returns its free space.
pub fn free_space(path: &Path) -> Option<u64> {
    let mut p = Some(path);
    while let Some(cur) = p {
        if cur.exists() {
            return fs4::available_space(cur).ok();
        }
        p = cur.parent();
    }
    None
}

fn mark_completed_motw(h: &librqbit::ManagedTorrent) {
    let folder = h.output_folder().to_path_buf();
    let _ = h.with_metadata(|meta| {
        for file in &meta.file_infos {
            if file.attrs.padding || !sanitize::is_risky(&file.relative_filename) {
                continue;
            }
            let _ = motw::mark(&folder.join(&file.relative_filename));
        }
    });
}

fn hash_of(h: &librqbit::ManagedTorrent) -> String {
    h.info_hash().as_string()
}

fn build_options(data_dir: &Path, settings: &TorrentSettings, policy: NetPolicy, dl: u32, ul: u32) -> SessionOptions {
    let proxied = network::proxies_traffic(policy);
    let dht = if settings.privacy_mode || proxied {
        None
    } else {
        Some(DhtSessionConfig {
            bootstrap_addrs: None,
            port: None,
            persistence: Some(DhtPersistenceConfig {
                dump_interval: None,
                config_filename: Some(data_dir.join("dht.json")),
            }),
        })
    };
    // librqbit binds [::] with request_dualstack, which clears IPV6_V6ONLY.
    // A separate IPv4 socket is not required for 127.0.0.1 to reach that port.
    let listen = if proxied {
        None
    } else {
        Some(ListenerOptions {
            mode: if settings.enable_utp { ListenerMode::TcpAndUtp } else { ListenerMode::TcpOnly },
            listen_addr: SocketAddr::from((Ipv6Addr::UNSPECIFIED, settings.listen_port)),
            enable_upnp_port_forwarding: settings.enable_upnp && !settings.privacy_mode,
            ..Default::default()
        })
    };
    SessionOptions {
        dht,
        fastresume: true,
        persistence: Some(SessionPersistenceConfig::Json { folder: Some(data_dir.join("session")) }),
        listen,
        connect: socks_url(policy).map(|proxy_url| ConnectionOptions {
            proxy_url: Some(proxy_url),
            enable_tcp: true,
            peer_opts: None,
        }),
        concurrent_init_limit: Some(2),
        ratelimits: librqbit::limits::LimitsConfig { download_bps: kib(dl), upload_bps: kib(ul) },
        peer_limit: Some(settings.peer_limit as usize),
        disable_local_service_discovery: settings.privacy_mode || proxied,
        ..Default::default()
    }
}

async fn open_session(data_dir: &Path, settings: &TorrentSettings, policy: NetPolicy) -> Result<Arc<Session>> {
    let (dl, ul) = settings.effective_limits(local_hour());
    std::fs::create_dir_all(&settings.download_dir).ok();
    Session::new_with_opts(settings.download_dir.clone(), build_options(data_dir, settings, policy, dl, ul))
        .await
        .context("не удалось запустить торрент-движок")
}

impl Engine {
    /// Starts the engine. `data_dir` keeps state (AppData), `default_download_dir` is used
    /// until the user picks a folder.
    pub async fn start(
        data_dir: PathBuf,
        default_download_dir: PathBuf,
    ) -> Result<(Arc<Engine>, mpsc::UnboundedReceiver<EngineEvent>)> {
        std::fs::create_dir_all(&data_dir).context("не удалось создать папку данных торрентов")?;
        let mut state = store::load(&data_dir);
        if state.settings.download_dir.as_os_str().is_empty() {
            state.settings.download_dir = default_download_dir.clone();
        }
        state.version = 1;
        let settings = state.settings.clone();
        let policy = net_policy(settings.via_vpn, None);
        let (dl, ul) = settings.effective_limits(local_hour());
        let session = open_session(&data_dir, &settings, policy).await?;
        let (tx, rx) = mpsc::unbounded_channel();
        let engine = Arc::new(Engine {
            inner: Mutex::new(session),
            policy: Mutex::new(policy),
            geo: Mutex::new(geoip::GeoIp::open(&data_dir.join("geoip-country.csv"))),
            peer_samples: Mutex::default(),
            data_dir,
            state: Mutex::new(state),
            previews: Mutex::new(HashMap::new()),
            events: tx,
            preview_seq: AtomicU64::new(1),
            applied_limits: Mutex::new((dl, ul)),
        });
        engine.adopt_unknown();
        if matches!(policy, NetPolicy::Hold) {
            engine.hold_torrents().await;
        }
        let weak = Arc::downgrade(&engine);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            let mut n: u64 = 0;
            loop {
                tick.tick().await;
                let Some(engine) = weak.upgrade() else { break };
                engine.tick().await;
                n += 1;
                if n.is_multiple_of(30) {
                    engine.persist();
                }
            }
        });
        Ok((engine, rx))
    }

    pub fn session(&self) -> Arc<Session> {
        self.inner.lock().clone()
    }

    /// Point torrent traffic at the VPN SOCKS port, or pause it if VPN is off.
    /// `port` is ignored unless the "Торренты через VPN" setting is on.
    /// When TUN already captures every socket, stay on a direct session:
    /// do not wrap packets in SOCKS and do not pause them.
    pub async fn set_vpn_socks(&self, port: Option<u16>, captured_by_tun: bool) -> Result<()> {
        let policy = if captured_by_tun {
            NetPolicy::Direct
        } else {
            net_policy(self.settings().via_vpn, port)
        };
        if *self.policy.lock() == policy {
            if matches!(policy, NetPolicy::Hold) {
                self.hold_torrents().await;
            }
            return Ok(());
        }
        match policy {
            NetPolicy::Hold => {
                self.hold_torrents().await;
                self.restart_session(NetPolicy::Hold).await?;
            }
            NetPolicy::Direct | NetPolicy::Socks(_) => {
                self.restart_session(policy).await?;
                self.release_held().await;
            }
        }
        Ok(())
    }

    async fn restart_session(&self, policy: NetPolicy) -> Result<()> {
        let old = self.session();
        old.stop().await;
        let settings = self.settings();
        let session = open_session(&self.data_dir, &settings, policy).await?;
        *self.inner.lock() = session;
        *self.policy.lock() = policy;
        self.adopt_unknown();
        Ok(())
    }

    async fn hold_torrents(&self) {
        let handles = self.handles();
        for handle in &handles {
            let key = hash_of(handle);
            let already = self.state.lock().torrents.get(&key).is_some_and(|meta| meta.user_paused || meta.vpn_held);
            if already {
                continue;
            }
            self.with_meta(&key, |meta| meta.vpn_held = true);
            let _ = self.session().pause(handle).await;
        }
        self.persist();
    }

    async fn release_held(&self) {
        let handles = self.handles();
        for handle in handles {
            let key = hash_of(&handle);
            let release = {
                let mut state = self.state.lock();
                let Some(meta) = state.torrents.get_mut(&key) else { continue };
                if !meta.vpn_held {
                    continue;
                }
                meta.vpn_held = false;
                !meta.user_paused
            };
            if release {
                let _ = self.session().unpause(&handle).await;
            }
        }
        self.persist();
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Torrents restored by librqbit that we have no metadata for (e.g. state file lost).
    fn adopt_unknown(&self) {
        let handles = self.handles();
        let mut st = self.state.lock();
        for h in handles {
            let key = hash_of(&h);
            if !st.torrents.contains_key(&key) {
                let pos = st.next_queue_pos;
                st.next_queue_pos += 1;
                st.torrents.insert(
                    key,
                    TorrentMeta { name: h.name().unwrap_or_default(), added_at: now(), queue_pos: pos, ..Default::default() },
                );
            }
        }
    }

    fn handles(&self) -> Vec<Arc<librqbit::ManagedTorrent>> {
        self.session().with_torrents(|it| it.map(|(_, h)| h.clone()).collect())
    }

    fn handle(&self, id: usize) -> Result<Arc<librqbit::ManagedTorrent>> {
        self.session().get(TorrentIdOrHash::Id(id)).context("торрент не найден")
    }

    pub fn persist(&self) {
        let st = self.state.lock();
        if let Err(e) = store::save(&self.data_dir, &st) {
            tracing::warn!("failed to save torrent state: {e:#}");
        }
    }

    pub fn settings(&self) -> TorrentSettings {
        self.state.lock().settings.clone()
    }

    /// Saves settings; returns true when an app restart is needed for some of them.
    pub fn set_settings(&self, new: TorrentSettings) -> Result<bool> {
        let new = new.normalized();
        if new.download_dir.as_os_str().is_empty() || !new.download_dir.is_absolute() {
            bail!("папка загрузок должна быть абсолютным путём");
        }
        let restart = {
            let mut st = self.state.lock();
            let r = st.settings.needs_restart(&new);
            st.settings = new;
            r
        };
        self.apply_limits(true);
        self.persist();
        Ok(restart)
    }

    fn apply_limits(&self, force: bool) {
        let (dl, ul) = self.state.lock().settings.effective_limits(local_hour());
        let mut applied = self.applied_limits.lock();
        if force || *applied != (dl, ul) {
            self.session().ratelimits.set_download_bps(kib(dl));
            self.session().ratelimits.set_upload_bps(kib(ul));
            *applied = (dl, ul);
        }
    }

    // ---------------------------------------------------------------- previews

    fn next_preview_id(&self) -> String {
        format!("p{}", self.preview_seq.fetch_add(1, Ordering::Relaxed))
    }

    /// Reads a .torrent file from disk (size-limited) and previews it.
    pub async fn preview_file(&self, path: &Path) -> Result<TorrentPreview> {
        let meta = tokio::fs::metadata(path).await.context("не удалось открыть .torrent файл")?;
        if !meta.is_file() {
            bail!("это не файл");
        }
        if meta.len() > MAX_TORRENT_FILE {
            bail!("файл .torrent слишком большой (больше 16 МБ)");
        }
        let bytes = tokio::fs::read(path).await?;
        self.preview_bytes(Bytes::from(bytes)).await
    }

    pub async fn preview_bytes(&self, bytes: Bytes) -> Result<TorrentPreview> {
        if bytes.len() as u64 > MAX_TORRENT_FILE {
            bail!("файл .torrent слишком большой");
        }
        if bytes.first() != Some(&b'd') {
            bail!("это не .torrent файл (повреждён или другой формат)");
        }
        self.preview_inner(AddTorrent::from_bytes(bytes), Vec::new(), None).await
    }

    pub async fn preview_magnet(&self, magnet: &str) -> Result<TorrentPreview> {
        let magnet = magnet.trim();
        if !magnet.to_ascii_lowercase().starts_with("magnet:?") || magnet.len() > 8192 {
            bail!("это не magnet-ссылка");
        }
        let parsed = Magnet::parse(magnet).context("некорректная magnet-ссылка")?;
        if parsed.as_id20().is_none() {
            bail!("magnet-ссылка без BitTorrent v1 хеша не поддерживается");
        }
        let trackers: Vec<String> = parsed
            .trackers
            .iter()
            .filter(|t| t.starts_with("http://") || t.starts_with("https://") || t.starts_with("udp://"))
            .take(50)
            .cloned()
            .collect();
        self.preview_inner(AddTorrent::from_url(magnet.to_string()), trackers, parsed.name.clone()).await
    }

    async fn preview_inner(
        &self,
        add: AddTorrent<'_>,
        trackers: Vec<String>,
        magnet_name: Option<String>,
    ) -> Result<TorrentPreview> {
        let session = self.session();
        let fut = session.add_torrent(add, Some(AddTorrentOptions { list_only: true, ..Default::default() }));
        let resp = tokio::time::timeout(METADATA_TIMEOUT, fut)
            .await
            .map_err(|_| anyhow::anyhow!("не удалось получить метаданные за 2 минуты: нет пиров или трекеров"))?
            .context("не удалось прочитать торрент")?;
        let lo = match resp {
            AddTorrentResponse::ListOnly(lo) => lo,
            AddTorrentResponse::AlreadyManaged(..) | AddTorrentResponse::Added(..) => bail!("торрент уже добавлен"),
        };
        let info_hash = lo.info_hash.as_string();
        let name = lo
            .info
            .name()
            .map(|n| n.to_string())
            .or(magnet_name)
            .unwrap_or_else(|| "Без названия".into());
        let mut files = Vec::new();
        let mut lengths = Vec::new();
        let mut total = 0u64;
        for (idx, fd) in lo.info.iter_file_details().enumerate() {
            if fd.attrs().padding {
                lengths.push(fd.len);
                continue;
            }
            if fd.attrs().symlink {
                bail!("торрент содержит символические ссылки — такие раздачи не поддерживаются из соображений безопасности");
            }
            let rel = fd.filename.to_pathbuf();
            sanitize::check_relative_path(&rel).map_err(|e| anyhow::anyhow!("небезопасный торрент: {e}"))?;
            total += fd.len;
            lengths.push(fd.len);
            files.push(PreviewFile {
                index: idx,
                path: rel.to_string_lossy().replace('\\', "/"),
                length: fd.len,
                risky: sanitize::is_risky(&rel),
            });
        }
        if files.len() > 100_000 {
            bail!("слишком много файлов в торренте");
        }
        let multi_file = lengths.len() > 1;
        let already_added = self.handles().iter().any(|h| hash_of(h) == info_hash);
        let private = lo.info.info().private;
        let preview_id = self.next_preview_id();
        let settings = self.settings();
        {
            let mut p = self.previews.lock();
            p.retain(|_, v| v.created.elapsed() < Duration::from_secs(3600));
            p.insert(
                preview_id.clone(),
                PreviewData {
                    bytes: lo.torrent_bytes.clone(),
                    trackers,
                    name: name.clone(),
                    multi_file,
                    lengths,
                    seen_peers: lo.seen_peers.iter().copied().take(200).collect(),
                    created: std::time::Instant::now(),
                },
            );
        }
        Ok(TorrentPreview {
            preview_id,
            info_hash,
            name,
            total_bytes: total,
            file_count: files.len(),
            files,
            private,
            already_added,
            free_space: free_space(&settings.download_dir),
            default_folder: settings.download_dir,
        })
    }

    // ---------------------------------------------------------------- add

    pub async fn add(&self, req: AddRequest) -> Result<TorrentView> {
        let (bytes, trackers, name, multi_file, lengths, mut peers) = {
            let p = self.previews.lock();
            let d = p.get(&req.preview_id).context("предпросмотр устарел, добавьте торрент заново")?;
            (d.bytes.clone(), d.trackers.clone(), d.name.clone(), d.multi_file, d.lengths.clone(), d.seen_peers.clone())
        };
        peers.extend(req.initial_peers.iter().copied());
        if !req.folder.is_absolute() {
            bail!("выберите папку для сохранения");
        }
        let total_files = lengths.len();
        let mut selected: Vec<usize> = if req.selected.is_empty() {
            (0..total_files).collect()
        } else {
            req.selected.iter().copied().filter(|i| *i < total_files).collect()
        };
        selected.sort_unstable();
        selected.dedup();
        if selected.is_empty() {
            bail!("не выбрано ни одного файла");
        }
        let need: u64 = selected.iter().map(|i| lengths[*i]).sum();
        let out = if multi_file { req.folder.join(sanitize::folder_name(&name)) } else { req.folder.clone() };
        std::fs::create_dir_all(&out).with_context(|| format!("не удалось создать папку {}", out.display()))?;
        if let Some(free) = free_space(&out) {
            let have = existing_bytes(&out);
            if need > free.saturating_add(have) {
                bail!(
                    "недостаточно места на диске: нужно {}, свободно {}",
                    human_bytes(need),
                    human_bytes(free)
                );
            }
        }
        let high: Vec<usize> = req.high_priority.iter().copied().filter(|i| selected.contains(i)).collect();
        let first_phase = if high.is_empty() || high.len() == selected.len() { selected.clone() } else { high.clone() };

        let (queue_full, settings) = {
            let st = self.state.lock();
            (self.active_download_count_locked(&st) >= st.settings.max_active_downloads as usize && st.settings.max_active_downloads > 0, st.settings.clone())
        };
        let held = matches!(*self.policy.lock(), NetPolicy::Hold);
        self.geo.lock().order(&mut peers, &settings.preferred_countries, &settings.undesired_countries);
        let paused = req.start_paused || queue_full || held;
        let opts = AddTorrentOptions {
            paused,
            only_files: Some(first_phase.clone()),
            overwrite: true,
            output_folder: Some(out.to_string_lossy().into_owned()),
            trackers: if trackers.is_empty() { None } else { Some(trackers.clone()) },
            peer_limit: Some(settings.peer_limit as usize),
            initial_peers: if peers.is_empty() { None } else { Some(peers) },
            ..Default::default()
        };
        let resp = self.session().add_torrent(AddTorrent::from_bytes(bytes), Some(opts)).await.context("не удалось добавить торрент")?;
        let handle = match resp {
            AddTorrentResponse::Added(_, h) => h,
            AddTorrentResponse::AlreadyManaged(..) => bail!("этот торрент уже есть в списке"),
            AddTorrentResponse::ListOnly(_) => bail!("внутренняя ошибка движка"),
        };
        let key = hash_of(&handle);
        {
            let mut st = self.state.lock();
            let pos = st.next_queue_pos;
            st.next_queue_pos += 1;
            st.torrents.insert(
                key.clone(),
                TorrentMeta {
                    name: name.clone(),
                    added_at: now(),
                    queue_pos: pos,
                    user_paused: req.start_paused,
                    queued: !req.start_paused && queue_full && !held,
                    vpn_held: held && !req.start_paused,
                    pending_selection: if first_phase.len() != selected.len() { Some(selected.clone()) } else { None },
                    high_priority: high,
                    trackers,
                    ..Default::default()
                },
            );
            st.history.retain(|h| h.info_hash != key || h.removed_at.is_none());
            st.history.push(HistoryEntry {
                info_hash: key.clone(),
                name,
                total_bytes: need,
                folder: out,
                added_at: now(),
                completed_at: None,
                removed_at: None,
            });
        }
        self.previews.lock().remove(&req.preview_id);
        self.persist();
        Ok(self.view_of(&handle))
    }

    fn active_download_count_locked(&self, st: &PersistState) -> usize {
        let _ = st;
        self.handles()
            .iter()
            .filter(|h| {
                let s = h.stats();
                !s.finished && !matches!(s.state, TorrentStatsState::Paused | TorrentStatsState::Error)
            })
            .count()
    }

    // ---------------------------------------------------------------- views

    fn view_of(&self, h: &librqbit::ManagedTorrent) -> TorrentView {
        let st = self.state.lock();
        let key = hash_of(h);
        let meta = st.torrents.get(&key).cloned().unwrap_or_default();
        drop(st);
        build_view(h, &h.stats(), &meta)
    }

    pub fn list(&self) -> Vec<TorrentView> {
        let st = self.state.lock().clone();
        let mut v: Vec<TorrentView> = self
            .handles()
            .iter()
            .map(|h| {
                let meta = st.torrents.get(&hash_of(h)).cloned().unwrap_or_default();
                build_view(h, &h.stats(), &meta)
            })
            .collect();
        v.sort_by_key(|t| t.queue_position);
        v
    }

    pub fn summary(&self) -> EngineSummary {
        let list = self.list();
        let (dl, ul) = *self.applied_limits.lock();
        let settings = self.settings();
        EngineSummary {
            total: list.len(),
            downloading: list.iter().filter(|t| t.status == TorrentStatus::Downloading).count(),
            seeding: list.iter().filter(|t| t.status == TorrentStatus::Seeding).count(),
            download_bps: list.iter().map(|t| t.download_bps).sum(),
            upload_bps: list.iter().map(|t| t.upload_bps).sum(),
            dht_enabled: !network::proxies_traffic(*self.policy.lock()) && !settings.privacy_mode,
            listen_port: self.session().announce_port(),
            effective_download_limit_kib: dl,
            effective_upload_limit_kib: ul,
            schedule_active: settings.schedule.is_active_at(local_hour()),
        }
    }

    pub fn details(&self, id: usize) -> Result<TorrentDetails> {
        let h = self.handle(id)?;
        let stats = h.stats();
        let meta = self.state.lock().torrents.get(&hash_of(&h)).cloned().unwrap_or_default();
        let view = build_view(&h, &stats, &meta);
        let selected: HashSet<usize> = match &meta.pending_selection {
            Some(sel) => sel.iter().copied().collect(),
            None => h.only_files().map(|v| v.into_iter().collect()).unwrap_or_else(|| (0..stats.file_progress.len()).collect()),
        };
        let files = h
            .with_metadata(|m| {
                m.file_infos
                    .iter()
                    .enumerate()
                    .filter(|(_, f)| !f.attrs.padding)
                    .map(|(i, f)| FileView {
                        index: i,
                        path: f.relative_filename.to_string_lossy().replace('\\', "/"),
                        length: f.len,
                        downloaded: stats.file_progress.get(i).copied().unwrap_or(0),
                        selected: selected.contains(&i),
                        high_priority: meta.high_priority.contains(&i),
                        risky: sanitize::is_risky(&f.relative_filename),
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let peer_list = self.peer_samples.lock().snapshot(&h, &mut self.geo.lock());
        Ok(TorrentDetails { torrent: view, files, peer_list, trackers_hint: meta.trackers.iter().take(10).cloned().collect() })
    }

    pub fn history(&self) -> Vec<HistoryEntry> {
        let mut h = self.state.lock().history.clone();
        h.reverse();
        h
    }

    pub fn clear_history(&self) {
        self.state.lock().history.retain(|h| h.removed_at.is_none());
        self.persist();
    }

    // ---------------------------------------------------------------- actions

    fn with_meta<R>(&self, key: &str, f: impl FnOnce(&mut TorrentMeta) -> R) -> R {
        let mut st = self.state.lock();
        let m = st.torrents.entry(key.to_string()).or_default();
        f(m)
    }

    pub async fn pause(&self, id: usize) -> Result<()> {
        let h = self.handle(id)?;
        self.with_meta(&hash_of(&h), |m| {
            m.user_paused = true;
            m.vpn_held = false;
            m.queued = false;
            m.force_seed = false;
        });
        if !h.is_paused() {
            self.session().pause(&h).await.context("не удалось приостановить")?;
        }
        self.persist();
        Ok(())
    }

    pub async fn resume(&self, id: usize) -> Result<()> {
        if matches!(*self.policy.lock(), NetPolicy::Hold) {
            bail!("Торренты через VPN стоят на паузе, пока VPN не подключён");
        }
        let h = self.handle(id)?;
        let finished = h.stats().finished;
        let (limit, active) = {
            let st = self.state.lock();
            (st.settings.max_active_downloads as usize, self.active_download_count_locked(&st))
        };
        let queue = !finished && limit > 0 && active >= limit;
        self.with_meta(&hash_of(&h), |m| {
            m.user_paused = false;
            m.queued = queue;
            if finished {
                m.seeding_stopped = false;
                m.force_seed = true;
            }
        });
        if !queue && h.is_paused() {
            self.session().unpause(&h).await.context("не удалось продолжить")?;
        }
        self.persist();
        Ok(())
    }

    /// Removes a torrent. With `delete_files` the downloaded data is deleted too
    /// (the UI asks for a separate confirmation first).
    pub async fn remove(&self, id: usize, delete_files: bool) -> Result<()> {
        let h = self.handle(id)?;
        let key = hash_of(&h);
        self.session().delete(TorrentIdOrHash::Id(id), delete_files).await.context("не удалось удалить торрент")?;
        {
            let mut st = self.state.lock();
            st.torrents.remove(&key);
            for e in st.history.iter_mut().filter(|e| e.info_hash == key && e.removed_at.is_none()) {
                e.removed_at = Some(now());
            }
        }
        self.persist();
        Ok(())
    }

    /// Re-checks data on disk: the torrent is re-added over the same folder, which makes
    /// librqbit hash every piece again.
    pub async fn recheck(&self, id: usize) -> Result<()> {
        let h = self.handle(id)?;
        let key = hash_of(&h);
        let bytes = h.with_metadata(|m| m.torrent_bytes.clone()).context("метаданные ещё не получены")?;
        let folder = h.output_folder().to_string_lossy().into_owned();
        let only = h.only_files();
        let was_paused = h.is_paused();
        let meta = self.state.lock().torrents.get(&key).cloned().unwrap_or_default();
        self.session().delete(TorrentIdOrHash::Id(id), false).await?;
        let resp = self
            .session()
            .add_torrent(
                AddTorrent::from_bytes(bytes),
                Some(AddTorrentOptions {
                    paused: was_paused,
                    only_files: only,
                    overwrite: true,
                    output_folder: Some(folder),
                    trackers: if meta.trackers.is_empty() { None } else { Some(meta.trackers.clone()) },
                    peer_limit: Some(self.settings().peer_limit as usize),
                    ..Default::default()
                }),
            )
            .await
            .context("не удалось перепроверить файлы")?;
        if resp.into_handle().is_none() {
            bail!("внутренняя ошибка при перепроверке");
        }
        self.state.lock().torrents.insert(key, TorrentMeta { notified: meta.notified, ..meta });
        self.persist();
        Ok(())
    }

    /// Changes which files are downloaded and which go first.
    pub async fn set_files(&self, id: usize, selected: Vec<usize>, high_priority: Vec<usize>) -> Result<()> {
        let h = self.handle(id)?;
        let total = h.with_metadata(|m| m.file_infos.len()).context("метаданные ещё не получены")?;
        let mut sel: Vec<usize> = selected.into_iter().filter(|i| *i < total).collect();
        sel.sort_unstable();
        sel.dedup();
        if sel.is_empty() {
            bail!("нужно выбрать хотя бы один файл");
        }
        let high: Vec<usize> = high_priority.into_iter().filter(|i| sel.contains(i)).collect();
        let first: Vec<usize> = if high.is_empty() || high.len() == sel.len() { sel.clone() } else { high.clone() };
        self.with_meta(&hash_of(&h), |m| {
            m.pending_selection = if first.len() != sel.len() { Some(sel.clone()) } else { None };
            m.high_priority = high;
            m.completed_at = None;
            m.notified = false;
        });
        let set: HashSet<usize> = first.into_iter().collect();
        self.session().update_only_files(&h, &set).await.context("не удалось изменить выбор файлов")?;
        self.persist();
        Ok(())
    }

    /// Moves a torrent in the download queue: "top", "up", "down", "bottom".
    pub fn move_in_queue(&self, id: usize, dir: &str) -> Result<()> {
        let h = self.handle(id)?;
        let key = hash_of(&h);
        let mut st = self.state.lock();
        let mut order: Vec<(String, u64)> = st.torrents.iter().map(|(k, m)| (k.clone(), m.queue_pos)).collect();
        order.sort_by_key(|(_, p)| *p);
        let idx = order.iter().position(|(k, _)| *k == key).context("торрент не найден")?;
        let item = order.remove(idx);
        let new_idx = match dir {
            "top" => 0,
            "up" => idx.saturating_sub(1),
            "down" => (idx + 1).min(order.len()),
            "bottom" => order.len(),
            _ => bail!("неизвестное направление"),
        };
        order.insert(new_idx, item);
        for (i, (k, _)) in order.iter().enumerate() {
            if let Some(m) = st.torrents.get_mut(k) {
                m.queue_pos = i as u64;
            }
        }
        st.next_queue_pos = order.len() as u64;
        drop(st);
        self.persist();
        Ok(())
    }

    /// Turns seeding on/off for a finished torrent.
    pub async fn set_seeding(&self, id: usize, on: bool) -> Result<()> {
        if on {
            self.resume(id).await
        } else {
            let h = self.handle(id)?;
            self.with_meta(&hash_of(&h), |m| {
                m.force_seed = false;
                m.seeding_stopped = true;
            });
            if !h.is_paused() {
                self.session().pause(&h).await?;
            }
            self.persist();
            Ok(())
        }
    }

    /// Stops the engine and saves everything. Call before the process exits.
    pub async fn shutdown(&self) {
        self.persist();
        self.session().stop().await;
    }

    // ---------------------------------------------------------------- tick

    async fn tick(&self) {
        self.apply_limits(false);
        let handles = self.handles();
        let settings = self.settings();
        let mut entries: Vec<(Arc<librqbit::ManagedTorrent>, TorrentStats, TorrentMeta, String)> = {
            let st = self.state.lock();
            handles
                .into_iter()
                .map(|h| {
                    let key = hash_of(&h);
                    let meta = st.torrents.get(&key).cloned().unwrap_or_default();
                    let stats = h.stats();
                    (h, stats, meta, key)
                })
                .collect()
        };
        entries.sort_by_key(|e| e.2.queue_pos);

        let mut active = 0usize;
        for (h, stats, meta, key) in entries.iter_mut() {
            // errors -> one event
            if matches!(stats.state, TorrentStatsState::Error) {
                if !meta.error_notified {
                    meta.error_notified = true;
                    let _ = self.events.send(EngineEvent::Error {
                        info_hash: key.clone(),
                        name: h.name().unwrap_or_else(|| meta.name.clone()),
                        message: stats.error.clone().unwrap_or_default(),
                    });
                }
                continue;
            }
            meta.error_notified = false;
            let live = matches!(stats.state, TorrentStatsState::Live);
            if stats.finished && h.with_metadata(|_| ()).is_ok() {
                // high-priority phase done -> download the rest
                if let Some(rest) = meta.pending_selection.take() {
                    let set: HashSet<usize> = rest.into_iter().collect();
                    if let Err(e) = self.session().update_only_files(h, &set).await {
                        tracing::warn!("update_only_files failed: {e:#}");
                    }
                    if live {
                        active += 1;
                    }
                    continue;
                }
                if meta.completed_at.is_none() {
                    meta.completed_at = Some(now());
                }
                if !meta.motw_marked {
                    mark_completed_motw(h);
                    meta.motw_marked = true;
                }
                if !meta.notified {
                    meta.notified = true;
                    // The history first: whoever hears the event may close the app at once.
                    for e in self.state.lock().history.iter_mut().filter(|e| e.info_hash == *key && e.removed_at.is_none()) {
                        e.completed_at = meta.completed_at;
                    }
                    let _ = self.events.send(EngineEvent::Completed {
                        info_hash: key.clone(),
                        name: h.name().unwrap_or_else(|| meta.name.clone()),
                        folder: h.output_folder().to_path_buf(),
                    });
                }
                if live && !meta.force_seed {
                    let ratio = ratio_of(stats);
                    let stop = !settings.seed_after_complete
                        || (settings.seed_ratio_limit > 0.0 && ratio >= settings.seed_ratio_limit);
                    if stop {
                        meta.seeding_stopped = true;
                        let _ = self.session().pause(h).await;
                    }
                }
                continue;
            }
            // not finished
            if meta.user_paused || meta.vpn_held {
                continue;
            }
            let limit = settings.max_active_downloads as usize;
            let initializing = matches!(stats.state, TorrentStatsState::Initializing { .. });
            if live || initializing {
                active += 1;
                if limit > 0 && active > limit && live {
                    meta.queued = true;
                    let _ = self.session().pause(h).await;
                    active -= 1;
                }
            } else if matches!(stats.state, TorrentStatsState::Paused) && (meta.queued || !meta.user_paused) {
                if limit == 0 || active < limit {
                    meta.queued = false;
                    if self.session().unpause(h).await.is_ok() {
                        active += 1;
                    }
                } else {
                    meta.queued = true;
                }
            }
        }
        let mut st = self.state.lock();
        for (_, _, meta, key) in entries {
            if let Some(m) = st.torrents.get_mut(&key) {
                // keep fields the user may have changed meanwhile (pause/resume) untouched
                m.queued = meta.queued;
                m.completed_at = meta.completed_at.or(m.completed_at);
                m.notified |= meta.notified;
                m.motw_marked |= meta.motw_marked;
                m.error_notified = meta.error_notified;
                if meta.seeding_stopped {
                    m.seeding_stopped = true;
                }
                if meta.pending_selection.is_none() {
                    m.pending_selection = None;
                }
            } else {
                st.torrents.insert(key, meta);
            }
        }
    }
}

fn ratio_of(s: &TorrentStats) -> f64 {
    let base = s.progress_bytes.max(1) as f64;
    s.uploaded_bytes as f64 / base
}

fn build_view(h: &librqbit::ManagedTorrent, s: &TorrentStats, meta: &TorrentMeta) -> TorrentView {
    let has_meta = h.with_metadata(|_| ()).is_ok();
    let finished = s.finished && meta.pending_selection.is_none() && has_meta;
    let status = match &s.state {
        TorrentStatsState::Error => TorrentStatus::Error,
        TorrentStatsState::Initializing { .. } if !has_meta => TorrentStatus::Metadata,
        TorrentStatsState::Initializing { .. } => TorrentStatus::Checking,
        TorrentStatsState::Paused if finished => TorrentStatus::Completed,
        TorrentStatsState::Paused if meta.queued && !meta.user_paused => TorrentStatus::Queued,
        TorrentStatsState::Paused => TorrentStatus::Paused,
        TorrentStatsState::Live if finished => TorrentStatus::Seeding,
        TorrentStatsState::Live => TorrentStatus::Downloading,
    };
    let (down, up, peers, seeds, eta) = match &s.live {
        Some(l) => (
            l.download_speed.as_bytes(),
            l.upload_speed.as_bytes(),
            l.snapshot.peer_stats.live,
            l.snapshot.peer_stats.live_seeders,
            l.time_remaining.as_ref().map(eta_secs),
        ),
        None => (0, 0, 0, 0, None),
    };
    let file_count = h.with_metadata(|m| m.file_infos.iter().filter(|f| !f.attrs.padding).count()).unwrap_or(0);
    let private = h.with_metadata(|m| m.info.info().private).unwrap_or(false);
    let total = s.total_bytes;
    TorrentView {
        id: h.id(),
        info_hash: h.info_hash().as_string(),
        name: h.name().filter(|n| !n.is_empty()).unwrap_or_else(|| if meta.name.is_empty() { "Получение метаданных…".into() } else { meta.name.clone() }),
        status,
        progress: if total > 0 { (s.progress_bytes as f64 / total as f64).clamp(0.0, 1.0) } else { 0.0 },
        total_bytes: total,
        downloaded_bytes: s.progress_bytes,
        uploaded_bytes: s.uploaded_bytes,
        ratio: ratio_of(s),
        download_bps: if status == TorrentStatus::Downloading { down } else { 0 },
        upload_bps: up,
        peers,
        seeds,
        eta_secs: if status == TorrentStatus::Downloading { eta.flatten() } else { None },
        output_folder: h.output_folder().to_path_buf(),
        error: s.error.clone(),
        added_at: meta.added_at,
        completed_at: meta.completed_at,
        file_count,
        private,
        queue_position: meta.queue_pos,
        finished,
    }
}

fn eta_secs(d: &impl serde::Serialize) -> Option<u64> {
    // DurationWithHumanReadable serializes as {"duration": {"secs":..,"nanos":..}, "human_readable": ".."}
    let v = serde_json::to_value(d).ok()?;
    v.get("duration").and_then(|d| d.get("secs")).and_then(|s| s.as_u64())
}

fn existing_bytes(dir: &Path) -> u64 {
    fn walk(p: &Path, depth: u32, acc: &mut u64) {
        if depth > 16 {
            return;
        }
        if let Ok(rd) = std::fs::read_dir(p) {
            for e in rd.flatten() {
                if let Ok(md) = e.metadata() {
                    if md.is_file() {
                        *acc += md.len();
                    } else if md.is_dir() {
                        walk(&e.path(), depth + 1, acc);
                    }
                }
            }
        }
    }
    let mut acc = 0;
    walk(dir, 0, &mut acc);
    acc
}

pub fn human_bytes(b: u64) -> String {
    const U: [&str; 5] = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
    let mut v = b as f64;
    let mut i = 0;
    while v >= 1024.0 && i < U.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 { format!("{b} Б") } else { format!("{v:.1} {}", U[i]) }
}
