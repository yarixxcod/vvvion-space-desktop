import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { api, type EngineSummary, type HistoryEntry, type TorrentPreview, type TorrentView } from "../api";
import { bytes, date, eta, speed, STATUS_LABEL } from "../format";
import { Icon } from "./Icon";
import { AddDialog } from "./AddDialog";
import { DetailsDrawer } from "./TorrentDetails";
import { Confirm } from "./Confirm";
import { toast } from "./Toasts";

type Tab = "active" | "done" | "history";

function Ring({ value, status }: { value: number; status: string }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`ring st-${status}`} width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">
      <circle cx="23" cy="23" r={r} className="ring-bg" />
      <circle cx="23" cy="23" r={r} className="ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - value)} />
      <text x="23" y="27" textAnchor="middle">
        {Math.floor(value * 100)}
      </text>
    </svg>
  );
}

function Sparkline({ data }: { data: number[] }) {
  const max = Math.max(1, ...data);
  const pts = data.map((v, i) => `${(i / Math.max(1, data.length - 1)) * 160},${38 - (v / max) * 34}`).join(" ");
  return (
    <svg className="spark" width="160" height="40" viewBox="0 0 160 40" aria-label="График скорости загрузки">
      <polyline points={pts} />
    </svg>
  );
}

export function TorrentsPanel({
  incoming,
  onIncomingHandled,
  summary,
}: {
  incoming: { magnet?: string; file?: string; preview?: TorrentPreview; seq: number } | null;
  onIncomingHandled: (id: number) => void;
  summary: EngineSummary | null;
}) {
  const [list, setList] = useState<TorrentView[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [tab, setTab] = useState<Tab>("active");
  const [compact, setCompact] = useState(() => localStorage.getItem("vv.torrents.compact") === "1");
  const [magnet, setMagnet] = useState("");
  const [preview, setPreview] = useState<TorrentPreview | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [details, setDetails] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<{ id: number; name: string; files: boolean } | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [engineReady, setEngineReady] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const speeds = useRef<number[]>(Array(40).fill(0));
  const [, force] = useState(0);
  const handled = useRef(0);

  const refresh = useCallback(() => {
    api
      .list()
      .then((l) => {
        setList(l);
        setEngineError(null);
        setEngineReady(true);
        const total = l.reduce((a, t) => a + t.downloadBps, 0);
        speeds.current = [...speeds.current.slice(1), total];
        force((x) => x + 1);
      })
      .catch((e) => setEngineError(String(e)));
  }, []);

  // aggregated state once per second (the engine is never polled per event)
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 1000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (tab === "history") void api.history().then(setHistory).catch(() => {});
  }, [tab, list.length]);

  const openMagnet = useCallback(async (m: string) => {
    const link = m.trim();
    if (!link.toLowerCase().startsWith("magnet:?")) {
      toast("Это не magnet-ссылка");
      return;
    }
    setResolving(link);
    try {
      setPreview(await api.previewMagnet(link));
      setMagnet("");
    } catch (e) {
      toast(String(e));
    } finally {
      setResolving(null);
    }
  }, []);

  const openFile = useCallback(async (path: string) => {
    try {
      setPreview(await api.previewFile(path));
    } catch (e) {
      toast(String(e));
    }
  }, []);

  const pickFile = useCallback(async () => {
    try {
      const p = await api.pickTorrent();
      if (p) setPreview(p);
    } catch (e) {
      toast(String(e));
    }
  }, []);

  // opened from Windows / the site
  useEffect(() => {
    if (!incoming || incoming.seq === handled.current || (!incoming.preview && !engineReady)) return;
    handled.current = incoming.seq;
    onIncomingHandled(incoming.seq);
    if (incoming.preview) setPreview(incoming.preview);
    else if (incoming.magnet) void openMagnet(incoming.magnet);
    else if (incoming.file) void openFile(incoming.file);
  }, [engineReady, incoming, onIncomingHandled, openMagnet, openFile]);

  // drag & drop .torrent files onto the panel
  useEffect(() => {
    const un = getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload;
      if (p.type === "enter" || p.type === "over") setDragOver(true);
      else if (p.type === "leave") setDragOver(false);
      else if (p.type === "drop") {
        setDragOver(false);
        const file = p.paths.find((x) => x.toLowerCase().endsWith(".torrent"));
        if (file) void openFile(file);
        else if (p.paths.length) toast("Перетащите файл .torrent");
      }
    });
    return () => void un.then((f) => f());
  }, [openFile]);

  // keyboard: Ctrl+O, Ctrl+V (magnet), Space, Delete
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input,textarea,select");
      if (document.querySelector(".modal")) return;
      if (e.ctrlKey && e.code === "KeyO") {
        e.preventDefault();
        void pickFile();
      } else if (e.ctrlKey && e.code === "KeyV" && !typing) {
        e.preventDefault();
        void navigator.clipboard
          .readText()
          .then((t) => (t.trim().toLowerCase().startsWith("magnet:") ? openMagnet(t) : toast("В буфере обмена нет magnet-ссылки")))
          .catch(() => toast("Нет доступа к буферу обмена — вставьте ссылку в поле"));
      } else if (!typing && selected != null) {
        const t = list.find((x) => x.id === selected);
        if (!t) return;
        if (e.code === "Space") {
          e.preventDefault();
          void (t.status === "paused" || t.status === "completed" ? api.resume(t.id) : api.pause(t.id)).then(refresh);
        } else if (e.code === "Delete") {
          e.preventDefault();
          setConfirm({ id: t.id, name: t.name, files: e.shiftKey });
        } else if (e.code === "Enter") setDetails(t.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [list, selected, pickFile, openMagnet, refresh]);

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, []);

  const active = useMemo(() => list.filter((t) => !t.finished || t.status === "seeding" || t.status === "checking"), [list]);
  const done = useMemo(() => list.filter((t) => t.finished), [list]);
  const shown = tab === "active" ? active : done;

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast(String(e));
    }
    refresh();
  };

  const totalDown = list.reduce((a, t) => a + t.downloadBps, 0);
  const totalUp = list.reduce((a, t) => a + t.uploadBps, 0);

  return (
    <div className={`torrents ${dragOver ? "drag" : ""}`}>
      <header className="panel-head">
        <div>
          <h1>VVVion Torrents</h1>
          <p className="muted small">
            ↓ {speed(totalDown)} · ↑ {speed(totalUp)}
            {summary && summary.scheduleActive && " · действует расписание скорости"}
            {summary && !summary.dhtEnabled && " · DHT выключен (приватный режим)"}
          </p>
        </div>
        <Sparkline data={speeds.current} />
        <div className="head-actions">
          <button className="btn" onClick={() => void pickFile()} title="Открыть .torrent (Ctrl+O)">
            <Icon name="file" size={16} /> Открыть .torrent
          </button>
          <button
            className="icon-btn"
            title={compact ? "Подробный вид" : "Компактный вид"}
            onClick={() => {
              setCompact(!compact);
              localStorage.setItem("vv.torrents.compact", compact ? "0" : "1");
            }}
          >
            <Icon name={compact ? "cards" : "grid"} />
          </button>
        </div>
      </header>

      <form
        className="magnet-row"
        onSubmit={(e) => {
          e.preventDefault();
          void openMagnet(magnet);
        }}
      >
        <Icon name="magnet" size={18} />
        <input
          value={magnet}
          onChange={(e) => setMagnet(e.target.value)}
          placeholder="Вставьте magnet-ссылку и нажмите Enter (или Ctrl+V в любом месте панели)"
          spellCheck={false}
          aria-label="magnet-ссылка"
        />
        <button className="btn primary" disabled={!magnet.trim() || !!resolving}>
          {resolving ? "Метаданные…" : "Добавить"}
        </button>
      </form>
      {resolving && (
        <div className="banner">
          <span className="spinner" /> Получение метаданных из сети… Это может занять до 2 минут.
        </div>
      )}
      {engineError && <div className="banner warn">{engineError}</div>}

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "active"} className={tab === "active" ? "on" : ""} onClick={() => setTab("active")}>
          Активные <i>{active.length}</i>
        </button>
        <button role="tab" aria-selected={tab === "done"} className={tab === "done" ? "on" : ""} onClick={() => setTab("done")}>
          Завершённые <i>{done.length}</i>
        </button>
        <button role="tab" aria-selected={tab === "history"} className={tab === "history" ? "on" : ""} onClick={() => setTab("history")}>
          История
        </button>
      </div>

      {tab !== "history" && shown.length === 0 && (
        <div className="empty">
          <Icon name="torrent" size={40} />
          <p>{tab === "active" ? "Нет активных загрузок" : "Завершённых загрузок пока нет"}</p>
          <p className="muted small">Вставьте magnet-ссылку, откройте или перетащите сюда файл .torrent.</p>
          <p className="muted small">Обычный BitTorrent показывает ваш IP-адрес участникам раздачи — приложение не обеспечивает анонимность.</p>
        </div>
      )}

      {tab !== "history" && (
        <div className={`cards ${compact ? "compact" : ""}`}>
          {shown.map((t) => (
            <article
              key={t.id}
              className={`card st-${t.status} ${selected === t.id ? "sel" : ""}`}
              onClick={() => setSelected(t.id)}
              onDoubleClick={() => setDetails(t.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setSelected(t.id);
                setMenu({ id: t.id, x: e.clientX, y: e.clientY });
              }}
              tabIndex={0}
            >
              {!compact && <Ring value={t.progress} status={t.status} />}
              <div className="card-main">
                <div className="card-title">
                  <span className="name" title={t.name}>
                    {t.name}
                  </span>
                  <span className={`pill st-${t.status}`}>{STATUS_LABEL[t.status]}</span>
                  {t.private && <span className="pill">приватный</span>}
                </div>
                <div className="bar" aria-label={`${Math.floor(t.progress * 100)}%`}>
                  <span style={{ width: `${(t.progress * 100).toFixed(2)}%` }} />
                </div>
                <div className="meta">
                  <span>
                    {bytes(t.downloadedBytes)} / {bytes(t.totalBytes)}
                  </span>
                  <span>↓ {speed(t.downloadBps)}</span>
                  <span>↑ {speed(t.uploadBps)}</span>
                  {!compact && (
                    <>
                      <span>
                        сиды {t.seeds} · пиры {t.peers}
                      </span>
                      <span>отдано {bytes(t.uploadedBytes)}</span>
                      <span>рейтинг {t.ratio.toFixed(2)}</span>
                    </>
                  )}
                  {t.status === "downloading" && <span>осталось {eta(t.etaSecs)}</span>}
                </div>
                {t.error && <div className="err small">{t.error}</div>}
              </div>
              <div className="card-actions">
                {t.status === "paused" || t.status === "completed" || t.status === "error" ? (
                  <button className="icon-btn" title={t.finished ? "Раздавать" : "Продолжить"} onClick={(e) => (e.stopPropagation(), void act(() => api.resume(t.id)))}>
                    <Icon name="resume" size={18} />
                  </button>
                ) : (
                  <button className="icon-btn" title="Пауза" onClick={(e) => (e.stopPropagation(), void act(() => api.pause(t.id)))}>
                    <Icon name="pause" size={18} />
                  </button>
                )}
                <button className="icon-btn" title="Открыть папку" onClick={(e) => (e.stopPropagation(), void act(() => api.openFolder(t.id)))}>
                  <Icon name="folder" size={18} />
                </button>
                <button
                  className="icon-btn"
                  title="Ещё"
                  onClick={(e) => {
                    e.stopPropagation();
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setSelected(t.id);
                    setMenu({ id: t.id, x: r.left - 180, y: r.bottom });
                  }}
                >
                  <Icon name="more" size={18} />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {tab === "history" && (
        <div className="history">
          {history.length === 0 && <p className="muted">История пуста.</p>}
          {history.map((h) => (
            <div key={`${h.infoHash}-${h.addedAt}`} className="hist-row">
              <span className="name" title={h.folder}>
                {h.name}
              </span>
              <span className="muted small">{bytes(h.totalBytes)}</span>
              <span className="muted small">добавлен {date(h.addedAt)}</span>
              <span className="muted small">{h.completedAt ? `готов ${date(h.completedAt)}` : "не завершён"}</span>
              <span className="muted small">{h.removedAt ? "удалён из списка" : "в списке"}</span>
            </div>
          ))}
          {history.length > 0 && (
            <button className="btn" onClick={() => void api.clearHistory().then(() => api.history().then(setHistory))}>
              Очистить историю удалённых
            </button>
          )}
        </div>
      )}

      {menu &&
        (() => {
          const t = list.find((x) => x.id === menu.id);
          if (!t) return null;
          return (
            <div className="ctx" style={{ left: Math.max(8, menu.x), top: menu.y }} onClick={(e) => e.stopPropagation()} role="menu">
              <button onClick={() => (setMenu(null), setDetails(t.id))}>Подробности и файлы</button>
              <button onClick={() => (setMenu(null), void act(() => api.openFolder(t.id)))}>Открыть папку</button>
              <button onClick={() => (setMenu(null), void act(() => api.recheck(t.id)))}>Проверить файлы</button>
              <hr />
              <button onClick={() => (setMenu(null), void act(() => api.move(t.id, "top")))}>В начало очереди</button>
              <button onClick={() => (setMenu(null), void act(() => api.move(t.id, "up")))}>Выше в очереди</button>
              <button onClick={() => (setMenu(null), void act(() => api.move(t.id, "down")))}>Ниже в очереди</button>
              {t.finished && (
                <button onClick={() => (setMenu(null), void act(() => api.setSeeding(t.id, t.status !== "seeding")))}>
                  {t.status === "seeding" ? "Остановить раздачу" : "Раздавать"}
                </button>
              )}
              <button onClick={() => (setMenu(null), void navigator.clipboard.writeText(`magnet:?xt=urn:btih:${t.infoHash}`).then(() => toast("magnet-ссылка скопирована")))}>
                Копировать magnet
              </button>
              <hr />
              <button onClick={() => (setMenu(null), setConfirm({ id: t.id, name: t.name, files: false }))}>Удалить из списка</button>
              <button className="danger" onClick={() => (setMenu(null), setConfirm({ id: t.id, name: t.name, files: true }))}>
                Удалить вместе с файлами…
              </button>
            </div>
          );
        })()}

      {preview && <AddDialog preview={preview} onClose={() => setPreview(null)} onAdded={() => (setPreview(null), setTab("active"), refresh())} />}
      {details != null && <DetailsDrawer id={details} onClose={() => setDetails(null)} />}
      {confirm && (
        <Confirm
          title={confirm.files ? "Удалить торрент и файлы?" : "Удалить торрент из списка?"}
          danger={confirm.files}
          text={
            confirm.files
              ? `«${confirm.name}» будет удалён из списка, а скачанные файлы — с диска. Это действие нельзя отменить.`
              : `«${confirm.name}» будет удалён из списка. Скачанные файлы останутся на диске.`
          }
          requireType={confirm.files ? "удалить" : undefined}
          confirmLabel={confirm.files ? "Удалить файлы" : "Удалить"}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const c = confirm;
            setConfirm(null);
            void act(() => api.remove(c.id, c.files, c.files));
          }}
        />
      )}
      {dragOver && <div className="drop-hint">Отпустите файл .torrent, чтобы добавить</div>}
    </div>
  );
}
