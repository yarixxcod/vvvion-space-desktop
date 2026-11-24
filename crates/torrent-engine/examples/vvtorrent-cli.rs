//! Headless driver for the VVVion Torrents engine, used to verify real downloads.
//!
//! cargo run -p vvvion-torrent --example vvtorrent-cli -- <magnet|file.torrent> <out-dir> [--seconds N] [--pause-test] [--only REGEX-free index list e.g. 0,2]

use std::path::PathBuf;
use std::time::{Duration, Instant};
use vvvion_torrent::model::AddRequest;
use vvvion_torrent::{human_bytes, Engine};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into())).init();
    let args: Vec<String> = std::env::args().collect();
    let src = args.get(1).expect("source");
    let out = PathBuf::from(args.get(2).expect("out dir"));
    let secs: u64 = args.iter().position(|a| a == "--seconds").and_then(|i| args.get(i + 1)).and_then(|s| s.parse().ok()).unwrap_or(120);
    let pause_test = args.iter().any(|a| a == "--pause-test");
    let only: Vec<usize> = args
        .iter()
        .position(|a| a == "--only")
        .and_then(|i| args.get(i + 1))
        .map(|s| s.split(',').filter_map(|x| x.parse().ok()).collect())
        .unwrap_or_default();
    let data = out.join(".engine-data");
    let (engine, mut events) = Engine::start(data, out.clone()).await?;
    let t0 = Instant::now();
    let preview = if src.starts_with("magnet:") { engine.preview_magnet(src).await? } else { engine.preview_file(src.as_ref()).await? };
    println!(
        "PREVIEW name={:?} files={} total={} private={} metadata_in={:.1}s free={:?}",
        preview.name,
        preview.file_count,
        human_bytes(preview.total_bytes),
        preview.private,
        t0.elapsed().as_secs_f64(),
        preview.free_space.map(human_bytes)
    );
    for f in preview.files.iter().take(10) {
        println!("  file[{}] {} {}", f.index, f.path, human_bytes(f.length));
    }
    let view = engine
        .add(AddRequest { preview_id: preview.preview_id.clone(), folder: out.clone(), selected: only, high_priority: vec![], start_paused: false, initial_peers: vec![] })
        .await?;
    println!("ADDED id={} hash={} folder={}", view.id, view.info_hash, view.output_folder.display());
    let start = Instant::now();
    let mut paused_once = false;
    let mut max_speed = 0u64;
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        while let Ok(ev) = events.try_recv() {
            println!("EVENT {}", serde_json::to_string(&ev)?);
        }
        let list = engine.list();
        let t = list.iter().find(|t| t.id == view.id).unwrap();
        max_speed = max_speed.max(t.download_bps);
        println!(
            "t={:>4}s status={:?} {:.2}% {} / {} down={}/s up={}/s peers={} seeds={} eta={:?}",
            start.elapsed().as_secs(),
            t.status,
            t.progress * 100.0,
            human_bytes(t.downloaded_bytes),
            human_bytes(t.total_bytes),
            human_bytes(t.download_bps),
            human_bytes(t.upload_bps),
            t.peers,
            t.seeds,
            t.eta_secs
        );
        if pause_test && !paused_once && t.progress > 0.02 {
            paused_once = true;
            engine.pause(view.id).await?;
            let before = engine.list().into_iter().find(|x| x.id == view.id).unwrap().downloaded_bytes;
            tokio::time::sleep(Duration::from_secs(6)).await;
            let after = engine.list().into_iter().find(|x| x.id == view.id).unwrap();
            println!("PAUSE-TEST paused status={:?} bytes_before={} bytes_after_6s={}", after.status, before, after.downloaded_bytes);
            engine.resume(view.id).await?;
            println!("PAUSE-TEST resumed");
        }
        if t.finished || start.elapsed().as_secs() > secs {
            println!("RESULT finished={} downloaded={} in {}s max_speed={}/s", t.finished, human_bytes(t.downloaded_bytes), start.elapsed().as_secs(), human_bytes(max_speed));
            break;
        }
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    while let Ok(ev) = events.try_recv() {
        println!("EVENT {}", serde_json::to_string(&ev)?);
    }
    engine.shutdown().await;
    println!("SHUTDOWN ok");
    Ok(())
}
