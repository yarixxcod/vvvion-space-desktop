import { LINUX } from "../platform";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { api, on, type VpnAccountState, type VpnAccountStatus, type VpnProfile, type VpnSettings, type VpnSnapshot, type VpnStatus, type VpnUsage } from "../api";
import { bytes, speed } from "../format";
import { Icon } from "./Icon";
import { Group, Item, NumItem, Segmented, ToggleItem } from "./Settings";
import "@fontsource-variable/exo-2";
import "@fontsource-variable/wix-madefor-text";
import "@fontsource-variable/jetbrains-mono";
import "./vpn.css";

const empty = { connected: false, reconnecting: false, selected: "auto", active: null, uptime: 0, error: null, mode: "systemProxy" as const, phase: "off" as const };
const tabs = ["Главная", "Серверы", "Соединения", "Настройки"] as const;
const routingOptions: { value: VpnSettings["routing"]; label: string }[] = [
  { value: "all", label: "Всё" }, { value: "regionalDirect", label: "РФ и КЗ напрямую" },
  { value: "blockedOnly", label: "Только по списку" },
];
const tunDnsHint: Record<VpnSettings["routing"], string> = {
  all: "DNS доменов через VPN идёт по DoH. VVVion Space и прямые исключения используют системный DNS.",
  regionalDirect: "DNS региональных и прямых доменов идёт через системный резолвер. Остальные запросы идут по DoH через VPN.",
  blockedOnly: "DNS доменов из списка блокировок и правил «Через VPN» идёт по DoH через VPN. Остальные запросы идут напрямую.",
};

const captureOptions: { value: VpnSettings["capture"]; label: string }[] = [
  { value: "systemProxy", label: "Системный прокси" },
  { value: "tun", label: "TUN" },
];
const tag = (id: string, index: number) => `n-${id}-${index}`;
const duration = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");

const vpnSpeed = (value: number) => speed(Math.max(0, value));

function smoothSeries(history: [number, number][]): [number, number][] {
  let down = 0;
  let up = 0;
  return history.map(([nextDown, nextUp]) => {
    down = down * 0.55 + nextDown * 0.45;
    up = up * 0.55 + nextUp * 0.45;
    return [down, up];
  });
}

function TrafficChart({ history }: { history: [number, number][] }) {
  const idle = history.length === 0 || history.every(([down, up]) => down <= 0 && up <= 0);
  if (idle) return <p className="vpn-chart-idle">Ждём трафик</p>;
  const smoothed = smoothSeries(history);
  const limit = Math.max(1, ...smoothed.flat());
  const points = (key: 0 | 1) => smoothed.map((pair, i) =>
    `${(i + 60 - smoothed.length) * 6},${89 - 80 * pair[key] / limit}`).join(" ");
  return <svg viewBox="0 0 354 90" preserveAspectRatio="none" role="img" aria-label="Скорость загрузки и отдачи за 60 секунд">
    <path d="M0 30H354 M0 60H354 M0 89H354" className="vpn-chart-grid" />
    <polyline points={points(0)} className="vpn-chart-down" />
    <polyline points={points(1)} className="vpn-chart-up" />
  </svg>;
}

function connectionLabel(status: VpnStatus, busy: boolean, asking: boolean) {
  if (asking || status.phase === "elevating") return "Запрашиваются права…";
  if (status.phase === "denied") return "Отказано в доступе";
  if (status.phase === "unavailable") return "TUN недоступен";
  if (status.reconnecting || status.phase === "reconnecting") return "Переподключение";
  if ((status.error && !status.connected) || status.phase === "error") return "Ошибка";
  if (status.connected || status.phase === "up") return "Подключено";
  if (busy || status.phase === "connecting") return "Подключение…";
  return "Отключено";
}

