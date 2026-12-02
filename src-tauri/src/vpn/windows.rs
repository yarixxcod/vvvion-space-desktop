use serde::{Deserialize, Serialize};
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::process::Child;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::{GlobalFree, LocalFree},
    Networking::WinInet::{
        InternetQueryOptionW, InternetSetOptionW, INTERNET_OPTION_PER_CONNECTION_OPTION,
        INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
        INTERNET_PER_CONN_AUTOCONFIG_URL, INTERNET_PER_CONN_FLAGS, INTERNET_PER_CONN_FLAGS_UI,
        INTERNET_PER_CONN_OPTIONW, INTERNET_PER_CONN_OPTIONW_0, INTERNET_PER_CONN_OPTION_LISTW,
        INTERNET_PER_CONN_PROXY_BYPASS, INTERNET_PER_CONN_PROXY_SERVER, PROXY_TYPE_DIRECT,
        PROXY_TYPE_PROXY,
    },
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
    System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
};

fn dpapi(data: &[u8], encrypt: bool) -> io::Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr().cast_mut(),
    };
    let entropy = b"space.vvvion.desktop/vpn/store/v1";
    let entropy = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    unsafe {
        let success = if encrypt {
            CryptProtectData(
                &input,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if success == 0 {
            return Err(io::Error::last_os_error());
        }
        let data = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(data)
    }
}

pub fn write_secure<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    use std::io::Write;
    let protected = dpapi(&serde_json::to_vec(value)?, true)?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("missing parent"))?;
    std::fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(&protected)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

pub fn read_secure<T: for<'a> Deserialize<'a>>(path: &Path) -> io::Result<Option<T>> {
    match std::fs::read(path) {
        Ok(data) => Ok(Some(serde_json::from_slice(&dpapi(&data, false)?)?)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

pub fn job(child: &Child) -> io::Result<OwnedHandle> {
    unsafe {
        let handle = CreateJobObjectW(null(), null());
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let handle = OwnedHandle::from_raw_handle(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            handle.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(handle.as_raw_handle(), child.as_raw_handle()) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(handle)
    }
}

pub fn mixed_listener_is(pid: u32, port: u16) -> bool {
    listening_pid(port) == Some(pid)
}

fn listening_pid(port: u16) -> Option<u32> {
    use std::ptr::null_mut;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
    };
    use windows_sys::Win32::Networking::WinSock::AF_INET;
    unsafe {
        let mut size = 0u32;
        let _ = GetExtendedTcpTable(
            null_mut(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        );
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize + 64];
        size = buf.len() as u32;
        if GetExtendedTcpTable(
            buf.as_mut_ptr().cast(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        ) != 0
        {
            return None;
        }
        let table = &*buf.as_ptr().cast::<MIB_TCPTABLE_OWNER_PID>();
        let rows = std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
        rows.iter()
            .find(|row| super::listen::row_is_loopback(row.dwLocalAddr, row.dwLocalPort, port))
            .map(|row| row.dwOwningPid)
    }
}

pub fn stop_bundled_core() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else {
        return;
    };
    let Ok(target) = std::fs::canonicalize(dir.join("sing-box.exe")) else {
        return;
    };
    unsafe { terminate_image(&target) }
}

fn terminate_image(target: &Path) {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_TERMINATE,
    };
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap.is_null() || snap == INVALID_HANDLE_VALUE {
            return;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) == FALSE {
            CloseHandle(snap);
            return;
        }
        let wanted = "sing-box.exe";
        loop {
            let name = entry
                .szExeFile
                .iter()
                .copied()
                .take_while(|unit| *unit != 0)
                .collect::<Vec<_>>();
            if String::from_utf16_lossy(&name).eq_ignore_ascii_case(wanted) {
                let handle = OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE,
                    FALSE,
                    entry.th32ProcessID,
                );
                if !handle.is_null() {
                    let mut buf = [0u16; 1024];
                    let mut len = buf.len() as u32;
                    if QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) != 0 {
                        let image = OsString::from_wide(&buf[..len as usize]);
                        let path = Path::new(&image);
                        if std::fs::canonicalize(path).ok().as_deref() == Some(target) {
                            TerminateProcess(handle, 1);
                        }
                    }
                    CloseHandle(handle);
                }
            }
            if Process32NextW(snap, &mut entry) == FALSE {
                break;
            }
        }
        CloseHandle(snap);
    }
}

#[derive(Serialize, Deserialize)]
struct ProxySettings {
    flags: u32,
    server: Vec<u16>,
    bypass: Vec<u16>,
    pac: Vec<u16>,
}

#[derive(Serialize, Deserialize)]
struct Backup {
    assigned: Vec<u16>,
    previous: ProxySettings,
}

fn option_list(options: &mut [INTERNET_PER_CONN_OPTIONW]) -> INTERNET_PER_CONN_OPTION_LISTW {
    INTERNET_PER_CONN_OPTION_LISTW {
        dwSize: std::mem::size_of::<INTERNET_PER_CONN_OPTION_LISTW>() as u32,
        pszConnection: null_mut(),
        dwOptionCount: options.len() as u32,
        dwOptionError: 0,
        pOptions: options.as_mut_ptr(),
    }
}

