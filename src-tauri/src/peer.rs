//! Calls on Linux. WebKitGTK has no WebRTC, so a small program of ours (native/call) keeps the sound and the picture.
//! It speaks in lines of JSON; the page writes to it through `site_bridge` and hears it as "vv-peer" events.

use parking_lot::Mutex;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use tauri::{AppHandle, Manager};

const OPS: &[&str] = &["open", "servers", "offer", "remote", "ice", "microphone", "camera", "screen", "close"];
/// A description of a connection is a few kilobytes; nothing here is ever bigger.
const LINE: u64 = 64 * 1024;

struct Engine {
    child: Child,
    input: ChildStdin,
}
static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);

/// Where the package puts the engine.
pub fn program() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?;
    program.parent()?.join("../lib/VVVion Space/call/vvvion-call").canonicalize().ok().filter(|path| path.is_file())
}

fn say(app: &AppHandle, detail: &Value) {
    if let Some(site) = app.get_webview("site").filter(|site| site.url().is_ok_and(|url| crate::nav::is_site(&url))) {
        let _ = site.eval(format!("window.dispatchEvent(new CustomEvent('vv-peer',{{detail:{detail}}}))"));
    }
}

fn start(app: &AppHandle) -> std::io::Result<()> {
    close();
    let program = program().ok_or(std::io::ErrorKind::NotFound)?;
    let mut child = Command::new(program).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn()?;
    let (Some(input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        return Err(std::io::ErrorKind::BrokenPipe.into());
    };
    let id = child.id();
    *ENGINE.lock() = Some(Engine { child, input });
    let app = app.clone();
    std::thread::spawn(move || {
        let mut output = BufReader::new(output);
        let mut line = String::new();
        loop {
            line.clear();
            match output.by_ref().take(LINE).read_line(&mut line) {
                Ok(count) if count > 0 => {}
                _ => break,
            }
            if let Ok(said) = serde_json::from_str::<Value>(&line) {
                if said.get("type").is_some_and(Value::is_string) {
                    say(&app, &said);
                }
            }
        }
        // It has ended by itself while the call was still on.
        let mut engine = ENGINE.lock();
        if engine.as_ref().is_some_and(|engine| engine.child.id() == id) {
            if let Some(mut engine) = engine.take() {
                let _ = engine.child.wait();
            }
            drop(engine);
            say(&app, &json!({ "type": "state", "state": "failed" }));
        }
    });
    Ok(())
}

fn write(op: &Value) -> std::io::Result<()> {
    let mut engine = ENGINE.lock();
    let engine = engine.as_mut().ok_or(std::io::ErrorKind::NotConnected)?;
    engine.input.write_all(format!("{op}\n").as_bytes())?;
    engine.input.flush()
}

/// The end of the input is the end of the program.
pub fn close() {
    let Some(Engine { mut child, input }) = ENGINE.lock().take() else { return };
    drop(input);
    std::thread::spawn(move || {
        for _ in 0..20 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    });
}

pub fn take(app: &AppHandle, op: Value) -> Result<(), String> {
    let name = op.get("op").and_then(Value::as_str).filter(|name| OPS.contains(name)).ok_or("неизвестное действие")?.to_owned();
    let on = op.get("on").and_then(Value::as_bool).unwrap_or(false);
    let video = op.get("video").and_then(Value::as_bool).unwrap_or(false);
    match name.as_str() {
        "close" => close(),
        // The microphone and the camera open only after the person has agreed, as in the page itself.
        "open" | "camera" | "screen" if name == "open" || on => {
            let (app, target) = (app.clone(), app.clone());
            app.run_on_main_thread(move || {
                let sound = name == "open";
                let done = if name != "screen" && !crate::linux_view::may_use(sound, video || name == "camera") {
                    Err("Нет разрешения на микрофон или камеру".to_owned())
                } else if sound {
                    start(&target).and_then(|()| write(&op)).map_err(|error| {
                        tracing::warn!("calls: {error}");
                        "Не запустилась программа звонков. Переустановите пакет".to_owned()
                    })
                } else {
                    write(&op).map_err(|_| "Звонок уже завершён".to_owned())
                };
                if let Err(text) = done {
                    say(&target, &json!({ "type": "error", "text": text }));
                }
            })
            .map_err(|error| error.to_string())?;
        }
        _ => write(&op).map_err(|_| "Звонок уже завершён")?,
    }
    Ok(())
}
