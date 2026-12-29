import { Component, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { MaterialIcon } from "../components/MaterialIcon";
import { toast } from "../components/Toasts";
import { media, save, useMediaSrc, words, type WireError } from "./wire";

export { toast, MaterialIcon as Icon };
export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");
export const fail = (error: unknown) => toast(words(error));

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon?: string; look?: "main" | "soft" | "plain" | "danger"; busy?: boolean };
export function Button({ icon, look = "soft", busy, children, className, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" className={cx("gb", look, className)} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <span className="spinner" /> : icon ? <MaterialIcon name={icon} size={19} /> : null}
      {children}
    </button>
  );
}
export function Key({ icon, label, on, size = 20, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string; on?: boolean; size?: number }) {
  return <button type="button" className={cx("gk", on && "on", className)} aria-label={label} title={label} aria-pressed={on} {...rest}><MaterialIcon name={icon} size={size} /></button>;
}

/** A section: its name, what can be done at once and the content under it. */
export function Page({ title, note, actions, children, className, size }: { title?: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; size?: "wide" | "narrow" }) {
  return (
    <div className={cx("page", size, className)}>
      {title && <header className="page-head"><div><h1>{title}</h1>{note && <p>{note}</p>}</div>{actions && <div className="page-acts">{actions}</div>}</header>}
      {children}
    </div>
  );
}
export const Card = ({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) => <section className={cx("glass card-g", className)} style={style}>{children}</section>;
export const Title = ({ children, more }: { children: ReactNode; more?: ReactNode }) => <div className="g-title"><h2>{children}</h2>{more}</div>;

export function Line({ icon, lead, title, note, trail, onClick, danger, chosen }: { icon?: string; lead?: ReactNode; title: ReactNode; note?: ReactNode; trail?: ReactNode; onClick?: () => void; danger?: boolean; chosen?: boolean }) {
  const inside = <>
    {lead ?? (icon ? <span className="line-ico"><MaterialIcon name={icon} size={20} /></span> : null)}
    <span className="line-text"><b>{title}</b>{note ? <small>{note}</small> : null}</span>
  </>;
  return (
    <div className={cx("line", onClick && "tap", danger && "danger", chosen && "chosen")}>
      {onClick ? <button type="button" className="line-main" onClick={onClick}>{inside}{!trail && <MaterialIcon name="chevron_right" size={20} />}</button> : <div className="line-main">{inside}</div>}
      {trail && <span className="line-trail">{trail}</span>}
    </div>
  );
}
export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={cx("sw", on && "on")} onClick={() => onChange(!on)}><i /></button>;
}

/** Tabs whose mark slides to the chosen one. */
export function Tabs<T extends string>({ items, value, onChange, label, className }: { items: readonly (readonly [T, ReactNode])[]; value: T; onChange: (next: T) => void; label: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; width: number } | null>(null);
  const names = items.map(([id]) => id).join();
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = () => { const on = node.querySelector<HTMLElement>('[aria-selected="true"]'); setAt(on ? { left: on.offsetLeft, width: on.offsetWidth } : null); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [value, names]);
  return (
    <div className={cx("gtabs", className)} role="tablist" aria-label={label} ref={box}>
      {at && <i className="gtabs-mark" style={{ transform: `translateX(${at.left}px)`, width: at.width }} />}
      {items.map(([id, name]) => <button key={id} type="button" role="tab" aria-selected={id === value} onClick={() => onChange(id)}>{name}</button>)}
    </div>
  );
}
export function Chips<T extends string>({ items, value, onChange }: { items: readonly (readonly [T, ReactNode])[]; value: T; onChange: (next: T) => void }) {
  return <div className="chips">{items.map(([id, name]) => <button key={id} type="button" className="chip" aria-pressed={id === value} onClick={() => onChange(id)}>{name}</button>)}</div>;
}

