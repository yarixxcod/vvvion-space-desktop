import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { api, type VpnProfile, type VpnSnapshot, type VpnStatus } from "../api";
import { bytes, speed } from "../format";
import { Icon } from "./Icon";
import "@fontsource-variable/exo-2";
import "@fontsource-variable/wix-madefor-text";
import "@fontsource-variable/jetbrains-mono";
import "./vpn.css";

const empty = { connected: false, selected: "auto", active: null, uptime: 0, error: null };
const tabs = ["Главная", "Серверы", "Соединения", "Настройки"] as const;
const tag = (id: string, index: number) => `n-${id}-${index}`;
const duration = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");

function TrafficChart({ history }: { history: [number, number][] }) {
  const limit = Math.max(1, ...history.flat());
  const points = (key: 0 | 1) => history.map((pair, i) =>
    `${(i + 60 - history.length) * 6},${89 - 80 * pair[key] / limit}`).join(" ");
  return <svg viewBox="0 0 354 90" preserveAspectRatio="none" role="img" aria-label="Скорость загрузки и отдачи за 60 секунд">
    <path d="M0 30H354 M0 60H354 M0 89H354" className="vpn-chart-grid" />
    <polyline points={points(0)} className="vpn-chart-down" />
    <polyline points={points(1)} className="vpn-chart-up" />
  </svg>;
}

function Quota({ profile }: { profile: VpnProfile }) {
  const { total, upload, download, expire } = profile.quota;
  if (!profile.subscription && !total && !expire) return null;
  const used = upload !== null && download !== null ? upload + download : null;
  return <div className="vpn-quota">
    <span>{used !== null ? bytes(used) : "Расход неизвестен"}{total ? ` / ${bytes(total)}` : ""}</span>
    <span>{expire ? `До ${new Date(expire * 1000).toLocaleDateString("ru")}` : "Срок не указан"}</span>
    {total != null && total > 0 && used !== null && <progress aria-label="Расход квоты" value={Math.min(used, total)} max={total} />}
  </div>;
}

