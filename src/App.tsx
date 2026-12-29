import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { api, on, type AppSettings, type EngineSummary, type SiteBars, type MediaState, type WindowInfo, type TorrentPreview, type VpnStatus } from "./api";
import { DownloadsPanel } from "./components/Downloads";
import { NUMBERED, Sidebar } from "./components/Sidebar";
import { SettingsPanel } from "./components/Settings";
import { Toasts, toast } from "./components/Toasts";
import { TorrentsPanel } from "./components/Torrents";
import { VpnPanel } from "./components/Vpn";
import { AccountSection, signOut, type Account } from "./native/account";
import { AiSection } from "./native/ai";
import { aiAccount, fresh } from "./native/ai-store";
import { FeedSection } from "./native/feed";
import { FileView, type OpenFile } from "./native/file-view";
import { Asker, Button, closeTop, Empty, fail, Guard, Icon, Sheet } from "./native/kit";
import { Login } from "./native/login";
import { BankSection, ShopSection } from "./native/money";
import { PeopleSection } from "./native/people";
import { asPage, PageFrame } from "./native/rich";
import { fromSite, same, TITLES, type Route, type Section } from "./native/route";
import { SearchSection } from "./native/search";
import { ServicesSection } from "./native/services";
import { StorageSection } from "./native/storage";
import { StudioSection } from "./native/studio";
import { VionSection } from "./native/vion";
import { VoiceSection } from "./native/voice";
import { forgetAll, useLoad } from "./native/wire";
import { WorksSection } from "./native/works";
import { LINUX } from "./platform";
import { useKept } from "./site-state";
import { useUpdateStatus, updateBytes, updateLabel, updatePercent } from "./update-status";

