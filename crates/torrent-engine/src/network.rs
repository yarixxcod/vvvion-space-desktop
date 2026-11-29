//! How torrent traffic relates to the VPN.
//!
//! librqbit 9.1 sends outgoing peer TCP and HTTP(S) tracker requests through
//! `ConnectionOptions.proxy_url` (`socks5://`). It does not fall back to a
//! direct socket when that proxy is set. UDP/uTP, DHT and the listen socket
//! would still use the real address, so those stay off while the proxy is on.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NetPolicy {
    Direct,
    Socks(u16),
    /// VPN is required and is not connected. Connections must not go direct.
    Hold,
}

pub fn net_policy(via_vpn: bool, socks_port: Option<u16>) -> NetPolicy {
    if !via_vpn {
        NetPolicy::Direct
    } else if let Some(port) = socks_port.filter(|port| *port != 0) {
        NetPolicy::Socks(port)
    } else {
        NetPolicy::Hold
    }
}

/// Proxy URL passed to librqbit. `None` means a normal direct session.
pub fn socks_url(policy: NetPolicy) -> Option<String> {
    match policy {
        NetPolicy::Direct => None,
        NetPolicy::Socks(port) => Some(format!("socks5://127.0.0.1:{port}")),
        // Closed port: librqbit will not open a direct socket, and nothing is listening.
        NetPolicy::Hold => Some("socks5://127.0.0.1:1".into()),
    }
}

pub fn proxies_traffic(policy: NetPolicy) -> bool {
    !matches!(policy, NetPolicy::Direct)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vpn_toggle_is_fail_closed() {
        assert_eq!(net_policy(false, None), NetPolicy::Direct);
        assert_eq!(net_policy(false, Some(2080)), NetPolicy::Direct);
        assert_eq!(net_policy(true, None), NetPolicy::Hold);
        assert_eq!(net_policy(true, Some(0)), NetPolicy::Hold);
        assert_eq!(net_policy(true, Some(2080)), NetPolicy::Socks(2080));
        assert!(socks_url(NetPolicy::Direct).is_none());
        assert_eq!(socks_url(NetPolicy::Socks(2080)).as_deref(), Some("socks5://127.0.0.1:2080"));
        assert!(socks_url(NetPolicy::Hold).is_some());
        assert!(proxies_traffic(NetPolicy::Hold));
        assert!(!proxies_traffic(NetPolicy::Direct));
    }
}