function modeCopy(status: VpnStatus, capture: VpnSettings["capture"] | undefined) {
  const tun = status.connected ? status.mode === "tun" : capture === "tun";
  if (status.connected && status.mode === "tun") {
    return { name: "Режим: TUN", note: "Весь трафик идёт через VPN. Сайт VVVion остаётся напрямую." };
  }
  if (tun) {
    return {
      name: "Режим: TUN",
      note: `При подключении ${LINUX ? "система запросит пароль" : "Windows запросит права"} администратора. Пока VPN выключен, трафик идёт как обычно.`,
    };
  }
  return {
    name: "Режим: системный прокси",
    note: "Браузеры и программы, которые его используют, идут через VPN. Торренты и остальные приложения могут идти напрямую.",
  };
}

function quotaHeadline(total: number | null, used: number | null, remaining: number | null) {
  if (remaining !== null) return `Осталось ${bytes(remaining)}`;
  if (total === 0) return "Без лимита трафика";
  if (total !== null && total > 0 && used === null) return `Лимит ${bytes(total)} · сервер не сообщает расход`;
  return "Остаток трафика неизвестен";
}

/** Numbers come from the server when it sends them; otherwise the app counts by itself. */
function Quota({ profile, usage, onReset }: { profile: VpnProfile; usage?: VpnUsage; onReset?: (id: string) => void }) {
  const { total, upload, download, expire } = profile.quota;
  const reported = upload !== null && download !== null ? upload + download : null;
  const counted = usage ? usage.upload + usage.download : 0;
  // Some panels always answer "0 used": then what this computer has counted is closer to the truth.
  const local = profile.id !== accountId && (reported === null || (reported === 0 && counted > 0));
  if (local) {
    return <div className="vpn-quota">
      <div className="vpn-quota-title">
        <strong>{counted ? `${bytes(usage!.recent)} за 30 дней` : "Трафика ещё не было"}</strong>
        <span>{[total ? `Лимит ${bytes(total)}` : "", expire ? `до ${new Date(expire * 1000).toLocaleDateString("ru")}` : ""].filter(Boolean).join(" · ")}</span>
      </div>
      {counted > 0 && <div className="vpn-quota-details">
        <span>Всего {bytes(counted)} с {new Date(usage!.since * 1000).toLocaleDateString("ru")}</span>
        <span>↓ {bytes(usage!.download)} · ↑ {bytes(usage!.upload)}</span>
      </div>}
      <div className="vpn-quota-details vpn-quota-local">
        <span>Сервер не сообщает расход, считает приложение на этом компьютере</span>
        {counted > 0 && onReset && <button className="vpn-reset" onClick={() => onReset(profile.id)}>Начать с нуля</button>}
      </div>
    </div>;
  }
  const remaining = reported !== null && total !== null && total > 0 ? Math.max(0, total - reported) : null;
  return <div className="vpn-quota">
    <div className="vpn-quota-title">
      <strong>{quotaHeadline(total, reported, remaining)}</strong>
      <span>{expire ? `До ${new Date(expire * 1000).toLocaleDateString("ru")}` : "Срок не указан"}</span>
    </div>
    {total != null && total > 0 && reported !== null && <progress aria-label="Расход квоты" value={Math.min(reported, total)} max={total} />}
    <div className="vpn-quota-details">
      <span>{reported !== null ? `Использовано ${bytes(reported)}` : "Сервер не передал расход"}</span>
      {total !== null && total > 0 && <span>Лимит {bytes(total)}</span>}
    </div>
  </div>;
}

const accountId = "vvvion-connect";
const accountMessages: Record<VpnAccountState, string> = {
  loading: "Проверяем подписку в вашем аккаунте…",
  ready: "Подписка из вашего аккаунта",
  empty: "В аккаунте пока нет подписки",
  guest: "Войдите на сайт внутри приложения, чтобы подтянуть подписку",
  unavailable: "Не удалось обновить данные подписки",
  blocked: "Доступ по подписке ограничен",
  expired: "Срок подписки истёк",
  exhausted: "Лимит трафика исчерпан",
};