export function VpnPanel({ incoming, onIncomingHandled, onStatus }: { incoming: number; onIncomingHandled: () => void; onStatus: (status: VpnStatus) => void }) {
  const [tab, setTab] = useState(0);
  const [status, setStatus] = useState<VpnStatus>(empty);
  const [profiles, setProfiles] = useState<VpnProfile[]>([]);
  const [snapshot, setSnapshot] = useState<VpnSnapshot | null>(null);
  const [history, setHistory] = useState<[number, number][]>([]);
  const [latency, setLatency] = useState<Record<string, number | null>>({});
  const [importing, setImporting] = useState(false);
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState<VpnProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [paused, setPaused] = useState(false);
  const [renaming, setRenaming] = useState<VpnProfile | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [removing, setRemoving] = useState<VpnProfile | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const dialogOpen = importing || renaming !== null || removing !== null;
  const actionInFlight = useRef(false);
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const tabId = useId();

  function update(next: VpnStatus) {
    setStatus(next);
    onStatus(next);
    if (!next.connected) setHistory((old) => old.length ? [] : old);
  }

  async function run(action: () => Promise<void>) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(String(error));
    } finally {
      actionInFlight.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    void api.vpnList().then((items) => active && setProfiles(items)).catch((err) => active && setMessage(String(err)));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    let pending = false;
    async function tick() {
      if (pending || document.hidden || actionInFlight.current) return;
      pending = true;
      try {
        const next = await api.vpnSnapshot(tab === 2 && !paused);
        if (active) {
          update(next.status);
          setSnapshot((old) => tab === 2 && paused && old
            ? { ...next, connections: old.connections }
            : next);
          if (next.status.connected) setHistory((points) => [...points.slice(-59), [next.traffic.down, next.traffic.up]]);
        }
      } catch (error) {
        if (active) setMessage(String(error));
      } finally {
        pending = false;
      }
    }
    void tick();
    const timer = setInterval(tick, 1000);
    return () => { clearInterval(timer); active = false; };
  }, [tab, paused, onStatus]);

  useEffect(() => {
    if (!incoming || busy || actionInFlight.current) return;
    onIncomingHandled();
    setRenaming(null);
    setRemoving(null);
    setImporting(true);
    setDraft("");
    setPreview(null);
    void run(async () => { setPreview(await api.vpnPreview()); });
  }, [incoming, busy]);

  useEffect(() => {
    const dialog = modal.current;
    if (dialogOpen && dialog && !dialog.open) dialog.showModal();
    if (!dialogOpen && dialog?.open) dialog.close();
  }, [dialogOpen]);

  const available = profiles.flatMap((profile) => profile.nodes.flatMap((node, index) =>
    node.supported ? [tag(profile.id, index)] : []));
  const selected = status.selected === "auto" || available.includes(status.selected) ? status.selected : "auto";
  const activeTag = status.active || selected;
  const activeProfile = profiles.find((p) => activeTag.startsWith(`n-${p.id}-`)) ?? profiles[0];
  const activeNode = activeProfile?.nodes.find((_, index) => tag(activeProfile.id, index) === activeTag);
  const traffic = snapshot?.traffic;

  function selectTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    const destination = next[event.key as keyof typeof next];
    if (destination === undefined) return;
    event.preventDefault();
    setTab(destination);
    tabButtons.current[destination]?.focus();
  }

  function checkTags(tags: string[]) {
    void run(async () => {
      for (let offset = 0; offset < tags.length; offset += 8) {
        const results = await api.vpnCheckLatency(tags.slice(offset, offset + 8));
        setLatency((old) => ({ ...old, ...results }));
      }
    });
  }

  function closeDialog() {
    setImporting(false);
    setRenaming(null);
    setRemoving(null);
    setDraft("");
    setPreview(null);
    setMessage("");
  }

  async function confirmImport(connect: boolean) {
    if (!preview) return;
    await run(async () => {
      try {
        setProfiles(await api.vpnImport(preview.id, connect));
        closeDialog();
        setTab(connect ? 0 : 1);
      } catch (error) {
        const current = await api.vpnList();
        setProfiles(current);
        if (current.some((profile) => profile.id === preview.id)) closeDialog();
        throw error;
      }
    });
  }

  return <section className="vpn-panel">
    <div className="vpn-heading">
      <h1>VVVion VPN</h1>
      <button className="btn primary" disabled={busy} onClick={() => { setMessage(""); setImporting(true); }}>
        <Icon name="plus" /> Добавить
      </button>
    </div>
    <div className="vpn-tabs" role="tablist" aria-label="Раздел VPN">
      {tabs.map((name, i) => <button key={name} ref={(element) => { tabButtons.current[i] = element; }}
        role="tab" tabIndex={tab === i ? 0 : -1} id={`${tabId}-tab-${i}`} aria-selected={tab === i}
        aria-controls={`${tabId}-panel`} onKeyDown={(event) => selectTab(event, i)} onClick={() => setTab(i)}>{name}</button>)}
    </div>
    {!dialogOpen && (message || status.error) && <p className="vpn-error" role="alert">{message || status.error}</p>}
    <div role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-tab-${tab}`}>
      {tab === 0 && <div className="vpn-dashboard">
        <section className="vpn-card vpn-connect">
          <button className={`vpn-power ${status.connected ? "is-connected" : ""}`} disabled={busy || (!status.connected && !available.length)}
            aria-label={status.connected ? "Отключить VPN" : "Подключить VPN"}
            onClick={() => void run(async () => update(status.connected ? await api.vpnDisconnect() : await api.vpnConnect(selected)))}>
            <Icon name="power" />
          </button>
          <h2 aria-live="polite">{status.connected ? "Подключено" : "Отключено"}</h2>
          <p>{activeNode?.name || (available.length ? "Автовыбор" : "Добавьте сервер или подписку")}</p>
          {activeNode && <p>{activeNode.kind} · {activeNode.transport.toUpperCase()}</p>}
          {status.connected && <time>{duration(status.uptime)}</time>}
        </section>
        <section className="vpn-card vpn-traffic">
          <h2>Трафик</h2>
          <div className="vpn-rates">
            <div><span>↓ Загрузка</span><strong>{speed(traffic?.down ?? 0)}</strong><small>{bytes(traffic?.download ?? 0)} за сессию</small></div>
            <div><span>↑ Отдача</span><strong>{speed(traffic?.up ?? 0)}</strong><small>{bytes(traffic?.upload ?? 0)} за сессию</small></div>
          </div>
          <TrafficChart history={history} />
          {activeProfile && <Quota profile={activeProfile} />}
        </section>
      </div>}
      {tab === 1 && <div className="vpn-servers">
        <div className="vpn-actions">
          <button className={`btn ${selected === "auto" ? "primary" : ""}`} disabled={busy || !available.length}
            onClick={() => void run(async () => update(await api.vpnSelect("auto")))}>Автовыбор</button>
          <button className="btn" disabled={busy || !available.length} onClick={() => checkTags(available)}>Проверить все</button>
        </div>
        {!profiles.length && <p>Добавьте ссылки на серверы или URL подписки.</p>}
        {profiles.map((profile) => <section className="vpn-card vpn-group" key={profile.id}>
          <div className="vpn-group-title">
            <div><h2>{profile.name}</h2>
              {profile.subscription && <small>Обновлено {new Date(profile.updated * 1000).toLocaleString("ru")}</small>}
            </div>
            <div className="vpn-actions">
              {profile.subscription && <button className="btn" disabled={busy || status.connected}
                onClick={() => void run(async () => { setProfiles(await api.vpnRefresh(profile.id)); setLatency({}); })}>Обновить</button>}
              <button className="btn" disabled={busy} onClick={() => { setMessage(""); setRenameDraft(profile.name); setRenaming(profile); }}>Переименовать</button>
              <button className="btn" disabled={busy || status.connected} onClick={() => { setMessage(""); setRemoving(profile); }}>Удалить</button>
            </div>
          </div>
          <Quota profile={profile} />
          {!profile.nodes.length && <p>В подписке сейчас нет серверов. Проверьте срок действия и квоту.</p>}
          {profile.nodes.map((node, index) => {
            const id = tag(profile.id, index);
            const ping = latency[id];
            return <div className="vpn-node" key={id}>
              <button disabled={!node.supported || busy} className="vpn-node-name" aria-pressed={selected === id}
                onClick={() => void run(async () => update(await api.vpnSelect(id)))}>
                <strong>{node.name}</strong><small>{node.kind} · {node.transport.toUpperCase()}{status.active === id ? " · активен" : ""}</small>
                {node.warning && <small className="vpn-warning">{node.warning}</small>}
              </button>
              {node.supported && <button className="btn vpn-ping" disabled={busy}
                data-ping={ping === undefined ? "" : ping === null || ping >= 400 ? "bad" : ping >= 150 ? "warn" : "good"}
                onClick={() => checkTags([id])}>{ping === undefined ? "Пинг" : ping === null ? "Таймаут" : `${ping} мс`}</button>}
            </div>;
          })}
        </section>)}
      </div>}
      {tab === 2 && <section className="vpn-card vpn-group">
        <div className="vpn-actions">
          <input value={search} placeholder="Найти хост" aria-label="Поиск соединений" onChange={(event) => setSearch(event.target.value)} />
          <button className="btn" aria-pressed={paused} onClick={() => setPaused(!paused)}>{paused ? "Продолжить" : "Пауза"}</button>
        </div>
        {snapshot?.connections.length ? <div className="vpn-table">
          <table><thead><tr><th>Хост</th><th>Маршрут</th><th>Трафик ↓ / ↑</th><th>Время</th><th aria-label="Действие" /></tr></thead>
            <tbody>{snapshot.connections.filter((c) => c.host.toLowerCase().includes(search.toLowerCase())).map((c) => <tr key={c.id}>
              <td>{c.host || "—"}</td><td>{c.rule || c.chains.join(" · ") || "—"}</td>
              <td>{bytes(c.download)} / {bytes(c.upload)}</td>
              <td>{Number.isFinite(Date.parse(c.start)) ? duration(Math.max(0, (Date.now() - Date.parse(c.start)) / 1000 | 0)) : "—"}</td>
              <td><button className="btn" disabled={busy} onClick={() => void run(async () => { await api.vpnCloseConnection(c.id); })}>Закрыть</button></td>
            </tr>)}</tbody></table>
        </div> : <p>Нет активных соединений.</p>}
      </section>}
      {tab === 3 && <section className="vpn-card vpn-group">
        <h2>Системный прокси Windows</h2>
        <p>VPN работает в приложениях, которые используют системный прокси. UDP, системный DNS и трафик приложений со своим прокси могут идти напрямую.</p>
        <button className="btn" disabled={busy} onClick={() => void run(async () => update(await api.vpnDisconnect()))}>Восстановить настройки прокси</button>
        <h2>Ядро и лицензия</h2>
        <p>sing-box 1.14.5 · GPL-3.0-or-later. Лицензия и ссылка на исходный код входят в комплект поставки.</p>
      </section>}
    </div>
    <dialog ref={modal} className="vpn-dialog modal" onCancel={(event) => { event.preventDefault(); if (!busy) closeDialog(); }}>
      {importing && <>
        <h2>Добавить серверы</h2>
        {!preview ? <label>Подписка или ссылки VLESS / Hysteria2
          <textarea value={draft} placeholder="Вставьте URL подписки или ссылки на узлы"
            onChange={(event) => setDraft(event.target.value)} maxLength={2 * 1024 * 1024} spellCheck={false} autoComplete="off" />
        </label> : <>
          <h3>{preview.name}</h3>
          <p>Доступно {preview.nodes.filter((node) => node.supported).length} из {preview.nodes.length} узлов</p>
          {!preview.nodes.length && <p>Проверьте срок действия подписки и остаток трафика.</p>}
          <Quota profile={preview} />
          <ul className="vpn-preview-nodes">{preview.nodes.map((node, i) => <li key={i}>{node.name} · {node.kind}{node.warning ? ` · ${node.warning}` : ""}</li>)}</ul>
        </>}
      </>}
      {renaming && <label>Название профиля<input value={renameDraft} maxLength={100} onChange={(event) => setRenameDraft(event.target.value)} /></label>}
      {removing && <h2>Удалить профиль «{removing.name}»?</h2>}
      {message && <p className="vpn-error" role="alert">{message}</p>}
      {busy && <p role="status">Подождите…</p>}
      <div className="vpn-actions">
        <button className="btn" disabled={busy} onClick={closeDialog}>Отмена</button>
        {importing && !preview && <button className="btn primary" disabled={busy || !draft.trim()} onClick={() =>
          void run(async () => { setPreview(await api.vpnPreview(draft)); setDraft(""); })}>Предпросмотр</button>}
        {preview && <button className="btn" disabled={busy} onClick={() => void confirmImport(false)}>Добавить</button>}
        {preview && <button className="btn primary" disabled={busy || status.connected || !preview.nodes.some((node) => node.supported)}
          onClick={() => void confirmImport(true)}>Добавить и подключить</button>}
        {renaming && <button className="btn primary" disabled={busy || !renameDraft.trim()} onClick={() => void run(async () => {
          setProfiles(await api.vpnRename(renaming.id, renameDraft)); closeDialog();
        })}>Сохранить</button>}
        {removing && <button className="btn primary" disabled={busy} onClick={() => void run(async () => {
          setProfiles(await api.vpnRemove(removing.id)); closeDialog();
        })}>Удалить</button>}
      </div>
    </dialog>
  </section>;
}
