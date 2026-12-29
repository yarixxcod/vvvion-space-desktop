//! The line of the bundled UI to backend.vvvion.space, the address made for the native apps.
//!
//! The account is the one of the site webview: its session cookie is read here and goes out only as a Bearer
//! to our own hosts. The UI never sees it. Only the `shell` webview may use these commands and the media scheme.

use crate::commands::shell_only;
use crate::{nav, notify_open, AppState, Open};
use base64::Engine as _;
use parking_lot::Mutex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE, COOKIE, SET_COOKIE};
use reqwest::{Method, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::PathBuf;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::webview::Cookie;
use tauri_plugin_opener::OpenerExt;
use tauri::{AppHandle, Emitter, Manager, UriSchemeContext, UriSchemeResponder, Webview, Wry};

pub const SCHEME: &str = "vvmedia";
const BACKEND: &str = "https://backend.vvvion.space";
const SESSION: &str = "__Host-grok-auth.session_token";
const TRUST: &str = "__Host-vvvion.trust";
/// Two cookies of the backend by which a guest is known: they count the free questions.
const GUEST: [&str; 2] = ["__Host-vvvion_mobile_guest", "vvvion_guest"];
/// An open range of a film is cut into pieces, so that it never lies in memory as a whole.
const PIECE: u64 = 3 * 1024 * 1024;
const MOST: u64 = 220 * 1024 * 1024;

type Said<T> = Result<T, String>;
const OFFLINE: &str = "Нет связи. Проверьте интернет";

pub struct Wire {
    http: reqwest::Client,
    token: Mutex<Option<String>>,
    guest: Mutex<BTreeMap<String, String>>,
    file: PathBuf,
    streams: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    /// Pages made by a model, shown in a frame of their own.
    pages: Mutex<VecDeque<(String, String)>>,
}

fn host(site: bool) -> String {
    // A copy of the site on this computer, for work on the program only: a released build does not look here.
    if cfg!(debug_assertions) {
        if let Ok(own) = std::env::var("VVVION_DEV_API") {
            return own;
        }
    }
    if site { nav::SITE_ORIGIN.into() } else { BACKEND.into() }
}

/// A signed token of a session: letters, a dot and a signature. Anything else is not sent anywhere.
fn signed(token: &str) -> bool {
    let Some((id, signature)) = token.split_once('.') else { return false };
    let plain = |text: &str, more: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || more.contains(c));
    token.len() <= 1024 && plain(id, "_~-") && plain(signature, "_+=/%-")
}

/// Only a path of our own API or a file of the site: no other host, no way up.
fn clean_path(path: &str) -> Option<&str> {
    let bad = !path.starts_with('/') || path.starts_with("//") || path.len() > 4000 || path.contains("..") || path.contains('\\') || path.chars().any(|c| c.is_control() || c == ' ');
    (!bad && !path.starts_with("/api/auth/")).then_some(path)
}

impl Wire {
    pub fn new(data: &std::path::Path, version: &str) -> Self {
        let file = data.join("guest.json");
        let guest = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        let mut headers = HeaderMap::new();
        headers.insert("origin", HeaderValue::from_static(nav::SITE_ORIGIN));
        headers.insert("x-vvvion-app", HeaderValue::from_static("1"));
        let http = reqwest::Client::builder()
            .user_agent(format!("VVVionDesktop/{version}"))
            .default_headers(headers)
            .connect_timeout(Duration::from_secs(12))
            .build()
            .expect("http client");
        Self { http, token: Mutex::new(None), guest: Mutex::new(guest), file, streams: Mutex::default(), pages: Mutex::default() }
    }

    pub fn token(&self) -> Option<String> {
        self.token.lock().clone()
    }

    /// The account for a request: a Bearer for the API, the cookie of the site for its files, the marks of a guest otherwise.
    fn sign(&self, mut request: reqwest::RequestBuilder, api: bool) -> reqwest::RequestBuilder {
        match self.token() {
            Some(token) if api => request = request.header(AUTHORIZATION, format!("Bearer {token}")),
            Some(token) => request = request.header(COOKIE, format!("{SESSION}={token}")),
            None => {
                let guest = self.guest.lock();
                if !guest.is_empty() {
                    request = request.header(COOKIE, guest.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join("; "));
                }
            }
        }
        request
    }

