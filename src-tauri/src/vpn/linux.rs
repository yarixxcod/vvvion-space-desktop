//! Storage of the profiles and the system proxy of a Linux desktop.
//!
//! GNOME, Cinnamon, Budgie, Unity and MATE keep the proxy in GSettings, KDE in `kioslaverc`.
//! Both are changed by their own tools; the old values are saved first and come back only
//! while the current ones are still ours.

use serde::{Deserialize, Serialize};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Where the package puts the core, the TUN helper and the routing rules.
pub fn core_dir() -> io::Result<PathBuf> {
    let program = std::env::current_exe()?;
    let bin = program.parent().ok_or(io::ErrorKind::NotFound)?;
    bin.join("../lib/VVVion Space/vpn").canonicalize()
}

/// Linux has no storage that is always there and opens without a question, so the file is
/// readable by its owner only, like keys in ~/.ssh.
pub fn write_secure<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let parent = path.parent().ok_or_else(|| io::Error::other("missing parent"))?;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(parent)?;
    let draft = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let written = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&draft).and_then(|mut file| {
        file.write_all(&serde_json::to_vec(value)?)?;
        file.sync_all()?;
        std::fs::rename(&draft, path)
    });
    if written.is_err() {
        let _ = std::fs::remove_file(&draft);
    }
    written
}

pub fn read_secure<T: for<'a> Deserialize<'a>>(path: &Path) -> io::Result<Option<T>> {
    match std::fs::read(path) {
        Ok(data) => Ok(Some(serde_json::from_slice(&data)?)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// A core that outlived a crash of the app.
pub fn stop_bundled_core() {
    let Ok(core) = core_dir().map(|dir| dir.join("sing-box")) else { return };
    for entry in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = entry.file_name().to_str().filter(|name| name.bytes().all(|byte| byte.is_ascii_digit())).map(str::to_owned) else { continue };
        if std::fs::read_link(entry.path().join("exe")).is_ok_and(|image| image == core) {
            let _ = Command::new("kill").arg(pid).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }
}

type Run<'a> = &'a dyn Fn(&str, &[&str]) -> Option<String>;

fn run(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_owned())
}

const GNOME: [(&str, &str); 9] = [
    ("org.gnome.system.proxy.http", "host"),
    ("org.gnome.system.proxy.http", "port"),
    ("org.gnome.system.proxy.https", "host"),
    ("org.gnome.system.proxy.https", "port"),
    ("org.gnome.system.proxy.socks", "host"),
    ("org.gnome.system.proxy.socks", "port"),
    ("org.gnome.system.proxy", "ignore-hosts"),
    ("org.gnome.system.proxy", "autoconfig-url"),
    // The switch is the last, when the addresses are ready.
    ("org.gnome.system.proxy", "mode"),
];
const KDE: [&str; 5] = ["httpProxy", "httpsProxy", "socksProxy", "NoProxyFor", "ProxyType"];

#[derive(Serialize, Deserialize, Default)]
struct Backup {
    port: u16,
    gnome: Vec<String>,
    kde: Vec<String>,
}

fn gnome_now(run: Run) -> Option<Vec<String>> {
    GNOME.iter().map(|(schema, key)| run("gsettings", &["get", schema, key])).collect()
}

fn gnome_set(run: Run, values: &[String]) -> Option<()> {
    for ((schema, key), value) in GNOME.iter().zip(values) {
        run("gsettings", &["set", schema, key, value])?;
    }
    Some(())
}

fn gnome_ours(port: u16) -> Vec<String> {
    let (host, port) = ("'127.0.0.1'".to_owned(), port.to_string());
    let bypass = "['vvvion.space', '*.vvvion.space', 'localhost', '127.0.0.0/8', '::1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '*.local']".to_owned();
    vec![host.clone(), port.clone(), host.clone(), port.clone(), host, port, bypass, "''".into(), "'manual'".into()]
}

/// The tool of Plasma 6, then of Plasma 5.
fn kde_tool(run: Run) -> Option<&'static str> {
    ["6", "5"].into_iter().find(|version| run(&format!("kreadconfig{version}"), &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "ProxyType"]).is_some())
}