type FieldProps = { label?: string; hint?: ReactNode; icon?: string; after?: ReactNode };
export function Field({ label, hint, icon, after, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & FieldProps) {
  const id = useId();
  return <div className={cx("gf", className)}>{label && <label htmlFor={id}>{label}</label>}<div className="gf-box">{icon && <MaterialIcon name={icon} size={19} />}<input id={id} spellCheck={false} {...rest} />{after}</div>{hint && <small>{hint}</small>}</div>;
}
/** A field that grows with its text. */
export function Area({ label, hint, className, most = 260, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string; hint?: ReactNode; most?: number }) {
  const id = useId(), node = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { const area = node.current; if (area) { area.style.height = "0"; area.style.height = `${Math.max(rest.rows ? rest.rows * 21 + 20 : 0, Math.min(most, area.scrollHeight + 2))}px`; } }, [rest.value, rest.rows, most]);
  return <div className={cx("gf", className)}>{label && <label htmlFor={id}>{label}</label>}<div className="gf-box"><textarea id={id} ref={node} rows={1} {...rest} /></div>{hint && <small>{hint}</small>}</div>;
}
export const Pick = ({ label, value, options, onChange }: { label: string; value: string; options: readonly (readonly [string, string])[]; onChange: (next: string) => void }) => {
  const id = useId();
  return <div className="gf"><label htmlFor={id}>{label}</label><div className="gf-box select"><select id={id} value={value} onChange={(event) => onChange(event.target.value)}>{options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select><MaterialIcon name="expand_more" size={20} /></div></div>;
};

const layers: (() => void)[] = [];
/** The highest open layer closes first. */
export const closeTop = () => { const top = layers[layers.length - 1]; top?.(); return Boolean(top); };
export function useLayer(close: () => void, open = true) {
  const now = useRef(close);
  now.current = close;
  useEffect(() => {
    if (!open) return;
    const one = () => now.current();
    layers.push(one);
    return () => { layers.splice(layers.indexOf(one), 1); };
  }, [open]);
}

export function Sheet({ title, children, onClose, wide, foot, className }: { title?: ReactNode; children: ReactNode; onClose: () => void; wide?: boolean; foot?: ReactNode; className?: string }) {
  const [out, setOut] = useState(false), box = useRef<HTMLDivElement>(null);
  const close = () => { if (!out) { setOut(true); setTimeout(onClose, 150); } };
  useLayer(close);
  useEffect(() => { const before = document.activeElement; const first = box.current?.querySelector<HTMLElement>("[autofocus], input, textarea"); (first ?? box.current)?.focus(); return () => { if (before instanceof HTMLElement) before.focus({ preventScroll: true }); }; }, []);
  return createPortal(
    <div className={cx("sheet-back", out && "out")} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className={cx("sheet", wide && "wide", className)} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined} ref={box} tabIndex={-1}
        onKeyDown={(event) => { if (event.key === "Tab") trap(event.currentTarget, event); }}>
        {title && <header className="sheet-head"><h2>{title}</h2><Key icon="close" label="Закрыть" onClick={close} /></header>}
        <div className="sheet-body">{children}</div>
        {foot && <footer className="sheet-foot">{foot}</footer>}
      </div>
    </div>, document.body);
}
function trap(box: HTMLElement, event: { shiftKey: boolean; preventDefault: () => void }) {
  const all = [...box.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea, select, a[href]")].filter((node) => node.offsetParent);
  const edge = event.shiftKey ? all[0] : all[all.length - 1];
  if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? all[all.length - 1] : all[0])?.focus(); }
}

export interface MenuItem { icon?: string; label: string; danger?: boolean; off?: boolean; onClick: () => void }
export type MenuAt = { x: number; y: number; items: (MenuItem | null)[]; head?: ReactNode };
export function Menu({ at, onClose }: { at: MenuAt; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ left: at.x, top: at.y, visibility: "hidden" });
  useLayer(onClose);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const { offsetWidth: w, offsetHeight: h } = node, left = Math.max(8, Math.min(at.x, innerWidth - w - 8)), below = at.y + h + 8 <= innerHeight;
    setPlace({ left, top: below ? at.y : Math.max(8, at.y - h), transformOrigin: `${at.x - left}px ${below ? 0 : h}px` });
    node.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [at]);
  return createPortal(
    <div className="menu-back" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }} onContextMenu={(event) => { event.preventDefault(); onClose(); }}>
      <div className="gmenu" role="menu" ref={box} style={place} onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const all = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")], now = all.indexOf(document.activeElement as HTMLElement);
        all[(now + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
      }}>
        {at.head}
        {at.items.map((item, index) => item ? <button key={index} type="button" role="menuitem" disabled={item.off} className={item.danger ? "danger" : ""} onClick={() => { onClose(); item.onClick(); }}>{item.icon && <MaterialIcon name={item.icon} size={19} />}{item.label}</button> : <hr key={index} />)}
      </div>
    </div>, document.body);
}
/** A menu by the right button of the mouse and by a key on the row. */
export function useMenu(): [ReactNode, (event: { clientX: number; clientY: number; preventDefault: () => void; currentTarget?: EventTarget | null }, items: (MenuItem | null)[], head?: ReactNode) => void] {
  const [at, setAt] = useState<MenuAt | null>(null);
  return [at && <Menu at={at} onClose={() => setAt(null)} />, (event, items, head) => {
    event.preventDefault();
    let { clientX: x, clientY: y } = event;
    if (!x && !y && event.currentTarget instanceof HTMLElement) { const r = event.currentTarget.getBoundingClientRect(); x = r.left; y = r.bottom; }
    setAt({ x, y, items, head });
  }];
}