    fn remember_guest(&self, response: &Response) {
        if self.token.lock().is_some() {
            return;
        }
        let mut guest = self.guest.lock();
        let before = guest.clone();
        for line in response.headers().get_all(SET_COOKIE) {
            let Some((name, value)) = line.to_str().ok().and_then(|line| line.split(';').next()).and_then(|pair| pair.split_once('=')) else { continue };
            if GUEST.contains(&name.trim()) && value.len() < 2000 {
                guest.insert(name.trim().into(), value.trim().into());
            }
        }
        if *guest != before {
            let _ = std::fs::write(&self.file, serde_json::to_vec(&*guest).unwrap_or_default());
        }
    }
}

#[derive(Serialize, Clone, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    signed_in: bool,
    /// Changes with the account; says nothing about it.
    who: String,
}

fn session_of(token: Option<&str>) -> Session {
    use sha2::Digest;
    Session { signed_in: token.is_some(), who: token.map(|token| hex::encode(&sha2::Sha256::digest(token.as_bytes())[..8])).unwrap_or_default() }
}

/// Reads the session of the site webview again. Never on the main thread: WebView2 answers there.
pub async fn refresh(app: &AppHandle) -> Session {
    let wire = app.state::<Wire>();
    let read = {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if cfg!(debug_assertions) {
                if let Ok(token) = std::env::var("VVVION_DEV_TOKEN") {
                    return Some(Some(token));
                }
            }
            let cookies = app.get_webview("site")?.cookies_for_url(nav::SITE_ORIGIN.parse().ok()?).ok()?;
            Some(cookies.iter().find(|cookie| cookie.name() == SESSION).map(|cookie| cookie.value().to_string()).filter(|token| signed(token)))
        })
        .await
        .ok()
        .flatten()
    };
    let (before, now) = {
        let mut token = wire.token.lock();
        let before = session_of(token.as_deref());
        // No answer is not "signed out".
        if let Some(read) = read {
            *token = read;
        }
        (before, session_of(token.as_deref()))
    };
    if before != now {
        let _ = app.emit_to("shell", "wire-session", &now);
    }
    now
}

pub fn refresh_later(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        refresh(&app).await;
    });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    #[serde(default)]
    post: bool,
    path: String,
    #[serde(default)]
    body: Option<Value>,
    #[serde(default)]
    key: Option<String>,
    #[serde(default)]
    lang: Option<String>,
    /// An address of the site itself and not of the API of the apps.
    #[serde(default)]
    site: bool,
    #[serde(default)]
    seconds: Option<u64>,
}

/// What the UI may ask of the site itself.
const SITE_PATHS: [&str; 2] = ["/api/tts", "/api/transcribe"];

impl Ask {
    fn request(&self, wire: &Wire) -> Said<reqwest::RequestBuilder> {
        let path = clean_path(&self.path).ok_or("недопустимый адрес")?;
        if self.site && !SITE_PATHS.contains(&path) {
            return Err("недопустимый адрес".into());
        }
        let url = if self.site { format!("{}{path}", host(true)) } else { format!("{}/api/mobile/v1{path}", host(false)) };
        let mut request = wire
            .http
            .request(if self.post { Method::POST } else { Method::GET }, url)
            .header("accept", "application/json")
            .timeout(Duration::from_secs(self.seconds.unwrap_or(40).clamp(5, 200)));
        request = wire.sign(request, !self.site);
        if let Some(lang) = self.lang.as_deref().filter(|lang| matches!(*lang, "ru" | "en" | "kk")) {
            request = request.header("x-vvvion-lang", lang);
        }
        if self.post {
            request = request.header("idempotency-key", self.key.clone().filter(|key| key.len() >= 8).unwrap_or_else(|| uuid::Uuid::new_v4().to_string()));
        }
        if let Some(body) = &self.body {
            request = request.json(body);
        }
        Ok(request)
    }
}

#[derive(Serialize)]
pub struct Answer {
    status: u16,
    body: Value,
}