fn kde_now(run: Run, version: &str) -> Option<Vec<String>> {
    KDE.iter().map(|key| run(&format!("kreadconfig{version}"), &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", key])).collect()
}

fn kde_set(run: Run, version: &str, values: &[String]) -> Option<()> {
    for (key, value) in KDE.iter().zip(values) {
        let mut args = vec!["--file", "kioslaverc", "--group", "Proxy Settings", "--key", key];
        if value.is_empty() {
            args.push("--delete");
        }
        args.push(value);
        run(&format!("kwriteconfig{version}"), &args)?;
    }
    // Running programs read the file again.
    let _ = run("dbus-send", &["--type=signal", "/KIO/Scheduler", "org.kde.KIO.Scheduler.reparseSlaveConfiguration", "string:"]);
    Some(())
}

fn kde_ours(port: u16) -> Vec<String> {
    vec![format!("http://127.0.0.1 {port}"), format!("http://127.0.0.1 {port}"), format!("socks://127.0.0.1 {port}"), "vvvion.space,.vvvion.space,localhost,127.0.0.0/8,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16".into(), "1".into()]
}

fn apply(run: Run, path: &Path, port: u16) -> io::Result<()> {
    restore(run, path)?;
    let gnome = gnome_now(run);
    let kde = kde_tool(run).and_then(|version| Some((version, kde_now(run, version)?)));
    if gnome.is_none() && kde.is_none() {
        return Err(io::ErrorKind::Unsupported.into());
    }
    write_secure(path, &Backup { port, gnome: gnome.clone().unwrap_or_default(), kde: kde.as_ref().map(|(_, values)| values.clone()).unwrap_or_default() })?;
    let gnome = gnome.is_some() && gnome_set(run, &gnome_ours(port)).is_some();
    let kde = kde.is_some_and(|(version, _)| kde_set(run, version, &kde_ours(port)).is_some());
    if gnome || kde {
        return Ok(());
    }
    restore(run, path)?;
    Err(io::ErrorKind::PermissionDenied.into())
}

fn restore(run: Run, path: &Path) -> io::Result<()> {
    let backup: Backup = match read_secure(path) {
        Ok(Some(backup)) => backup,
        Ok(None) => return Ok(()),
        // An unreadable copy cannot help anybody and must not block the app.
        Err(_) => return std::fs::remove_file(path),
    };
    // The addresses are compared, not the switch: they are set before it.
    if backup.gnome.len() == GNOME.len() && gnome_now(run).is_some_and(|now| now[..2] == gnome_ours(backup.port)[..2]) {
        gnome_set(run, &backup.gnome).ok_or(io::ErrorKind::PermissionDenied)?;
    }
    if backup.kde.len() == KDE.len() {
        if let Some(version) = kde_tool(run) {
            if kde_now(run, version).is_some_and(|now| now[0] == kde_ours(backup.port)[0]) {
                kde_set(run, version, &backup.kde).ok_or(io::ErrorKind::PermissionDenied)?;
            }
        }
    }
    std::fs::remove_file(path)
}

pub fn apply_proxy(path: &Path, port: u16) -> io::Result<()> {
    apply(&run, path, port)
}

pub fn restore_proxy(path: &Path) -> io::Result<()> {
    restore(&run, path)
}

pub fn proxy_summary() -> Option<String> {
    let (on, server) = if let Some(now) = gnome_now(&run) {
        (now[8].contains("manual"), format!("{}:{}", now[0].trim_matches('\''), now[1]))
    } else {
        let now = kde_now(&run, kde_tool(&run)?)?;
        (now[4] == "1", now[0].replacen(' ', ":", 1))
    };
    // Another program may keep a password in the address.
    let server = if server.contains('@') { "адрес скрыт" } else { server.as_str() };
    Some(format!("Системный прокси {}: {server}", if on { "включён" } else { "выключен" }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    /// Both desktops in memory: "schema key" for GSettings, "key" for KDE.
    struct Desk {
        values: RefCell<HashMap<String, String>>,
        gnome: bool,
        kde: bool,
    }

    impl Desk {
        fn new(gnome: bool, kde: bool) -> Self {
            let mut values: HashMap<String, String> = GNOME.iter().map(|(schema, key)| (format!("{schema} {key}"), if *key == "port" { "0".into() } else { "''".to_string() })).collect();
            values.insert("org.gnome.system.proxy mode".into(), "'none'".into());
            values.insert("ProxyType".into(), "0".into());
            Self { values: RefCell::new(values), gnome, kde }
        }
        fn get(&self, key: &str) -> String {
            self.values.borrow().get(key).cloned().unwrap_or_default()
        }
        fn run(&self, program: &str, args: &[&str]) -> Option<String> {
            match program {
                "gsettings" if self.gnome => {
                    let key = format!("{} {}", args[1], args[2]);
                    if args[0] == "set" {
                        self.values.borrow_mut().insert(key, args[3].into());
                        return Some(String::new());
                    }
                    Some(self.get(&key))
                }
                "kreadconfig5" if self.kde => Some(self.get(args[5])),
                "kwriteconfig5" if self.kde => {
                    if args[6] == "--delete" {
                        self.values.borrow_mut().remove(args[5]);
                    } else {
                        self.values.borrow_mut().insert(args[5].into(), args[6].into());
                    }
                    Some(String::new())
                }
                _ => None,
            }
        }
    }

    fn file() -> PathBuf {
        std::env::temp_dir().join(format!("vv-proxy-{}", uuid::Uuid::new_v4())).join("backup.bin")
    }

    #[test]
    fn the_proxy_is_set_and_comes_back() {
        for (gnome, kde) in [(true, false), (false, true), (true, true)] {
            let desk = Desk::new(gnome, kde);
            let before = desk.values.borrow().clone();
            let path = file();
            let run = |program: &str, args: &[&str]| desk.run(program, args);
            apply(&run, &path, 2080).unwrap();
            if gnome {
                assert_eq!(desk.get("org.gnome.system.proxy mode"), "'manual'");
                assert_eq!(desk.get("org.gnome.system.proxy.https port"), "2080");
            }
            if kde {
                assert_eq!(desk.get("ProxyType"), "1");
                assert_eq!(desk.get("httpProxy"), "http://127.0.0.1 2080");
            }
            // A second connection without a proper end keeps the person's values, not ours.
            apply(&run, &path, 2081).unwrap();
            restore(&run, &path).unwrap();
            assert_eq!(*desk.values.borrow(), before);
            assert!(!path.exists());
            restore(&run, &path).unwrap();
            std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn a_proxy_changed_by_the_person_stays() {
        let desk = Desk::new(true, true);
        let path = file();
        let run = |program: &str, args: &[&str]| desk.run(program, args);
        apply(&run, &path, 2080).unwrap();
        desk.values.borrow_mut().insert("org.gnome.system.proxy.http host".into(), "'10.0.0.1'".into());
        desk.values.borrow_mut().insert("httpProxy".into(), "http://10.0.0.1 8080".into());
        restore(&run, &path).unwrap();
        assert_eq!(desk.get("org.gnome.system.proxy mode"), "'manual'");
        assert_eq!(desk.get("ProxyType"), "1");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn without_a_known_desktop_nothing_is_written() {
        let desk = Desk::new(false, false);
        let path = file();
        assert!(apply(&|program, args| desk.run(program, args), &path, 2080).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn profiles_are_readable_by_the_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let path = file();
        assert_eq!(read_secure::<Vec<u8>>(&path).unwrap(), None);
        write_secure(&path, &vec![1, 2, 3]).unwrap();
        write_secure(&path, &vec![4]).unwrap();
        assert_eq!(read_secure::<Vec<u8>>(&path).unwrap(), Some(vec![4]));
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(path.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::read_dir(path.parent().unwrap()).unwrap().count(), 1, "no drafts left");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
