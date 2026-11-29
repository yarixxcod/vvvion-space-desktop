/// Whether startup or `--restore-proxy` may write the saved WinINet settings back.
///
/// Only when the current proxy server is still exactly the value this app assigned.
/// A proxy the user changed afterwards is left untouched.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn should_restore(current_server: &[u16], assigned: &[u16]) -> bool {
    !assigned.is_empty() && current_server == assigned
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_only_the_proxy_this_app_assigned() {
        let ours: Vec<u16> = "127.0.0.1:2080".encode_utf16().collect();
        let changed: Vec<u16> = "10.0.0.1:8080".encode_utf16().collect();
        assert!(should_restore(&ours, &ours));
        assert!(!should_restore(&changed, &ours));
        assert!(!should_restore(&[], &ours));
        assert!(!should_restore(&ours, &[]));
    }
}