async fn answer(wire: &Wire, request: reqwest::RequestBuilder) -> Said<Answer> {
    let response = match request.send().await {
        Ok(response) => response,
        // Status 0 is "there was no answer": the UI tells it apart from a refusal.
        Err(_) => return Ok(Answer { status: 0, body: serde_json::json!({ "message": OFFLINE }) }),
    };
    wire.remember_guest(&response);
    let status = response.status().as_u16();
    let body = match response.bytes().await {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        Err(_) => return Ok(Answer { status: 0, body: serde_json::json!({ "message": OFFLINE }) }),
    };
    Ok(Answer { status, body })
}

#[tauri::command]
pub async fn wire_session(app: AppHandle, webview: Webview) -> Said<Session> {
    shell_only(&webview)?;
    Ok(refresh(&app).await)
}

#[tauri::command]
pub async fn wire_call(app: AppHandle, webview: Webview, ask: Ask) -> Said<Answer> {
    shell_only(&webview)?;
    let wire = app.state::<Wire>();
    answer(&wire, ask.request(&wire)?).await
}

fn bytes_of(data: &str) -> Said<Vec<u8>> {
    if data.len() > 40 * 1024 * 1024 {
        return Err("Файл слишком большой".into());
    }
    base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| "Файл повреждён".into())
}

#[derive(Serialize)]
pub struct Bytes {
    status: u16,
    mime: String,
    /// base64
    data: String,
    /// The words of a refusal.
    message: String,
}

/// A sound or another file made by request: the answer is the file itself.
#[tauri::command]
pub async fn wire_bytes(app: AppHandle, webview: Webview, ask: Ask) -> Said<Bytes> {
    shell_only(&webview)?;
    let wire = app.state::<Wire>();
    let Ok(response) = ask.request(&wire)?.send().await else {
        return Ok(Bytes { status: 0, mime: String::new(), data: String::new(), message: OFFLINE.into() });
    };
    let status = response.status().as_u16();
    let mime = response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or("application/octet-stream").to_string();
    let bytes = response.bytes().await.map_err(|_| OFFLINE)?;
    if status >= 400 {
        let message = serde_json::from_slice::<Value>(&bytes).ok().and_then(|row| row["message"].as_str().map(str::to_string)).unwrap_or_default();
        return Ok(Bytes { status, mime, data: String::new(), message });
    }
    Ok(Bytes { status, mime, data: base64::engine::general_purpose::STANDARD.encode(&bytes), message: String::new() })
}

/// One file as the whole body of a request.
#[tauri::command]
pub async fn wire_send(app: AppHandle, webview: Webview, path: String, mime: String, data: String) -> Said<Answer> {
    shell_only(&webview)?;
    let wire = app.state::<Wire>();
    let ask = Ask { post: true, path, body: None, key: None, lang: None, site: false, seconds: Some(120) };
    let mime = HeaderValue::from_str(&mime).map_err(|_| "Неизвестный тип файла")?;
    answer(&wire, ask.request(&wire)?.header(CONTENT_TYPE, mime).body(bytes_of(&data)?)).await
}

#[derive(Deserialize)]
pub struct Part {
    name: String,
    mime: String,
    data: String,
}

fn quoted(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).map(|c| if c == '"' || c == '\\' { '_' } else { c }).collect()
}

fn form_body(boundary: &str, fields: &[(String, String)], files: &[Part]) -> Said<Vec<u8>> {
    let mut out = Vec::new();
    for (name, value) in fields {
        out.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n{value}\r\n", quoted(name)).into_bytes());
    }
    for file in files {
        out.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n", quoted(&file.name), quoted(&file.mime)).into_bytes());
        out.extend(bytes_of(&file.data)?);
        out.extend(b"\r\n");
    }
    out.extend(format!("--{boundary}--\r\n").into_bytes());
    Ok(out)
}