export function VpnPanel({ incoming, onIncomingHandled, onStatus, onOpenServices }: {
  incoming: number; onIncomingHandled: () => void; onStatus: (status: VpnStatus) => void; onOpenServices: () => void;
}) {
  const [tab, setTab] = useState(0);
  const [status, setStatus] = useState<VpnStatus>(empty);
  const [preferences, setPreferences] = useState<VpnSettings | null>(null);
  const [accountState, setAccountState] = useState<VpnAccountState>("loading");
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [manualUrl, setManualUrl] = useState("");
  const [profiles, setProfiles] = useState<VpnProfile[]>([]);
  const [snapshot, setSnapshot] = useState<VpnSnapshot | null>(null);
  const [history, setHistory] = useState<[number, number][]>([]);
  const [diagnosis, setDiagnosis] = useState("");
  const [latency, setLatency] = useState<Record<string, number | null>>({});
  const [importing, setImporting] = useState(false);
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState<VpnProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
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
    void api.vpnSettings().then((settings) => active && setPreferences(settings)).catch((err) => active && setMessage(String(err)));
    const profilesListener = on<VpnProfile[]>("vpn-profiles", (items) => { if (active) { setProfiles(items); setLatency({}); } });
    const accountListener = on<VpnAccountStatus>("vpn-account-state", (status) => {
      if (active) { setAccountState(status.state); setAccountMessage(status.message); }
    });
    const sync = () => { void api.vpnSyncAccount().catch(() => active && setAccountState("unavailable")); };
    void Promise.all([profilesListener, accountListener]).then(async () => {
      const status = await api.vpnAccountStatus();
      if (active) { setAccountState(status.state); setAccountMessage(status.message); sync(); }
    }).catch(() => active && setAccountState("unavailable"));
    const refresh = () => { if (!document.hidden) sync(); };
    const interval = setInterval(refresh, 75_000);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
      for (const listener of [profilesListener, accountListener]) void listener.then((unlisten) => unlisten()).catch(() => {});
    };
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

  const account = profiles.find((profile) => profile.id === accountId);
  const available = profiles.flatMap((profile) => profile.nodes.flatMap((node, index) =>
    node.supported ? [tag(profile.id, index)] : []));
  const selected = status.selected === "auto" || available.includes(status.selected) ? status.selected : "auto";
  const activeTag = status.active || selected;
  const activeProfile = profiles.find((p) => activeTag.startsWith(`n-${p.id}-`)) ?? profiles[0];
  const activeNode = activeProfile?.nodes.find((_, index) => tag(activeProfile.id, index) === activeTag);
  function connectVpn() {
    if (!preferences) return;
    if (preferences.capture === "tun") setAsking(true);
    void run(async () => update(await api.vpnConnect(selected))).finally(() => setAsking(false));
  }

  const mode = modeCopy(status, preferences?.capture);
  const traffic = snapshot?.traffic;

  function setCapture(capture: VpnSettings["capture"]) {
    if (!preferences || capture === preferences.capture || actionInFlight.current) return;
    setAsking(capture === "tun" && (status.connected || status.reconnecting));
    void run(async () => {
      try {
        await api.vpnSetCapture(capture);
      } finally {
        const saved = await api.vpnSettings();
        setPreferences((current) => current && { ...current, capture: saved.capture });
      }
    }).finally(() => setAsking(false));
  }

  function changeSetting<K extends keyof VpnSettings>(key: K, value: VpnSettings[K]) {
    setPreferences((current) => current ? { ...current, [key]: value } : current);
  }

  function selectTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    const destination = next[event.key as keyof typeof next];
    if (destination === undefined) return;
    event.preventDefault();
    setTab(destination);
    tabButtons.current[destination]?.focus();
  }

  function resetUsage(id: string) {
    void run(async () => {
      await api.vpnUsageReset(id);
      setSnapshot((old) => old && { ...old, usage: Object.fromEntries(Object.entries(old.usage).filter(([key]) => key !== id)) });
    });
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
      <div className="vpn-brand"><span className="vpn-brand-icon"><Icon name="shield" /></span><h1>Connect</h1></div>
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
          <button className={`vpn-power ${status.connected ? "is-connected" : ""} ${status.error && !status.connected ? "is-error" : ""}`} disabled={busy || !preferences || (!status.connected && !status.reconnecting && !available.length)}
            aria-label={status.connected || status.reconnecting ? "Отключить VPN" : "Подключить VPN"}
            onClick={() => { status.connected || status.reconnecting ? void run(async () => update(await api.vpnDisconnect())) : connectVpn(); }}>
            <Icon name="power" />
          </button>
          <h2 aria-live="polite">{connectionLabel(status, busy, asking)}</h2>
          <p>{activeNode?.name || (available.length ? "Автовыбор" : "Добавьте сервер или подписку")}</p>
          <p className="vpn-mode-note"><strong>{mode.name}</strong> {mode.note}</p>
          {(status.phase === "denied" || status.phase === "unavailable" || (status.error && !status.connected && !status.reconnecting)) &&
            <button className="btn" disabled={busy || (!available.length && status.phase !== "denied" && status.phase !== "unavailable")} onClick={connectVpn}>Повторить</button>}
          {activeNode && <p>{activeNode.kind} · {activeNode.transport.toUpperCase()}</p>}
          {status.connected && <time>{duration(status.uptime)}</time>}
        </section>
        <section className="vpn-card vpn-traffic">
          <h2>Трафик за сессию</h2>
          <div className="vpn-rates">
            <div><span>↓ Загрузка</span><strong>{vpnSpeed(traffic?.down ?? 0)}</strong><small>{bytes(traffic?.download ?? 0)} за сессию</small></div>
            <div><span>↑ Отдача</span><strong>{vpnSpeed(traffic?.up ?? 0)}</strong><small>{bytes(traffic?.upload ?? 0)} за сессию</small></div>
          </div>
          <TrafficChart history={history} />

        </section>
      </div>}
      {tab === 0 && <section className="vpn-card vpn-plan">
        <div className="vpn-group-title">
          <div><h2>VVVion Connect</h2><small role="status">{accountMessage || accountMessages[accountState] || accountMessages.loading}</small></div>
          <div className="vpn-actions">
            <button className="btn" onClick={() => { void api.vpnSyncAccount().catch(() => setAccountState("unavailable")); }}>Обновить</button>
            {(accountState === "guest" || accountState === "empty" || accountState === "expired" || accountState === "exhausted") &&
              <button className="btn primary" onClick={onOpenServices}>{accountState === "guest" ? "Открыть сайт" : "Открыть сервисы"}</button>}
          </div>
        </div>
        {account && <Quota profile={account} />}
        {accountState === "unavailable" && <form className="vpn-manual" onSubmit={(event) => {
          event.preventDefault();
          const url = manualUrl.trim();
          if (!/^https:\/\/vvvion\.space\/api\/vpn\/[A-Za-z0-9_-]{20,80}$/.test(url)) {
            setMessage("Нужна ссылка вида https://vvvion.space/api/vpn/…");
            return;
          }
          void run(async () => { setPreview(await api.vpnPreview(url)); setImporting(true); setManualUrl(""); });
        }}>
          <label>Ссылка подписки
            <input value={manualUrl} autoComplete="off" spellCheck={false} placeholder="https://vvvion.space/api/vpn/…"
              aria-label="Ссылка подписки VVVion" onChange={(event) => setManualUrl(event.target.value)} />
          </label>
          <button className="btn" type="submit" disabled={busy || !manualUrl.trim()}>Открыть ссылку</button>
        </form>}
      </section>}
      {tab === 0 && activeProfile && activeProfile.id !== accountId && <section className="vpn-card vpn-plan">
        <h2>{activeProfile.name}</h2><Quota profile={activeProfile} usage={snapshot?.usage[activeProfile.id]} onReset={resetUsage} />
      </section>}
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
              {profile.subscription && profile.updated > 0 && <small>Обновлено {new Date(profile.updated * 1000).toLocaleString("ru")}</small>}
            </div>
            {profile.id !== accountId && <div className="vpn-actions">
              {profile.subscription && <button className="btn" disabled={busy || status.connected}
                onClick={() => void run(async () => { setProfiles(await api.vpnRefresh(profile.id)); setLatency({}); })}>Обновить</button>}
              <button className="btn" disabled={busy} onClick={() => { setMessage(""); setRenameDraft(profile.name); setRenaming(profile); }}>Переименовать</button>
              <button className="btn" disabled={busy || status.connected} onClick={() => { setMessage(""); setRemoving(profile); }}>Удалить</button>
            </div>}
          </div>
          <Quota profile={profile} usage={snapshot?.usage[profile.id]} onReset={resetUsage} />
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
              <td>{c.host || "—"}</td><td>{[c.rule, ...c.chains].filter(Boolean).join(" · ") || "—"}</td>
              <td>{bytes(c.download)} / {bytes(c.upload)}</td>
              <td>{Number.isFinite(Date.parse(c.start)) ? duration(Math.max(0, (Date.now() - Date.parse(c.start)) / 1000 | 0)) : "—"}</td>
              <td><button className="btn" disabled={busy} onClick={() => void run(async () => { await api.vpnCloseConnection(c.id); })}>Закрыть</button></td>
            </tr>)}</tbody></table>
        </div> : <p>Нет активных соединений.</p>}
      </section>}
      {tab === 3 && <div className="vpn-settings">
        {preferences && <Group title="Режим захвата">
          <Item label="Что идёт через VPN" hint={preferences.capture === "tun"
            ? "Весь трафик приложений, включая UDP и торренты. " + (LINUX ? "Система запросит пароль администратора." : "Windows запросит права администратора на одну сессию.") + " Режим сохраняется сразу. Запрос прав появляется при подключении. VirtualBox может потерять сеть, пока TUN включён. Входящие подключения к торрентам через VPN обычно недоступны. Сайт VVVion остаётся напрямую."
            : "По умолчанию. Браузеры и программы, которые используют системный прокси. Торренты и остальные приложения могут идти напрямую. Входящие подключения торрентов через VPN недоступны. Права администратора не нужны."}>
            {(ids) => <Segmented value={preferences.capture} options={captureOptions} labelledBy={ids.label}
              onChange={setCapture} disabled={busy} />}
          </Item>
        </Group>}
        <Group title="Системный прокси">
          <Item label="Восстановление прокси" hint="Возвращает прежние настройки, если текущий прокси всё ещё тот, что назначил VPN.">
            {() => <button className="m3-btn tonal" disabled={busy} onClick={() => void run(async () => update(await api.vpnDisconnect()))}>
              Восстановить настройки
            </button>}
          </Item>
        </Group>
        {preferences && <>
        <fieldset disabled={status.connected || status.reconnecting || busy} className="vpn-settings-fields">
          <Group title="Подключение">
            <ToggleItem label="Подключаться при запуске" checked={preferences.autoconnect} onChange={(value) => changeSetting("autoconnect", value)} />
            <ToggleItem label="Переподключаться при завершении ядра" checked={preferences.reconnect} onChange={(value) => changeSetting("reconnect", value)} />
            <NumItem label="Интервал автовыбора" value={preferences.urltestMinutes} min={1} max={120} suffix="мин"
              onChange={(value) => changeSetting("urltestMinutes", value)} />
            <ToggleItem label="Фрагментация записей TLS" hint="Применяется к VLESS с TLS. Меняет порядок отправки частей рукопожатия."
              checked={preferences.fragment} onChange={(value) => changeSetting("fragment", value)} />
          </Group>
          <Group title="Маршрутизация">
            <Item label="Режим" hint={preferences.capture === "tun" ? tunDnsHint[preferences.routing] : undefined}>
              {(ids) => <Segmented value={preferences.routing} options={routingOptions} labelledBy={ids.label}
                onChange={(value) => changeSetting("routing", value)} />}
            </Item>
            <div className="vpn-rule-fields">
              {([["direct", "Напрямую"], ["proxy", "Через VPN"], ["block", "Заблокировать"]] as const).map(([key, label]) =>
                <label key={key}>{label}
                  <textarea value={preferences[key]} maxLength={16384} placeholder="Домен или IP/CIDR"
                    spellCheck={false} onChange={(event) => changeSetting(key, event.target.value)} />
                </label>)}
            </div>
            <Item label="DNS-over-HTTPS" hint={preferences.capture === "tun"
              ? "По умолчанию используется Cloudflare (1.1.1.1). Имя VPN-узла и имя заданного DoH-сервера разрешаются системным DNS."
              : "Пустое поле использует системный DNS. Адрес VPN-узла всегда разрешается напрямую."}>
              {(ids) => <input type="url" aria-labelledby={ids.label} value={preferences.doh} placeholder={preferences.capture === "tun" ? "https://1.1.1.1/dns-query" : "https://…/dns-query"}
                maxLength={2048} onChange={(event) => changeSetting("doh", event.target.value)} />}
            </Item>
          </Group>
          <Group title="Hysteria2" note="0 сохраняет настройки скорости из ссылки. Без заданных значений ядро использует BBR.">
            <NumItem label="Скорость загрузки" value={preferences.downMbps} min={0} max={100000} suffix="Мбит/с"
              onChange={(value) => changeSetting("downMbps", value)} />
            <NumItem label="Скорость отдачи" value={preferences.upMbps} min={0} max={100000} suffix="Мбит/с"
              onChange={(value) => changeSetting("upMbps", value)} />
          </Group>
        </fieldset>
        <button className="btn primary" disabled={busy} onClick={() => void run(async () => {
          await api.vpnSaveSettings(preferences);
          setMessage("");
        })}>Сохранить настройки</button>
        </>}
        {status.connected && <p>Маршрутизацию и лимиты можно менять только при отключённом VPN. Смена режима переподключает VPN.</p>}
        <Group title="Диагностика">
          <Item label="Проверка выбранного сервера" hint="Сайт VVVion всегда идёт напрямую. Проверка: TCP для VLESS, запрос через узел, DNS-over-HTTPS и загрузка 100 КиБ.">
            {() => <button className="m3-btn tonal" disabled={busy || !available.length} onClick={() => void run(async () => {
              setDiagnosis("");
              const result = await api.vpnDiagnostics(activeTag === "auto" || !available.includes(activeTag) ? available[0] : activeTag);
              const lines = [
                ...(result.wininet ? [result.wininet] : []),
                "Маршрут ядра для vvvion.space: напрямую",
                `TCP: ${result.tcp === null ? "UDP-узел" : result.tcp ? "доступен" : "нет ответа"}`,
                `Запрос через узел: ${result.latency === null ? "нет ответа" : `${result.latency} мс`}`,
                `DoH через узел: ${result.dns ? "ответ получен" : "нет ответа"}`,
                `Загрузка: ${bytes(result.received)} из 100 КиБ`,
              ];
              if (result.received >= 15 * 1024 && result.received < 100 * 1024) lines.push("Передача остановилась до конца теста. Попробуйте другой узел.");
              setDiagnosis(lines.join("\n"));
            })}>Проверить</button>}
          </Item>
          {diagnosis && <div className="vpn-diagnosis">
            <pre aria-live="polite">{diagnosis}</pre>
            <button className="m3-btn tonal" onClick={() => void run(async () => { await navigator.clipboard.writeText(diagnosis); })}>Скопировать</button>
          </div>}
        </Group>
        <Group title="Ядро и лицензия">
          <Item label="sing-box 1.14.5" hint="GPL-3.0-or-later. Текст лицензии и ссылка на исходный код входят в комплект." />
        </Group>
      </div>}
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
