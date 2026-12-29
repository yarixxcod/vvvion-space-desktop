import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ModelFace, usePassingMood, isFaceVariant, type FaceVariant } from "./face-model";
import { AiSettings } from "./ai-settings";
import { again, asMarkdown, attach, beat, detachFile, drop, edit, fresh, goOn, halt, openChat, pin, quote, react, refreshChats, reload, remove, rename, say, setDraft, setRole, submit, tune, unread, useAi, type AiChat, type AiFile, type AiStep, type Turn } from "./ai-store";
import { askFor, Bones, Button, Chips, copy, count, cx, Empty, fail, Icon, Img, Key, Line, Menu, pickFiles, Sheet, size, Sound, Switch, sure, toast, useMenu, useStick, Viewer, when, type MenuAt } from "./kit";
import { InlineCard, Markdown, openLink, pieces, QuestionCard } from "./rich";
import type { Go } from "./route";
import { filesOf, record } from "./upload";
import { form, get, make, media, post, save, useLoad, useStored, WireError } from "./wire";

export const REACTIONS = [["heart", "❤️"], ["thumbs", "👍"], ["laugh", "😂"], ["sparkles", "✨"], ["wow", "😮"]] as const;
export interface AiSetup {
  name: string; usualName: string; face: string; prompt: string; voice: boolean; voiceReady: boolean; memory: { ok: boolean; on: boolean; rows: { id: string; text: string; at: string }[] };
  mcp: { rows: { id: string; name: string; endpoint: string; about: string; on: boolean; always: boolean; ok: boolean; secret: boolean; revision: number; tools: { name: string; on: boolean; reads: boolean }[]; blocked: number }[]; cards: { name: string; endpoint: string; about: string }[]; max: number };
  interests: { topics: string[]; tone: string; allTopics: { id: string; label: string }[]; allTones: { id: string; label: string }[] };
}
export function useFace(signedIn: boolean) {
  const [kept, keep] = useStored<string>("face", "pebble"), setup = useLoad<AiSetup>(signedIn ? "/ai/settings" : null), face = setup.data?.face;
  useEffect(() => { if (face && face !== kept) keep(face); }, [face, kept, keep]);
  const now = face ?? kept;
  return { setup, face: (isFaceVariant(now) ? now : "pebble") as FaceVariant };
}
function LiveFace({ face, busy, size: side }: { face: FaceVariant; busy: "idle" | "think" | "talk"; size: number }) { const mood = usePassingMood(busy); return <ModelFace name="" variant={face} mood={mood} size={side} />; }

const STEP_ICONS: Record<string, string> = { think: "neurology", web_search: "travel_explore", fetch_url: "public", run_helpers: "group", helper: "person", calculate: "calculate", generate_image: "brush", my_files: "folder_open", my_folders: "folder_open", read_my_file: "description", save_files: "folder_zip", make_documents: "docs" };
const STEP_NAMES: Record<string, string> = { think: "Обдумывает следующий шаг", web_search: "Поиск в интернете", fetch_url: "Чтение страницы", run_helpers: "Помощники", helper: "Помощник", calculate: "Расчёт", generate_image: "Рисунок", my_files: "Поиск на Диске", my_folders: "Поиск на Диске", read_my_file: "Чтение файла", save_files: "Сохранение проекта" };
export function Steps({ steps, live }: { steps: AiStep[]; live: boolean }) {
  const [open, setOpen] = useState(false), shown = steps.filter((step) => step.tool !== "think" || step.status === "running"), last = shown.at(-1);
  if (!last) return null;
  const name = (step: AiStep) => step.label || STEP_NAMES[step.tool] || step.tool.replace(/_/g, " ");
  return (
    <div className="steps">
      <button type="button" className="steps-head" aria-expanded={open} onClick={() => setOpen(!open)}>{live && last.status === "running" ? <span className="spinner" /> : <Icon name="done_all" size={18} />}<span>{live ? name(last) : count(shown.length, "шаг", "шага", "шагов")}</span><Icon name="expand_more" size={18} /></button>
      <div className={cx("fold", open && "open")}><ol>{shown.map((step) => (
        <li key={step.id} data-state={step.status}><Icon name={step.status === "error" ? "error" : STEP_ICONS[step.tool] ?? "bolt"} size={18} /><div><b>{name(step)}</b>{step.detail && <small>{step.detail}</small>}{step.note && <small>{step.note}</small>}
          {step.links?.length ? <span className="links">{step.links.slice(0, 6).map((link) => <a key={link.url} href={link.url} onClick={(event) => { event.preventDefault(); openLink(link.url); }}>{link.title || link.url}</a>)}</span> : null}{step.image && <Img src={step.image} className="step-img" />}</div>
          {step.ms !== undefined && step.ms > 0 && <time>{(step.ms / 1000).toFixed(1).replace(".", ",")} с</time>}</li>))}</ol></div>
    </div>
  );
}

