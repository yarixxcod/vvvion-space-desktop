//! Hermetic end-to-end test: one librqbit session seeds a generated file over
//! localhost, the VVVion engine downloads it from a .torrent file, with file
//! selection, pause/resume, completion event, restart persistence and removal.

use std::time::Duration;
use vvvion_torrent::librqbit::{CreateTorrentOptions, Session, SessionOptions};
use vvvion_torrent::model::{AddRequest, EngineEvent, TorrentStatus};
use vvvion_torrent::Engine;

async fn wait_until<F: FnMut() -> bool>(secs: u64, mut f: F) -> bool {
    for _ in 0..secs * 10 {
        if f() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn downloads_from_local_seeder_and_survives_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let seed_dir = tmp.path().join("seed/pack");
    std::fs::create_dir_all(&seed_dir).unwrap();
    // two files: 3 MiB + 1 MiB of pseudo-random data
    let mut x: u32 = 12345;
    let mut gen = |n: usize| -> Vec<u8> { (0..n).map(|_| { x = x.wrapping_mul(1103515245).wrapping_add(12345); (x >> 16) as u8 }).collect() };
    std::fs::write(seed_dir.join("big.bin"), gen(3 << 20)).unwrap();
    std::fs::write(seed_dir.join("small.txt"), gen(1 << 20)).unwrap();

    let seeder = Session::new_with_opts(
        tmp.path().join("seed"),
        SessionOptions { dht: None, disable_local_service_discovery: true, listen: Some(Default::default()), persistence: None, ..Default::default() },
    )
    .await
    .unwrap();
    let (created, _h) = seeder
        .create_and_serve_torrent(&seed_dir, CreateTorrentOptions { name: Some("pack"), trackers: vec![], piece_length: Some(65536) })
        .await
        .unwrap();
    let torrent_bytes = created.as_bytes().unwrap();
    let torrent_path = tmp.path().join("pack.torrent");
    std::fs::write(&torrent_path, &torrent_bytes).unwrap();
    let seed_port = seeder.announce_port().expect("seeder port");
    // The seeder listens on [::] with librqbit dual-stack (IPV6_V6ONLY off).
    // An IPv4 client on 127.0.0.1 must be accepted, including on Windows.
    std::net::TcpStream::connect(("127.0.0.1", seed_port))
        .expect("IPv4 client should reach the dual-stack listen port");

    let data = tmp.path().join("engine");
    let dl = tmp.path().join("downloads");
    std::fs::create_dir_all(&dl).unwrap();
    {
        // privacy mode so the test never touches the public DHT
        let (engine, _) = Engine::start(data.clone(), dl.clone()).await.unwrap();
        let mut s = engine.settings();
        s.privacy_mode = true;
        s.enable_utp = false;
        engine.set_settings(s).unwrap();
        engine.shutdown().await;
    }
    let (engine, mut events) = Engine::start(data.clone(), dl.clone()).await.unwrap();

    // corrupted file is rejected cleanly
    assert!(engine.preview_bytes(bytes::Bytes::from_static(b"not a torrent")).await.is_err());
    assert!(engine.preview_bytes(bytes::Bytes::from_static(b"d4:infod4:name3:abcee")).await.is_err());

    let preview = engine.preview_file(&torrent_path).await.unwrap();
    assert_eq!(preview.name, "pack");
    assert_eq!(preview.file_count, 2);
    assert_eq!(preview.total_bytes, 4 << 20);
    let big_idx = preview.files.iter().find(|f| f.path.ends_with("big.bin")).unwrap().index;

    // only the big file; peer added manually (no DHT/trackers in the test)
    let view = engine
        .add(AddRequest { preview_id: preview.preview_id.clone(), folder: dl.clone(), selected: vec![big_idx], high_priority: vec![], start_paused: true, initial_peers: vec![([127, 0, 0, 1], seed_port).into()] })
        .await
        .unwrap();
    assert!(matches!(view.status, TorrentStatus::Paused | TorrentStatus::Checking));
    engine.resume(view.id).await.unwrap();

    let done = wait_until(60, || engine.list().iter().any(|t| t.id == view.id && t.finished)).await;
    assert!(done, "download did not finish: {:?}", engine.list());
    let out_file = view.output_folder.join("big.bin");
    assert_eq!(std::fs::read(&out_file).unwrap(), std::fs::read(seed_dir.join("big.bin")).unwrap());
    assert!(!view.output_folder.join("small.txt").exists() || std::fs::metadata(view.output_folder.join("small.txt")).unwrap().len() < (1 << 20));

    // completion event
    let ev = tokio::time::timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
    assert!(matches!(ev, EngineEvent::Completed { .. }));

    // restart: torrent and its state come back
    engine.shutdown().await;
    drop(engine);
    let (engine2, _) = Engine::start(data.clone(), dl.clone()).await.unwrap();
    let back = wait_until(20, || engine2.list().iter().any(|t| t.info_hash == view.info_hash && t.finished)).await;
    assert!(back, "torrent not restored after restart: {:?}", engine2.list());
    assert!(engine2.history().iter().any(|h| h.info_hash == view.info_hash && h.completed_at.is_some()));
    let id2 = engine2.list().iter().find(|t| t.info_hash == view.info_hash).unwrap().id;

    // remove without files: data stays
    engine2.remove(id2, false).await.unwrap();
    assert!(out_file.exists());
    assert!(engine2.list().is_empty());

    // add again and remove with files: data is gone
    let p2 = engine2.preview_file(&torrent_path).await.unwrap();
    let v2 = engine2.add(AddRequest { preview_id: p2.preview_id, folder: dl.clone(), selected: vec![], high_priority: vec![], start_paused: true, initial_peers: vec![] }).await.unwrap();
    engine2.remove(v2.id, true).await.unwrap();
    assert!(!out_file.exists());
    engine2.shutdown().await;
    seeder.stop().await;
}
