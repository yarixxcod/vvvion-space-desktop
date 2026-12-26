import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MediaState } from "./api";
import { MaterialIcon } from "./components/MaterialIcon";
import { useKept } from "./site-state";
import { updateBytes, updateLabel, useUpdateStatus } from "./update-status";
import "./tray.css";

type TrayState = { unread: number; vpn: boolean };

function Tray() {
  const { progress, ready } = useUpdateStatus();
  const [media, setMedia] = useState<MediaState | null>(null);
  const [error, setError] = useState(false);
  const { unread, vpn } = useKept<TrayState>("tray-state", () => invoke<TrayState>("tray_state"), { unread: 0, vpn: false });
  const hasTrack = Boolean(media?.title);
  const toggle = media?.playing ? "Пауза" : "Воспроизвести";

  function act(action: string) {
    setError(false);
    void invoke("tray_action", { action }).catch(() => setError(true));
  }

  useEffect(() => {
    let disposed = false;
    let received = false;
    const listener = listen<MediaState>("media-state", ({ payload }) => {
      received = true;
      if (!disposed) setMedia(payload);
    });
    void listener.then(() => invoke<MediaState>("media_state")).then((initial) => {
      if (!disposed && !received) setMedia(initial);
    }).catch(() => {});
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") void invoke("tray_action", { action: "hide" }).catch(() => {});
    };
    const noMenu = (event: MouseEvent) => event.preventDefault();
    window.addEventListener("keydown", escape);
    window.addEventListener("contextmenu", noMenu);
    return () => {
      disposed = true;
      void listener.then((unlisten) => unlisten()).catch(() => {});
      window.removeEventListener("keydown", escape);
      window.removeEventListener("contextmenu", noMenu);
    };
  }, []);

  return (
    <main className="tray" aria-label="Меню VVVion Space">
      <header>
        <img src="/tray-brand.png" alt="" width="32" height="32" />
        <strong>VVVion Space</strong>
        <button className="tray-open" title="Открыть приложение" aria-label="Открыть приложение" onClick={() => act("open")}>
          <MaterialIcon name="open_in_new" size={19} />
        </button>
      </header>

      <section className="tray-media" aria-label="Управление музыкой">
        <div className="track-info" aria-live="polite">
          <span className="track-icon"><MaterialIcon name="music_note" size={22} /></span>
          <div>
            <strong title={media?.title}>{media?.title || "Нет активного трека"}</strong>
            <small title={media?.artist}>{media?.artist || (hasTrack ? (media?.playing ? "Воспроизводится" : "На паузе") : "Выберите музыку в разделе «Медиа»")}</small>
          </div>
        </div>
        <div className="track-controls">
          <button disabled={!hasTrack} aria-label="Предыдущий трек" title="Предыдущий трек" onClick={() => act("media-prev")}><MaterialIcon name="skip_previous" size={22} /></button>
          <button className="tray-play" disabled={!hasTrack} aria-label={toggle} title={toggle} onClick={() => act("media-toggle")}><MaterialIcon name={media?.playing ? "pause" : "play_arrow"} size={24} /></button>
          <button disabled={!hasTrack} aria-label="Следующий трек" title="Следующий трек" onClick={() => act("media-next")}><MaterialIcon name="skip_next" size={22} /></button>
        </div>
      </section>

      <div className="tray-section">
        <button onClick={() => act("ask")}><MaterialIcon name="add_comment" size={19} />Новый вопрос</button>
        <button onClick={() => act("messages")}><MaterialIcon name="chat_bubble" size={19} />Сообщения{unread > 0 && <b className="tray-count">{unread > 99 ? "99+" : unread}</b>}</button>
        <button onClick={() => act("vpn")}><MaterialIcon name="shield_lock" size={19} /><span>Connect<small>{vpn ? "Подключён" : "Выключен"}</small></span></button>
        <button onClick={() => act("torrents")}><MaterialIcon name="swap_vert" size={19} />Торренты</button>
        <button onClick={() => act("downloads")}><MaterialIcon name="download" size={19} />Загрузки</button>
        <button onClick={() => act("settings")}><MaterialIcon name="settings" size={19} />Настройки</button>
        <button className="tray-wide" onClick={() => act("updates")}><MaterialIcon name="system_update_alt" size={19} /><span>
          {progress ? updateLabel(progress) : ready ? `Обновление ${ready.version} готово` : "Обновления"}
          {progress?.phase === "downloading" && <small>{updateBytes(progress.bytesPerSecond)}/с</small>}
        </span></button>
      </div>
      <footer>
        <small role={error ? "alert" : undefined}>{error ? "Действие не выполнено" : ""}</small>
        <button className="tray-exit" onClick={() => act("quit")}><MaterialIcon name="logout" size={18} />Выйти</button>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Tray />);