interface Task { id: string; title: string; status: string; plan: { title: string; status: string }[]; steps: AiStep[]; question: { id: string; kind: string; title?: string; prompt?: string; lines?: string[]; options?: (string | { id: string; label: string })[] } | null; result: string; images: string[]; files: AiFile[]; next: string[]; canResume: boolean; rev: number }
/** The job of the agent: its plan, steps, questions and results. It goes on without this window. */
function TaskCard({ id }: { id: string }) {
  const [task, setTask] = useState<Task | null>(null), [busy, setBusy] = useState(false), [own, setOwn] = useState(""), [turn, setTurn] = useState(0), rev = useRef(-1);
  useEffect(() => {
    let on = true, timer = 0;
    const look = async () => {
      let pause = 2500;
      try { const answer = await get<{ task?: Task | null }>(`/ai/task?id=${encodeURIComponent(id)}${rev.current >= 0 ? `&rev=${rev.current}` : ""}`); if (answer.task) { rev.current = answer.task.rev; if (on) setTask(answer.task); if (!["running", "queued", "waiting"].includes(answer.task.status)) return; } } catch (error) { if (error instanceof WireError && error.status === 404) return; pause = 6000; }
      if (on) timer = window.setTimeout(() => void look(), pause);
    };
    void look();
    return () => { on = false; clearTimeout(timer); };
  }, [id, turn]);
  if (!task) return <div className="glass task row muted"><span className="spinner" />Открываю задание…</div>;
  const live = ["running", "queued", "waiting"].includes(task.status), act = async (body: Record<string, unknown>) => { setBusy(true); try { await post("/ai/act", { ...body, id }); setOwn(""); } catch (error) { fail(error); } setBusy(false); rev.current = -1; setTurn((now) => now + 1); }, asked = task.question;
  return (
    <div className="glass task">
      <header><span className={cx("task-dot", task.status)} /><b>{task.title || "Задание"}</b>{live && <Key icon="stop_circle" label="Остановить" disabled={busy} onClick={() => void act({ action: "task-stop" })} />}</header>
      {task.plan.length > 0 && <ul className="plan">{task.plan.map((row) => <li key={row.title} data-state={row.status}><Icon name={row.status === "done" ? "check_circle" : row.status === "running" ? "pending" : "circle"} size={18} />{row.title}</li>)}</ul>}
      <Steps steps={task.steps} live={live} />
      {asked && <div className="task-ask"><b>{asked.title || (asked.kind === "image_model" ? "Какой моделью нарисовать?" : "Разрешить это действие?")}</b>{(asked.lines ?? (asked.prompt ? [asked.prompt] : [])).map((line) => <p key={line} className="muted">{line}</p>)}
        <div className="row">{(asked.options ?? []).map((option) => { const [key, label] = typeof option === "string" ? [option, option] : [option.id, option.label]; return <Button key={key} className="small" busy={busy} onClick={() => void act({ action: "task-answer", questionId: asked.id, choice: key })}>{label}</Button>; })}
          {asked.kind !== "ask" && asked.kind !== "image_model" && !asked.options?.length && <><Button look="main" className="small" busy={busy} onClick={() => void act({ action: "task-answer", questionId: asked.id, choice: "yes" })}>Разрешить</Button><Button className="small" onClick={() => void act({ action: "task-answer", questionId: asked.id, choice: "no" })}>Не надо</Button></>}</div>
        {asked.kind === "ask" && <form className="row" onSubmit={(event) => { event.preventDefault(); if (own.trim()) void act({ action: "task-answer", questionId: asked.id, text: own.trim() }); }}><div className="gf-box grow"><input value={own} onChange={(event) => setOwn(event.target.value)} placeholder="Свой ответ" aria-label="Свой ответ" /></div><Button look="main" type="submit" disabled={!own.trim()}>Ответить</Button></form>}</div>}
      {task.result && <Markdown text={task.result} />}
      {task.images.length > 0 && <Pictures urls={task.images} />}<Files files={task.files} />
      {task.canResume && <Button look="main" busy={busy} icon="play_arrow" onClick={() => void act({ action: "task-resume" })}>Продолжить</Button>}
      {!live && task.next.length > 0 && <div className="chips">{task.next.map((next) => <button type="button" className="chip" key={next} onClick={() => say(next)}>{next}</button>)}</div>}
    </div>
  );
}
function Pictures({ urls }: { urls: string[] }) {
  const [at, setAt] = useState(-1);
  return <>{<div className="ai-images">{urls.map((url, index) => <Img key={url} src={url} alt="Рисунок" onClick={() => setAt(index)} />)}</div>}{at >= 0 && <Viewer items={urls.map((url, index) => ({ url, name: `Рисунок-${index + 1}.png` }))} start={at} onClose={() => setAt(-1)} />}</>;
}
const fileIcon = (mime: string, name: string) => mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "movie" : mime.startsWith("audio/") ? "music_note" : /pdf/.test(mime) ? "picture_as_pdf" : /\.(xlsx?|csv)$/i.test(name) ? "table" : /\.(pptx?|key)$/i.test(name) ? "slideshow" : /\.(zip|rar|7z|tar|gz)$/i.test(name) ? "folder_zip" : /\.(html?|svg|js|ts|css|py|json)$/i.test(name) ? "code" : "description";
export { fileIcon };
/** Files of an answer: they open here when the program can show them, and are saved with one key. */
export function Files({ files }: { files?: AiFile[] | null }) {
  const [shown, setShown] = useState<AiFile | null>(null);
  if (!files?.length) return null;
  const look = (file: AiFile) => { const url = file.url ?? ""; if (/^(image|video)\//.test(file.mime)) setShown(file); else window.dispatchEvent(new CustomEvent("vv-file", { detail: { url, name: file.name, mime: file.mime, size: file.size } })); };
  return (
    <div className="files-g">
      {files.map((file) => file.mime?.startsWith("audio/") && file.url ? <div className="file-g" key={file.id || file.url}><Sound url={file.url} name={file.name} note={file.size ? size(file.size) : ""} /></div> : (
        <div className="file-g" key={file.id || file.url}>
          <button type="button" disabled={!file.url} onClick={() => look(file)}>{file.mime?.startsWith("image/") && file.url ? <img src={media(file.thumb || file.url)} alt="" /> : <span className="line-ico"><Icon name={fileIcon(file.mime ?? "", file.name)} size={21} /></span>}<span><b>{file.name}</b>{file.size ? <small>{size(file.size)}</small> : null}</span></button>
          {file.url?.startsWith("/") && <Key icon="download" label={`Скачать ${file.name}`} onClick={() => void save(file.url!, file.name).then(() => toast("Скачиваю в папку загрузок")).catch(fail)} />}
        </div>))}
      {shown?.url && <Viewer items={[{ url: shown.url, name: shown.name, kind: shown.mime.startsWith("video/") ? "video" : "image" }]} start={0} onClose={() => setShown(null)} />}
    </div>
  );
}

const STICKER = /\[\[sticker:([A-Za-z0-9_-]{3,80})]]/g;
export const stickerUrl = (code: string) => /^u-[0-9a-f]{24}$/.test(code) ? `/api/sticker/${code.slice(2)}` : /^(cosmo|winter|neko|coffee|blob|fox|arcade)-[a-z0-9-]+$/.test(code) ? `/stickers/${code}-v1.webp` : "";
function Answer({ turn, last, face, setupName, onMenu }: { turn: Turn; last: boolean; face: FaceVariant; setupName: string; onMenu: (event: React.MouseEvent) => void }) {
  const [thinking, setThinking] = useState(false), [voice, setVoice] = useState<string>(""), [speaking, setSpeaking] = useState(false);
  const stickers = [...turn.text.matchAll(STICKER)].map((found) => stickerUrl(found[1]!)).filter(Boolean), text = turn.text.replace(STICKER, "");
  const speak = async () => { setSpeaking(true); try { setVoice(URL.createObjectURL(await make("/api/tts", { text: text.replace(/```[\s\S]*?```/g, "").replace(/[*_#>`]/g, "").slice(0, 4000) }, 90, true))); } catch (error) { fail(error); } setSpeaking(false); };
  return (
    <article className="turn ai" onContextMenu={onMenu}>
      <span className="turn-face"><LiveFace face={face} busy={turn.live ? (turn.text ? "talk" : "think") : "idle"} size={34} /></span>
      <div className="turn-body">
        <p className="turn-who">{setupName}{turn.modelLabel && <small>{turn.modelLabel}</small>}</p>
        {turn.reasoning && <div className="steps"><button type="button" className="steps-head" aria-expanded={thinking} onClick={() => setThinking(!thinking)}><Icon name="neurology" size={18} /><span>{turn.live && !turn.text ? "Размышляет" : "Ход мыслей"}</span><Icon name="expand_more" size={18} /></button><div className={cx("fold", thinking && "open")}><div className="reason">{turn.reasoning}</div></div></div>}
        {turn.taskId ? <TaskCard id={turn.taskId} /> : turn.steps?.length ? <Steps steps={turn.steps} live={Boolean(turn.live)} /> : null}
        {pieces(text).map((piece, at) => piece.kind === "words" ? <Markdown key={at} text={piece.text} className={turn.live ? "live" : ""} /> : piece.kind === "card" ? <InlineCard key={at} html={piece.text} ready={piece.closed || !turn.live} /> : <QuestionCard key={at} raw={piece.text} closed={piece.closed} active={last && !turn.live} onAnswer={say} />)}
        {turn.live && !turn.text && !turn.steps?.length && !turn.taskId && <span className="dots" role="status" aria-label="Готовит ответ"><i /><i /><i /></span>}
        {stickers.map((url) => <img key={url} className="big-sticker" src={media(url)} alt="Стикер" />)}
        {turn.imageUrl && <Pictures urls={[turn.imageUrl]} />}<Files files={turn.files} />
        {turn.sources?.length ? <div className="sources">{turn.sources.slice(0, 8).map((source, at) => <button type="button" key={source.url} title={source.url} onClick={() => openLink(source.url)}><i>{at + 1}</i>{source.title || source.url.replace(/^https?:\/\/(www\.)?/, "").split("/")[0]}</button>)}</div> : null}
        {turn.error && <div className="turn-error" role="alert"><Icon name="error" size={20} /><span>{turn.error}</span><Button className="small" icon="refresh" onClick={() => again(turn)}>Повторить</Button></div>}
        {turn.stopped && !turn.error && <p className="muted small">Ответ остановлен</p>}
        {voice && <Sound url={voice} voice />}
        {!turn.live && !turn.error && <div className="turn-acts">
          <Key icon="content_copy" size={18} label="Скопировать" onClick={() => copy(text)} /><Key icon="refresh" size={18} label="Ответить заново" onClick={() => again(turn)} />
          <Key icon={speaking ? "hourglass_top" : "volume_up"} size={18} label="Послушать" disabled={speaking || !text.trim()} onClick={() => void speak()} />
          {(turn.truncated || turn.stopped) && last && <Button className="small" icon="play_arrow" onClick={goOn}>Продолжить</Button>}
          <Key icon="more_horiz" size={18} label="Ещё" onClick={onMenu} />
          {(turn.reactions ?? []).map((kind) => <button type="button" className="react mine" key={kind} onClick={() => void react(turn, kind)}>{REACTIONS.find(([id]) => id === kind)?.[1]}</button>)}
          {turn.usage && <small className="usage">{count(turn.usage.in + turn.usage.out, "токен", "токена", "токенов")}</small>}
        </div>}
      </div>
    </article>
  );
}
function Question({ turn, reaction, onMenu }: { turn: Turn; reaction?: string | null; onMenu: (event: React.MouseEvent) => void }) {
  return <article className="turn me" onContextMenu={onMenu}><div className="turn-body">{turn.files?.length ? <Files files={turn.files} /> : null}{turn.text && <div className="bubble">{turn.text}</div>}{reaction && <span className="react">{REACTIONS.find(([id]) => id === reaction)?.[1] ?? reaction}</span>}<div className="turn-acts"><Key icon="edit" size={17} label="Изменить вопрос" onClick={() => edit(turn)} /><Key icon="content_copy" size={17} label="Скопировать" onClick={() => copy(turn.text)} /></div></div></article>;
}

const IDEAS = [["travel_explore", "Найди свежие новости по моей теме и коротко перескажи"], ["docs", "Собери презентацию по моим тезисам"], ["brush", "Нарисуй обложку для статьи"], ["code_blocks", "Помоги разобраться с ошибкой в коде"]] as const;

export function AiSection({ go, signedIn, chat, onSettings, onLogin, focus }: { go: Go; signedIn: boolean; chat?: string; onSettings?: boolean; onLogin: () => void; focus: number }) {
  const ai = useAi(), { setup, face } = useFace(signedIn), [listOpen, setListOpen] = useStored("ai.list", true), [find, setFind] = useState(""), [menu, openMenu] = useMenu(), box = useRef<HTMLDivElement>(null), stuck = useRef(true), inner = useStick(stuck), [far, setFar] = useState(false), [over, setOver] = useState(false);
  const name = setup.data?.name || setup.data?.usualName || "VVVion";
  useEffect(() => { if (chat && chat !== ai.chatId) openChat(chat); /* only when the address changes */ }, [chat]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!signedIn) return; void refreshChats(); const timer = setInterval(() => { if (document.visibilityState === "visible") void beat(); }, 5000); return () => clearInterval(timer); }, [signedIn]);
  const bottom = (smooth = false) => { const node = box.current; node?.scrollTo({ top: node.scrollHeight, behavior: smooth ? "smooth" : "auto" }); };
  useLayoutEffect(() => { stuck.current = true; bottom(); }, [ai.chatId, ai.loading]);
  useLayoutEffect(() => { if (stuck.current) bottom(); }, [ai.turns]);
  const rows = useMemo(() => { const text = find.trim().toLowerCase(); return (ai.chats ?? []).filter((row) => !text || `${row.title} ${row.preview}`.toLowerCase().includes(text)); }, [ai.chats, find]);
  const rowMenu = (event: React.MouseEvent, row: AiChat) => openMenu(event, [
    { icon: "edit", label: "Переименовать", onClick: () => void askFor({ title: "Название диалога", yes: "Сохранить", input: { value: row.title, label: "Название", most: 80 } }).then((title) => { if (title) void rename(row, title); }) },
    { icon: "keep", label: row.pinned ? "Открепить" : "Закрепить", onClick: () => void pin(row) }, { icon: "mark_chat_unread", label: row.unread ? "Прочитано" : "Отметить непрочитанным", onClick: () => void unread(row) },
    { icon: "content_copy", label: "Скопировать как текст", onClick: () => void get<{ title: string; messages: Turn[] }>(`/ai/chat?id=${encodeURIComponent(row.id)}`).then((all) => copy(asMarkdown(all.title, all.messages))).catch(fail) }, null,
    { icon: "delete", label: "Удалить", danger: true, onClick: () => void sure("Удалить диалог?", `«${row.title}» исчезнет на всех устройствах.`, "Удалить").then((yes) => { if (yes) void remove(row); }) },
  ]);
  const turnMenu = (event: React.MouseEvent, turn: Turn) => {
    if (window.getSelection()?.toString()) return;
    openMenu(event, [
      { icon: "content_copy", label: "Скопировать", onClick: () => copy(turn.text) }, { icon: "format_quote", label: "Процитировать", onClick: () => { quote(turn); } },
      turn.role === "user" ? { icon: "edit", label: "Изменить", onClick: () => edit(turn) } : { icon: "refresh", label: "Ответить заново", off: ai.running, onClick: () => again(turn) }, null, { icon: "delete", label: "Удалить", danger: true, onClick: () => void drop(turn) },
    ], turn.role === "assistant" && signedIn ? <div className="react-row">{REACTIONS.map(([kind, sign]) => <button type="button" key={kind} aria-label={kind} className={turn.reactions?.includes(kind) ? "on" : ""} onClick={() => { void react(turn, kind); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); }}>{sign}</button>)}</div> : undefined);
  };
  const chatNow = ai.chats?.find((row) => row.id === ai.chatId);
  if (onSettings) return <AiSettings setup={setup} face={face} go={go} />;
  return (
    <div className={cx("split ai-split", !listOpen && "folded", over && "over")} onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setOver(true); } }} onDragLeave={(event) => { if (event.currentTarget === event.target) setOver(false); }} onDrop={(event) => { event.preventDefault(); setOver(false); attach(filesOf(event.dataTransfer)); }}>
      <aside className="list-col">
        <div className="list-top"><Button look="main" className="grow" icon="edit_square" onClick={() => { fresh(); go({ at: "ai" }); }}>Новый диалог</Button><Key icon="tune" label="Настройки ИИ" onClick={() => go({ at: "ai", sub: "settings" })} /></div>
        {signedIn && <div className="gf-box list-find"><Icon name="search" size={18} /><input value={find} onChange={(event) => setFind(event.target.value)} placeholder="Найти диалог" aria-label="Найти диалог" /></div>}
        <div className="list-rows">
          {!signedIn ? <div className="guest-note"><p>Без входа диалог хранится только на этом компьютере.</p><Button className="full" onClick={onLogin}>Войти</Button></div>
            : !ai.chats ? <Bones rows={8} tall={52} /> : rows.length ? rows.map((row) => (
              <button type="button" key={row.id} className={cx("chat-row", row.id === ai.chatId && "on")} onClick={() => { openChat(row.id); go({ at: "ai", id: row.id }); }} onContextMenu={(event) => rowMenu(event, row)}>
                <span><b>{row.title || "Без названия"}</b><small>{row.live ? "Отвечает…" : row.preview}</small></span><span className="chat-side"><time>{when(row.at)}</time>{row.unread ? <i className="dot" /> : row.pinned ? <Icon name="keep" size={15} /> : null}</span>
              </button>)) : <p className="muted pad">{find ? "Ничего не нашлось" : "Диалоги появятся здесь"}</p>}
        </div>
      </aside>
      <section className="talk">
        <header className="talk-head"><Key icon={listOpen ? "left_panel_close" : "left_panel_open"} label={listOpen ? "Скрыть диалоги" : "Показать диалоги"} onClick={() => setListOpen(!listOpen)} />
          <h1>{ai.title || "Чат с ИИ"}</h1><span className="push" />
          {chatNow && <Key icon="more_vert" label="Действия с диалогом" onClick={(event) => rowMenu(event, chatNow)} />}</header>
        <div className="talk-scroll" ref={box} onScroll={(event) => { const node = event.currentTarget, rest = node.scrollHeight - node.scrollTop - node.clientHeight; stuck.current = rest < 60; setFar(rest > 400); }}>
          <div className="talk-flow" ref={inner}>
          {ai.loading ? <div className="talk-inner"><Bones rows={4} tall={86} /></div> : ai.problem && !ai.turns.length ? <Empty icon="cloud_off" title="Не загрузилось" text={ai.problem}><Button look="main" icon="refresh" onClick={reload}>Повторить</Button></Empty>
            : ai.turns.length === 0 ? <div className="hello"><div className="hello-face"><LiveFace face={face} busy="idle" size={118} /></div><h2>{hello()}</h2><p>Спросите что угодно, приложите файлы или дайте задание агенту.</p><div className="ideas">{IDEAS.map(([icon, text]) => <button type="button" className="glass" key={text} onClick={() => { setDraft(text); document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); }}><Icon name={icon} size={22} /><span>{text}</span></button>)}</div></div>
              : <div className="talk-inner">{ai.turns.map((turn, at) => turn.role === "user" ? <Question key={turn.id} turn={turn} reaction={ai.turns[at + 1]?.modelReaction} onMenu={(event) => turnMenu(event, turn)} /> : <Answer key={turn.id} turn={turn} last={at === ai.turns.length - 1} face={face} setupName={name} onMenu={(event) => turnMenu(event, turn)} />)}</div>}
          </div>
        </div>
        {far && <button type="button" className="to-end glass" aria-label="К последнему ответу" onClick={() => { stuck.current = true; bottom(true); }}><Icon name="arrow_downward" size={20} /></button>}
        <Composer signedIn={signedIn} focus={focus} go={go} />
      </section>
      {over && <div className="drop-here"><Icon name="attach_file" size={32} />Отпустите, чтобы приложить</div>}
      {menu}
    </div>
  );
}
const hello = () => { const hour = new Date().getHours(); return hour < 5 ? "Доброй ночи" : hour < 12 ? "Доброе утро" : hour < 18 ? "Добрый день" : "Добрый вечер"; };

function Composer({ signedIn, focus, go }: { signedIn: boolean; focus: number; go: Go }) {
  const ai = useAi(), area = useRef<HTMLTextAreaElement>(null), [sheet, setSheet] = useState<"" | "model" | "role">(""), [plus, setPlus] = useState<MenuAt | null>(null), [rec, setRec] = useState<Awaited<ReturnType<typeof record>> | null>(null), [writing, setWriting] = useState(false);
  useEffect(() => { area.current?.focus(); }, [focus, ai.chatId, ai.editing]);
  useLayoutEffect(() => { const node = area.current; if (node) { node.style.height = "0"; node.style.height = `${Math.min(220, node.scrollHeight)}px`; } }, [ai.draft]);
  const model = ai.models.find((one) => one.id === ai.model), role = ai.roles.find((one) => one.id === ai.role);
  const speak = async () => {
    if (rec) {
      setRec(null); setWriting(true);
      try { const file = await rec.stop(true); if (file) { const answer = await form<{ text?: string }>("/api/transcribe", {}, [file], true); if (answer.text) setDraft(`${ai.draft}${ai.draft ? " " : ""}${answer.text}`); else toast("Речь не распозналась"); } } catch (error) { fail(error); }
      setWriting(false);
    } else try { setRec(await record()); } catch (error) { fail(error); }
  };
  const modes = [ai.agent && ["smart_toy", "Агент", () => tune({ agent: false })], ai.web && ["travel_explore", "Поиск", () => tune({ web: false })], ai.format && [ai.format === "image" ? "brush" : "theaters", ai.format === "image" ? "Рисунок" : "Сценарий", () => tune({ format: "" })], role && ["theater_comedy", role.name, () => void setRole("")]].filter(Boolean) as [string, string, () => void][];
  return (
    <div className="composer-wrap">
      <form className="composer glass" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        {ai.editing && <div className="composer-note"><Icon name="edit" size={17} />Изменяете вопрос. Ответы после него исчезнут<Key icon="close" size={17} label="Не изменять" onClick={() => edit(null)} /></div>}
        {ai.picked.length > 0 && <div className="picked">{ai.picked.map((one) => <span key={`${one.file.name}${one.file.size}`}>{one.view ? <img src={one.view} alt="" /> : <Icon name={fileIcon(one.file.type, one.file.name)} size={22} />}<b>{one.file.name}</b><Key icon="close" size={16} label="Убрать" onClick={() => detachFile(one)} /></span>)}</div>}
        {ai.preparing !== null && <div className="meter" role="progressbar" aria-valuenow={Math.round(ai.preparing * 100)}><i style={{ width: `${ai.preparing * 100}%` }} /></div>}
        <textarea ref={area} rows={1} value={ai.draft} aria-label="Ваш вопрос" placeholder={rec ? "Говорите…" : writing ? "Записываю словами…" : ai.format === "image" ? "Опишите рисунок" : ai.agent ? "Опишите задание для агента" : "Спросите что-нибудь"} onChange={(event) => setDraft(event.target.value)}
          onPaste={(event) => { const files = filesOf(event.clipboardData); if (files.length) { event.preventDefault(); attach(files); } }}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } else if (event.key === "ArrowUp" && !ai.draft) { const last = [...ai.turns].reverse().find((turn) => turn.role === "user"); if (last && !ai.running) { event.preventDefault(); edit(last); } } }} />
        <div className="composer-row">
          <Key icon="add" size={24} label="Добавить" aria-haspopup="menu" onClick={(event) => { const r = event.currentTarget.getBoundingClientRect(); setPlus({ x: r.left, y: r.top - 8, items: [
            { icon: "attach_file", label: "Файлы и фото", off: !signedIn, onClick: () => void pickFiles("", true).then(attach) }, null,
            { icon: "smart_toy", label: ai.agent ? "Выключить агента" : "Агент: сложное задание", off: !signedIn, onClick: () => tune({ agent: !ai.agent, format: "" }) }, { icon: "travel_explore", label: ai.web ? "Не искать в интернете" : "Искать в интернете", onClick: () => tune({ web: !ai.web }) },
            { icon: "brush", label: "Нарисовать", off: !signedIn, onClick: () => tune({ format: ai.format === "image" ? "" : "image", agent: false }) }, { icon: "theaters", label: "Сценарий", onClick: () => tune({ format: ai.format === "scenario" ? "" : "scenario", agent: false }) }, { icon: "theater_comedy", label: "Персонаж", off: !ai.roles.length, onClick: () => setSheet("role") },
          ] }); }} />
          <button type="button" className="model-key" onClick={() => setSheet("model")}><span>{model?.name ?? "Модель"}</span><Icon name="expand_more" size={18} /></button>
          {modes.map(([icon, label, off]) => <button type="button" className="mode" key={label} onClick={off} title="Выключить"><Icon name={icon} size={16} />{label}<Icon name="close" size={14} /></button>)}
          <span className="push" />
          <Key icon={rec ? "stop_circle" : writing ? "hourglass_top" : "mic"} on={Boolean(rec)} disabled={writing || !signedIn} label={rec ? "Закончить" : "Надиктовать"} onClick={() => void speak()} />
          {ai.running ? <Key className="send" icon="stop" label="Остановить ответ" disabled={ai.stopping} onClick={() => void halt()} /> : <button type="submit" className="gk send" aria-label="Отправить" disabled={!ai.draft.trim() && !ai.picked.length}><Icon name="arrow_upward" size={22} /></button>}
        </div>
      </form>
      {plus && <Menu at={plus} onClose={() => setPlus(null)} />}
      {sheet === "model" && <Sheet title="Модель" onClose={() => setSheet("")}>
        {ai.format === "image" && ai.images.length > 0 && <><h3>Для рисунков</h3><div className="lines">{ai.images.map((one) => <Line key={one.id} icon="brush" title={one.name} chosen={one.id === ai.imageModel} trail={one.premium && <span className="tag">Premium</span>} onClick={() => { tune({ imageModel: one.id }); setSheet(""); }} />)}</div><h3>Для ответов</h3></>}
        <div className="lines">{ai.models.map((one) => <Line key={one.id} lead={<span className="line-ico">{one.icon.startsWith("/") ? <img src={media(one.icon)} alt="" width={22} height={22} /> : <Icon name="auto_awesome" size={20} />}</span>} title={one.name} note={one.kb ? `Помнит около ${one.kb} КБ текста` : ""} chosen={one.id === ai.model} trail={<>{one.premium && <span className="tag">Premium</span>}{one.id === ai.model && <Icon name="check" size={20} />}</>} onClick={() => { tune({ model: one.id, reasoning: "auto" }); setSheet(""); }} />)}</div>
        {model && model.reasoning.length > 0 && <><h3>Глубина размышлений</h3><Chips value={ai.reasoning} onChange={(reasoning) => tune({ reasoning })} items={[["auto", "Сама решает"] as const, ...model.reasoning.map((one) => [one, ({ off: "Быстро", low: "Низкая", medium: "Средняя", high: "Высокая" } as Record<string, string>)[one] ?? one] as const)]} /></>}
        <Line icon="quiz" title="Уточняющие вопросы" note="Модель спросит карточкой, если не хватает данных" trail={<Switch on={ai.questions} label="Уточняющие вопросы" onChange={(questions) => tune({ questions })} />} />
      </Sheet>}
      {sheet === "role" && <Sheet title="Персонаж" wide onClose={() => setSheet("")}><div className="roles"><button type="button" className={cx("role-card glass", !ai.role && "on")} onClick={() => { void setRole(""); setSheet(""); }}><Icon name="person_off" size={34} /><b>Без персонажа</b></button>{ai.roles.map((one) => <button type="button" key={one.id} className={cx("role-card glass", one.id === ai.role && "on")} onClick={() => { if (one.open) void setRole(one.id); else go({ at: "shop", sub: "roles" }); setSheet(""); }}><Img src={one.face} /><b>{one.name}</b><small>{one.role}</small>{!one.open && <span className="tag gold"><Icon name="lock" size={13} />{one.price}</span>}</button>)}</div></Sheet>}
    </div>
  );
}
