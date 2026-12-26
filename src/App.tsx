import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { api, on, type AppSettings, type EngineSummary, type SiteBars, type MediaState, type WindowInfo, type TorrentPreview, type VpnStatus } from "./api";
import { Sidebar, SITE_SECTIONS, type Panel } from "./components/Sidebar";
import { TorrentsPanel } from "./components/Torrents";
import { DownloadsPanel } from "./components/Downloads";
import { VpnPanel } from "./components/Vpn";
import { SettingsPanel } from "./components/Settings";
import { useUpdateStatus, updateBytes, updateLabel, updatePercent } from "./update-status";
import { useKept } from "./site-state";
import { Toasts, toast } from "./components/Toasts";

function applyTheme(theme: AppSettings["theme"] | undefined, siteTheme: "light" | "dark" | null) {
  const preference = theme === "light" || theme === "dark" ? theme : siteTheme;
  const dark = preference ? preference === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

const TITLES: Record<Exclude<Panel, "site">, string> = { torrents: "Торренты", vpn: "Connect", downloads: "Загрузки", settings: "Настройки" };

export function App() {
  const [vpnConnected, setVpnConnected] = useState(false);
  const [vpnImport, setVpnImport] = useState(0);
  const onVpnStatus = useCallback((status: VpnStatus) => setVpnConnected(status.connected), []);
  const [panel, setPanel] = useState<Panel>("site");
  const [sitePath, setSitePath] = useState("/");
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [siteTheme, setSiteTheme] = useState<"light" | "dark" | null>(null);
  const [summary, setSummary] = useState<EngineSummary | null>(null);
  const [media, setMedia] = useState<MediaState | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const { progress, ready: updateReady } = useUpdateStatus();
  const bars = useKept<SiteBars | null>("site-bars", api.siteBars, null);
  const [compact, setCompact] = useState(false);
  const [updatesRequested, setUpdatesRequested] = useState(0);
  const [incoming, setIncoming] = useState<{ magnet?: string; file?: string; preview?: TorrentPreview; seq: number } | null>(null);
  const seq = useRef(0);
  const fullscreen = useRef(false);

  const show = useCallback((p: Panel) => {
    setPanel(p);
    void api.setMode(p === "site" ? "site" : "native").catch((e) => toast(String(e)));
  }, []);

  const goSite = useCallback((path: string) => {
    setPanel("site");
    setSitePath(path);
    void api.siteGo(path).catch((e) => toast(String(e)));
  }, []);

  // boot
  useEffect(() => {
    api
      .appSettings()
      .then((s) => {
        setSettings(s);
        setSitePath(s.lastPath || "/");
      })
      .catch(() => {});
    const unl: Promise<() => void>[] = [
      on<string>("mode-changed", (m) => {
        if (m === "site") setPanel("site");
      }),
      on<string>("show-panel", (p) => {
        setPanel(p === "updates" ? "settings" : p as Panel);
        if (p === "updates") setUpdatesRequested((count) => count + 1);
      }),
      on<VpnStatus>("vpn-state", onVpnStatus),
      on<void>("vpn-import", () => {
        setPanel("vpn");
        setVpnImport((n) => n + 1);
      }),
      on<string>("site-path", (p) => setSitePath(p)),
      on<"light" | "dark">("site-theme", setSiteTheme),
      on<MediaState>("media-state", setMedia),
      on<string>("open-magnet", (magnet) => {
        setPanel("torrents");
        setIncoming({ magnet, seq: ++seq.current });
      }),
      on<string>("open-torrent-file", (file) => {
        setPanel("torrents");
        setIncoming({ file, seq: ++seq.current });
      }),
      on<TorrentPreview>("torrent-preview", (preview) => {
        setPanel("torrents");
        setIncoming({ preview, seq: ++seq.current });
      }),
      on<string>("toast", (m) => toast(m)),
      on<string>("shortcut", (k) => handleShortcut(k)),
      on<WindowInfo>("window-state", (w) => {
        fullscreen.current = w.fullscreen;
        setCompact(w.compact);
      }),
      on<AppSettings>("settings-changed", setSettings),
      on<string>("engine-error", (e) => toast(`Торрент-движок не запустился: ${e}`)),
    ];
    let active = true;
    void Promise.all(unl)
      .then(async () => {
        if (active) await api.shellReady();
      })
      .catch((e) => {
        if (active) toast(String(e));
      });
    void api.mediaState().then(setMedia).catch(() => {});
    void api.windowState().then((w) => { fullscreen.current = w.fullscreen; setCompact(w.compact); }).catch(() => {});
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      active = false;
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      unl.forEach((p) => void p.then((f) => f()).catch(() => {}));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => applyTheme(settings?.theme, siteTheme);
    update();
    scheme.addEventListener("change", update);
    return () => scheme.removeEventListener("change", update);
  }, [settings?.theme, siteTheme]);

  // The header stands in its own webview: it has to know which panel covers the site.
  useEffect(() => {
    void emitTo("titlebar", "panel", panel === "site" ? "" : TITLES[panel]).catch(() => {});
  }, [panel]);

  // light polling of the aggregated torrent summary for the sidebar badge
  useEffect(() => {
    let alive = true;
    const tick = () =>
      api
        .summary()
        .then((s) => alive && setSummary(s))
        .catch(() => {});
    tick();
    const t = setInterval(tick, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const handleShortcut = useCallback(
    (key: string) => {
      const m = /^Ctrl\+([1-9])$/.exec(key);
      if (m) {
        const s = SITE_SECTIONS[Number(m[1]) - 1];
        if (s) goSite(s.path);
        return;
      }
      if (key === "Ctrl+Shift+T" || key === "Ctrl+T") show("torrents");
      else if (key === "Ctrl+Shift+V") show("vpn");
      else if (key === "Ctrl+Shift+D" || key === "Ctrl+J") show("downloads");
      else if (key === "Ctrl+,") show("settings");
    },
    [goSite, show],
  );

  // keyboard shortcuts when the shell has focus
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "F11" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        void api.windowControl("toggleFullscreen").catch(() => {});
        return;
      }
      // Esc leaves fullscreen first, then closes the native panel
      if (e.key === "Escape" && fullscreen.current && !document.querySelector(".modal")) {
        void api.windowControl("exitFullscreen").catch(() => {});
        return;
      }
      if (e.key === "Escape" && panel !== "site" && !document.querySelector(".modal")) {
        show("site");
        return;
      }
      if (!e.ctrlKey || e.altKey) return;
      let key: string | null = null;
      if (/^Digit[1-9]$/.test(e.code) && !e.shiftKey) key = `Ctrl+${e.code.slice(5)}`;
      else if (e.code === "KeyT") key = e.shiftKey ? "Ctrl+Shift+T" : "Ctrl+T";
      else if (e.code === "KeyV" && e.shiftKey) {
        if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input, textarea"))) return;
        key = "Ctrl+Shift+V";
      }
      else if (e.code === "KeyD" && e.shiftKey) key = "Ctrl+Shift+D";
      else if (e.code === "KeyJ") key = "Ctrl+J";
      else if (e.code === "Comma") key = "Ctrl+,";
      if (key) {
        e.preventDefault();
        handleShortcut(key);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel, handleShortcut, show]);

  const consumeIncoming = useCallback((id: number) => {
    setIncoming((request) => (request?.seq === id ? null : request));
  }, []);

  const autoUpdate = settings?.checkUpdates ?? true;

  return (
    <div className={`app ${panel === "site" ? "mode-site" : "mode-native"} ${compact ? "compact" : ""}`}>
      <Sidebar
        panel={panel}
        sitePath={sitePath}
        bars={bars}
        compact={compact}
        online={online}
        media={media}
        activeTorrents={summary ? summary.downloading : 0}
        onSite={goSite}
        onPanel={show}
        vpnConnected={vpnConnected}
        updateLabel={progress ? updateLabel(progress) : updateReady && "Обновление скачано"}
        onUpdates={() => { setUpdatesRequested((count) => count + 1); show("settings"); }}
      />
      {panel !== "site" && (
        <main className="panel" key={panel}>
          {!online && (
            <div className="banner warn">
              Нет подключения к интернету. Разделы сайта недоступны, загрузки торрентов возобновятся автоматически.
            </div>
          )}
          {panel === "torrents" && <TorrentsPanel incoming={incoming} onIncomingHandled={consumeIncoming} summary={summary} />}
          {panel === "vpn" && <VpnPanel incoming={vpnImport} onIncomingHandled={() => setVpnImport(0)} onStatus={onVpnStatus} onOpenServices={() => goSite("/?place=services&svc=vpn")} />}
          {panel === "downloads" && <DownloadsPanel />}
          {panel === "settings" && <SettingsPanel ready={updateReady} updatesRequested={updatesRequested} downloadActive={!!progress && progress.phase !== "failed"} appSettings={settings} onAppSettings={setSettings} />}
        </main>
      )}
      {progress && panel !== "site" && (
        <div className="update-pill update-download">
          <strong role="status">{updateLabel(progress)} · {progress.version}</strong>
          {progress.phase !== "failed" && (
            <progress aria-label="Загрузка обновления" max={100} value={updatePercent(progress)} />
          )}
          {progress.phase === "downloading" && (
            <small>{updateBytes(progress.downloaded)}{progress.total ? ` из ${updateBytes(progress.total)}` : ""}
              {" · "}{updateBytes(progress.bytesPerSecond)}/с</small>
          )}
          {progress.phase === "failed" && (
            <button className="btn" onClick={() => { setUpdatesRequested((count) => count + 1); show("settings"); }}>К обновлениям</button>
          )}
        </div>
      )}
      {updateReady && !progress && panel !== "site" && panel !== "settings" && (
        <div className="update-pill" role="status">
          <span>
            Обновление {updateReady.version} скачано.
            {autoUpdate && " Установится автоматически, когда приложение будет свёрнуто и свободно."}
          </span>
          <button className="btn primary" onClick={() => void api.installUpdate().catch((e) => toast(String(e)))}>
            Перезапустить
          </button>
        </div>
      )}
      <Toasts />
    </div>
  );
}
