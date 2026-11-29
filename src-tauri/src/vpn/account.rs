use super::{commands::emit, Failure, Result, Service};
use crate::{nav, AppState};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Webview};
use uuid::Uuid;
use vvvion_vpn::{Profile, Quota, SITE_PREFIX};

const PROFILE_ID: &str = "vvvion-connect";
const SCRIPT: &str = include_str!("account.js");

#[derive(Default)]
pub(crate) struct SyncRequest {
    pending: Option<(String, Instant)>,
    last_started: Option<Instant>,
}

impl SyncRequest {
    fn begin(&mut self) -> Option<String> {
        if self
            .last_started
            .is_some_and(|sent| sent.elapsed() < Duration::from_secs(5))
        {
            return None;
        }
        if self
            .pending
            .as_ref()
            .is_some_and(|(_, sent)| sent.elapsed() < Duration::from_secs(28))
        {
            return None;
        }
        let challenge = Uuid::new_v4().simple().to_string();
        let now = Instant::now();
        self.pending = Some((challenge.clone(), now));
        self.last_started = Some(now);
        Some(challenge)
    }

    fn accept(&mut self, challenge: &str) -> bool {
        if self.pending.as_ref().is_some_and(|(expected, sent)| {
            challenge == expected && sent.elapsed() < Duration::from_secs(26)
        }) {
            self.pending = None;
            return true;
        }
        false
    }
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub(crate) enum Response {
    Guest,
    Unavailable {
        #[serde(default)]
        reason: Option<String>,
    },
    None,
    Plan {
        token: Option<String>,
        active: bool,
        blocked: bool,
        quota: Quota,
    },
}

pub fn reason_text(reason: &str) -> &'static str {
    match reason {
        "no_chunk" => "Не найден модуль синхронизации сайта. Сайт мог обновиться — вставьте ссылку подписки вручную.",
        "rpc_mismatch" => "Сайт изменил формат синхронизации. Вставьте ссылку подписки вручную.",
        "unauthorized" => "Сессия сайта истекла. Войдите снова или вставьте ссылку подписки.",
        "network" => "Нет связи с сайтом. Проверьте интернет или вставьте ссылку подписки.",
        "bad_payload" => "Сайт вернул неожиданный ответ. Вставьте ссылку подписки вручную.",
        _ => "Не удалось обновить данные подписки. Вставьте ссылку подписки вручную.",
    }
}

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncState {
    #[default]
    Loading,
    Ready,
    Empty,
    Guest,
    Unavailable,
    Blocked,
    Expired,
    Exhausted,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub state: SyncState,
    pub message: Option<&'static str>,
}

pub(crate) fn request(app: &AppHandle) -> Result<()> {
    let site = app
        .get_webview("site")
        .ok_or(Failure("Сайт ещё открывается"))?;
    if !site.url().is_ok_and(|url| nav::is_site(&url)) {
        return Err(Failure("Откройте сайт VVVion в приложении"));
    }
    let state = app.state::<AppState>();
    let Some(challenge) = state.vpn_account_request.lock().begin() else {
        return Ok(());
    };
    let encoded =
        serde_json::to_string(&challenge).map_err(|_| Failure("Ошибка синхронизации VPN"))?;
    if site.eval(format!("({SCRIPT})({encoded});")).is_err() {
        state.vpn_account_request.lock().pending = None;
        return Err(Failure("Не удалось запросить подписку VVVion Connect"));
    }
    Ok(())
}

pub(crate) async fn receive(
    app: &AppHandle,
    webview: &Webview,
    challenge: String,
    response: Response,
) -> Result<()> {
    let state = app.state::<AppState>();
    if !state.vpn_account_request.lock().accept(&challenge) {
        return Err(Failure("Запрос подписки устарел"));
    }
    if !webview.url().is_ok_and(|url| nav::is_site(&url)) {
        return Err(Failure("Истёк запрос сайта"));
    }
    let mutex = state
        .vpn
        .get_or_try_init(|| async { Service::load(&state.data_dir).map(tokio::sync::Mutex::new) })
        .await?;
    let mut vpn = mutex.lock().await;
    let result = vpn.sync_account(response).await;
    if result.is_err() && vpn.account_detail.is_none() {
        vpn.account_state = SyncState::Unavailable;
        vpn.account_detail = Some(reason_text("network"));
    }
    emit(app, &vpn.status());
    let _ = app.emit_to("shell", "vpn-profiles", vpn.list());
    let _ = app.emit_to("shell", "vpn-account-state", vpn.account_view());
    result
}