/// A form with files, as the site sends a post or a recording to be written down.
#[tauri::command]
pub async fn wire_form(app: AppHandle, webview: Webview, path: String, site: bool, fields: Vec<(String, String)>, files: Vec<Part>) -> Said<Answer> {
    shell_only(&webview)?;
    let wire = app.state::<Wire>();
    let boundary = format!("vvvion-{}", uuid::Uuid::new_v4().simple());
    let ask = Ask { post: true, path, body: None, key: None, lang: None, site, seconds: Some(180) };
    let body = form_body(&boundary, &fields, &files)?;
    answer(&wire, ask.request(&wire)?.header(CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}")).body(body)).await
}

// ---------- a line of events ----------

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Event {
    name: String,
    data: String,
    id: String,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Heard {
    Event(Event),
    /// The line is over: 0 is a lost connection, 200 its own end, anything else a refusal.
    End { status: u16, message: String },
}

/// Puts server-sent events together from pieces that break anywhere, even inside a letter.
#[derive(Default)]
struct Frames {
    rest: Vec<u8>,
    now: Event,
    filled: bool,
}

impl Frames {
    fn take(&mut self, bytes: &[u8]) -> Vec<Event> {
        self.rest.extend_from_slice(bytes);
        let mut out = Vec::new();
        while let Some(at) = self.rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=at).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if line.is_empty() {
                if self.filled {
                    let id = self.now.id.clone();
                    out.push(std::mem::take(&mut self.now));
                    self.now.id = id;
                    self.filled = false;
                }
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            let (field, value) = line.split_once(':').unwrap_or((line, ""));
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "event" => {
                    self.now.name = value.into();
                    self.filled = true;
                }
                "id" => self.now.id = value.into(),
                "data" => {
                    if !self.now.data.is_empty() {
                        self.now.data.push('\n');
                    }
                    self.now.data.push_str(value);
                    self.filled = true;
                }
                _ => {}
            }
        }
        out
    }
}

/// How long a line may be silent: the server says something at least this often.
const SILENCE: Duration = Duration::from_secs(75);

#[tauri::command]
pub async fn wire_stream(app: AppHandle, webview: Webview, id: String, ask: Ask, after: Option<String>, on: Channel<Heard>) -> Said<()> {
    shell_only(&webview)?;
    let wire = app.state::<Wire>();
    let mut request = ask.request(&wire)?.header("accept", "text/event-stream").timeout(Duration::from_secs(60 * 60));
    if let Some(after) = after.filter(|after| !after.is_empty() && after.len() < 200) {
        request = request.header("last-event-id", after);
    }
    let own = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        let end = |status: u16, message: String| {
            let _ = on.send(Heard::End { status, message });
        };
        let mut response = match request.send().await {
            Ok(response) => response,
            Err(_) => return end(0, OFFLINE.into()),
        };
        own.state::<Wire>().remember_guest(&response);
        let status = response.status().as_u16();
        if status >= 400 {
            let said = response.bytes().await.ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
            return end(status, said.and_then(|row| row["message"].as_str().map(str::to_string)).unwrap_or_default());
        }
        let mut frames = Frames::default();
        loop {
            match tokio::time::timeout(SILENCE, response.chunk()).await {
                Ok(Ok(Some(bytes))) => {
                    for event in frames.take(&bytes) {
                        if on.send(Heard::Event(event)).is_err() {
                            return;
                        }
                    }
                }
                Ok(Ok(None)) => return end(200, String::new()),
                _ => return end(0, OFFLINE.into()),
            }
        }
    });
    let mut streams = wire.streams.lock();
    streams.retain(|_, task| !task.inner().is_finished());
    if let Some(old) = streams.insert(id, task) {
        old.abort();
    }
    Ok(())
}

#[tauri::command]
pub fn wire_cancel(app: AppHandle, webview: Webview, id: String) -> Said<()> {
    shell_only(&webview)?;
    if let Some(task) = app.state::<Wire>().streams.lock().remove(&id) {
        task.abort();
    }
    Ok(())
}

// ---------- the way in and out ----------