let asking: ((ask: Question | null) => void) | null = null;
interface Question { title: string; text?: string; yes: string; danger?: boolean; input?: { value: string; label: string; most?: number }; done: (answer: string | null) => void }
/** One question over everything. The answer is null when the person changed their mind. */
export const askFor = (question: Omit<Question, "done">) => new Promise<string | null>((done) => { if (asking) asking({ ...question, done }); else done(null); });
export const sure = async (title: string, text: string, yes: string, danger = true) => (await askFor({ title, text, yes, danger })) !== null;
export function Asker() {
  const [now, setNow] = useState<Question | null>(null), [text, setText] = useState("");
  useEffect(() => { asking = (next) => { setNow(next); setText(next?.input?.value ?? ""); }; return () => { asking = null; }; }, []);
  if (!now) return null;
  const end = (answer: string | null) => { now.done(answer); setNow(null); };
  const ready = !now.input || Boolean(text.trim());
  return (
    <Sheet title={now.title} onClose={() => end(null)} foot={<><Button look="plain" onClick={() => end(null)}>Отмена</Button><Button look={now.danger ? "danger" : "main"} disabled={!ready} onClick={() => end(now.input ? text.trim() : "")}>{now.yes}</Button></>}>
      {now.text && <p className="muted">{now.text}</p>}
      {now.input && <form onSubmit={(event) => { event.preventDefault(); if (ready) end(text.trim()); }}><Field label={now.input.label} value={text} maxLength={now.input.most ?? 80} onChange={(event) => setText(event.target.value)} autoFocus /></form>}
    </Sheet>
  );
}

/** An odd answer of the server spoils one section and not the whole window. */
export class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() { return this.state.broken ? <Empty icon="error" title="Раздел не открылся" text="Сервер прислал то, чего программа не ждала. Попробуйте ещё раз."><Button look="main" icon="refresh" onClick={() => this.setState({ broken: false })}>Повторить</Button></Empty> : this.props.children; }
}
export function Empty({ icon, title, text, children }: { icon: string; title: string; text?: ReactNode; children?: ReactNode }) {
  return <div className="g-empty"><span className="g-empty-ico"><MaterialIcon name={icon} size={30} /></span><h2>{title}</h2>{text && <p>{text}</p>}{children && <div className="row center">{children}</div>}</div>;
}
export const Bones = ({ rows = 5, tall = 64 }: { rows?: number; tall?: number }) => <div className="bones" aria-label="Загружаю" role="status">{Array.from({ length: rows }, (_, at) => <i key={at} style={{ height: tall }} />)}</div>;
/** Why there is nothing to see, and what to do about it. */
export function Trouble({ error, retry, onLogin, onSite }: { error: WireError; retry: () => void; onLogin?: () => void; onSite?: () => void }) {
  if (error.status === 401) return <Empty icon="lock_open" title="Нужен вход" text="Войдите, чтобы открыть этот раздел.">{onLogin && <Button look="main" onClick={onLogin}>Войти</Button>}</Empty>;
  if (error.status === 404) return <Empty icon="update" title="Сервер ещё не обновлён" text="Раздел появится здесь после обновления сайта.">{onSite && <Button look="main" onClick={onSite}>Открыть на сайте</Button>}<Button onClick={retry}>Проверить снова</Button></Empty>;
  return <Empty icon={error.offline ? "cloud_off" : "error"} title={error.offline ? "Нет связи" : "Не загрузилось"} text={error.message}><Button look="main" icon="refresh" onClick={retry}>Повторить</Button></Empty>;
}

