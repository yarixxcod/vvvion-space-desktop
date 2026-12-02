use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::net::IpAddr;
use std::path::Path;

// Offline DB-IP Country Lite CSV (uncompressed): first IP,last IP,country.
#[derive(Default)]
pub(crate) struct GeoIp {
    ranges: Vec<(IpAddr, IpAddr, String)>,
    cache: HashMap<IpAddr, Option<String>>,
}

impl GeoIp {
    pub fn open(path: &Path) -> Self {
        let mut db = Self::default();
        if let Ok(file) = File::open(path) {
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let mut fields = line.trim().split(',');
                let Some((first, last, country)) = fields
                    .next()
                    .zip(fields.next())
                    .zip(fields.next())
                    .map(|((a, b), c)| (a, b, c))
                else {
                    continue;
                };
                let (Ok(first), Ok(last)) = (first.parse::<IpAddr>(), last.parse::<IpAddr>())
                else {
                    continue;
                };
                if first <= last
                    && first.is_ipv4() == last.is_ipv4()
                    && country.len() == 2
                    && country.bytes().all(|b| b.is_ascii_uppercase())
                {
                    db.ranges.push((first, last, country.to_owned()));
                }
            }
            db.ranges.sort_unstable_by_key(|r| r.0);
        }
        db
    }

    pub fn country(&mut self, ip: IpAddr) -> Option<String> {
        if self.ranges.is_empty() {
            return None;
        }
        let ip = ip.to_canonical();
        if let Some(code) = self.cache.get(&ip) {
            return code.clone();
        }
        let pos = self.ranges.partition_point(|r| r.0 <= ip);
        let code = pos
            .checked_sub(1)
            .map(|i| &self.ranges[i])
            .filter(|r| ip <= r.1)
            .map(|r| r.2.clone());
        if self.cache.len() >= 8192 {
            self.cache.clear();
        }
        self.cache.insert(ip, code.clone());
        code
    }

    pub fn order(
        &mut self,
        peers: &mut [std::net::SocketAddr],
        preferred: &[String],
        undesired: &[String],
    ) {
        if self.ranges.is_empty() || (preferred.is_empty() && undesired.is_empty()) {
            return;
        }
        peers.sort_by_cached_key(|addr| match self.country(addr.ip()) {
            Some(c) if preferred.contains(&c) => 0,
            Some(c) if undesired.contains(&c) => 2,
            _ => 1,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn soft_order_keeps_unknown_and_undesired() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("geoip-country.csv");
        assert!(GeoIp::open(&path).country("::1".parse().unwrap()).is_none());
        std::fs::write(&path, "10.0.0.1,10.0.0.3,DE\n2001:db8::,2001:db8::ff,RU\n").unwrap();
        let mut db = GeoIp::open(&path);
        let mut peers =
            ["10.0.0.3:1", "127.0.0.1:1", "[2001:db8::ff]:1"].map(|s| s.parse().unwrap());
        let original = peers;
        db.order(&mut peers, &["RU".into()], &["DE".into()]);
        assert_eq!(peers, [original[2], original[1], original[0]]);
    }
}
