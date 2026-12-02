use crate::{geoip::GeoIp, model::PeerView};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::time::Instant;

// One open details drawer. Drop old samples when changing torrents or closing peers.
#[derive(Default)]
pub(crate) struct PeerSamples {
    torrent: String,
    previous: HashMap<SocketAddr, (u64, u64)>,
    at: Option<Instant>,
}

impl PeerSamples {
    pub fn snapshot(
        &mut self,
        torrent: &librqbit::ManagedTorrent,
        geo: &mut GeoIp,
    ) -> Vec<PeerView> {
        let key = torrent.info_hash().as_string();
        let now = Instant::now();
        let elapsed = self
            .at
            .replace(now)
            .filter(|_| self.torrent == key)
            .map(|at| now.duration_since(at).as_secs_f64());
        self.torrent = key;
        let mut previous = std::mem::take(&mut self.previous);
        let Some(live) = torrent.live() else {
            return Vec::new();
        };
        let mut rows = Vec::new();
        for (addr, peer) in live.per_peer_stats_snapshot(Default::default()).peers {
            let Ok(addr) = addr.parse::<SocketAddr>() else {
                continue;
            };
            let down = peer.counters.fetched_bytes;
            let up = peer.counters.uploaded_bytes;
            let speeds = previous
                .remove(&addr)
                .zip(elapsed)
                .filter(|(_, s)| *s > 0.0)
                .map(|((d, u), s)| {
                    (
                        (down.saturating_sub(d) as f64 / s) as u64,
                        (up.saturating_sub(u) as f64 / s) as u64,
                    )
                });
            self.previous.insert(addr, (down, up));
            rows.push(PeerView {
                ip: addr.ip(),
                port: addr.port(),
                client: peer.client_name,
                country: geo.country(addr.ip()),
                download_bps: speeds.map(|v| v.0),
                upload_bps: speeds.map(|v| v.1),
            });
        }
        rows.sort_unstable_by_key(|p| (p.ip, p.port));
        rows
    }
}