/** The picture of a person, or the first letter of the name; the ring says who this is. */
export function Avatar({ name, image, size = 44, ring, online }: { name: string; image?: string | null; size?: number; ring?: "gold" | "violet" | null; online?: boolean }) {
  const [broken, setBroken] = useState("");
  const src = image && image !== broken ? media(image) : "";
  const hue = [...name].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span className={cx("av", ring)} style={{ width: size, height: size, fontSize: size * 0.42, "--hue": hue } as CSSProperties} aria-hidden="true">
      {src ? <img src={src} alt="" loading="lazy" onError={() => setBroken(image ?? "")} /> : (name.trim()[0] ?? "?").toUpperCase()}
      {online && <i className="av-on" />}
    </span>
  );
}

export function Img({ src, alt = "", className, onClick }: { src: string; alt?: string; className?: string; onClick?: () => void }) {
  const [state, setState] = useState<"" | "ready" | "bad">("");
  useEffect(() => setState(""), [src]);
  if (state === "bad") return <span className={cx("img bad", className)}><MaterialIcon name="image" size={26} /></span>;
  const image = <img src={media(src)} alt={alt} loading="lazy" decoding="async" className={state} onLoad={() => setState("ready")} onError={() => setState("bad")} />;
  return onClick ? <button type="button" className={cx("img", className)} onClick={onClick} aria-label={alt || "Открыть фото"}>{image}</button> : <span className={cx("img", className)}>{image}</span>;
}

export interface Shown { url: string; name: string; kind?: "image" | "video"; note?: string }
/** Pictures and films over the whole window. */
export function Viewer({ items, start, onClose }: { items: Shown[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start), [zoom, setZoom] = useState(1);
  const item = items[at] ?? items[0];
  const go = (step: number) => { setZoom(1); setAt((now) => (now + step + items.length) % items.length); };
  useLayer(onClose);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "ArrowRight") go(1); else if (event.key === "ArrowLeft") go(-1); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const film = useMediaSrc(item?.kind === "video" ? item.url : null);
  if (!item) return null;
  return createPortal(
    <div className="viewer" role="dialog" aria-modal="true" aria-label={item.name} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }} onWheel={(event) => setZoom((now) => Math.max(1, Math.min(6, now * (event.deltaY < 0 ? 1.15 : 0.87))))}>
      {item.kind === "video" ? <video src={film || undefined} controls autoPlay /> : <img key={item.url} src={media(item.url)} alt={item.name} style={{ transform: `scale(${zoom})` }} onDoubleClick={() => setZoom(zoom > 1 ? 1 : 2.5)} draggable={false} />}
      <div className="viewer-top"><span><b>{item.name}</b>{item.note && <small>{item.note}</small>}</span>
        {item.url.startsWith("/") && <Key icon="download" label="Скачать" onClick={() => void save(item.url, item.name).then(() => toast("Скачиваю в папку загрузок")).catch(fail)} />}
        <Key icon="close" label="Закрыть" onClick={onClose} /></div>
      {items.length > 1 && <><Key className="viewer-side left" icon="chevron_left" size={30} label="Назад" onClick={() => go(-1)} /><Key className="viewer-side right" icon="chevron_right" size={30} label="Дальше" onClick={() => go(1)} /></>}
    </div>, document.body);
}

let playing: HTMLAudioElement | null = null;
/** A sound: one plays at a time. */
export function Sound({ url, name, note, voice }: { url: string; name?: string; note?: string; voice?: boolean }) {
  const [wanted, setWanted] = useState(!url.startsWith("/")), [on, setOn] = useState(false), [at, setAt] = useState(0), [length, setLength] = useState(0), [speed, setSpeed] = useState(1);
  const audio = useRef<HTMLAudioElement>(null), start = useRef(false), src = useMediaSrc(url, wanted);
  useEffect(() => { if (src && start.current) { start.current = false; void audio.current?.play().catch(() => toast("Звук не воспроизводится")); } }, [src]);
  const toggle = () => {
    const node = audio.current;
    if (!node) return;
    if (!src) { start.current = true; setWanted(true); return; }
    if (node.paused) void node.play().catch(() => toast("Звук не воспроизводится")); else node.pause();
  };
  const part = length ? at / length : 0;
  return (
    <div className={cx("sound", voice && "voice")}>
      <button type="button" className="sound-play" aria-label={on ? "Пауза" : "Слушать"} onClick={toggle}>{wanted && !src ? <span className="spinner" /> : <MaterialIcon name={on ? "pause" : "play_arrow"} size={24} />}</button>
      <div className="sound-body">
        {name && <b>{name}</b>}
        <input type="range" min={0} max={1000} value={Math.round(part * 1000)} aria-label="Место в записи" style={{ "--fill": `${part * 100}%` } as CSSProperties} onChange={(event) => { const node = audio.current; if (node && length) { node.currentTime = (Number(event.target.value) / 1000) * length; setAt(node.currentTime); } }} />
        <small>{clock(at)}{length ? ` / ${clock(length)}` : ""}{note ? ` · ${note}` : ""}</small>
      </div>
      {voice && <button type="button" className="sound-speed" onClick={() => { const next = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1; setSpeed(next); if (audio.current) audio.current.playbackRate = next; }}>{speed}×</button>}
      <audio ref={audio} src={src || undefined} preload="metadata" onPlay={(event) => { if (playing && playing !== event.currentTarget) playing.pause(); playing = event.currentTarget; event.currentTarget.playbackRate = speed; setOn(true); }} onPause={() => setOn(false)} onEnded={() => { setOn(false); setAt(0); }}
        onTimeUpdate={(event) => setAt(event.currentTarget.currentTime)} onLoadedMetadata={(event) => { const all = event.currentTarget.duration; setLength(Number.isFinite(all) ? all : 0); }} />
    </div>
  );
}

