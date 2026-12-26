use super::{Failure, Service, Status};
use crate::{commands::shell_only, AppState};
use reqwest::Method;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Webview};
use tokio::sync::Mutex;

type CmdResult<T> = Result<T, String>;

async fn service<'a>(webview: &Webview, state: &'a AppState) -> CmdResult<&'a Mutex<Service>> {
    shell_only(webview)?;
    state
        .vpn
        .get_or_try_init(|| async { Service::load(&state.data_dir).map(Mutex::new) })
        .await
        .map_err(Into::into)
}

pub(super) fn emit(app: &AppHandle, status: &Status) {
    let _ = app.emit_to("shell", "vpn-state", status);
    app.state::<crate::desk::Desk>().vpn.store(status.connected, std::sync::atomic::Ordering::SeqCst);
    crate::desk::refresh_tray(app);
}

#[tauri::command]
pub async fn vpn_account_status(
    app: AppHandle,
    webview: Webview,
) -> CmdResult<super::account::AccountView> {
    let state = app.state::<AppState>();
    let vpn = service(&webview, &state).await?.lock().await;
    Ok(vpn.account_view())
}

#[tauri::command]
pub fn vpn_sync_account(app: AppHandle, webview: Webview) -> CmdResult<()> {
    shell_only(&webview)?;
    super::account::request(&app).map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_list(app: AppHandle, webview: Webview) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let vpn = service(&webview, &state).await?.lock().await;
    Ok(vpn.list())
}

#[tauri::command]
pub async fn vpn_preview(
    app: AppHandle,
    webview: Webview,
    text: Option<String>,
) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mutex = service(&webview, &state).await?;
    let (text, name) = match text {
        Some(text) => (text, None),
        None => state
            .vpn_import
            .lock()
            .take()
            .ok_or("Нет подписки для импорта")?,
    };
    let mut vpn = mutex.lock().await;
    vpn.preview(&text, name.as_deref())
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_import(
    app: AppHandle,
    webview: Webview,
    id: String,
    connect: bool,
) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    let result = vpn.import(&id, connect).await;
    emit(&app, &vpn.status());
    result.map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_refresh(app: AppHandle, webview: Webview, id: String) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    vpn.refresh(&id).await.map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_remove(app: AppHandle, webview: Webview, id: String) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    vpn.remove(&id).map_err(Into::into)
}

/// Starts the local traffic counter of one config from zero.
#[tauri::command]
pub async fn vpn_usage_reset(app: AppHandle, webview: Webview, id: String) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    // What has passed until now belongs to the old count.
    vpn.meter().await;
    vpn.usage.forget(&id);
    Ok(())
}

#[tauri::command]
pub async fn vpn_rename(
    app: AppHandle,
    webview: Webview,
    id: String,
    name: String,
) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    vpn.rename(&id, &name).map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_connect(app: AppHandle, webview: Webview, tag: String) -> CmdResult<Status> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    let result = vpn.connect(tag).await;
    emit(&app, &vpn.status());
    if result.is_ok() {
        crate::notify(&app, "Connect", "Connect подключён");
    }
    result.map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_disconnect(app: AppHandle, webview: Webview) -> CmdResult<Status> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    vpn.meter().await;
    vpn.disconnect()?;
    let status = vpn.status();
    emit(&app, &status);
    Ok(status)
}

#[tauri::command]
pub async fn vpn_select(app: AppHandle, webview: Webview, tag: String) -> CmdResult<Status> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    let status = vpn.select(tag).await?;
    emit(&app, &status);
    Ok(status)
}

#[tauri::command]
pub async fn vpn_snapshot(app: AppHandle, webview: Webview, connections: bool) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mutex = service(&webview, &state).await?;
    let mut vpn = mutex.lock().await;
    vpn.snapshot(connections).await.map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_check_latency(
    app: AppHandle,
    webview: Webview,
    tags: Vec<String>,
) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mutex = service(&webview, &state).await?;
    let mut vpn = mutex.lock().await;
    vpn.latency(&tags).await.map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_close_connection(app: AppHandle, webview: Webview, id: String) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let mutex = service(&webview, &state).await?;
    let vpn = mutex.lock().await;
    let id = uuid::Uuid::parse_str(&id).map_err(|_| Failure("Некорректный ID соединения"))?;
    let session = vpn.session.as_ref().ok_or(Failure("Connect отключён"))?;
    super::check(session.request(Method::DELETE, &format!("connections/{id}"))).await?;
    Ok(())
}

