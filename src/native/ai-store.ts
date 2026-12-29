import { useSyncExternalStore } from "react";
import { shrink, toast } from "./kit";
import { patiently, upload } from "./upload";
import { base64, get, post, q, stream, uid, WireError, words, type StreamEvent } from "./wire";

export interface AiChat { id: string; title: string; preview: string; at: number; unread: boolean; live: boolean; pinned: boolean }
export interface AiSource { title: string; url: string }
export interface AiStep { id: string; tool: string; label: string; detail: string; status: string; ms?: number; note?: string; links?: AiSource[]; image?: string | null; parent?: string | null }
export interface AiFile { id: string; name: string; mime: string; size: number; url?: string | null; thumb?: string | null }
export interface Turn {
  id: string; role: "user" | "assistant"; text: string; at: number; modelLabel?: string; model?: string; error?: string | null; live?: boolean; stopped?: boolean; imageUrl?: string | null;
  sources?: AiSource[]; steps?: AiStep[]; files?: AiFile[]; taskId?: string | null; reasoning?: string | null; reactions?: string[]; modelReaction?: string | null; usage?: { in: number; out: number; think?: number } | null; truncated?: boolean;
}
export interface AiModel { id: string; name: string; premium: boolean; icon: string; reasoning: string[]; kb: number }
export interface AiRole { id: string; name: string; role: string; face: string; open: boolean; price: number }
export interface Picked { file: File; view: string }

interface State {
  guest: boolean; chats: AiChat[] | null; chatId: string | null; title: string; turns: Turn[]; loading: boolean; running: boolean; stopping: boolean; problem: string; preparing: number | null;
  models: AiModel[]; images: AiModel[]; roles: AiRole[]; model: string; imageModel: string; role: string; web: boolean; agent: boolean; format: "" | "image" | "scenario"; reasoning: string; questions: boolean;
  draft: string; picked: Picked[]; editing: string | null;
}
export const PICTURES = 4, FILES = 6, QUESTION = 24_000;
const kept = (name: string, first = "") => { try { return localStorage.getItem(`vv.ai.${name}`) ?? first; } catch { return first; } };
const keep = (name: string, value: string) => { try { localStorage.setItem(`vv.ai.${name}`, value); } catch { /* the choice lives until the program closes */ } };

let state: State = {
  guest: true, chats: null, chatId: null, title: "", turns: [], loading: false, running: false, stopping: false, problem: "", preparing: null,
  models: [], images: [], roles: [], model: kept("model"), imageModel: kept("image"), role: "", web: false, agent: false, format: "", reasoning: kept("reasoning", "auto"), questions: kept("questions", "1") === "1",
  draft: "", picked: [], editing: null,
};
const ears = new Set<() => void>();
const set = (next: Partial<State>) => { state = { ...state, ...next }; for (const ear of ears) ear(); };
export const useAi = () => useSyncExternalStore((ear) => { ears.add(ear); return () => { ears.delete(ear); }; }, () => state);
export const aiState = () => state;
const settle = (id: string, change: (turn: Turn) => Turn) => set({ turns: state.turns.map((turn) => (turn.id === id ? change(turn) : turn)) });

let stop: (() => void) | null = null, stamp = "", edits = 0, talk = 0;
const gone = new Set<string>();

/** Another account, or none: nothing of the one before stays. */
export function aiAccount(signedIn: boolean) {
  stop?.(); stop = null; talk++; stamp = ""; gone.clear();
  set({ guest: !signedIn, chats: signedIn ? null : [], chatId: null, title: "", turns: signedIn ? [] : guestTurns(), loading: false, running: false, problem: "", preparing: null, editing: null, agent: false, format: "", role: "" });
  void loadModels();
  if (signedIn) void refreshChats();
}
function guestTurns(): Turn[] { try { return JSON.parse(kept("guest", "[]")) as Turn[]; } catch { return []; } }

