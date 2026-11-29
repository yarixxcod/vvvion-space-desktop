import { StrictMode, useEffect, useState, type MouseEvent as RMouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, on, type WindowAction, type WindowInfo } from "./api";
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
  const [w, setW] = useState<WindowInfo>({ maximized: false, fullscreen: false, focused: true, theme: "system" });

  useEffect(() => {
    const apply = (i: WindowInfo) => {
      setW(i);
      applyTheme(i.theme);
    };
    void api.windowState().then(apply).catch(() => applyTheme("system"));
    const un = on<WindowInfo>("window-state", apply);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => setW((cur) => (applyTheme(cur.theme), cur));
    mq.addEventListener("change", onScheme);
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "F11") {
        e.preventDefault();
        void api.windowControl("toggleFullscreen");
      }
    };
    window.addEventListener("keydown", onKey);
    // no browser context menu on the caption
    const noMenu = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", noMenu);
    return () => {
      void un.then((f) => f());
      mq.removeEventListener("change", onScheme);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", noMenu);
    };
  }, []);

  const act = (a: WindowAction) => () => void api.windowControl(a).catch(() => {});
  // The top resize edge sits inside our webview, so Windows cannot hit-test it: start it here.
  const resize = (edge: Edge) => (e: RMouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    void getCurrentWindow().startResizeDragging(edge).catch(() => {});
  };

  return (
    <div className={`tb${w.focused ? "" : " blur"}${w.maximized ? " max" : ""}`}>
      <div className="tb-drag" data-tauri-drag-region="deep">
        <span className="tb-title">VVVion Space</span>
      </div>
      {(progress || ready) && (
        <button className="tb-update" onClick={act("showUpdates")}>
          {progress ? updateLabel(progress) : `Обновление ${ready?.version} готово`}
          {progress?.phase === "downloading" && <span> · {updateBytes(progress.bytesPerSecond)}/с</span>}
        </button>
      )}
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
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Titlebar />
  </StrictMode>,
);
