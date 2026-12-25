import { api, type MediaState } from "../api";
import { Logo } from "./Icon";
import { MaterialIcon } from "./MaterialIcon";

export type Panel = "site" | "vpn" | "torrents" | "downloads" | "settings";

// Sections that already exist on vvvion.space (see src/lib/app-nav.ts in the site repo).
export const SITE_SECTIONS = [
  { path: "/", label: "Главная", icon: "home" },
  { path: "/?place=chat", label: "Чаты", icon: "forum" },
  { path: "/c/feed", label: "Лента", icon: "dynamic_feed" },
  { path: "/c/play", label: "Медиа", icon: "play_circle" },
  { path: "/c/services", label: "Сервисы", icon: "widgets" },
  { path: "/c/disk", label: "Диск", icon: "cloud" },
  { path: "/c/bank", label: "Вубли", icon: "account_balance_wallet" },
  { path: "/c/shop", label: "Магазин", icon: "shopping_bag" },
] as const;

function activeSection(path: string): string {
  const bare = path.split("?")[0] || "/";
  const search = new URLSearchParams(path.split("?")[1] || "");
  if (search.get("desktop") === "account") return "/?desktop=account";
  const place = search.get("place");
  if (place) return place === "chat" ? "/?place=chat" : `/c/${place}`;
  if (bare === "/c/chat" || bare.startsWith("/chat") || bare.startsWith("/messages")) return "/?place=chat";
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
  vpnConnected: boolean;
  onPanel: (p: Panel) => void;
  updateLabel: string | null;
  onUpdates: () => void;
}) {
  const { panel, sitePath, compact, online, media, activeTorrents, vpnConnected, onSite, onPanel } = props;
  const current = activeSection(sitePath);
  return (
    <nav className="sidebar" aria-label="Навигация">
      <button className="brand" title="VVVion Space" aria-label="VVVion Space — главная" onClick={() => onSite("/")}>
        <Logo size={compact ? 28 : 32} />
      </button>
      <div className="nav-scroll">
      <div className="nav-group">
        {SITE_SECTIONS.map((s, i) => (
          <button
            key={s.path}
            className={`nav-item ${panel === "site" && current === s.path ? "active" : ""}`}
            title={`${s.label} (Ctrl+${i + 1})`}
            aria-label={s.label}
            aria-current={panel === "site" && current === s.path ? "page" : undefined}
            onClick={() => onSite(s.path)}
          >
            <span className="nav-indicator"><MaterialIcon name={s.icon} /></span>
            {!compact && <span>{s.label}</span>}
          </button>
        ))}
      </div>
      <div className="nav-sep" aria-hidden="true" />
      <div className="nav-group">
        <button className={`nav-item ${panel === "torrents" ? "active" : ""}`} title="VVVion Torrents (Ctrl+T)" aria-label="Торренты" aria-current={panel === "torrents" ? "page" : undefined} onClick={() => onPanel("torrents")}>
          <span className="nav-indicator">
            <MaterialIcon name="swap_vert" />
            {activeTorrents > 0 && <span className="badge" aria-hidden="true">{activeTorrents > 99 ? "99+" : activeTorrents}</span>}
          </span>
          {!compact && <span>Торренты</span>}
        </button>
        <button className={`nav-item ${panel === "vpn" ? "active" : ""}`} title="Connect (Ctrl+Shift+V)" aria-label={vpnConnected ? "Connect подключён" : "Connect"} aria-current={panel === "vpn" ? "page" : undefined} onClick={() => onPanel("vpn")}>
          <span className="nav-indicator"><MaterialIcon name="shield_lock" />{vpnConnected && <span className="vpn-sidebar-dot" />}</span>
          {!compact && <span>Connect</span>}
        </button>
        <button className={`nav-item ${panel === "downloads" ? "active" : ""}`} title="Загрузки (Ctrl+J)" aria-label="Загрузки" aria-current={panel === "downloads" ? "page" : undefined} onClick={() => onPanel("downloads")}>
          <span className="nav-indicator"><MaterialIcon name="download" /></span>
          {!compact && <span>Загрузки</span>}
        </button>
        <button className={`nav-item ${panel === "settings" ? "active" : ""}`} title="Настройки (Ctrl+,)" aria-label="Настройки" aria-current={panel === "settings" ? "page" : undefined} onClick={() => onPanel("settings")}>
          <span className="nav-indicator"><MaterialIcon name="settings" /></span>
          {!compact && <span>Настройки</span>}
        </button>
      </div>
      {props.updateLabel && (
        <button className="nav-item update-nav" title={props.updateLabel} aria-label={props.updateLabel} onClick={props.onUpdates}>
          <span className="nav-indicator"><MaterialIcon name="refresh" /></span>
          {!compact && <span>Обновление</span>}
        </button>
      )}
      </div>
      {media && media.title && (
        <div className="mini-player" title={`${media.title}${media.artist ? " — " + media.artist : ""}`}>
          <button className="icon-btn" title="Предыдущий" aria-label="Предыдущий трек" onClick={() => void api.media("previoustrack")}>
            <MaterialIcon name="skip_previous" size={14} />
          </button>
          <button className="icon-btn play" title={media.playing ? "Пауза" : "Играть"} aria-label={media.playing ? "Пауза" : "Играть"} onClick={() => void api.media("toggle")}>
            <MaterialIcon name={media.playing ? "pause" : "play_arrow"} size={16} />
          </button>
          <button className="icon-btn" title="Следующий" aria-label="Следующий трек" onClick={() => void api.media("nexttrack")}>
            <MaterialIcon name="skip_next" size={14} />
          </button>
        </div>
      )}
      <button className={`nav-item ${panel === "site" && current === "/?desktop=account" ? "active" : ""}`} title="Профиль и настройки аккаунта" aria-label="Профиль и настройки аккаунта" aria-current={panel === "site" && current === "/?desktop=account" ? "page" : undefined} onClick={() => onSite("/?desktop=account")}>
        <span className="nav-indicator"><MaterialIcon name="account_circle" /></span>
        {!compact && <span>Профиль</span>}
      </button>
      <div className="nav-tools">
        {!online && (
          <span className="offline" title="Нет подключения к интернету">
            <MaterialIcon name="cloud_off" size={18} />
          </span>
        )}
        <button className="icon-btn" title="Назад (Alt+←)" aria-label="Назад" onClick={() => void api.siteHistory(true)}>
          <MaterialIcon name="arrow_back" size={18} />
        </button>
        <button className="icon-btn" title="Обновить страницу (F5)" aria-label="Обновить страницу" onClick={() => void api.siteReload()}>
          <MaterialIcon name="refresh" size={18} />
        </button>
      </div>
    </nav>
  );
}
