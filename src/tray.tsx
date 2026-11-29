import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./components/Icon";
import { updateBytes, updateLabel, useUpdateStatus } from "./update-status";
import "./tray.css";

function Tray() {
  const { progress, ready } = useUpdateStatus();
  const [error, setError] = useState(false);
  const act = (action: string) => void invoke("tray_action", { action }).catch(() => setError(true));
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") void invoke("tray_action", { action: "hide" }).catch(() => {});
    };
    const noMenu = (event: MouseEvent) => event.preventDefault();
    window.addEventListener("keydown", escape);
    window.addEventListener("contextmenu", noMenu);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("contextmenu", noMenu);
    };
  }, []);

  return (
    <main className="tray" aria-label="Меню VVVion Space">
      <header><img src="/tray-brand.png" alt="" width="34" height="34" /><strong>VVVion Space</strong></header>
      <button className="tray-primary" onClick={() => act("open")}><Icon name="home" size={18} />Открыть приложение</button>
      <div className="tray-section">
        <button onClick={() => act("vpn")}><Icon name="shield" size={18} />VVVion VPN</button>
        <button onClick={() => act("torrents")}><Icon name="torrent" size={18} />VVVion Torrents</button>
        <button onClick={() => act("fullscreen")}><Icon name="fullscreen" size={18} />Во весь экран</button>
        <button onClick={() => act("updates")}><Icon name="reload" size={18} /><span>
          {progress ? updateLabel(progress) : ready ? `Обновление ${ready.version} готово` : "Обновления"}
          {progress?.phase === "downloading" && <small>{updateBytes(progress.bytesPerSecond)}/с</small>}
        </span></button>
      </div>
      <div className="tray-media" aria-label="Управление музыкой">
        <button aria-label="Предыдущий трек" title="Предыдущий трек" onClick={() => act("media-prev")}><Icon name="prev" size={18} /></button>
        <button aria-label="Пауза или воспроизведение" title="Пауза / воспроизведение" onClick={() => act("media-toggle")}><Icon name="play" size={18} /></button>
        <button aria-label="Следующий трек" title="Следующий трек" onClick={() => act("media-next")}><Icon name="next" size={18} /></button>
      </div>
      {error && <small role="alert">Действие не выполнено</small>}
      <button className="tray-exit" onClick={() => act("quit")}>Выйти</button>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Tray />);
