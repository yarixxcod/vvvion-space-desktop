import "@fontsource-variable/wix-madefor-text";
import { StrictMode, useEffect, useState, type MouseEvent as RMouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, on, type HeaderAction, type SiteBars, type SiteCall, type WindowAction, type WindowInfo } from "./api";
import { Face } from "./components/Face";
import { MaterialIcon } from "./components/MaterialIcon";
import { LINUX } from "./platform";
import { clock, useKept, useNow } from "./site-state";
import "./titlebar.css";
import { useUpdateStatus, updateBytes, updateLabel } from "./update-status";

// Windows 11 caption glyphs as 10×10 SVG (crisp at any DPI, no font dependency)
function Glyph({ d }: { d: string }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true" shapeRendering="geometricPrecision">
      <path d={d} />
    </svg>
  );
}
const GLYPH = {
  minimize: <Glyph d="M0 5.5h10" />,
  maximize: <Glyph d="M1.5.5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z" />,
  restore: <Glyph d="M2.5 2.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM2.5 2.5v-.5a1.5 1.5 0 0 1 1.5-1.5h4a2 2 0 0 1 2 2v4a1.5 1.5 0 0 1-1.5 1.5h-.5" />,
  close: <Glyph d="M.5.5l9 9M9.5.5l-9 9" />,
  fullscreen: <Glyph d="M.5 3.5v-3h3M6.5.5h3v3M9.5 6.5v3h-3M3.5 9.5h-3v-3" />,
};

