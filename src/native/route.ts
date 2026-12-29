/** Where the person is inside the program. */
export type Section = "ai" | "projects" | "studio" | "voice" | "chat" | "feed" | "services" | "storage" | "bank" | "shop" | "vion" | "search" | "account" | "login" | "torrents" | "vpn" | "downloads" | "settings" | "site";
export interface Route { at: Section; id?: string; sub?: string; q?: string }
export type Go = (route: Route) => void;

export const TITLES: Record<Section, string> = {
  ai: "Чат с ИИ", projects: "Проекты", studio: "Video Studio", voice: "Voice Studio", chat: "Сообщения", feed: "Лента", services: "Сервисы", storage: "Хранилище", bank: "Кошелёк", shop: "Магазин", vion: "Вион",
  search: "Поиск", account: "Профиль", login: "Вход", torrents: "Торренты", vpn: "Connect", downloads: "Загрузки", settings: "Настройки", site: "",
};
const SERVICES = new Set(["weather", "rates", "news", "speed", "grab", "api"]);
/** Which of our sections shows an address of the site. Null: the page itself does. */
export function fromSite(path: string): Route | null {
  const [bare = "/", query = ""] = path.split("#")[0]!.split("?"), search = new URLSearchParams(query), place = search.get("place") ?? "", id = (name: string) => search.get(name) ?? undefined;
  const chat = /^\/(?:c\/messages|messages|c\/chat)(?:\/([\w-]+))?$/.exec(bare);
  if (chat) return { at: "chat", id: chat[1] ?? id("room") ?? id("chat") };
  const ai = /^\/chat\/([\w-]+)$/.exec(bare);
  if (ai) return { at: "ai", id: ai[1] };
  const post = /^\/(?:c\/feed|feed|post)(?:\/([\w-]+))?$/.exec(bare);
  if (post) return { at: "feed", id: post[1] ?? id("post") };
  const named = place || /^\/c\/([a-z]+)$/.exec(bare)?.[1] || /^\/([a-z]+)$/.exec(bare)?.[1] || "";
  if (named === "services") { const service = search.get("svc") ?? search.get("service") ?? ""; return service === "fx" ? { at: "services", sub: "rates" } : service === "voice" ? { at: "voice" } : service === "vpn" ? { at: "vpn" } : !service ? { at: "services" } : SERVICES.has(service) ? { at: "services", sub: service, q: id("url") } : null; }
  if (bare === "/" && id("chat") && !place) return { at: "ai", id: id("chat") };
  switch (named) {
    case "chat": case "people": case "messages": return { at: "chat", id: id("room") ?? id("chat") };
    case "feed": return { at: "feed", id: id("post") };
    case "disk": case "mega": case "storage": return { at: "storage", sub: named === "mega" || search.get("view") === "mega" ? "mega" : undefined };
    case "bank": case "wallet": return { at: "bank", sub: id("sheet") };
    case "shop": return { at: "shop", sub: id("s") };
    case "pet": case "vion": return { at: "vion" };
    case "account": case "profile": return { at: "account" };
    case "studio": return { at: "studio" };
    case "artifacts": case "projects": return { at: "projects" };
    case "forge": return bare === "/forge" && !query ? { at: "projects" } : null;
    case "search": return { at: "search", q: id("q") };
    default: return bare === "/" && !query ? { at: "ai" } : null;
  }
}
export const same = (a: Route, b: Route) => a.at === b.at && a.id === b.id && a.sub === b.sub && a.q === b.q;
