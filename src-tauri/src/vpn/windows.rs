use serde::{Deserialize, Serialize};
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::process::Child;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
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
use winreg::{enums::*, RegKey, RegValue};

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

const SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
const KEYS: [&str; 4] = [
    "ProxyServer",
    "ProxyOverride",
    "AutoConfigURL",
    "ProxyEnable",
];

#[derive(Serialize, Deserialize)]
struct Backup {
    server: String,
    values: Vec<Option<(u32, Vec<u8>)>>,
}

fn settings() -> io::Result<RegKey> {
    RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(SETTINGS, KEY_READ | KEY_WRITE)
}

fn delete(key: &RegKey, name: &str) -> io::Result<()> {
    match key.delete_value(name) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn broadcast() {
    unsafe {
        InternetSetOptionW(null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, null(), 0);
        InternetSetOptionW(null_mut(), INTERNET_OPTION_REFRESH, null(), 0);
    }
}

pub fn apply_proxy(path: &Path, port: u16) -> io::Result<()> {
    let key = settings()?;
    let values = KEYS
        .iter()
        .map(|name| match key.get_raw_value(name) {
            Ok(value) => Ok(Some((value.vtype as u32, value.bytes.into_owned()))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        })
        .collect::<io::Result<Vec<_>>>()?;
    let server = format!("127.0.0.1:{port}");
    write_secure(
        path,
        &Backup {
            server: server.clone(),
            values,
        },
    )?;
    key.set_value("ProxyServer", &server)?;
    key.set_value("ProxyOverride", &"vvvion.space;*.vvvion.space;<local>")?;
    delete(&key, "AutoConfigURL")?;
    key.set_value("ProxyEnable", &1u32)?;
    broadcast();
    Ok(())
}

pub fn restore_proxy(path: &Path) -> io::Result<()> {
    let Some(backup) = read_secure::<Backup>(path)? else {
        return Ok(());
    };
    let key = settings()?;
    if key.get_value::<String, _>("ProxyServer").ok().as_deref() == Some(backup.server.as_str()) {
        // Write the identifying value last so a partial restore can be retried.
        for index in [1, 2, 3, 0] {
            let name = KEYS[index];
            match backup
                .values
                .get(index)
                .ok_or_else(|| io::Error::other("invalid proxy backup"))?
            {
                Some((kind, bytes)) => {
                    let vtype = match *kind {
                        0 => REG_NONE,
                        1 => REG_SZ,
                        2 => REG_EXPAND_SZ,
                        3 => REG_BINARY,
                        4 => REG_DWORD,
                        5 => REG_DWORD_BIG_ENDIAN,
                        6 => REG_LINK,
                        7 => REG_MULTI_SZ,
                        8 => REG_RESOURCE_LIST,
                        9 => REG_FULL_RESOURCE_DESCRIPTOR,
                        10 => REG_RESOURCE_REQUIREMENTS_LIST,
                        11 => REG_QWORD,
                        _ => return Err(io::Error::other("unknown registry type")),
                    };
                    key.set_raw_value(
                        name,
                        &RegValue {
                            bytes: bytes.as_slice().into(),
                            vtype,
                        },
                    )?;
                }
                None => delete(&key, name)?,
            }
        }
        broadcast();
    }
    std::fs::remove_file(path)
}
