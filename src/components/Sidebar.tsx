import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type MediaState, type SiteBars } from "../api";
import { fromSite, type Route, type Section } from "../native/route";
import { MaterialIcon } from "./MaterialIcon";

interface Entry { id: string; label: string; icon: string; to: Route; keys?: string }
/** The sections in the order of the menu; Ctrl + 1…9 opens the first nine. */
export const GROUPS: { label: string; items: Entry[] }[] = [
  { label: "ИИ", items: [
    { id: "ai", label: "Чат с ИИ", icon: "forum", to: { at: "ai" } }, { id: "projects", label: "Проекты", icon: "category", to: { at: "projects" } },
    { id: "studio", label: "Video Studio", icon: "movie_edit", to: { at: "studio" } }, { id: "voice", label: "Voice Studio", icon: "graphic_eq", to: { at: "voice" } },
  ] },
  { label: "Люди", items: [{ id: "chat", label: "Сообщения", icon: "chat_bubble", to: { at: "chat" } }, { id: "feed", label: "Лента", icon: "dynamic_feed", to: { at: "feed" } }] },
  { label: "Досуг и инструменты", items: [
    { id: "play", label: "Досуг", icon: "play_circle", to: { at: "site", q: "/c/play" } }, { id: "services", label: "Сервисы", icon: "explore", to: { at: "services" } }, { id: "storage", label: "Хранилище", icon: "cloud", to: { at: "storage" } },
    { id: "bank", label: "Кошелёк", icon: "account_balance_wallet", to: { at: "bank" } }, { id: "shop", label: "Магазин", icon: "shopping_bag", to: { at: "shop" } }, { id: "vion", label: "Вион", icon: "pets", to: { at: "vion" } },
  ] },
  { label: "На компьютере", items: [
    { id: "torrents", label: "Торренты", icon: "swap_vert", to: { at: "torrents" }, keys: "Ctrl+T" }, { id: "vpn", label: "Connect", icon: "shield_lock", to: { at: "vpn" }, keys: "Ctrl+Shift+V" }, { id: "downloads", label: "Загрузки", icon: "download", to: { at: "downloads" }, keys: "Ctrl+J" },
  ] },
];
export const NUMBERED = GROUPS.flatMap((group) => group.items).slice(0, 9);

/** Which entry of the menu an address of the site belongs to. */
export function siteEntry(path: string, tab?: string): string {
  if (/[?&]place=play|^\/c\/play/.test(path) || tab === "play") return "play";
  const [bare = "/"] = path.split("?");
  if (/^\/(forge|artifacts)/.test(bare)) return "projects";
  if (/place=services|^\/c\/services/.test(path)) return "services";
  if (/place=admin/.test(path) || tab === "admin") return "admin";
  return fromSite(path)?.at ?? "";
}

export function Sidebar(props: {
  at: Section; sitePath: string; bars: SiteBars | null; compact: boolean; online: boolean; media: MediaState | null; activeTorrents: number; vpnConnected: boolean; onGo: (to: Route) => void; updateLabel: string | null; onUpdates: () => void;
}) {
  const { at, sitePath, bars, compact, online, media, onGo } = props, box = useRef<HTMLDivElement>(null), [mark, setMark] = useState<{ top: number; height: number } | null>(null);
  const current = at === "site" ? siteEntry(sitePath, bars?.tab) : at;
  // One mark slides to the open section.
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = () => { const on = node.querySelector<HTMLElement>(".nav-item.active"); setMark(on ? { top: on.offsetTop, height: on.offsetHeight } : null); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [current, compact]);
  useEffect(() => { box.current?.querySelector(".nav-item.active")?.scrollIntoView({ block: "nearest" }); }, [current]);
  const count = (id: string) => (id === "chat" ? bars?.unread ?? 0 : id === "torrents" ? props.activeTorrents : 0);
  const item = (entry: Entry, hint?: string) => {
    const n = count(entry.id), on = current === entry.id;
    return (
      <button key={entry.id} className={`nav-item${on ? " active" : ""}`} title={hint ? `${entry.label} (${hint})` : compact ? entry.label : undefined} aria-label={n ? `${entry.label}: ${n}` : entry.label} aria-current={on ? "page" : undefined} onClick={() => onGo(entry.to)}>
        <MaterialIcon name={entry.icon} /><span className="nav-label">{entry.label}</span>
        {n ? <span className="nav-count" aria-hidden="true">{n > 99 ? "99+" : n}</span> : entry.id === "vpn" && props.vpnConnected ? <span className="nav-dot" aria-hidden="true" /> : null}
      </button>
    );
  };
  return (
    <nav className="sidebar" aria-label="Разделы">
      <div className="nav-scroll" ref={box}>
        {mark && <i className="nav-mark" style={{ transform: `translateY(${mark.top}px)`, height: mark.height }} />}
        {GROUPS.map((group) => (
          <div className="nav-group" role="group" aria-label={group.label} key={group.label}>
            <p className="nav-title" aria-hidden="true">{group.label}</p>
            {group.items.map((entry) => { const n = NUMBERED.indexOf(entry); return item(entry, entry.keys ?? (n >= 0 ? `Ctrl+${n + 1}` : undefined)); })}
          </div>
        ))}
      </div>
      <div className="nav-foot">
        {!online && <p className="offline" role="status" title="Нет подключения к интернету"><MaterialIcon name="cloud_off" size={18} /><span className="nav-label">Нет интернета</span></p>}
        {media?.title ? (
          <div className="mini-player" title={`${media.title}${media.artist ? ` — ${media.artist}` : ""}`}>
            <button type="button" className="mini-open" onClick={() => onGo({ at: "site", q: "/?place=play&view=listen" })}><b>{media.title}</b>{media.artist && <small>{media.artist}</small>}</button>
            <div>
              <button className="icon-btn" aria-label="Предыдущий трек" onClick={() => void api.media("previoustrack")}><MaterialIcon name="skip_previous" size={18} /></button>
              <button className="icon-btn play" aria-label={media.playing ? "Пауза" : "Играть"} onClick={() => void api.media("toggle")}><MaterialIcon name={media.playing ? "pause" : "play_arrow"} size={18} /></button>
              <button className="icon-btn" aria-label="Следующий трек" onClick={() => void api.media("nexttrack")}><MaterialIcon name="skip_next" size={18} /></button>
            </div>
          </div>
        ) : null}
        {props.updateLabel && <button className="nav-item update-nav" onClick={props.onUpdates} title={props.updateLabel} aria-label={props.updateLabel}><MaterialIcon name="system_update_alt" /><span className="nav-label">{props.updateLabel}</span></button>}
        {bars?.admin && item({ id: "admin", label: "Админ", icon: "admin_panel_settings", to: { at: "site", q: "/?place=admin" } })}
        {item({ id: "settings", label: "Настройки", icon: "settings", to: { at: "settings" } }, "Ctrl+,")}
      </div>
    </nav>
  );
}
