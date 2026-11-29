//! Mark-of-the-Web for risky files a torrent just wrote.
//!
//! Windows Explorer treats `file:Zone.Identifier` with `ZoneId=3` as downloaded
//! from the internet and shows the usual warning before the file is opened.

use std::path::{Path, PathBuf};

pub const ZONE_BODY: &str = "[ZoneTransfer]\r\nZoneId=3\r\n";

/// Alternate-data-stream path. `None` when the file name cannot carry a stream.
pub fn zone_stream_path(file: &Path) -> Option<PathBuf> {
    let name = file.file_name()?.to_str()?;
    if name.is_empty() || name.contains(':') || name.contains('/') || name.contains('\\') {
        return None;
    }
    Some(file.with_file_name(format!("{name}:Zone.Identifier")))
}

/// Writes ZoneId=3. Existing streams are left alone so "Unblock" is not undone.
/// No-op outside Windows: the stream syntax is not a separate file there.
pub fn mark(file: &Path) -> std::io::Result<()> {
    if !file.is_file() {
        return Ok(());
    }
    let Some(stream) = zone_stream_path(file) else {
        return Ok(());
    };
    #[cfg(windows)]
    {
        if stream.exists() {
            return Ok(());
        }
        std::fs::write(stream, ZONE_BODY)
    }
    #[cfg(not(windows))]
    {
        let _ = stream;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_name_is_the_windows_zone_identifier() {
        let path = zone_stream_path(Path::new("downloads/setup.exe")).unwrap();
        assert_eq!(path, PathBuf::from("downloads/setup.exe:Zone.Identifier"));
        assert!(zone_stream_path(Path::new("setup.exe:already")).is_none());
        assert!(ZONE_BODY.contains("ZoneId=3"));
        assert!(!ZONE_BODY.contains("http"));
    }
}