function applyTheme(theme: AppSettings["theme"] | undefined, siteTheme: "light" | "dark" | null) {
  const preference = theme === "light" || theme === "dark" ? theme : siteTheme;
  const dark = preference ? preference === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
interface Session { signedIn: boolean; who: string }
interface Notice { title: string; body: string; path: string | null }
/** These sections are laid out to the edges and scroll inside themselves. */
const FULL = new Set<Section>(["ai", "chat", "vion"]);
/** Without an account they have nothing to show. */
const OWN = new Set<Section>(["projects", "studio", "voice", "chat", "feed", "storage", "bank", "vion", "account"]);
const LOCAL = new Set<Section>(["torrents", "vpn", "downloads", "settings"]);
const lastRoute = (): Route => { try { const kept = JSON.parse(localStorage.getItem("vv.route") ?? "null") as Route | null; if (kept && kept.at in TITLES && !["site", "login", "search"].includes(kept.at)) return { at: kept.at, sub: kept.sub }; } catch { /* the first section is the chat */ } return { at: "ai" }; };

export function App() {
  const [vpnConnected, setVpnConnected] = useState(false), [vpnImport, setVpnImport] = useState(0);
  const onVpnStatus = useCallback((status: VpnStatus) => setVpnConnected(status.connected), []);
  const [route, setRoute] = useState<Route>(lastRoute), [turn, setTurn] = useState(0), [sitePath, setSitePath] = useState("/");
  const [settings, setSettings] = useState<AppSettings | null>(null), [siteTheme, setSiteTheme] = useState<"light" | "dark" | null>(null), [summary, setSummary] = useState<EngineSummary | null>(null), [media, setMedia] = useState<MediaState | null>(null), [online, setOnline] = useState(navigator.onLine);
  const [session, setSession] = useState<Session | null>(null), [notice, setNotice] = useState<Notice | null>(null), [file, setFile] = useState<OpenFile | null>(null), [page, setPage] = useState<{ title: string; html: string } | null>(null), [focus, setFocus] = useState(0);
  const { progress, ready: updateReady } = useUpdateStatus();
  const bars = useKept<SiteBars | null>("site-bars", api.siteBars, null);
  const [compact, setCompact] = useState(false), [updatesRequested, setUpdatesRequested] = useState(0), [incoming, setIncoming] = useState<{ magnet?: string; file?: string; preview?: TorrentPreview; seq: number } | null>(null);
  const seq = useRef(0), fullscreen = useRef(false), now = useRef(route), past = useRef<Route[]>([]), who = useRef<string | null>(null);
  now.current = route;
  const account = useLoad<Account>(session?.signedIn ? "/account" : null).data?.person;

  const show = useCallback((next: Route) => {
    setRoute(next);
    if (next.at === "site") { if (next.q) { setSitePath(next.q); void api.siteGo(next.q).catch(fail); } else void api.setMode("site").catch(fail); }
    else { localStorage.setItem("vv.route", JSON.stringify(next)); void api.setMode("native").catch(fail); }
  }, []);
  const go = useCallback((next: Route) => {
    if (same(now.current, next)) { if (next.at === "site" && next.q) show(next); return; }
    past.current = [...past.current, now.current].slice(-40);
    show(next);
  }, [show]);
  const back = useCallback(() => {
    if (closeTop()) return;
    const last = past.current.pop();
    if (last) show(last); else if (now.current.sub || now.current.id) show({ at: now.current.at }); else if (now.current.at !== "ai") show({ at: "ai" });
  }, [show]);
  const openPath = useCallback((path: string) => go(fromSite(path) ?? { at: "site", q: path }), [go]);
  const leaveSite = useCallback(() => { const last = [...past.current].reverse().find((one) => one.at !== "site"); past.current = []; show(last ?? { at: "ai" }); }, [show]);
  const settle = useCallback((next: Session) => {
    setSession(next);
    if (who.current === next.who) return;
    const first = who.current === null;
    who.current = next.who;
    if (!first) forgetAll();
    aiAccount(next.signedIn);
    if (!first) setTurn((n) => n + 1);
    if (next.signedIn && now.current.at === "login") show(past.current.pop() ?? { at: "ai" });
  }, [show]);

  const handleShortcut = useCallback((key: string) => {
    const m = /^Ctrl\+([1-9])$/.exec(key);
    if (m) { const entry = NUMBERED[Number(m[1]) - 1]; if (entry) go(entry.to); }
    else if (key === "Ctrl+Shift+T" || key === "Ctrl+T") go({ at: "torrents" });
    else if (key === "Ctrl+Shift+V") go({ at: "vpn" });
    else if (key === "Ctrl+Shift+D" || key === "Ctrl+J") go({ at: "downloads" });
    else if (key === "Ctrl+,") go({ at: "settings" });
    else if (key === "Ctrl+K") go({ at: "search" });
    else if (key === "Ctrl+N") { fresh(); go({ at: "ai" }); setFocus((n) => n + 1); }
  }, [go]);

  // boot
  useEffect(() => {
    if (LINUX) document.documentElement.dataset.system = "linux";
    api.appSettings().then(setSettings).catch(() => {});
    if (now.current.at !== "site") void api.setMode("native").catch(() => {});
    void invoke<Session>("wire_session").then(settle).catch(() => settle({ signedIn: false, who: "" }));
    // The site page answers for the account a little later than the window opens.
    const again = [1500, 5000].map((ms) => setTimeout(() => void invoke<Session>("wire_session").then(settle).catch(() => {}), ms));
    const torrent = (next: Omit<NonNullable<typeof incoming>, "seq">) => { go({ at: "torrents" }); setIncoming({ ...next, seq: ++seq.current }); };
    const unl: Promise<() => void>[] = [
      on<string>("mode-changed", (mode) => { if (mode === "site" && now.current.at !== "site") { past.current = [...past.current, now.current]; setRoute({ at: "site" }); } else if (mode === "native" && now.current.at === "site") leaveSite(); }),
      on<string>("show-panel", (panel) => { go({ at: (panel === "updates" ? "settings" : panel) as Section }); if (panel === "updates") setUpdatesRequested((n) => n + 1); }),
      on<string>("open-path", openPath),
      on<string>("header", (action) => { if (action === "back") back(); else if (action === "leave") leaveSite(); else if (action === "reload") setTurn((n) => n + 1); else if (action === "search") go({ at: "search" }); else if (action === "account") go({ at: who.current ? "account" : "login" }); }),
      on<void>("ask", () => { fresh(); go({ at: "ai" }); setFocus((n) => n + 1); }),
      on<Notice>("site-notice", (next) => { if (!(next.path && same(fromSite(next.path) ?? { at: "site" }, now.current))) setNotice(next); }),
      on<Session>("wire-session", settle),
      on<VpnStatus>("vpn-state", onVpnStatus),
      on<void>("vpn-import", () => { go({ at: "vpn" }); setVpnImport((n) => n + 1); }),
      on<string>("site-path", setSitePath),
      on<"light" | "dark">("site-theme", setSiteTheme),
      on<MediaState>("media-state", setMedia),
      on<string>("open-magnet", (magnet) => torrent({ magnet })),
      on<string>("open-torrent-file", (name) => torrent({ file: name })),
      on<TorrentPreview>("torrent-preview", (preview) => torrent({ preview })),
      on<string>("toast", (m) => toast(m)),
      on<string>("shortcut", (k) => handleShortcut(k)),
      on<WindowInfo>("window-state", (w) => { fullscreen.current = w.fullscreen; setCompact(w.compact); }),
      on<AppSettings>("settings-changed", setSettings),
      on<string>("engine-error", (e) => toast(`Торрент-движок не запустился: ${e}`)),
    ];
    let active = true;
    void Promise.all(unl).then(async () => { if (active) await api.shellReady(); }).catch((e) => { if (active) toast(String(e)); });
    void api.mediaState().then(setMedia).catch(() => {});
    void api.windowState().then((w) => { fullscreen.current = w.fullscreen; setCompact(w.compact); }).catch(() => {});
    const goOnline = () => setOnline(true), goOffline = () => setOnline(false), link = (event: Event) => openPath((event as CustomEvent<string>).detail), look = (event: Event) => setFile((event as CustomEvent<OpenFile>).detail), view = (event: Event) => setPage((event as CustomEvent<{ title: string; html: string }>).detail);
    window.addEventListener("online", goOnline); window.addEventListener("offline", goOffline); window.addEventListener("vv-open", link); window.addEventListener("vv-file", look); window.addEventListener("vv-page", view);
    return () => {
      active = false;
      again.forEach(clearTimeout);
      window.removeEventListener("online", goOnline); window.removeEventListener("offline", goOffline); window.removeEventListener("vv-open", link); window.removeEventListener("vv-file", look); window.removeEventListener("vv-page", view);
      unl.forEach((p) => void p.then((f) => f()).catch(() => {}));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: dark)"), update = () => applyTheme(settings?.theme, siteTheme);
    update();
    scheme.addEventListener("change", update);
    return () => scheme.removeEventListener("change", update);
  }, [settings?.theme, siteTheme]);

  // The header stands in its own webview: it has to know what is open here and whose account this is.
  const title = TITLES[route.at], me = account ? { name: account.name, image: account.image } : null;
  useEffect(() => {
    const tell = () => { void emitTo("titlebar", "panel", title).catch(() => {}); void emitTo("titlebar", "me", session?.signedIn ? me : null).catch(() => {}); };
    tell();
    const un = on<void>("titlebar-ready", tell);
    return () => { void un.then((f) => f()); };
  }, [title, me?.name, me?.image, session?.signedIn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(null), 6000); return () => clearTimeout(timer); }, [notice]);

  // light polling of the aggregated torrent summary for the sidebar badge
  useEffect(() => {
    let alive = true;
    const tick = () => api.summary().then((s) => alive && setSummary(s)).catch(() => {});
    void tick();
    const t = setInterval(tick, 3000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // keyboard shortcuts when the shell has focus
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input, textarea, select"));
      if (e.code === "F11" && !e.ctrlKey && !e.altKey && !e.shiftKey) { e.preventDefault(); void api.windowControl("toggleFullscreen").catch(() => {}); return; }
      if (e.code === "F5") { e.preventDefault(); setTurn((n) => n + 1); return; }
      if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); back(); return; }
      if (e.key === "Escape") {
        if (closeTop()) { e.preventDefault(); return; }
        if (document.querySelector(".modal")) return;
        if (fullscreen.current) void api.windowControl("exitFullscreen").catch(() => {});
        else if (typing) (e.target as HTMLElement).blur();
        return;
      }
      if (!e.ctrlKey || e.altKey) return;
      let key: string | null = null;
      if (/^Digit[1-9]$/.test(e.code) && !e.shiftKey) key = `Ctrl+${e.code.slice(5)}`;
      else if (e.code === "KeyT") key = e.shiftKey ? "Ctrl+Shift+T" : "Ctrl+T";
      else if (e.code === "KeyV" && e.shiftKey) { if (typing) return; key = "Ctrl+Shift+V"; }
      else if (e.code === "KeyD" && e.shiftKey) key = "Ctrl+Shift+D";
      else if (e.code === "KeyJ") key = "Ctrl+J";
      else if (e.code === "KeyK") key = "Ctrl+K";
      else if (e.code === "KeyN" && !e.shiftKey) key = "Ctrl+N";
      else if (e.code === "Comma") key = "Ctrl+,";
      if (key) { e.preventDefault(); handleShortcut(key); }
    };
    const side = (e: MouseEvent) => { if (e.button === 3) { e.preventDefault(); back(); } };
    window.addEventListener("keydown", onKey); window.addEventListener("mouseup", side);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mouseup", side); };
  }, [handleShortcut, back]);

  const consumeIncoming = useCallback((id: number) => setIncoming((request) => (request?.seq === id ? null : request)), []);
  const autoUpdate = settings?.checkUpdates ?? true, at = route.at, signedIn = session?.signedIn ?? false, login = () => go({ at: "login" }), updates = () => { setUpdatesRequested((n) => n + 1); go({ at: "settings" }); };
  const section = () => {
    switch (at) {
      case "torrents": return <TorrentsPanel incoming={incoming} onIncomingHandled={consumeIncoming} summary={summary} />;
      case "vpn": return <VpnPanel incoming={vpnImport} onIncomingHandled={() => setVpnImport(0)} onStatus={onVpnStatus} onOpenServices={() => go(signedIn ? { at: "site", q: "/?place=services&svc=vpn" } : { at: "login" })} />;
      case "downloads": return <DownloadsPanel />;
      case "settings": return <SettingsPanel ready={updateReady} updatesRequested={updatesRequested} downloadActive={!!progress && progress.phase !== "failed"} appSettings={settings} onAppSettings={setSettings} />;
    }
    if (!session) return null;
    if (!signedIn && OWN.has(at)) return <Empty icon="lock_open" title={TITLES[at]} text="Войдите в аккаунт, чтобы открыть этот раздел."><Button look="main" onClick={login}>Войти</Button></Empty>;
    switch (at) {
      case "login": return signedIn ? null : <Login onDone={() => void invoke<Session>("wire_session").then(settle).catch(fail)} onSite={() => go({ at: "site", q: "/login" })} />;
      case "projects": return <WorksSection go={go} />;
      case "studio": return <StudioSection go={go} />;
      case "voice": return <VoiceSection go={go} />;
      case "chat": return <PeopleSection go={go} room={route.id} onLogin={login} />;
      case "feed": return <FeedSection go={go} open={route.id} />;
      case "services": return <ServicesSection go={go} sub={route.sub} url={route.q} />;
      case "storage": return <StorageSection go={go} start={route.sub} />;
      case "bank": return <BankSection go={go} open={route.sub} />;
      case "shop": return <ShopSection go={go} shelf={route.sub} />;
      case "vion": return <VionSection go={go} />;
      case "search": return <SearchSection go={go} start={route.q} />;
      case "account": return <AccountSection go={go} tab={route.sub} onOut={() => void signOut().then(() => show({ at: "login" })).catch(fail)} />;
      default: return <AiSection go={go} signedIn={signedIn} chat={route.id} onSettings={route.sub === "settings"} onLogin={login} focus={focus} />;
    }
  };

  return (
    <div className={`app ${at === "site" ? "mode-site" : "mode-native"} ${compact ? "compact" : ""}`}>
      <Sidebar at={at} sitePath={sitePath} bars={bars} compact={compact} online={online} media={media} activeTorrents={summary ? summary.downloading : 0} onGo={go} vpnConnected={vpnConnected}
        updateLabel={progress ? updateLabel(progress) : updateReady && "Обновление скачано"} onUpdates={updates} />
      {at !== "site" && (
        <main className="stage" style={settings && settings.zoom !== 1 ? { zoom: settings.zoom } : undefined}>
          {!online && !LOCAL.has(at) && <div className="offline-bar" role="status"><Icon name="cloud_off" size={18} />Нет интернета. Показано то, что загрузилось раньше.</div>}
          <div className={`enter ${LOCAL.has(at) ? "panel" : FULL.has(at) && !(at === "ai" && route.sub) ? "full" : "scroll"}`} key={`${at}${turn}${at === "ai" || at === "chat" ? route.sub ?? "" : at === "feed" ? route.id ?? "" : at === "services" ? route.sub ?? "" : ""}`}><Guard>{section()}</Guard></div>
        </main>
      )}
      {notice && at !== "site" && <button type="button" className="notice" onClick={() => { setNotice(null); if (notice.path) openPath(notice.path); }}><span className="line-ico"><Icon name="notifications" size={21} /></span><span><b>{notice.title}</b><small>{notice.body}</small></span></button>}
      {progress && at !== "site" && (
        <div className="update-pill update-download">
          <strong role="status">{updateLabel(progress)} · {progress.version}</strong>
          {progress.phase !== "failed" && <progress aria-label="Загрузка обновления" max={100} value={updatePercent(progress)} />}
          {progress.phase === "downloading" && <small>{updateBytes(progress.downloaded)}{progress.total ? ` из ${updateBytes(progress.total)}` : ""}{" · "}{updateBytes(progress.bytesPerSecond)}/с</small>}
          {progress.phase === "failed" && <button className="btn" onClick={updates}>К обновлениям</button>}
        </div>
      )}
      {updateReady && !progress && at !== "site" && at !== "settings" && (
        <div className="update-pill" role="status">
          <span>Обновление {updateReady.version} скачано.{autoUpdate && " Установится автоматически, когда приложение будет свёрнуто и свободно."}</span>
          <button className="btn primary" onClick={() => void api.installUpdate().catch((e) => toast(String(e)))}>Перезапустить</button>
        </div>
      )}
      {file && <Guard key={file.url}><FileView file={file} onClose={() => setFile(null)} /></Guard>}
      {page && <Sheet wide className="full-sheet" title={page.title} onClose={() => setPage(null)}><PageFrame title={page.title} html={asPage(page.html)} /></Sheet>}
      <Asker />
      <Toasts />
    </div>
  );
}