/// The proof of work the site asks from every sign-in: the number hidden behind a hash, sent back in the same envelope.
fn solve(task: &Value) -> Option<String> {
    use sha2::Digest;
    let (salt, goal) = (task["salt"].as_str()?, task["challenge"].as_str()?);
    if task["algorithm"].as_str()? != "SHA-256" || goal.len() != 64 {
        return None;
    }
    let most = task["maxnumber"].as_u64().or(task["maxNumber"].as_u64()).unwrap_or(1_000_000).min(5_000_000);
    let start = sha2::Sha256::new_with_prefix(salt.as_bytes());
    let number = (0..=most).find(|number| hex::encode(start.clone().chain_update(number.to_string()).finalize()) == goal)?;
    let envelope = serde_json::json!({ "algorithm": "SHA-256", "challenge": goal, "number": number, "salt": salt, "signature": task["signature"] });
    Some(base64::engine::general_purpose::STANDARD.encode(envelope.to_string()))
}

#[tauri::command]
pub async fn wire_proof(app: AppHandle, webview: Webview) -> Said<String> {
    shell_only(&webview)?;
    let wire = app.state::<Wire>();
    let task: Value = async { wire.http.get(format!("{}/api/captcha", host(true))).timeout(Duration::from_secs(20)).send().await?.json().await }.await.map_err(|_: reqwest::Error| OFFLINE)?;
    tauri::async_runtime::spawn_blocking(move || solve(&task)).await.ok().flatten().ok_or("Проверка не прошла. Повторите ещё раз".into())
}

/// The steps of a sign-in that the UI may take. The answers of the site bring the cookies; they go straight to the site webview.
const DOORS: [&str; 6] = ["sign-in/email", "sign-up/email", "mail-in/start", "mail-in/finish", "second-step/mail", "second-step/pass"];

fn site_cookies(app: &AppHandle) -> Vec<Cookie<'static>> {
    app.get_webview("site").zip(nav::SITE_ORIGIN.parse().ok()).and_then(|(site, url)| site.cookies_for_url(url).ok()).unwrap_or_default()
}

/// The page starts again with the new account: calls, music and notifications belong to it.
fn restart_site(app: &AppHandle) {
    if let Some(site) = app.get_webview("site") {
        if site.url().is_ok_and(|url| nav::is_site(&url)) {
            let _ = site.eval("location.reload()");
        } else if let Ok(url) = nav::SITE_ORIGIN.parse() {
            let _ = site.navigate(url);
        }
    }
}

#[tauri::command]
pub async fn wire_door(app: AppHandle, webview: Webview, step: String, body: Value, proof: Option<String>, legal: Option<String>) -> Said<Answer> {
    shell_only(&webview)?;
    if !DOORS.contains(&step.as_str()) {
        return Err("неизвестный шаг входа".into());
    }
    let wire = app.state::<Wire>();
    let trusted = {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || site_cookies(&app).into_iter().find(|cookie| cookie.name() == TRUST).map(|cookie| cookie.value().to_string())).await.ok().flatten()
    };
    let mut request = wire.http.post(format!("{}/api/auth/{step}", host(true))).timeout(Duration::from_secs(35)).header("accept", "application/json").json(&body);
    if let Some(trusted) = trusted {
        request = request.header(COOKIE, format!("{TRUST}={trusted}"));
    }
    for (name, value) in [("x-captcha", proof), ("x-vvvion-legal-version", legal)] {
        if let Some(value) = value.and_then(|value| HeaderValue::from_str(&value).ok()) {
            request = request.header(HeaderName::from_static(name), value);
        }
    }
    let Ok(response) = request.send().await else {
        return Ok(Answer { status: 0, body: serde_json::json!({ "message": OFFLINE }) });
    };
    let status = response.status().as_u16();
    let lines: Vec<String> = response.headers().get_all(SET_COOKIE).iter().filter_map(|line| line.to_str().ok().map(str::to_string)).collect();
    let body = response.bytes().await.ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
    if status < 400 && !lines.is_empty() {
        let own = app.clone();
        let kept = tauri::async_runtime::spawn_blocking(move || {
            let Some(site) = own.get_webview("site") else { return false };
            lines.iter().all(|line| {
                let Ok(mut cookie) = Cookie::parse(line.clone()) else { return true };
                // The engines keep a cookie of a host only when they are told which one.
                cookie.set_domain("vvvion.space");
                cookie.set_path("/");
                site.set_cookie(cookie).is_ok()
            })
        })
        .await
        .unwrap_or(false);
        if !kept {
            return Err("Вход выполнен, но программа не смогла его запомнить. Войдите на странице сайта".into());
        }
        if refresh(&app).await.signed_in {
            restart_site(&app);
        }
    }
    Ok(Answer { status, body })
}

