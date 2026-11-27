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

fn emit(app: &AppHandle, status: &Status) {
    let _ = app.emit_to("shell", "vpn-state", status);
}

#[tauri::command]
pub async fn vpn_list(app: AppHandle, webview: Webview) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    Ok(service(&webview, &state).await?.lock().await.list())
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
    mutex
        .lock()
        .await
        .preview(&text, name.as_deref())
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
    service(&webview, &state)
        .await?
        .lock()
        .await
        .refresh(&id)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_remove(app: AppHandle, webview: Webview, id: String) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    service(&webview, &state)
        .await?
        .lock()
        .await
        .remove(&id)
        .map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_rename(
    app: AppHandle,
    webview: Webview,
    id: String,
    name: String,
) -> CmdResult<Value> {
    let state = app.state::<AppState>();
    service(&webview, &state)
        .await?
        .lock()
        .await
        .rename(&id, &name)
        .map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_connect(app: AppHandle, webview: Webview, tag: String) -> CmdResult<Status> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
    let result = vpn.connect(tag).await;
    emit(&app, &vpn.status());
    if result.is_ok() {
        crate::notify(&app, "VVVion VPN", "VPN подключён");
    }
    result.map_err(Into::into)
}

#[tauri::command]
pub async fn vpn_disconnect(app: AppHandle, webview: Webview) -> CmdResult<Status> {
    let state = app.state::<AppState>();
    let mut vpn = service(&webview, &state).await?.lock().await;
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
    let session = vpn.session.as_ref().ok_or(Failure("VPN отключён"))?;
    super::check(session.request(Method::DELETE, &format!("connections/{id}"))).await?;
    Ok(())
}

pub fn watch(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let state = app.state::<AppState>();
            let Some(mutex) = state.vpn.get() else {
                continue;
            };
            let Ok(mut vpn) = mutex.try_lock() else {
                continue;
            };
            let before = vpn.session.is_some();
            vpn.check_alive();
            if before && vpn.session.is_none() {
                emit(&app, &vpn.status());
                crate::notify(&app, "VVVion VPN", "Соединение прервано");
            }
        }
    });
}

pub async fn shutdown(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(mutex) = state.vpn.get() {
        let _ = mutex.lock().await.disconnect();
    }
}