function applyTheme(theme: string | undefined) {
  const dark = theme === "dark" || (theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

type Edge = "North" | "NorthWest" | "NorthEast";

function Titlebar() {
  const { progress, ready } = useUpdateStatus();
  const [w, setW] = useState<WindowInfo>({ maximized: false, fullscreen: false, focused: true, compact: false, narrow: false, theme: "system" });
  const bars = useKept<SiteBars | null>("site-bars", api.siteBars, null);
  const call = useKept<SiteCall | null>("site-call", api.siteCall, null);
  const [panel, setPanel] = useState("");
  const [own, setOwn] = useState<SiteBars["me"]>(null);
  const now = useNow(Boolean(call?.since));

  useEffect(() => {
    const apply = (i: WindowInfo) => {
      setW(i);
      applyTheme(i.theme);
    };
    void api.windowState().then(apply).catch(() => applyTheme("system"));
    const un = on<WindowInfo>("window-state", apply);
    const unPanel = on<string>("panel", setPanel), unMe = on<SiteBars["me"]>("me", setOwn);
    void Promise.all([unPanel, unMe]).then(() => emitTo("shell", "titlebar-ready")).catch(() => {});
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => setW((cur) => (applyTheme(cur.theme), cur));
    mq.addEventListener("change", onScheme);
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "F11") {
        e.preventDefault();
        void api.windowControl("toggleFullscreen");
      } else if (e.code === "KeyK" && e.ctrlKey) {
        e.preventDefault();
        void api.header("search").catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    // no browser context menu on the caption
    const noMenu = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", noMenu);
    return () => {
      void un.then((f) => f());
      void unPanel.then((f) => f());
      void unMe.then((f) => f());
      mq.removeEventListener("change", onScheme);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", noMenu);
    };
  }, []);

  const act = (a: WindowAction) => () => void api.windowControl(a).catch(() => {});
  const go = (a: HeaderAction) => () => void api.header(a).catch(() => {});
  // The top resize edge sits inside our webview, so Windows cannot hit-test it: start it here.
  const resize = (edge: Edge) => (e: RMouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    void getCurrentWindow().startResizeDragging(edge).catch(() => {});
  };
  const title = panel || bars?.title || "VVVion Space";
  const me = own ?? bars?.me ?? null;
  const talk = call && call.phase !== "incoming" ? call : null;
  const menu = w.compact ? "Показать названия разделов" : "Оставить только значки";

  return (
    <header className={`tb${w.focused ? "" : " blur"}${w.maximized ? " max" : ""}`} data-system={LINUX ? "linux" : "windows"}>
      <div className="tb-lead">
        {!w.narrow && <button className="tb-icon" title={menu} aria-label={menu} onClick={go("menu")}><MaterialIcon name="menu" size={20} /></button>}
        <button className="tb-icon" title="Назад (Alt+←)" aria-label="Назад" onClick={go("back")}><MaterialIcon name="arrow_back" size={20} /></button>
        <button className="tb-icon" title="Обновить страницу (F5)" aria-label="Обновить страницу" onClick={go("reload")}><MaterialIcon name="refresh" size={20} /></button>
      </div>
      <div className="tb-drag" data-tauri-drag-region="deep">
        <h1 className="tb-title">{title}</h1>
      </div>
      {panel || bars?.search ? (
        <button className="tb-search" onClick={go("search")} aria-label="Поиск (Ctrl+K)">
          <MaterialIcon name="search" size={18} /><span>Поиск</span><kbd>Ctrl K</kbd>
        </button>
      ) : null}
      <div className="tb-drag tb-gap" data-tauri-drag-region="deep" />
      {talk && (
        <div className="tb-call" role="group" aria-label={`Звонок: ${talk.name}`}>
          <button onClick={go("call-open")} title="Открыть звонок"><MaterialIcon name={talk.video ? "videocam" : "call"} size={17} /><b>{talk.name}</b><span>{talk.since ? clock(talk.since, now) : talk.phase === "dialing" ? "вызов…" : "соединяю…"}</span></button>
          <button className="tb-call-key" aria-pressed={!talk.microphone} onClick={go("call-microphone")} title={talk.microphone ? "Выключить микрофон" : "Включить микрофон"} aria-label={talk.microphone ? "Выключить микрофон" : "Включить микрофон"}><MaterialIcon name={talk.microphone ? "mic" : "mic_off"} size={17} /></button>
          <button className="tb-call-key end" onClick={go("call-end")} title="Завершить" aria-label="Завершить звонок"><MaterialIcon name="call_end" size={17} /></button>
        </div>
      )}
      {(progress || ready) && (
        <button className="tb-update" onClick={act("showUpdates")}>
          {progress ? updateLabel(progress) : `Обновление ${ready?.version} готово`}
          {progress?.phase === "downloading" && <span> · {updateBytes(progress.bytesPerSecond)}/с</span>}
        </button>
      )}
      <button className="tb-me" onClick={go("account")} title={me ? me.name : "Войти"} aria-label={me ? `Профиль: ${me.name}` : "Войти в аккаунт"}>
        {me ? <Face name={me.name} image={me.image} size={28} /> : <><MaterialIcon name="account_circle" size={22} /><span>Войти</span></>}
      </button>
      <div className="tb-buttons">
        <button className="tb-btn" title="Во весь экран (F11)" aria-label="Во весь экран" onClick={act("toggleFullscreen")}>
          {GLYPH.fullscreen}
        </button>
        <button className="tb-btn" title="Свернуть" aria-label="Свернуть" onClick={act("minimize")}>
          {GLYPH.minimize}
        </button>
        <button
          className="tb-btn"
          title={w.maximized ? "Свернуть в окно" : "Развернуть"}
          aria-label={w.maximized ? "Свернуть в окно" : "Развернуть"}
          onClick={act("toggleMaximize")}
        >
          {w.maximized ? GLYPH.restore : GLYPH.maximize}
        </button>
        <button className="tb-btn tb-close" title="Закрыть" aria-label="Закрыть" onClick={act("close")}>
          {GLYPH.close}
        </button>
      </div>
      {!w.maximized && (
        <>
          <div className="tb-resize n" onMouseDown={resize("North")} />
          <div className="tb-resize nw" onMouseDown={resize("NorthWest")} />
          <div className="tb-resize ne" onMouseDown={resize("NorthEast")} />
        </>
      )}
    </header>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Titlebar />
  </StrictMode>,
);
