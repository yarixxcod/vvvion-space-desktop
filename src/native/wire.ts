import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { LINUX } from "../platform";

/** A refusal or a lost connection. Status 0: there was no answer at all. */
export class WireError extends Error {
  constructor(readonly status: number, message: string, readonly code = "") { super(message); }
  get offline() { return this.status === 0; }
}
type Row = Record<string, unknown>;
interface Answer { status: number; body: unknown }

const said = (status: number) =>
  status === 401 ? "Войдите в аккаунт" : status === 404 ? "На сервере этого раздела ещё нет" : status === 429 ? "Слишком часто. Подождите минуту" : status >= 500 ? "Сервер не ответил. Повторите чуть позже" : "Не получилось. Повторите ещё раз";
function open<T>(answer: Answer): T {
  if (answer.status >= 200 && answer.status < 300) return answer.body as T;
  const row = (answer.body ?? {}) as Row;
  throw new WireError(answer.status, typeof row.message === "string" && row.message ? row.message : typeof row.error === "string" && row.error ? row.error : said(answer.status), typeof row.code === "string" ? row.code : "");
}

export const uid = (): string => crypto.randomUUID();
export const q = encodeURIComponent;
export const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const get = async <T>(path: string, seconds?: number) => open<T>(await invoke<Answer>("wire_call", { ask: { path, seconds, lang: "ru" } }));
export const post = async <T>(path: string, body: unknown, key?: string, seconds?: number) =>
  open<T>(await invoke<Answer>("wire_call", { ask: { post: true, path, body, key, seconds, lang: "ru" } }));
export const site = async <T>(path: string, body?: unknown) =>
  open<T>(await invoke<Answer>("wire_call", { ask: { post: body !== undefined, path, body, site: true } }));

export async function base64(data: Blob): Promise<string> {
  const reader = new FileReader();
  return new Promise((done, fail) => {
    reader.onload = () => done(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => fail(new Error("Файл не читается"));
    reader.readAsDataURL(data);
  });
}
export const send = async <T>(path: string, data: Blob, mime = data.type || "application/octet-stream") =>
  open<T>(await invoke<Answer>("wire_send", { path, mime, data: await base64(data) }));
export async function form<T>(path: string, fields: Record<string, string | undefined | null>, files: File[], atSite = false) {
  const parts = await Promise.all(files.map(async (file) => ({ name: file.name, mime: file.type || "application/octet-stream", data: await base64(file) })));
  return open<T>(await invoke<Answer>("wire_form", { path, site: atSite, fields: Object.entries(fields).filter((pair): pair is [string, string] => typeof pair[1] === "string"), files: parts }));
}
/** A request whose answer is a file: a voice, a sound. */
export async function make(path: string, body: unknown, seconds = 150, atSite = false): Promise<Blob> {
  const answer = await invoke<{ status: number; mime: string; data: string; message: string }>("wire_bytes", { ask: { post: true, path, body, seconds, site: atSite, lang: "ru" } });
  if (answer.status < 200 || answer.status >= 300) throw new WireError(answer.status, answer.message || said(answer.status));
  return new Blob([Uint8Array.from(atob(answer.data), (c) => c.charCodeAt(0))], { type: answer.mime });
}

export interface StreamEvent { name: string; data: string; id: string }
type Heard = ({ type: "event" } & StreamEvent) | { type: "end"; status: number; message: string };
/** A line of server events. The answer closes it. */
export function stream(ask: { path: string; body?: unknown; key?: string; after?: string }, onEvent: (event: StreamEvent) => void, onEnd: (status: number, message: string) => void): () => void {
  const id = uid();
  let over = false;
  const on = new Channel<Heard>();
  on.onmessage = (heard) => {
    if (over) return;
    if (heard.type === "event") onEvent(heard);
    else { over = true; onEnd(heard.status, heard.message); }
  };
  void invoke("wire_stream", { id, ask: { post: ask.body !== undefined, path: ask.path, body: ask.body, key: ask.key, lang: "ru" }, after: ask.after ?? null, on }).catch((error) => {
    if (!over) { over = true; onEnd(0, String(error)); }
  });
  return () => { if (!over) { over = true; void invoke("wire_cancel", { id }).catch(() => {}); } };
}

const BASE = convertFileSrc("", "vvmedia").replace(/\/$/, "");
/** The address of a file of the account for `src`. Only addresses of our own server go through the program. */
export function media(path: string | null | undefined): string {
  if (!path) return "";
  if (path.startsWith("/")) return BASE + path;
  if (path.startsWith("https://vvvion.space/")) return BASE + path.slice(20);
  return /^(https:|data:|blob:)/.test(path) ? path : "";
}
export const api1 = (path: string) => `/api/mobile/v1${path}`;
export const save = (path: string, name: string) => invoke<void>("wire_save", { path, name });

/** WebKitGTK plays only what lies in memory: there a sound or a film is read first. */
export function useMediaSrc(path: string | null | undefined, wanted = true): string {
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (!path || !wanted) return;
    if (!LINUX || !path.startsWith("/")) { setSrc(media(path)); return; }
    let url = "", alive = true;
    void fetch(media(path)).then((answer) => (answer.ok ? answer.blob() : Promise.reject(new Error()))).then((blob) => { if (alive) { url = URL.createObjectURL(blob); setSrc(url); } }).catch(() => { if (alive) setSrc(media(path)); });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [path, wanted]);
  return src;
}

// ---------- what was read stays while the program runs: a section opens at once and is read again behind ----------
const kept = new Map<string, unknown>();
export const forgetAll = () => { kept.clear(); };
export const keep = (path: string, value: unknown) => { kept.set(path, value); };
export interface Loaded<T> { data: T | null; error: WireError | null; busy: boolean; reload: () => Promise<void>; set: (next: T | ((now: T) => T)) => void }
export function useLoad<T>(path: string | null, every = 0): Loaded<T> {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: WireError | null; busy: boolean }>({ path, data: path ? ((kept.get(path) as T) ?? null) : null, error: null, busy: Boolean(path) });
  const current = useRef(path);
  current.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await get<T>(path);
      kept.set(path, data);
      if (current.current === path) setState({ path, data, error: null, busy: false });
    } catch (error) {
      if (current.current === path) setState((now) => ({ ...now, path, error: error instanceof WireError ? error : new WireError(0, String(error)), busy: false }));
    }
  }, [path]);
  useEffect(() => {
    setState({ path, data: path ? ((kept.get(path) as T) ?? null) : null, error: null, busy: Boolean(path) });
    void reload();
    if (!every || !path) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, every);
    return () => clearInterval(timer);
  }, [path, every, reload]);
  const set = useCallback((next: T | ((now: T) => T)) => {
    setState((now) => {
      const data = typeof next === "function" ? (now.data === null ? null : (next as (now: T) => T)(now.data)) : next;
      if (path) kept.set(path, data);
      return { ...now, data };
    });
  }, [path]);
  const mine = state.path === path;
  return { data: mine ? state.data : path ? ((kept.get(path) as T) ?? null) : null, error: mine ? state.error : null, busy: state.busy, reload, set };
}

/** A small choice of this computer. */
export function useStored<T>(name: string, first: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => { try { const raw = localStorage.getItem(`vv.${name}`); return raw === null ? first : (JSON.parse(raw) as T); } catch { return first; } });
  const keepIt = useCallback((next: T) => { setValue(next); try { localStorage.setItem(`vv.${name}`, JSON.stringify(next)); } catch { /* the choice lives until the program closes */ } }, [name]);
  return [value, keepIt];
}