/// Leaves the account: the session ends on the server, and its cookie goes even without a connection.
#[tauri::command]
pub async fn wire_leave(app: AppHandle, webview: Webview) -> Said<()> {
    shell_only(&webview)?;
    let wire = app.state::<Wire>();
    if let Some(token) = wire.token() {
        let _ = wire.http.post(format!("{}/api/auth/sign-out", host(true))).timeout(Duration::from_secs(12)).header(COOKIE, format!("{SESSION}={token}")).json(&serde_json::json!({})).send().await;
    }
    let own = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let Some(site) = own.get_webview("site") else { return };
        for cookie in site_cookies(&own) {
            if cookie.name() != TRUST && cookie.name().contains("auth") {
                let _ = site.delete_cookie(cookie);
            }
        }
    })
    .await;
    *wire.token.lock() = None;
    let _ = app.emit_to("shell", "wire-session", session_of(None));
    restart_site(&app);
    Ok(())
}

/// Calls a person: the page of the site carries the talk, so it comes to the front. A page that does not know this word opens the chat.
#[tauri::command]
pub fn wire_ring(app: AppHandle, webview: Webview, room: String, peer: String, title: String, image: Option<String>, video: bool) -> Said<()> {
    shell_only(&webview)?;
    if room.is_empty() || room.len() > 80 || !room.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Чат не найден".into());
    }
    let Some(site) = app.get_webview("site").filter(|site| site.url().is_ok_and(|url| nav::is_site(&url))) else { return Err(OFFLINE.into()) };
    crate::set_mode(&app, "site");
    let _ = site.set_focus();
    let detail = serde_json::json!({ "name": "dial", "room": { "id": room, "peerId": peer, "title": title, "image": image }, "video": video });
    // JSON is a value of JavaScript too; the sign of a tag is written so that it means nothing in a page.
    let detail = detail.to_string().replace('<', "\\u003c");
    site.eval(format!("if(window.dispatchEvent(new CustomEvent('vv-call-act',{{cancelable:true,detail:{detail}}})))location.assign('/messages/{room}')")).map_err(|_| OFFLINE.into())
}

// ---------- files ----------

/// A link from a text goes to the browser of the person.
#[tauri::command]
pub fn wire_open(app: AppHandle, webview: Webview, url: String) -> Said<()> {
    shell_only(&webview)?;
    let parsed: tauri::Url = url.parse().map_err(|_| "Ссылка записана неправильно")?;
    if !matches!(parsed.scheme(), "https" | "http" | "mailto" | "tel") {
        return Err("Такую ссылку программа не открывает".into());
    }
    app.opener().open_url(parsed.as_str(), None::<&str>).map_err(|_| "Браузер не открылся".into())
}

/// What a page made by a model may do: draw itself and read the open internet, but not our addresses.
const PAGE_RULES: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob:; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; connect-src https:; media-src https: data: blob:; worker-src blob:; form-action 'none'; base-uri 'none'";

