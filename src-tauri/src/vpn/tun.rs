//! Elevated TUN helper client. The app never sends an executable path.
//! The helper receives a pipe name and the requesting process ID.

use super::{Failure, Result};
use serde_json::Value;

#[cfg(windows)]
use std::path::Path;
#[cfg(windows)]
use vvvion_vpn_helper::install_blocks_tun;

#[cfg(windows)]
use serde::Deserialize;
#[cfg(windows)]
use std::fs::File;
#[cfg(windows)]
use std::io::{Read, Write};
#[cfg(windows)]
use std::time::{Duration, Instant};
#[cfg(windows)]
use vvvion_vpn_helper::{valid_pipe_name, MAX_MESSAGE};

#[cfg(windows)]
pub struct Helper {
    pipe: File,
    process: std::os::windows::io::OwnedHandle,
}

#[cfg(not(windows))]
pub struct Helper;

#[cfg(windows)]
pub fn explain_install(path: &Path) -> Result<()> {
    if !path.is_file() {
        return Err(Failure("Не найден компонент TUN. Переустановите приложение."));
    }
    if install_blocks_tun(path) {
        return Err(Failure("Каталог установки должен быть доступен для записи только администраторам"));
    }
    Ok(())
}

#[cfg_attr(not(windows), allow(clippy::unused_async))]
pub async fn launch(config: &Value) -> Result<Helper> {
    #[cfg(not(windows))]
    {
        let _ = config;
        Err(Failure("Режим TUN доступен только в Windows"))
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::Foundation::{GetLastError, ERROR_CANCELLED, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_READ, OPEN_EXISTING,
        };
        use windows_sys::Win32::UI::Shell::{
            ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
        };
        let helper_path = std::env::current_exe()
            .map_err(|_| Failure("Не найден каталог приложения"))?
            .with_file_name("vvvion-vpn-helper.exe");
        explain_install(&helper_path)?;
        let pipe_name = format!(r"\\.\pipe\vvvion-{}", uuid::Uuid::new_v4().simple());
        if !valid_pipe_name(&pipe_name) {
            return Err(Failure("Не удалось подготовить канал VPN"));
        }
        let process = {
            let file = wide(helper_path.as_os_str());
            let args = format!("{pipe_name} {}", std::process::id());
            let params = wide(std::ffi::OsStr::new(&args));
            let verb = wide(std::ffi::OsStr::new("runas"));
            let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
            info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
            info.lpVerb = verb.as_ptr();
            info.lpFile = file.as_ptr();
            info.lpParameters = params.as_ptr();
            info.nShow = 0;
            let raised = unsafe { ShellExecuteExW(&mut info) };
            if raised == 0 || info.hProcess.is_null() {
                return Err(if unsafe { GetLastError() } == ERROR_CANCELLED {
                    Failure("Отказано в доступе. VPN не включён. Можно использовать системный прокси.")
                } else {
                    Failure("Не удалось запросить права администратора")
                });
            }
            unsafe { OwnedHandle::from_raw_handle(info.hProcess as _) }
        };
        let deadline = Instant::now() + Duration::from_secs(60);
        let mut pipe = None;
        while Instant::now() < deadline {
            if !process_alive(process.as_raw_handle()) {
                return Err(Failure("Служба VPN закрылась до подключения"));
            }
            // `HANDLE` is `*mut c_void` and not `Send`. Drop it before the await.
            let opened = {
                let name = wide(std::ffi::OsStr::new(&pipe_name));
                let handle = unsafe {
                    CreateFileW(
                        name.as_ptr(),
                        FILE_GENERIC_READ | FILE_GENERIC_WRITE,
                        FILE_SHARE_READ,
                        std::ptr::null(),
                        OPEN_EXISTING,
                        FILE_ATTRIBUTE_NORMAL,
                        std::ptr::null_mut(),
                    )
                };
                if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                    Some(unsafe { File::from_raw_handle(handle as _) })
                } else {
                    None
                }
            };
            if let Some(file) = opened {
                pipe = Some(file);
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        let mut pipe = pipe.ok_or(Failure("Не удалось связаться со службой VPN"))?;
        let mut server_pid = 0;
        // Authenticate the other end before sending profile credentials to the helper.
        if unsafe {
            windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server_pid) == 0
                || server_pid != windows_sys::Win32::System::Threading::GetProcessId(process.as_raw_handle())
        } {
            return Err(Failure("Не удалось подтвердить подлинность службы VPN"));
        }
        let body = serde_json::json!({"op":"start","config":config});
        write_frame(&mut pipe, &serde_json::to_vec(&body).map_err(|_| Failure("Не удалось создать конфигурацию VPN"))?)?;
        let reply: ReplyWire = serde_json::from_slice(&read_frame(&mut pipe)?).map_err(|_| Failure("Служба VPN ответила некорректно"))?;
        if !reply.ok {
            return Err(map_helper(reply.message.as_str()));
        }
        Ok(Helper { pipe, process })
    }
}

#[cfg(windows)]
fn process_alive(handle: std::os::windows::io::RawHandle) -> bool {
    use windows_sys::Win32::System::Threading::GetExitCodeProcess;
    unsafe {
        let mut code = 0_u32;
        GetExitCodeProcess(handle, &mut code) != 0 && code == 259
    }
}

#[cfg(windows)]
fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    value.encode_wide().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
#[derive(Deserialize)]
struct ReplyWire {
    ok: bool,
    #[serde(default)]
    message: String,
}

#[cfg(windows)]
fn map_helper(message: &str) -> Failure {
    match message {
        "install" => Failure("Каталог установки должен быть доступен для записи только администраторам"),
        "hash" => Failure("SHA-256 ядра VPN не совпадает. Переустановите приложение."),
        "rejected" | "schema" | "size" => Failure("Служба VPN отклонила конфигурацию"),
        _ => Failure("Не удалось запустить режим TUN"),
    }
}

#[cfg(windows)]
fn write_frame(pipe: &mut File, body: &[u8]) -> Result<()> {
    if body.is_empty() || body.len() > MAX_MESSAGE {
        return Err(Failure("Служба VPN отклонила конфигурацию"));
    }
    pipe.write_all(&(body.len() as u32).to_le_bytes()).map_err(|_| Failure("Канал VPN закрыт"))?;
    pipe.write_all(body).map_err(|_| Failure("Канал VPN закрыт"))?;
    pipe.flush().map_err(|_| Failure("Канал VPN закрыт"))
}

#[cfg(windows)]
fn read_frame(pipe: &mut File) -> Result<Vec<u8>> {
    let mut header = [0_u8; 4];
    pipe.read_exact(&mut header).map_err(|_| Failure("Канал VPN закрыт"))?;
    let len = u32::from_le_bytes(header) as usize;
    if len == 0 || len > MAX_MESSAGE {
        return Err(Failure("Служба VPN ответила некорректно"));
    }
    let mut body = vec![0_u8; len];
    pipe.read_exact(&mut body).map_err(|_| Failure("Канал VPN закрыт"))?;
    Ok(body)
}

impl Helper {
    pub fn alive(&self) -> bool {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            process_alive(self.process.as_raw_handle())
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    pub fn stop(&mut self) {
        #[cfg(windows)]
        {
            let _ = write_frame(&mut self.pipe, br#"{"op":"stop"}"#);
        }
    }
}