async function loadModels() {
  try {
    const [list, more] = await Promise.all([
      get<{ models: { id: string; displayName: string; type: string; contextKb: number; premium: boolean }[]; default: string }>("/models"),
      get<{ models: Partial<AiModel>[]; images: Partial<AiModel>[]; personas: AiRole[]; persona: string }>("/ai/options").catch(() => null),
    ]);
    const known = new Map((more?.models ?? []).map((one) => [one.id, one]));
    const full = (one: Partial<AiModel>, kb = 0): AiModel => ({ id: one.id ?? "", name: one.name ?? one.id ?? "", premium: Boolean(one.premium), icon: one.icon ?? "", reasoning: one.reasoning ?? [], kb });
    const models = list.models.filter((one) => one.type === "chat").map((one) => full({ ...known.get(one.id), id: one.id, name: one.displayName, premium: one.premium || known.get(one.id)?.premium }, one.contextKb));
    const images = (more?.images ?? []).map((one) => full(one));
    set({ models, images, roles: more?.personas ?? [], role: more?.persona ?? "", model: models.some((one) => one.id === state.model) ? state.model : list.default || models[0]?.id || "", imageModel: images.some((one) => one.id === state.imageModel) ? state.imageModel : images[0]?.id ?? "" });
  } catch (error) { if (!state.models.length) set({ problem: words(error) }); }
}
export async function refreshChats() {
  if (state.guest) return;
  const asked = edits;
  try {
    const answer = await get<{ chats: AiChat[]; stamp: string; same?: boolean }>(`/ai/chats${stamp && state.chats ? `?stamp=${q(stamp)}` : ""}`);
    if (answer.same || asked !== edits) return;
    stamp = answer.stamp;
    set({ chats: answer.chats.filter((chat) => !gone.has(chat.id)) });
  } catch (error) { if (!state.chats && !state.problem) set({ problem: words(error) }); }
}
let readAt = 0;
/** While the section is seen, the talks follow what happens on other devices. */
export async function beat() {
  const id = state.chatId;
  await refreshChats();
  if (!id || id !== state.chatId || state.running || state.loading) return;
  const now = state.chats?.find((chat) => chat.id === id);
  if (state.turns.at(-1)?.live || (now && now.at !== readAt)) { readAt = now?.at ?? readAt; await load(id); }
}
async function load(id: string, mine = false) {
  const asked = edits;
  try {
    const answer = await get<{ title: string; messages: Turn[] }>(`/ai/chat?id=${q(id)}`);
    if (state.chatId !== id || (state.running && !mine) || asked !== edits) return;
    set({ title: answer.title, problem: "", loading: false, turns: answer.messages.map((turn) => (turn.live && Date.now() - turn.at > 300_000 ? { ...turn, live: false, error: turn.error ?? (turn.text ? null : "Ответ не пришёл") } : turn)) });
  } catch (error) {
    if (state.chatId !== id) return;
    if (error instanceof WireError && error.status === 404 && !mine && state.turns.length) { fresh(); toast("Диалог удалён на другом устройстве"); }
    else if (!state.turns.length) set({ problem: words(error), loading: false });
    else set({ loading: false });
  }
}
/** Leaving an answer does not stop it: the server finishes and saves it. */
function detach() { stop?.(); stop = null; talk++; }
export function fresh() {
  detach();
  if (state.guest) keep("guest", "[]");
  set({ chatId: null, title: "", turns: [], problem: "", loading: false, running: false, preparing: null, editing: null });
}
export function openChat(id: string) {
  if (id === state.chatId && state.turns.length) return;
  detach();
  const row = state.chats?.find((chat) => chat.id === id);
  readAt = row?.at ?? 0;
  set({ chatId: id, title: row?.title ?? "", turns: [], problem: "", loading: true, running: false, preparing: null, editing: null, chats: state.chats?.map((chat) => (chat.id === id ? { ...chat, unread: false } : chat)) ?? null });
  void load(id);
}
export const reload = () => { if (state.chatId) { set({ loading: !state.turns.length, problem: "" }); void load(state.chatId); } else { set({ problem: "" }); void loadModels(); void refreshChats(); } };

async function change(row: AiChat, body: Record<string, unknown>, look: (all: AiChat[]) => AiChat[]) {
  const before = state.chats;
  edits++;
  set({ chats: before && look(before) });
  try { await post("/ai/act", { ...body, chatId: row.id }); } catch (error) { if (!(error instanceof WireError && error.status === 404)) { gone.delete(row.id); set({ chats: before }); toast(words(error)); } }
  edits++; stamp = "";
  await refreshChats();
}
export const rename = (row: AiChat, title: string) => { if (state.chatId === row.id) set({ title }); return change(row, { action: "rename", title }, (all) => all.map((one) => (one.id === row.id ? { ...one, title } : one))); };
export const pin = (row: AiChat) => change(row, { action: "pin", on: !row.pinned }, (all) => all.map((one) => (one.id === row.id ? { ...one, pinned: !row.pinned } : one)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at));
export const unread = (row: AiChat) => change(row, { action: "unread", on: !row.unread }, (all) => all.map((one) => (one.id === row.id ? { ...one, unread: !row.unread } : one)));
export const remove = (row: AiChat) => { gone.add(row.id); if (state.chatId === row.id) fresh(); return change(row, { action: "delete" }, (all) => all.filter((one) => one.id !== row.id)); };