#[tauri::command]
pub async fn vpn_settings(app: AppHandle, webview: Webview) -> CmdResult<vvvion_vpn::Settings> {
    let state = app.state::<AppState>();
    let vpn = service(&webview, &state).await?.lock().await;
    Ok(vpn.settings.clone())
}

#[tauri::command]
pub async fn vpn_save_settings(
    app: AppHandle,
    webview: Webview,
    settings: Option<vvvion_vpn::Settings>,
    capture: Option<vvvion_vpn::Capture>,
) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    let mut settings = match (settings, capture) {
        (Some(settings), None) => settings,
        (None, Some(_)) => vpn.settings.clone(),
        _ => return Err("Некорректные параметры VPN".into()),
    };
    if let Some(capture) = capture {
        settings.capture = capture;
    }
    settings.check().map_err(str::to_owned)?;
    let was = vpn.session.is_some() || vpn.status().reconnecting;
    let switch = was && settings.capture != vpn.settings.capture;
    if was && !switch {
        return Err(Failure("Отключите VPN для изменения настроек").into());
    }
    if switch {
        vpn.meter().await;
        vpn.disconnect()?;
        emit(&app, &vpn.status());
    }
    vpn.set_settings(settings)?;
    if switch {
        let selected = vpn.selected.clone();
        let result = vpn.connect(selected).await;
        emit(&app, &vpn.status());
        result?;
    }
    Ok(())
}

#[tauri::command]
pub async fn vpn_diagnostics(app: AppHandle, webview: Webview, tag: String) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    vpn.diagnostics(&tag).await.map_err(Into::into)
}

pub fn watch(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if cfg!(windows)
            && !state.quitting.load(std::sync::atomic::Ordering::SeqCst)
            && super::platform::read_secure::<vvvion_vpn::Settings>(
                &state.data_dir.join("vpn/settings.bin"),
            )
            .is_ok_and(|settings| settings.is_some_and(|settings| settings.autoconnect))
        {
            if let Ok(mutex) = state
                .vpn
                .get_or_try_init(|| async { Service::load(&state.data_dir).map(Mutex::new) })
                .await
            {
                let mut vpn = mutex.lock().await;
                if vpn.settings.autoconnect {
                    let _ = vpn.connect("auto".into()).await;
                    emit(&app, &vpn.status());
                }
            }
        }
        let mut last_account_check = std::time::Instant::now();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let state = app.state::<AppState>();
            if state.quitting.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            let Some(mutex) = state.vpn.get() else {
                continue;
            };
            let Ok(mut vpn) = mutex.try_lock() else {
                continue;
            };
            if vpn.session_account
                && last_account_check.elapsed() >= std::time::Duration::from_secs(75)
            {
                last_account_check = std::time::Instant::now();
                let _ = super::account::request(&app);
            }
            if vpn.session.is_some() && vpn.usage.due() {
                vpn.meter().await;
            }
            let before = vpn.session.is_some();
            vpn.check_alive();
            if before && vpn.session.is_none() {
                emit(&app, &vpn.status());
                crate::notify(&app, "Connect", "Соединение прервано");
            }
            if vpn.retry_connection().await {
                emit(&app, &vpn.status());
            }
            if let Some(profiles) = vpn.auto_refresh().await {
                let _ = app.emit_to("shell", "vpn-profiles", profiles);
            }
            for (title, message) in vpn.subscription_notices() {
                crate::notify(&app, title, message);
            }
            let port = vpn.socks_port();
            let captured = vpn.captures_all();
            drop(vpn);
            if let Some(engine) = state.engine.get() {
                let _ = engine.set_vpn_socks(port, captured).await;
            }
        }
    });
}

pub async fn shutdown(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(mutex) = state.vpn.get() {
        let mut vpn = mutex.lock().await;
        vpn.meter().await;
        let _ = vpn.disconnect();
    }
}