/// Keeps a page for a frame; the answer is its address inside the media scheme.
#[tauri::command]
pub fn wire_page(app: AppHandle, webview: Webview, html: String) -> Said<String> {
    shell_only(&webview)?;
    if html.len() > 6 * 1024 * 1024 {
        return Err("Страница слишком большая".into());
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let wire = app.state::<Wire>();
    let mut pages = wire.pages.lock();
    pages.push_back((id.clone(), html));
    while pages.len() > 12 {
        pages.pop_front();
    }
    Ok(format!("/page/{id}"))
}

fn page(app: &AppHandle, id: &str) -> Reply {
    let html = app.state::<Wire>().pages.lock().iter().find(|(own, _)| own == id).map(|(_, html)| html.clone());
    match html {
        Some(html) => tauri::http::Response::builder().header("content-type", "text/html; charset=utf-8").header("content-security-policy", PAGE_RULES).header("cache-control", "no-store").body(html.into_bytes()).unwrap_or_default(),
        None => empty(404),
    }
}

/// Saves a file of the account to the folder of downloads and tells about it as about any other download.
#[tauri::command]
pub async fn wire_save(app: AppHandle, webview: Webview, path: String, name: String) -> Said<()> {
    shell_only(&webview)?;
    let path = clean_path(&path).ok_or("недопустимый адрес")?.to_string();
    let state = app.state::<AppState>();
    let dir = {
        let settings = state.settings.lock();
        if settings.downloads_dir.as_os_str().is_empty() { crate::default_downloads_dir() } else { settings.downloads_dir.clone() }
    };
    std::fs::create_dir_all(&dir).map_err(|_| "Папка загрузок недоступна. Выберите другую в настройках")?;
    let url = address(&path);
    let target = state.downloads.start(&url, &dir, &name).ok_or("Не получилось создать файл")?;
    let _ = app.emit_to("shell", "downloads-changed", ());
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let done = write_file(&app2, &path, &target).await;
        if !done {
            let _ = std::fs::remove_file(&target);
        }
        let state = app2.state::<AppState>();
        if let Some(item) = state.downloads.finish(&url, Some(target), done) {
            if state.settings.lock().notify_downloads {
                notify_open(&app2, if done { "Файл скачан" } else { "Загрузка не удалась" }, &item.file_name, Open::Panel("downloads"));
            }
        }
        let _ = app2.emit_to("shell", "downloads-changed", ());
    });
    Ok(())
}

async fn write_file(app: &AppHandle, path: &str, target: &std::path::Path) -> bool {
    use std::io::Write;
    let wire = app.state::<Wire>();
    let request = wire.sign(wire.http.get(address(path)).timeout(Duration::from_secs(3 * 60 * 60)), is_api(path));
    let Ok(mut response) = request.send().await else { return false };
    if !response.status().is_success() {
        return false;
    }
    let Ok(mut file) = std::fs::File::create(target) else { return false };
    loop {
        match response.chunk().await {
            Ok(Some(bytes)) => {
                if file.write_all(&bytes).is_err() {
                    return false;
                }
            }
            Ok(None) => return true,
            Err(_) => return false,
        }
    }
}

fn is_api(path: &str) -> bool {
    path.starts_with("/api/mobile/v1/")
}

fn address(path: &str) -> String {
    format!("{}{path}", host(!is_api(path)))
}

/// "bytes=100-" becomes "bytes=100-3145827": a player asks for the next piece itself.
fn piece(range: &str) -> String {
    match range.trim().strip_prefix("bytes=").and_then(|rest| rest.strip_suffix('-')).and_then(|from| from.parse::<u64>().ok()) {
        Some(from) => format!("bytes={from}-{}", from + PIECE - 1),
        None => range.trim().to_string(),
    }
}

/// The address of the bundled UI: only it reads what the scheme gives.
const OWN: &str = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };

type Reply = tauri::http::Response<Vec<u8>>;

fn empty(status: u16) -> Reply {
    tauri::http::Response::builder().status(status).header("access-control-allow-origin", OWN).body(Vec::new()).unwrap_or_default()
}

async fn media(app: &AppHandle, path: &str, range: Option<String>) -> Reply {
    let wire = app.state::<Wire>();
    let mut request = wire.sign(wire.http.get(address(path)).timeout(Duration::from_secs(120)), is_api(path));
    if let Some(range) = &range {
        request = request.header("range", piece(range));
    }
    let Ok(response) = request.send().await else { return empty(502) };
    if response.content_length().is_some_and(|size| size > MOST) {
        return empty(413);
    }
    let status = response.status().as_u16();
    let mut reply = tauri::http::Response::builder().status(status).header("access-control-allow-origin", OWN);
    for name in ["content-type", "content-range", "accept-ranges", "content-disposition"] {
        if let Some(value) = response.headers().get(name) {
            reply = reply.header(name, value.as_bytes());
        }
    }
    // Pictures of people and covers change rarely; everything else is asked for again.
    let lasting = response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).is_some_and(|mime| mime.starts_with("image/"));
    reply = reply.header("cache-control", if lasting && status == 200 { "private, max-age=86400" } else { "no-store" });
    match response.bytes().await {
        Ok(bytes) => reply.header("content-length", bytes.len()).body(bytes.to_vec()).unwrap_or_else(|_| empty(500)),
        Err(_) => empty(502),
    }
}