fn query(options: &mut [INTERNET_PER_CONN_OPTIONW]) -> io::Result<()> {
    let mut list = option_list(options);
    let mut size = list.dwSize;
    // With a null connection name, WinINet selects the current user's default LAN settings.
    let ok = unsafe {
        InternetQueryOptionW(
            null(),
            INTERNET_OPTION_PER_CONNECTION_OPTION,
            (&mut list as *mut INTERNET_PER_CONN_OPTION_LISTW).cast(),
            &mut size,
        )
    };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn take_string(option: INTERNET_PER_CONN_OPTIONW) -> Vec<u16> {
    // WinINet allocates queried strings with GlobalAlloc. Preserve the original UTF-16 units.
    unsafe {
        let pointer = option.Value.pszValue;
        if pointer.is_null() {
            return Vec::new();
        }
        let mut length = 0;
        while pointer.add(length).read() != 0 {
            length += 1;
        }
        let value = std::slice::from_raw_parts(pointer, length).to_vec();
        GlobalFree(pointer.cast());
        value
    }
}

fn read_proxy() -> io::Result<ProxySettings> {
    let mut flags = [INTERNET_PER_CONN_OPTIONW {
        dwOption: INTERNET_PER_CONN_FLAGS_UI,
        ..Default::default()
    }];
    if query(&mut flags).is_err() {
        flags[0].dwOption = INTERNET_PER_CONN_FLAGS;
        query(&mut flags)?;
    }
    let mut strings = [
        INTERNET_PER_CONN_PROXY_SERVER,
        INTERNET_PER_CONN_PROXY_BYPASS,
        INTERNET_PER_CONN_AUTOCONFIG_URL,
    ]
    .map(|option| INTERNET_PER_CONN_OPTIONW {
        dwOption: option,
        ..Default::default()
    });
    let result = query(&mut strings);
    let [server, bypass, pac] = strings.map(take_string);
    result?;
    Ok(ProxySettings {
        flags: unsafe { flags[0].Value.dwValue },
        server,
        bypass,
        pac,
    })
}

pub fn proxy_summary() -> Option<String> {
    let settings = read_proxy().ok()?;
    let server = String::from_utf16_lossy(&settings.server);
    // Other applications can store authenticated proxy URLs. Keep credentials out of diagnostics.
    let server = if server.contains('@') { "адрес скрыт" } else { server.as_str() };
    let bypass = String::from_utf16_lossy(&settings.bypass);
    let status = if settings.flags & PROXY_TYPE_PROXY != 0 { "включён" } else { "выключен" };
    Some(format!("Прокси WinINet {status}: {server}\nИсключения WinINet: {bypass}"))
}

fn write_proxy(settings: &ProxySettings) -> io::Result<()> {
    let mut strings = [&settings.server, &settings.bypass, &settings.pac]
        .map(|value| value.iter().copied().chain([0]).collect::<Vec<_>>());
    let [server, bypass, pac] = &mut strings;
    let mut options = [
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_FLAGS,
            Value: INTERNET_PER_CONN_OPTIONW_0 {
                dwValue: settings.flags,
            },
        },
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_PROXY_SERVER,
            Value: INTERNET_PER_CONN_OPTIONW_0 {
                pszValue: server.as_mut_ptr(),
            },
        },
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_PROXY_BYPASS,
            Value: INTERNET_PER_CONN_OPTIONW_0 {
                pszValue: bypass.as_mut_ptr(),
            },
        },
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_AUTOCONFIG_URL,
            Value: INTERNET_PER_CONN_OPTIONW_0 {
                pszValue: pac.as_mut_ptr(),
            },
        },
    ];
    let list = option_list(&mut options);
    unsafe {
        if InternetSetOptionW(
            null(),
            INTERNET_OPTION_PER_CONNECTION_OPTION,
            (&list as *const INTERNET_PER_CONN_OPTION_LISTW).cast(),
            list.dwSize,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        InternetSetOptionW(null(), INTERNET_OPTION_SETTINGS_CHANGED, null(), 0);
        InternetSetOptionW(null(), INTERNET_OPTION_REFRESH, null(), 0);
    }
    Ok(())
}

pub fn apply_proxy(path: &Path, port: u16) -> io::Result<()> {
    let assigned = format!("127.0.0.1:{port}")
        .encode_utf16()
        .collect::<Vec<_>>();
    let previous = read_proxy()?;
    write_secure(
        path,
        &Backup {
            assigned: assigned.clone(),
            previous,
        },
    )?;
    write_proxy(&ProxySettings {
        flags: PROXY_TYPE_DIRECT | PROXY_TYPE_PROXY,
        server: assigned,
        bypass: "vvvion.space;*.vvvion.space;<local>"
            .encode_utf16()
            .collect(),
        pac: Vec::new(),
    })
}

pub fn restore_proxy(path: &Path) -> io::Result<()> {
    let Some(backup) = read_secure::<Backup>(path)? else {
        return Ok(());
    };
    if super::proxy::should_restore(&read_proxy()?.server, &backup.assigned) {
        write_proxy(&backup.previous)?;
    }
    std::fs::remove_file(path)
}
