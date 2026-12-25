//! Traffic of the configs whose server says nothing about it. The core names the server of
//! every connection, so each profile gets its own bytes and direct traffic is left out.
//! Only profile ids and numbers are stored, no addresses.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::time::{Duration, Instant};

const KEEP_DAYS: u64 = 30;
const SAVE_EVERY: Duration = Duration::from_secs(30);

type Pair = (u64, u64);
/// The profile a connection belongs to; None is traffic past the VPN.
type Owner = Option<String>;

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(default)]
struct Used {
    since: u64,
    upload: u64,
    download: u64,
    /// Days since 1970 with bytes in both directions.
    days: BTreeMap<u64, u64>,
}

pub struct Meter {
    file: PathBuf,
    used: HashMap<String, Used>,
    total: Pair,
    seen: HashMap<String, Pair>,
    /// Bytes by owner in this session, to share out what short connections carried.
    session: HashMap<Owner, u64>,
    unclaimed: Pair,
    dirty: bool,
    saved: Instant,
    looked: Option<Instant>,
}

fn owner(connection: &Value) -> Owner {
    let tag = connection["chains"].as_array()?.iter().filter_map(Value::as_str).find_map(|name| name.strip_prefix("n-"))?;
    Some(tag.rsplit_once('-')?.0.to_owned())
}

fn grown(now: Pair, before: Pair) -> Pair {
    (now.0.saturating_sub(before.0), now.1.saturating_sub(before.1))
}

fn part(value: u64, weight: u64, all: u64) -> u64 {
    if all == 0 { 0 } else { (u128::from(value) * u128::from(weight) / u128::from(all)) as u64 }
}

impl Meter {
    pub fn open(file: PathBuf) -> Self {
        let used = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        Self { file, used, total: (0, 0), seen: HashMap::new(), session: HashMap::new(), unclaimed: (0, 0), dirty: false, saved: Instant::now(), looked: None }
    }

    /// The core starts counting from zero with every connection.
    pub fn begin(&mut self) {
        self.total = (0, 0);
        self.seen.clear();
        self.session.clear();
        self.unclaimed = (0, 0);
        self.looked = None;
    }

    pub fn due(&self) -> bool {
        self.looked.is_none_or(|at| at.elapsed() >= Duration::from_secs(2))
    }

    /// Takes the answer of `/connections`. A connection that opened and closed between two looks
    /// is seen only in the grand total; its bytes are shared in the proportion of the others.
    pub fn observe(&mut self, data: &Value, now: u64) {
        self.looked = Some(Instant::now());
        let (Some(up), Some(down)) = (data["uploadTotal"].as_u64(), data["downloadTotal"].as_u64()) else { return };
        if up < self.total.0 || down < self.total.1 {
            self.begin();
            self.looked = Some(Instant::now());
        }
        let all = grown((up, down), self.total);
        self.total = (up, down);

        let mut seen = HashMap::new();
        let mut shares: HashMap<Owner, Pair> = HashMap::new();
        let mut known = (0, 0);
        for connection in data["connections"].as_array().into_iter().flatten() {
            let Some(id) = connection["id"].as_str() else { continue };
            let count = (connection["upload"].as_u64().unwrap_or(0), connection["download"].as_u64().unwrap_or(0));
            let more = grown(count, self.seen.get(id).copied().unwrap_or_default());
            seen.insert(id.to_owned(), count);
            if more == (0, 0) {
                continue;
            }
            let share = shares.entry(owner(connection)).or_default();
            *share = (share.0 + more.0, share.1 + more.1);
            known = (known.0 + more.0, known.1 + more.1);
        }
        self.seen = seen;

        let rest = grown(all, known);
        self.unclaimed = (self.unclaimed.0.saturating_add(rest.0), self.unclaimed.1.saturating_add(rest.1));
        for (owner, share) in &shares {
            *self.session.entry(owner.clone()).or_default() += share.0 + share.1;
        }
        let weights: Vec<(Owner, u64)> = if shares.is_empty() {
            self.session.iter().map(|(owner, weight)| (owner.clone(), *weight)).collect()
        } else {
            shares.iter().map(|(owner, share)| (owner.clone(), share.0 + share.1)).collect()
        };
        let sum: u64 = weights.iter().map(|(_, weight)| weight).sum();
        // With nothing to compare to yet the bytes wait for the first known connection.
        let hidden = if sum == 0 { (0, 0) } else { std::mem::take(&mut self.unclaimed) };
        for (owner, weight) in weights {
            let own = shares.get(&owner).copied().unwrap_or_default();
            let add = (own.0 + part(hidden.0, weight, sum), own.1 + part(hidden.1, weight, sum));
            if let Some(id) = owner {
                self.add(&id, add, now);
            }
        }
        if self.dirty && self.saved.elapsed() >= SAVE_EVERY {
            self.save();
        }
    }

    fn add(&mut self, id: &str, bytes: Pair, now: u64) {
        if bytes == (0, 0) {
            return;
        }
        let day = now / 86_400;
        let used = self.used.entry(id.to_owned()).or_insert_with(|| Used { since: now, ..Default::default() });
        used.upload = used.upload.saturating_add(bytes.0);
        used.download = used.download.saturating_add(bytes.1);
        let today = used.days.entry(day).or_default();
        *today = today.saturating_add(bytes.0).saturating_add(bytes.1);
        used.days.retain(|at, _| at + KEEP_DAYS > day);
        self.dirty = true;
    }