impl Service {
    pub(super) fn active_profiles(&self) -> impl Iterator<Item = &Profile> {
        self.account
            .iter()
            .chain(self.profiles.iter().filter(|profile| {
                !self.account.as_ref().is_some_and(|account| {
                    account.source.is_some() && account.source == profile.source
                })
            }))
    }

    fn forget_account(&mut self) -> Result<()> {
        self.account = None;
        if self.session_account {
            self.disconnect()?;
        }
        if self.selected.starts_with("n-vvvion-connect-") {
            self.selected = "auto".into();
        }
        Ok(())
    }

    async fn sync_account(&mut self, response: Response) -> Result<()> {
        let (token, active, blocked, quota) = match response {
            Response::Guest => {
                self.account_state = SyncState::Guest;
                self.account_detail = None;
                return self.forget_account();
            }
            Response::None => {
                self.account_state = SyncState::Empty;
                self.account_detail = None;
                return self.forget_account();
            }
            Response::Unavailable { reason } => {
                self.account_state = SyncState::Unavailable;
                self.account_detail = Some(reason_text(reason.as_deref().unwrap_or("network")));
                return Ok(());
            }
            Response::Plan {
                token,
                active,
                blocked,
                quota,
            } => (token, active, blocked, quota),
        };
        let source = token.map(|token| format!("{SITE_PREFIX}{token}"));
        if source
            .as_deref()
            .is_some_and(|url| !vvvion_vpn::valid_site_url(url))
            || (active && source.is_none())
        {
            return Err(Failure("Сайт передал некорректную подписку"));
        }
        let exhausted = match (quota.upload, quota.download, quota.total) {
            (Some(up), Some(down), Some(total)) => total > 0 && up.saturating_add(down) >= total,
            _ => false,
        };
        let available = active && !blocked && !exhausted;
        if self
            .account
            .as_ref()
            .is_some_and(|profile| profile.source != source)
            || (!available && self.session_account)
        {
            self.forget_account()?;
        }
        let now = super::unix_time();
        let mut profile = self.account.take().unwrap_or_else(|| Profile {
            id: PROFILE_ID.into(),
            name: "VVVion Connect".into(),
            source: source.clone(),
            quota: Quota::default(),
            nodes: Vec::new(),
            interval: 3600,
            updated: 0,
        });
        if !available {
            profile.nodes.clear();
            profile.updated = 0;
        }
        profile.quota = quota;
        let needs_nodes = available
            && (profile.updated == 0
                || (self.session.is_none()
                    && now.saturating_sub(profile.updated) >= profile.interval));
        self.account = Some(profile);
        if needs_nodes {
            let source = source.as_deref().ok_or(Failure("Подписка недоступна"))?;
            let mut loaded = self.load_profile(source, Some("VVVion Connect")).await?;
            loaded.id = PROFILE_ID.into();
            let previous = self
                .account
                .as_ref()
                .ok_or(Failure("Подписка недоступна"))?;
            loaded.quota = previous.quota.clone();
            let local_count = self
                .profiles
                .iter()
                .filter(|p| p.source.as_deref() != Some(source))
                .map(|p| p.nodes.len())
                .sum::<usize>();
            if loaded.nodes.len() + local_count > vvvion_vpn::MAX_NODES {
                return Err(Failure("Достигнут лимит серверов"));
            }
            self.account = Some(loaded);
        }
        self.account_state = if blocked {
            SyncState::Blocked
        } else if !active {
            SyncState::Expired
        } else if exhausted {
            SyncState::Exhausted
        } else {
            SyncState::Ready
        };
        self.account_detail = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_the_current_challenge_once() {
        let mut request = SyncRequest::default();
        let first = request.begin().unwrap();
        assert!(request.begin().is_none());
        assert!(!request.accept("foreign"));
        assert!(request.accept(&first));
        assert!(!request.accept(&first));
        request.last_started = None;
        let second = request.begin().unwrap();
        assert_ne!(first, second);
    }

    #[test]
    fn failure_reasons_stay_free_of_secrets_and_are_specific() {
        for (code, needle) in [
            ("no_chunk", "модуль"),
            ("rpc_mismatch", "формат"),
            ("unauthorized", "Сессия"),
            ("network", "связи"),
            ("bad_payload", "неожиданный"),
            ("token-should-not-leak", "вручную"),
        ] {
            let text = reason_text(code);
            assert!(text.contains(needle), "{code}: {text}");
            assert!(!text.contains("token"));
        }
    }
}
