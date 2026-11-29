//! Extra, Windows-aware validation of file names coming from torrent metadata.
//!
//! librqbit already rejects `..` and path separators inside components. On Windows
//! a few more things are dangerous or simply break: drive prefixes (`C:`), alternate
//! data streams (`name:stream`), reserved device names (`CON`, `NUL`, `COM1`…),
//! control characters and trailing dots/spaces. We reject such torrents with a
//! clear message instead of letting the filesystem do surprising things.

use std::path::{Component, Path};

const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "CONIN$",
    "CONOUT$",
];

/// File extensions that are executable or script-like on Windows. Such files are
/// never opened automatically; the UI shows a warning next to them.
const RISKY_EXT: &[&str] = &[
    "exe", "msi", "bat", "cmd", "com", "scr", "pif", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf",
    "wsh", "hta", "cpl", "lnk", "reg", "dll", "jar", "msc", "appx", "msix", "url", "scf", "inf",
    "chm", "iso", "img", "vhd", "vhdx", "docm", "xlsm", "pptm", "py", "pyw",
];

/// Checks one path component (a folder or file name).
pub fn check_component(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("пустое имя файла".into());
    }
    if name.len() > 240 {
        return Err(format!("слишком длинное имя файла: {}…", &name[..name.char_indices().nth(40).map(|(i, _)| i).unwrap_or(name.len())]));
    }
    if name == "." || name == ".." {
        return Err("попытка выхода за пределы папки (path traversal)".into());
    }
    if let Some(ch) = name
        .chars()
        .find(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\'))
    {
        return Err(format!("недопустимый символ {ch:?} в имени «{name}»"));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err(format!("имя «{name}» оканчивается точкой или пробелом"));
    }
    let stem = name.split('.').next().unwrap_or(name).trim_end().to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        return Err(format!("зарезервированное имя Windows «{name}»"));
    }
    Ok(())
}

/// Checks a relative path made of torrent components.
pub fn check_relative_path(path: &Path) -> Result<(), String> {
    let mut seen = false;
    for comp in path.components() {
        match comp {
            Component::Normal(os) => {
                let s = os.to_str().ok_or_else(|| "имя файла не в UTF-8".to_string())?;
                check_component(s)?;
                seen = true;
            }
            _ => return Err(format!("небезопасный путь «{}»", path.display())),
        }
    }
    if !seen {
        return Err("пустой путь".into());
    }
    Ok(())
}

/// A display-safe folder name for a torrent (used as a sub-folder for multi-file torrents).
pub fn folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut cleaned = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        cleaned = "torrent".into();
    }
    let stem = cleaned.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        cleaned = format!("_{cleaned}");
    }
    cleaned.chars().take(150).collect()
}

pub fn is_risky(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| RISKY_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn rejects_traversal_and_windows_specials() {
        assert!(check_component("..").is_err());
        assert!(check_component("C:").is_err());
        assert!(check_component("file.txt:stream").is_err());
        assert!(check_component("CON").is_err());
        assert!(check_component("nul.txt").is_err());
        assert!(check_component("com1").is_err());
        assert!(check_component("bad\u{0}name").is_err());
        assert!(check_component("trailing.").is_err());
        assert!(check_component("trailing ").is_err());
        assert!(check_component("a/b").is_err());
        assert!(check_component("a\\b").is_err());
        assert!(check_relative_path(&PathBuf::from("/etc/passwd")).is_err());
        assert!(check_relative_path(&PathBuf::from("a/../../b")).is_err());
    }

    #[test]
    fn accepts_normal_names() {
        assert!(check_component("debian-13.2.0-amd64-netinst.iso").is_ok());
        assert!(check_component("Музыка 2026").is_ok());
        assert!(check_component("console.log").is_ok());
        assert!(check_relative_path(&PathBuf::from("Album/01 - Track.flac")).is_ok());
    }

    #[test]
    fn folder_names_are_cleaned() {
        assert_eq!(folder_name("a:b*c"), "a_b_c");
        assert_eq!(folder_name(".."), "torrent");
        assert_eq!(folder_name("CON"), "_CON");
        assert_eq!(folder_name("name. "), "name");
    }

    #[test]
    fn risky_extensions() {
        assert!(is_risky(Path::new("setup.EXE")));
        assert!(is_risky(Path::new("x/run.ps1")));
        assert!(is_risky(Path::new("click.url")));
        assert!(is_risky(Path::new("disk.vhdx")));
        assert!(is_risky(Path::new("macro.docm")));
        assert!(is_risky(Path::new("tool.pyw")));
        assert!(!is_risky(Path::new("movie.mkv")));
        assert!(!is_risky(Path::new("notes.txt")));
    }
}
