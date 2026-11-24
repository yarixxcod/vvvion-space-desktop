import { api, type MediaState } from "../api";
import { Icon, Logo } from "./Icon";

export type Panel = "site" | "torrents" | "downloads" | "settings";

// Sections that already exist on vvvion.space (see src/lib/app-nav.ts in the site repo).
export const SITE_SECTIONS = [
  { path: "/", label: "Главная", icon: "home" },
  { path: "/c/chat", label: "Чаты", icon: "chat" },
  { path: "/c/feed", label: "Лента", icon: "feed" },
  { path: "/c/play", label: "Медиа", icon: "play" },
  { path: "/c/services", label: "Сервисы", icon: "services" },
  { path: "/c/disk", label: "Диск", icon: "disk" },
  { path: "/c/bank", label: "Вубли", icon: "bank" },
  { path: "/c/shop", label: "Магазин", icon: "shop" },
] as const;

function activeSection(path: string): string {
  const bare = path.split("?")[0] || "/";
  const place = new URLSearchParams(path.split("?")[1] || "").get("place");
  if (place) return `/c/${place}`;
  if (bare.startsWith("/chat") || bare.startsWith("/messages")) return "/c/chat";
  if (bare === "/disk") return "/c/disk";
  return bare;
}

export function Sidebar(props: {
  panel: Panel;
  sitePath: string;
  compact: boolean;
  online: boolean;
  media: MediaState | null;
  activeTorrents: number;
  onSite: (path: string) => void;
  onPanel: (p: Panel) => void;
}) {
  const { panel, sitePath, compact, online, media, activeTorrents, onSite, onPanel } = props;
  const current = activeSection(sitePath);
  return (
    <nav className="sidebar" aria-label="Навигация">
      <button className="brand" title="VVVion Space" onClick={() => onSite("/")}>
        <Logo size={compact ? 28 : 32} />
      </button>
      <div className="nav-group">
        {SITE_SECTIONS.map((s, i) => (
          <button
            key={s.path}
            className={`nav-item ${panel === "site" && current === s.path ? "active" : ""}`}
            title={`${s.label} (Ctrl+${i + 1})`}
            onClick={() => onSite(s.path)}
          >
            <Icon name={s.icon} />
            {!compact && <span>{s.label}</span>}
          </button>
        ))}
      </div>
      <div className="nav-sep" />
      <div className="nav-group">
        <button className={`nav-item ${panel === "torrents" ? "active" : ""}`} title="VVVion Torrents (Ctrl+T)" onClick={() => onPanel("torrents")}>
          <Icon name="torrent" />
          {!compact && <span>Торренты</span>}
          {activeTorrents > 0 && <i className="badge">{activeTorrents}</i>}
        </button>
        <button className={`nav-item ${panel === "downloads" ? "active" : ""}`} title="Загрузки (Ctrl+J)" onClick={() => onPanel("downloads")}>
          <Icon name="downloads" />
          {!compact && <span>Загрузки</span>}
        </button>
        <button className={`nav-item ${panel === "settings" ? "active" : ""}`} title="Настройки (Ctrl+,)" onClick={() => onPanel("settings")}>
          <Icon name="settings" />
          {!compact && <span>Настройки</span>}
        </button>
      </div>
      <div className="nav-spacer" />
      {media && media.title && (
        <div className="mini-player" title={`${media.title}${media.artist ? " — " + media.artist : ""}`}>
          <button className="icon-btn" title="Предыдущий" onClick={() => void api.media("previoustrack")}>
            <Icon name="prev" size={14} />
          </button>
          <button className="icon-btn play" title={media.playing ? "Пауза" : "Играть"} onClick={() => void api.media("toggle")}>
            <Icon name={media.playing ? "pause" : "play"} size={16} />
          </button>
          <button className="icon-btn" title="Следующий" onClick={() => void api.media("nexttrack")}>
            <Icon name="next" size={14} />
          </button>
        </div>
      )}
      <div className="nav-tools">
        {!online && (
          <span className="offline" title="Нет подключения к интернету">
            <Icon name="offline" size={18} />
          </span>
        )}
        <button className="icon-btn" title="Назад (Alt+←)" onClick={() => void api.siteHistory(true)}>
          <Icon name="back" size={18} />
        </button>
        <button className="icon-btn" title="Обновить страницу (F5)" onClick={() => void api.siteReload()}>
          <Icon name="reload" size={18} />
        </button>
      </div>
    </nav>
  );
}