/** Keeps a conversation at its end while pictures and words are still coming. */
export function useStick(stuck: { current: boolean }) {
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = inner.current;
    if (!node) return;
    const watch = new ResizeObserver(() => { const box = node.parentElement; if (box && stuck.current) box.scrollTop = box.scrollHeight; });
    watch.observe(node);
    return () => watch.disconnect();
  }, [stuck]);
  return inner;
}

// ---------- words ----------
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
export const plural = (n: number, one: string, few: string, many: string) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many; };
export const count = (n: number, one: string, few: string, many: string) => `${grouped(n)} ${plural(n, one, few, many)}`;
export const grouped = (n: number) => Math.round(n).toLocaleString("ru-RU").replace(/\s/g, "\u00a0");
export const vubles = (n: number) => count(n, "вубль", "вубля", "вублей");
export const size = (bytes: number) => bytes < 1024 ? `${bytes} Б` : bytes < 1048576 ? `${(bytes / 1024).toFixed(0)} КБ` : bytes < 1073741824 ? `${(bytes / 1048576).toFixed(1).replace(".", ",")} МБ` : `${(bytes / 1073741824).toFixed(2).replace(".", ",")} ГБ`;
/** Time as a number, as ISO or as PostgreSQL writes it: "2026-12-26 00:03:12.123456+00". Not every engine reads the last one. */
export const time = (at: unknown) => { const n = typeof at === "number" ? at : Date.parse(String(at ?? "").replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/, "$1T$2").replace(/(\.\d{3})\d+/, "$1").replace(/(T[\d:.]+[+-]\d\d)$/, "$1:00")); return Number.isFinite(n) ? n : 0; };
export function when(at: unknown): string {
  const ms = time(at);
  if (!ms) return "";
  const date = new Date(ms), now = new Date(), day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), days = Math.round((day(now) - day(date)) / 86400000);
  if (days === 0) return date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return "вчера";
  if (days > 1 && days < 7) return date.toLocaleDateString("ru-RU", { weekday: "short" });
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
export const day = (at: unknown) => { const ms = time(at); return ms ? new Date(ms).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }) : ""; };
export const copy = (text: string, note = "Скопировано") => void navigator.clipboard.writeText(text).then(() => toast(note)).catch(() => toast("Не получилось скопировать"));
export const pickFiles = (accept = "", many = false) => new Promise<File[]>((done) => {
  const input = document.createElement("input");
  input.type = "file"; input.accept = accept; input.multiple = many;
  input.onchange = () => done([...(input.files ?? [])]);
  input.oncancel = () => done([]);
  input.click();
});
/** A picture made no larger than needed, as JPEG. */
export async function shrink(file: Blob, side: number, most: number, square = false): Promise<Blob> {
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d");
  if (!context) throw new Error("Картинка не открывается");
  const edge = Math.min(image.width, image.height), scale = Math.min(1, side / (square ? edge : Math.max(image.width, image.height)));
  canvas.width = Math.round((square ? edge : image.width) * scale); canvas.height = Math.round((square ? edge : image.height) * scale);
  context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height);
  if (square) context.drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, canvas.width, canvas.height); else context.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (let quality = 0.9; quality > 0.25; quality -= 0.12) {
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (blob && blob.size <= most) return blob;
  }
  throw new Error("Картинка слишком большая");
}
