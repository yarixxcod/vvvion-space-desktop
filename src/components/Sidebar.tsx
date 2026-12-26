import { useEffect } from "react";
import { api, type MediaState, type SiteBars } from "../api";
import { MaterialIcon } from "./MaterialIcon";

export type Panel = "site" | "vpn" | "torrents" | "downloads" | "settings";

// The same groups and names as in the menu of vvvion.space (src/components/yaronetic/circle.tsx there).
export const SITE_GROUPS = [
  { label: "ИИ", items: [
    { id: "ai", path: "/", label: "Чат с ИИ", icon: "forum" },
    { id: "forge", path: "/forge", label: "Forge", icon: "code_blocks" },
    { id: "studio", path: "/studio", label: "Studio", icon: "movie_edit" },
    { id: "artifacts", path: "/artifacts", label: "Артефакты", icon: "category" },
  ] },
  { label: "Люди", items: [
    { id: "chat", path: "/?place=chat", label: "Сообщения", icon: "chat_bubble" },
    { id: "feed", path: "/c/feed", label: "Лента", icon: "dynamic_feed" },
  ] },
  { label: "Досуг и инструменты", items: [
    { id: "play", path: "/c/play", label: "Досуг", icon: "play_circle" },
    { id: "services", path: "/c/services", label: "Сервисы", icon: "explore" },
    { id: "disk", path: "/c/disk", label: "Диск", icon: "cloud" },
    { id: "bank", path: "/c/bank", label: "Кошелёк", icon: "account_balance_wallet" },
    { id: "shop", path: "/c/shop", label: "Магазин", icon: "shopping_bag" },
  ] },
] as const;
/** Ctrl + 1…9 in the order of the menu. */
export const SITE_SECTIONS = SITE_GROUPS.flatMap((group): { id: string; path: string }[] => [...group.items]);

export function activeSection(path: string): string {
  const [bare = "/", query = ""] = path.split("?");
  const search = new URLSearchParams(query);
  if (search.get("desktop") === "account") return "";
  const place = search.get("place");
  if (place) return place;
  if (/^\/messages(\/|$)/.test(bare)) return "chat";
  if (bare === "/disk") return "disk";
  if (bare.startsWith("/c/")) return bare.slice(3).replace("messages", "chat");
  const work = /^\/(forge|studio|artifacts)(\/|$)/.exec(bare);
  if (work?.[1]) return work[1];
  return bare === "/" || bare.startsWith("/chat/") ? "ai" : "";
}

function Item(props: { icon: string; label: string; hint?: string; active: boolean; compact: boolean; count?: number; dot?: boolean; onClick: () => void }) {
  const said = props.count ? `${props.label}: ${props.count}` : props.label;
  return (
    <button className={`nav-item${props.active ? " active" : ""}`} title={props.hint ? `${props.label} (${props.hint})` : props.compact ? props.label : undefined}
      aria-label={said} aria-current={props.active ? "page" : undefined} onClick={props.onClick}>
      <MaterialIcon name={props.icon} />
      <span className="nav-label">{props.label}</span>
      {props.count ? <span className="nav-count" aria-hidden="true">{props.count > 99 ? "99+" : props.count}</span> : props.dot ? <span className="nav-dot" aria-hidden="true" /> : null}
    </button>
  );
}

export function Sidebar(props: {
  panel: Panel;
  sitePath: string;
  bars: SiteBars | null;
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
  const { panel, sitePath, bars, compact, online, media, onSite, onPanel } = props;
  // The page says where it is; the address answers for pages that say nothing and for older versions of the site.
  const current = panel === "site" ? bars?.tab || activeSection(sitePath) : panel;
  useEffect(() => {
    document.querySelector(".nav-item.active")?.scrollIntoView({ block: "nearest" });
  }, [current]);
  let key = 0;
  return (
    <nav className="sidebar" aria-label="Разделы">
      <div className="nav-scroll">
        {SITE_GROUPS.map((group) => (
          <div className="nav-group" role="group" aria-label={group.label} key={group.label}>
            <p className="nav-title" aria-hidden="true">{group.label}</p>
            {group.items.map((item) => {
              key += 1;
              return <Item key={item.id} icon={item.icon} label={item.label} hint={key < 10 ? `Ctrl+${key}` : undefined} compact={compact} active={current === item.id}
                count={item.id === "chat" ? bars?.unread : undefined} onClick={() => onSite(item.path)} />;
            })}
          </div>
        ))}
        <div className="nav-group" role="group" aria-label="На компьютере">
          <p className="nav-title" aria-hidden="true">На компьютере</p>
          <Item icon="swap_vert" label="Торренты" hint="Ctrl+T" compact={compact} active={current === "torrents"} count={props.activeTorrents} onClick={() => onPanel("torrents")} />
          <Item icon="shield_lock" label="Connect" hint="Ctrl+Shift+V" compact={compact} active={current === "vpn"} dot={props.vpnConnected} onClick={() => onPanel("vpn")} />
          <Item icon="download" label="Загрузки" hint="Ctrl+J" compact={compact} active={current === "downloads"} onClick={() => onPanel("downloads")} />
        </div>
      </div>
      <div className="nav-foot">
        {!online && <p className="offline" role="status" title="Нет подключения к интернету"><MaterialIcon name="cloud_off" size={18} /><span className="nav-label">Нет интернета</span></p>}
        {media?.title ? (
          <div className="mini-player" title={`${media.title}${media.artist ? ` — ${media.artist}` : ""}`}>
            <p><b>{media.title}</b>{media.artist && <small>{media.artist}</small>}</p>
            <div>
              <button className="icon-btn" aria-label="Предыдущий трек" onClick={() => void api.media("previoustrack")}><MaterialIcon name="skip_previous" size={18} /></button>
              <button className="icon-btn play" aria-label={media.playing ? "Пауза" : "Играть"} onClick={() => void api.media("toggle")}><MaterialIcon name={media.playing ? "pause" : "play_arrow"} size={20} /></button>
              <button className="icon-btn" aria-label="Следующий трек" onClick={() => void api.media("nexttrack")}><MaterialIcon name="skip_next" size={18} /></button>
            </div>
          </div>
        ) : null}
        {props.updateLabel && <Item icon="system_update_alt" label={props.updateLabel} compact={compact} active={false} dot onClick={props.onUpdates} />}
        {bars?.admin && <Item icon="admin_panel_settings" label="Админ" compact={compact} active={current === "admin"} onClick={() => onSite("/?place=admin")} />}
        <Item icon="settings" label="Настройки" hint="Ctrl+," compact={compact} active={current === "settings"} onClick={() => onPanel("settings")} />
      </div>
    </nav>
  );
}