export const setDraft = (draft: string) => set({ draft });
export const tune = (next: Partial<Pick<State, "model" | "imageModel" | "web" | "agent" | "format" | "reasoning" | "questions">>) => {
  set(next);
  if (next.model !== undefined) keep("model", next.model);
  if (next.imageModel !== undefined) keep("image", next.imageModel);
  if (next.reasoning !== undefined) keep("reasoning", next.reasoning);
  if (next.questions !== undefined) keep("questions", next.questions ? "1" : "0");
};
export async function setRole(id: string) { const before = state.role; set({ role: id }); try { await post("/ai/act", { action: "persona", id }); } catch (error) { set({ role: before }); toast(words(error)); } }

export function attach(files: File[]) {
  if (!files.length) return;
  if (state.guest) { toast("Файлы к вопросу доступны после входа"); return; }
  const all = [...state.picked];
  let left = 0;
  for (const file of files) {
    const picture = file.type.startsWith("image/"), same = all.filter((one) => one.file.type.startsWith("image/") === picture).length;
    if (same >= (picture ? PICTURES : FILES)) { left++; continue; }
    all.push({ file, view: picture ? URL.createObjectURL(file) : "" });
  }
  if (left) toast(`К вопросу можно приложить до ${PICTURES} картинок и ${FILES} других файлов`);
  set({ picked: all });
}
export const detachFile = (one: Picked) => { if (one.view) URL.revokeObjectURL(one.view); set({ picked: state.picked.filter((other) => other !== one) }); };

export const edit = (turn: Turn | null) => set({ editing: turn?.id ?? null, draft: turn?.text ?? "" });
export const quote = (turn: Turn) => set({ draft: `> ${turn.text.replace(/\s+/g, " ").trim().slice(0, 240)}\n\n${state.draft}` });
export function submit() {
  const text = state.draft.trim(), files = state.picked;
  if (state.running || (!text && !files.length)) return;
  if (text.length > QUESTION) { toast(`Вопрос длиннее ${QUESTION} знаков. Сократите его или приложите файлом`); return; }
  const old = state.editing && state.turns.find((turn) => turn.id === state.editing);
  set({ draft: "", picked: [], editing: null });
  if (old) void redo(old, text || old.text, files); else ask(text || "Посмотри файл", files);
}
export const say = (text: string) => { if (!state.running && text.trim()) ask(text.trim(), []); };
export const goOn = () => say("Продолжи последний ответ с места обрыва. Не повторяй начало и не запускай инструменты заново.");
export function again(turn: Turn) {
  const at = state.turns.findIndex((one) => one.id === turn.id), question = state.turns.slice(0, at + 1).reverse().find((one) => one.role === "user");
  if (question && !state.running) void redo(question, question.text, []);
}
/** The question and everything after it give place to the new one, here and in the account. */
async function redo(question: Turn, text: string, files: Picked[]) {
  const at = state.turns.findIndex((turn) => turn.id === question.id), id = state.chatId;
  if (at < 0) return;
  set({ turns: state.turns.slice(0, at) });
  if (!state.guest && id && !question.id.startsWith("q-")) try { await post("/ai/act", { action: "trim", chatId: id, messageId: question.id }); } catch { /* a question that never reached the account has nothing to remove there */ }
  if (state.chatId === id) ask(text, files, question.files ?? []);
}
export async function react(turn: Turn, kind: string) {
  const on = !(turn.reactions ?? []).includes(kind);
  settle(turn.id, (now) => ({ ...now, reactions: on ? [...(now.reactions ?? []), kind] : (now.reactions ?? []).filter((one) => one !== kind) }));
  try { await post("/ai/act", { action: "react", chatId: state.chatId, messageId: turn.id, reaction: kind, on }); } catch (error) { settle(turn.id, (now) => ({ ...now, reactions: turn.reactions })); toast(words(error)); }
}
export async function drop(turn: Turn) {
  const before = state.turns, id = state.chatId;
  edits++;
  set({ turns: before.filter((one) => one.id !== turn.id) });
  try { if (!state.guest) await post("/ai/act", { action: "delete-message", chatId: id, messageId: turn.id }); edits++; } catch (error) { if (state.chatId === id) { set({ turns: before }); toast(words(error)); } }
}

