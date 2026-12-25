//! Copies installed before 0.4.0 lived in the user's profile; since 0.4.0 the installer
//! writes to Program Files and knows nothing about them. The old shortcut and the old
//! autostart entry kept opening the old copy, which honestly offered the version that
//! was already installed next to it, forever. The new version removes that copy.

use std::path::{Path, PathBuf};

const EXE: &str = "vvvion-space-desktop.exe";
const PRODUCT: &str = "VVVion Space";
/// Everything our own installers put next to the program. Anything else is not ours to delete.
const FILES: &[&str] = &[EXE, "uninstall.exe", "sing-box.exe", "vvvion-vpn-helper.exe"];
const DIRS: &[&str] = &["licenses", "vpn-rules"];

fn same(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().trim_end_matches(['\\', '/']).eq_ignore_ascii_case(b.to_string_lossy().trim_end_matches(['\\', '/']))
}

/// The per-user copy, unless it is the one that is running.
pub fn find(local_data: &Path, current_exe: &Path) -> Option<PathBuf> {
    let dir = local_data.join(PRODUCT);
    if current_exe.parent().is_some_and(|own| same(own, &dir)) {
        return None;
    }
    // uninstall.exe proves that an installer made this folder.
    (dir.join(EXE).is_file() && dir.join("uninstall.exe").is_file()).then_some(dir)
}

/// Removes only known files; a folder with something else in it stays.
pub fn remove(dir: &Path) -> std::io::Result<()> {
    // The program goes first: while it is running Windows refuses, and nothing else is touched.
    std::fs::remove_file(dir.join(EXE))?;
    for name in FILES.iter().skip(1) {
        let _ = std::fs::remove_file(dir.join(name));
    }
    for name in DIRS {
        let _ = std::fs::remove_dir_all(dir.join(name));
    }
    let _ = std::fs::remove_dir(dir);
    Ok(())
}

/// Runs at every start and costs two file checks when there is nothing to do.
#[cfg(windows)]
pub fn clean() -> bool {
    let (Some(local), Ok(exe)) = (dirs::data_local_dir(), std::env::current_exe()) else { return false };
    // Only a copy installed for the whole computer replaces the old one.
    let installed = ["ProgramFiles", "ProgramW6432"].iter().filter_map(std::env::var_os).any(|root| exe.starts_with(PathBuf::from(root)));
    if !installed {
        return false;
    }
    let Some(old) = find(&local, &exe) else { return false };
    let link = format!("{PRODUCT}.lnk");
    let folder = |name: &str, rest: &str| std::env::var_os(name).map(|root| PathBuf::from(root).join(rest));
    let menus = |root: PathBuf| [root.join(&link), root.join(PRODUCT).join(&link)];
    let common = folder("ProgramData", "Microsoft\\Windows\\Start Menu\\Programs").map(menus);
    let own = folder("APPDATA", "Microsoft\\Windows\\Start Menu\\Programs").map(menus);
    let desktop = dirs::desktop_dir().map(|dir| dir.join(&link)).filter(|path| path.is_file());
    let shared_desktop = folder("PUBLIC", "Desktop").map(|dir| dir.join(&link));
    // Nobody may be left without a way to open the program.
    let covered = common.iter().flatten().any(|path| path.is_file())
        && (desktop.is_none() || shared_desktop.is_some_and(|path| path.is_file()));
    if !covered {
        tracing::warn!("old copy stays: the common shortcuts are missing");
        return false;
    }
    if let Err(error) = remove(&old) {
        tracing::warn!("old copy is still there: {error}");
        return false;
    }
    for path in desktop.iter().chain(own.iter().flatten()) {
        let _ = std::fs::remove_file(path);
    }
    // The program list entry and the .torrent command of the old copy, which hides the common one.
    for key in ["Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VVVion Space", "Software\\Classes\\VVVion.Torrent"] {
        use windows_sys::Win32::System::Registry::{RegDeleteTreeW, HKEY_CURRENT_USER};
        let wide: Vec<u16> = key.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: a null-terminated string that outlives the call.
        unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide.as_ptr()) };
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copy(root: &Path) -> PathBuf {
        let dir = root.join(PRODUCT);
        std::fs::create_dir_all(dir.join("licenses")).unwrap();
        for name in FILES {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        dir
    }

    #[test]
    fn finds_only_a_foreign_installed_copy() {
        let root = std::env::temp_dir().join(format!("vv-legacy-{}", uuid::Uuid::new_v4()));
        let new = root.join("Program Files").join(PRODUCT).join(EXE);
        assert_eq!(find(&root, &new), None);
        let dir = copy(&root);
        assert_eq!(find(&root, &dir.join(EXE)), None, "never the running copy");
        assert_eq!(find(&root, &new), Some(dir.clone()));
        std::fs::remove_file(dir.join("uninstall.exe")).unwrap();
        assert_eq!(find(&root, &new), None, "not made by an installer");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keeps_files_that_are_not_ours() {
        let root = std::env::temp_dir().join(format!("vv-legacy-{}", uuid::Uuid::new_v4()));
        let dir = copy(&root);
        std::fs::write(dir.join("notes.txt"), b"mine").unwrap();
        remove(&dir).unwrap();
        assert!(!dir.join(EXE).exists() && !dir.join("licenses").exists());
        assert!(dir.join("notes.txt").exists());
        std::fs::remove_file(dir.join("notes.txt")).unwrap();
        copy(&root);
        remove(&dir).unwrap();
        assert!(!dir.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