    pub fn forget(&mut self, id: &str) {
        if self.used.remove(id).is_some() {
            self.dirty = true;
            self.save();
        }
    }

    pub fn view(&self, now: u64) -> Value {
        let day = now / 86_400;
        Value::Object(self.used.iter().map(|(id, used)| {
            let recent: u64 = used.days.iter().filter(|(at, _)| *at + KEEP_DAYS > day).map(|(_, bytes)| bytes).sum();
            (id.clone(), json!({"since": used.since, "upload": used.upload, "download": used.download, "recent": recent}))
        }).collect())
    }

    pub fn save(&mut self) {
        if !self.dirty {
            return;
        }
        self.saved = Instant::now();
        let tmp = self.file.with_extension("tmp");
        let saved = self.file.parent().map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| serde_json::to_vec(&self.used).map_err(std::io::Error::other))
            .and_then(|bytes| std::fs::write(&tmp, bytes))
            .and_then(|()| std::fs::rename(&tmp, &self.file));
        match saved {
            Ok(()) => self.dirty = false,
            Err(error) => tracing::warn!("cannot save VPN usage: {error}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 86_400;

    fn meter() -> Meter {
        Meter::open(std::env::temp_dir().join(format!("vv-usage-{}", uuid::Uuid::new_v4())).join("usage.json"))
    }
    fn link(id: &str, chain: &str, up: u64, down: u64) -> Value {
        json!({"id": id, "chains": [chain, "auto", "proxy"], "upload": up, "download": down})
    }
    fn look(up: u64, down: u64, connections: Vec<Value>) -> Value {
        json!({"uploadTotal": up, "downloadTotal": down, "connections": connections})
    }
    fn bytes(meter: &Meter, id: &str) -> Pair {
        meter.used.get(id).map_or((0, 0), |used| (used.upload, used.download))
    }

    #[test]
    fn every_config_gets_its_own_bytes_and_direct_traffic_none() {
        let mut meter = meter();
        meter.begin();
        let first = vec![link("1", "n-aaa-0", 10, 100), link("2", "n-vvvion-connect-3", 5, 50), json!({"id": "3", "chains": ["direct"], "upload": 1, "download": 1000})];
        meter.observe(&look(16, 1150, first.clone()), DAY);
        assert_eq!(bytes(&meter, "aaa"), (10, 100));
        assert_eq!(bytes(&meter, "vvvion-connect"), (5, 50), "a dash inside the id");
        assert_eq!(meter.used.len(), 2);
        meter.observe(&look(16, 1150, first), DAY);
        assert_eq!(bytes(&meter, "aaa"), (10, 100), "the same answer adds nothing");
        meter.observe(&look(26, 1350, vec![link("1", "n-aaa-0", 20, 300)]), DAY);
        assert_eq!(bytes(&meter, "aaa"), (20, 300));
    }

    #[test]
    fn short_connections_are_not_lost() {
        let mut meter = meter();
        meter.begin();
        // Closed before the first look: waits for an owner.
        meter.observe(&look(100, 900, vec![]), DAY);
        assert!(meter.used.is_empty());
        meter.observe(&look(110, 1000, vec![link("1", "n-aaa-0", 10, 100)]), DAY);
        assert_eq!(bytes(&meter, "aaa"), (110, 1000));
        // Later ones follow the proportion of this session.
        meter.observe(&look(120, 2000, vec![]), DAY);
        assert_eq!(bytes(&meter, "aaa"), (120, 2000));
    }

    #[test]
    fn a_new_session_starts_from_zero() {
        let mut meter = meter();
        meter.begin();
        meter.observe(&look(10, 100, vec![link("1", "n-aaa-0", 10, 100)]), DAY);
        meter.begin();
        meter.observe(&look(1, 7, vec![link("9", "n-aaa-0", 1, 7)]), DAY);
        assert_eq!(bytes(&meter, "aaa"), (11, 107));
        // The core restarted without a word.
        meter.observe(&look(0, 5, vec![link("4", "n-aaa-0", 0, 5)]), DAY);
        assert_eq!(bytes(&meter, "aaa"), (11, 112));
        meter.observe(&json!({"message": "error"}), DAY);
        assert_eq!(bytes(&meter, "aaa"), (11, 112));
    }

    #[test]
    fn thirty_days_reset_and_restart() {
        let mut meter = meter();
        meter.begin();
        meter.observe(&look(0, 100, vec![link("1", "n-aaa-0", 0, 100)]), DAY);
        meter.observe(&look(0, 150, vec![link("1", "n-aaa-0", 0, 150)]), 31 * DAY);
        let view = meter.view(31 * DAY);
        assert_eq!((view["aaa"]["download"].as_u64(), view["aaa"]["recent"].as_u64(), view["aaa"]["since"].as_u64()), (Some(150), Some(50), Some(DAY)));
        meter.save();
        let mut again = Meter::open(meter.file.clone());
        assert_eq!(again.used, meter.used);
        assert_eq!(again.view(90 * DAY)["aaa"]["recent"], 0);
        again.forget("aaa");
        assert!(Meter::open(meter.file.clone()).used.is_empty());
        std::fs::write(&meter.file, b"broken").unwrap();
        assert!(Meter::open(meter.file.clone()).used.is_empty());
        std::fs::remove_dir_all(meter.file.parent().unwrap()).unwrap();
    }
}