/// `vvmedia://localhost/api/…`: pictures, sounds and films of the account for the bundled UI only.
pub fn serve(ctx: UriSchemeContext<'_, Wry>, request: tauri::http::Request<Vec<u8>>, responder: UriSchemeResponder) {
    let path = request.uri().path_and_query().map(|path| path.as_str().to_string()).unwrap_or_default();
    let allowed = ctx.webview_label() == "shell" && request.method() == "GET" && clean_path(&path).is_some();
    if !allowed {
        return responder.respond(empty(403));
    }
    if let Some(id) = path.strip_prefix("/page/") {
        return responder.respond(page(ctx.app_handle(), id));
    }
    let range = request.headers().get("range").and_then(|value| value.to_str().ok()).map(str::to_string);
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        responder.respond(media(&app, &path, range).await);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_signed_token_leaves_the_program() {
        assert!(signed("abc_DEF-1.a%2Bb%3D"));
        for bad in ["", "abc", "abc.", ".abc", "abc.d e", "abc.def\r\nX: 1", "a;b.c"] {
            assert!(!signed(bad), "{bad}");
        }
    }

    #[test]
    fn paths_stay_on_our_hosts() {
        assert_eq!(clean_path("/circle/room?id=a"), Some("/circle/room?id=a"));
        for bad in ["", "https://evil.test/", "//evil.test/x", "/../x", "/a b", "/a\\b", "/api/auth/get-session", "/a\n"] {
            assert_eq!(clean_path(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_hidden_number_is_found() {
        use sha2::Digest;
        let goal = hex::encode(sha2::Sha256::digest(b"salt?x=1&4321"));
        let answer = solve(&serde_json::json!({ "algorithm": "SHA-256", "salt": "salt?x=1&", "challenge": goal, "maxnumber": 9000, "signature": "s" })).unwrap();
        let row: Value = serde_json::from_slice(&base64::engine::general_purpose::STANDARD.decode(answer).unwrap()).unwrap();
        assert_eq!((row["number"].as_u64(), row["signature"].as_str()), (Some(4321), Some("s")));
        assert!(solve(&serde_json::json!({ "algorithm": "MD5" })).is_none());
    }

    #[test]
    fn events_come_whole_from_broken_pieces() {
        let text = "id: 7\nevent: step\ndata: {\"a\":\"Привет\"}\n\n: beat\n\ndata: one\ndata: two\r\n\r\nevent: done\n\n".as_bytes();
        for size in [1, 2, 5, 1000] {
            let mut frames = Frames::default();
            let all: Vec<Event> = text.chunks(size).flat_map(|piece| frames.take(piece)).collect();
            assert_eq!(all.len(), 3, "{size}");
            assert_eq!((all[0].name.as_str(), all[0].data.as_str(), all[0].id.as_str()), ("step", "{\"a\":\"Привет\"}", "7"));
            assert_eq!((all[1].name.as_str(), all[1].data.as_str(), all[1].id.as_str()), ("", "one\ntwo", "7"));
            assert_eq!(all[2].name, "done");
        }
    }

    #[test]
    fn a_film_is_asked_for_in_pieces() {
        assert_eq!(piece("bytes=0-"), format!("bytes=0-{}", PIECE - 1));
        assert_eq!(piece("bytes=10-20"), "bytes=10-20");
        assert_eq!(piece("bytes=-500"), "bytes=-500");
    }

    #[test]
    fn a_form_keeps_names_inside_their_quotes() {
        let files = [Part { name: "a\"b\r\n.png".into(), mime: "image/png".into(), data: "aGk=".into() }];
        let body = String::from_utf8(form_body("X", &[("body".into(), "Привет".into())], &files).unwrap()).unwrap();
        assert!(body.contains("name=\"body\"\r\n\r\nПривет\r\n") && body.contains("filename=\"a_b.png\"") && body.contains("\r\n\r\nhi\r\n--X--"));
    }
}