function history(turns: Turn[], question: string) {
  let left = 44_000 - question.length;
  const out: { role: string; content: string }[] = [];
  for (const turn of [...turns].reverse()) {
    if (!turn.text.trim() || turn.error) continue;
    left -= turn.text.length;
    if (left < 0 || out.length >= 30) break;
    out.unshift({ role: turn.role, content: turn.text.slice(0, 24_000) });
  }
  while (out[0]?.role === "assistant") out.shift();
  return [...out, { role: "user", content: question }];
}
const UPLOADED = /^[0-9a-f-]{36}$/i;
function ask(text: string, files: Picked[], old: AiFile[] = []) {
  const id = state.chatId ?? uid(), before = state.turns, answer = uid(), now = Date.now(), my = ++talk, s = state;
  const model = s.models.find((one) => one.id === s.model);
  set({
    chatId: id, title: s.title || text.replace(/\s+/g, " ").slice(0, 60), running: true, stopping: false, problem: "",
    turns: [...before, { id: `q-${answer}`, role: "user", text, at: now, files: [...old, ...files.map((one) => ({ id: uid(), name: one.file.name, mime: one.file.type, size: one.file.size, url: one.view }))] }, { id: answer, role: "assistant", text: "", at: now + 1, modelLabel: model?.name ?? "", live: true }],
  });
  void (async () => {
    try {
      const body: Record<string, unknown> = {
        kind: "builtin", model: s.model, stream: true, save: !s.guest, chatId: id, messageId: answer, messages: history(before, text), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        agent: { autonomy: "auto", web: true, image: !s.guest, files: !s.guest, fallback: true }, trace: !s.guest || undefined, webSearch: s.web || undefined, ask: (s.questions && s.format !== "image") || undefined,
        format: s.agent ? "job" : s.format || undefined, imageModel: s.format === "image" && s.imageModel ? s.imageModel : undefined, reasoning: s.reasoning !== "auto" && model?.reasoning.includes(s.reasoning) ? s.reasoning : undefined, persona: s.role || undefined,
      };
      const pictures = files.filter((one) => one.file.type.startsWith("image/")), others = files.filter((one) => !pictures.includes(one));
      if (pictures.length) body.images = await Promise.all(pictures.map(async (one) => `data:image/jpeg;base64,${await base64(await shrink(one.file, 1280, 1_700_000 / pictures.length))}`));
      const ids = old.map((one) => one.id).filter((one) => UPLOADED.test(one));
      for (const [at, one] of others.entries()) {
        const fileId = await upload(one.file, { scope: "chat" }, (part) => { if (talk === my) set({ preparing: (at + part) / others.length }); }, () => talk !== my);
        await patiently(() => post("/circle/upload", { op: "finish", id: fileId, scope: "chat" }));
        ids.push(fileId);
      }
      if (ids.length) body.files = ids.slice(0, FILES);
      if (talk !== my) return;
      set({ preparing: null });
      await follow(answer, body, my);
    } catch (error) { if (talk === my) settle(answer, (turn) => ({ ...turn, live: false, error: words(error) })); }
    if (talk !== my) return;
    set({ running: false, preparing: null });
    if (state.guest) keep("guest", JSON.stringify(state.turns.filter((turn) => turn.text && !turn.live).slice(-40)));
    else { stamp = ""; void refreshChats(); void enrich(id, answer, my); }
  })();
}
/** The account knows more about the answer than the stream told: times of the steps, links, files. */
async function enrich(id: string, answer: string, my: number) {
  for (const pause of [900, 3000]) {
    await new Promise((done) => setTimeout(done, pause));
    if (talk !== my || state.running) return;
    const full = await get<{ title: string; messages: Turn[] }>(`/ai/chat?id=${q(id)}`).catch(() => null), row = full?.messages.find((turn) => turn.id === answer);
    if (!full || !row || row.live || talk !== my || state.running) continue;
    const asked = full.messages[full.messages.indexOf(row) - 1];
    readAt = state.chats?.find((chat) => chat.id === id)?.at ?? readAt;
    set({ title: full.title || state.title, turns: state.turns.map((turn) => turn.id === answer ? { ...turn, ...row, text: row.text || turn.text, steps: row.steps?.length ? row.steps : turn.steps, sources: row.sources?.length ? row.sources : turn.sources, files: row.files?.length ? row.files : turn.files, reasoning: row.reasoning || turn.reasoning } : turn.id === `q-${answer}` && asked?.role === "user" ? { ...turn, id: asked.id, files: turn.files?.map((file, at) => ({ ...file, id: asked.files?.[at]?.id ?? file.id })) } : turn) });
    return;
  }
}
const WAITS = [1500, 3000, 6000, 12000, 20000];
/** Reads the answer. A lost connection continues from the last piece with the same key; the model is not asked twice. */
async function follow(answer: string, body: unknown, my: number) {
  let last = "", done = false;
  for (let attempt = 0; attempt <= WAITS.length && talk === my; attempt++) {
    // The network brings words one by one; the screen hears of them a few times in a tenth of a second.
    let held: Turn | null = null, timer = 0;
    const tell = () => { clearTimeout(timer); timer = 0; const next = held; held = null; if (next && talk === my) settle(answer, () => next); };
    const end = await new Promise<{ status: number; message: string }>((over) => {
      stop = stream({ path: "/chat", body, key: `app-${answer}`, after: last }, (event) => {
        if (event.id) last = event.id;
        if (done || talk !== my) return;
        const now: Turn | undefined = held ?? state.turns.find((turn) => turn.id === answer);
        if (!now) return;
        const next = apply(now, event);
        if (!next) { done = true; tell(); return; }
        held = next;
        timer ||= window.setTimeout(tell, 45);
      }, (status, message) => { stop = null; over({ status, message }); });
    });
    tell();
    if (talk !== my) return;
    if (last && (end.status === 404 || end.status === 409)) { await recover(answer, my); return; }
    if (end.status !== 0 && end.status !== 200) throw new WireError(end.status, end.message || (end.status === 401 ? "Войдите в аккаунт" : "Модель не ответила"));
    if (done || state.stopping || state.turns.find((turn) => turn.id === answer)?.error) break;
    if (attempt === WAITS.length) throw new WireError(0, "Нет связи. Ответ появится здесь, когда она вернётся");
    await new Promise((wait) => setTimeout(wait, WAITS[attempt]));
  }
  settle(answer, (turn) => ({ ...turn, live: false, stopped: state.stopping, error: turn.error ?? (turn.text || turn.imageUrl || turn.taskId || turn.files?.length || state.stopping ? null : "Модель вернула пустой ответ") }));
}
async function recover(answer: string, my: number) {
  for (let step = 0; step < 60 && talk === my && state.chatId; step++) {
    await load(state.chatId, true);
    if (!state.turns.find((turn) => turn.id === answer)?.live) return;
    await new Promise((done) => setTimeout(done, 3000));
  }
}
export function apply(turn: Turn, event: StreamEvent): Turn | null {
  let row: Record<string, unknown>;
  try { row = JSON.parse(event.data || "{}") as Record<string, unknown>; } catch { return turn; }
  const word = (name: string) => (typeof row[name] === "string" ? (row[name] as string) : "");
  switch (event.name) {
    case "step": { const step = row as unknown as AiStep, all = turn.steps ?? [], at = all.findIndex((one) => one.id === step.id); return { ...turn, steps: at < 0 ? [...all, step] : all.map((one, index) => (index === at ? step : one)) }; }
    case "sources": return { ...turn, sources: (row.sources as AiSource[]) ?? turn.sources };
    case "meta": return { ...turn, truncated: turn.truncated || Boolean(row.truncated) };
    case "file": { const file = row as unknown as AiFile; return file.url ? { ...turn, files: [...(turn.files ?? []).filter((one) => one.url !== file.url), file] } : turn; }
    case "image": return { ...turn, imageUrl: word("url") || turn.imageUrl };
    case "error": return { ...turn, error: word("message") || "Модель не ответила" };
    case "reason": return { ...turn, reasoning: ((turn.reasoning ?? "") + word("text")).slice(0, 40_000) };
    case "task": return { ...turn, taskId: word("id") || turn.taskId };
    case "": case "message":
      if (row.done) return null;
      if (row.usage) return { ...turn, usage: row.usage as Turn["usage"] };
      return row.delta ? { ...turn, text: turn.text + String(row.delta) } : turn;
    default: return turn;
  }
}
export async function halt() {
  const my = talk;
  set({ stopping: true });
  try { await post("/chat/stop", { chatId: state.chatId }); } catch { /* the answer stops here anyway */ }
  setTimeout(() => { if (talk === my && state.running) { stop?.(); stop = null; talk++; const last = state.turns.at(-1); if (last) settle(last.id, (turn) => ({ ...turn, live: false, stopped: true })); set({ running: false, preparing: null }); } }, 1500);
}
export const asMarkdown = (title: string, turns: Turn[]) => `# ${title || "VVVion"}\n\n${turns.filter((turn) => turn.text.trim()).map((turn) => `**${turn.role === "user" ? "Вы" : turn.modelLabel || "VVVion AI"}**\n\n${turn.text}`).join("\n\n")}\n`;
