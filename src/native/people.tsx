import { invoke } from "@tauri-apps/api/core";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fileIcon, REACTIONS } from "./ai";
import { Area, askFor, Avatar, Bones, Button, clock, copy, cx, day, Empty, fail, Field, Icon, Img, Key, Line, MenuItem, pickFiles, Sheet, shrink, size, Sound, sure, Tabs, time, toast, Trouble, useLayer, useMenu, useStick, Viewer, when, Page, Card, count, Pick } from "./kit";
import { Markdown, openLink } from "./rich";
import type { Go } from "./route";
import { filesOf, patiently, record, upload } from "./upload";
import { api1, get, media, post, q, save, send, stream, uid, useLoad, useMediaSrc, useStored, WireError, words } from "./wire";

export interface Person { id: string; name: string; image: string | null; relation?: string; handle?: string | null }
export interface Room { id: string; kind: string; title: string; preview: string; at: string | number; unread: number; image: string | null; peerId: string | null; online?: boolean; mine?: boolean; files?: boolean; saved?: boolean; pinned?: boolean; muted?: boolean }
export interface Rooms { me: Person & { email?: string }; rooms: Room[]; friends: Person[]; requests: Person[]; marks?: { admins?: string[]; premiums?: string[] } }
interface ChatFile { id: string; name: string; mime: string; size: number; local?: string }
interface Message {
  id: string; userId: string; name: string; image: string | null; body: string; mine: boolean; createdAt: string; read?: boolean; editedAt?: string | null; ai?: boolean; likes: number; liked: boolean; reactions?: { reaction: string; count: number; mine: boolean }[];
  files?: ChatFile[]; replyTo?: { id: string; name: string; body: string } | null; sticker?: { url: string; code: string; label: string } | null; cards?: { kind: string; id?: string; title: string; note: string; path: string; thumb?: string | null }[];
  local?: boolean; part?: number; problem?: string; again?: () => void; stop?: () => void;
}
export const AGENT = "vvvion-agent-notices";
const act = <T = { ok: true }>(body: Record<string, unknown>) => post<T>("/circle/act", body);
const isVoice = (file: ChatFile) => /^voice[.-]|\.(ogg|opus)$/i.test(file.name), isRound = (file: ChatFile) => /^(circle|round)-/.test(file.name) && file.mime.startsWith("video/"), isMusic = (file: ChatFile) => !isVoice(file) && (file.mime.startsWith("audio/") || /\.(mp3|m4a|flac|aac|wav)$/i.test(file.name));
const urlOf = (file: ChatFile) => file.local ?? api1(`/circle/file?id=${q(file.id)}`);
export const ringOf = (id: string | null | undefined, marks?: Rooms["marks"]) => !id ? null : marks?.premiums?.includes(id) ? "violet" as const : marks?.admins?.includes(id) ? "gold" as const : null;

export function PeopleSection({ go, room, onLogin }: { go: Go; room?: string; onLogin: () => void }) {
  const load = useLoad<Rooms>("/circle/rooms"), all = load.data, [find, setFind] = useState(""), [found, setFound] = useState<{ people: Person[]; rooms: { id: string; title: string }[] } | null>(null), [sheet, setSheet] = useState<"" | "new" | "group">(""), [person, setPerson] = useState(""), [menu, openMenu] = useMenu();
  const { reload, set } = load;
  // The server tells when something has changed; every half a minute the list is read anyway.
  useEffect(() => {
    let stop: (() => void) | null = null, on = true, timer = 0, later = 0;
    const listen = () => { stop = stream({ path: "/circle/stream" }, (event) => { if (event.name === "invalidate" || event.name === "ready") { clearTimeout(later); later = window.setTimeout(() => void reload(), 250); } }, (status) => { if (on && status !== 401 && status !== 404) timer = window.setTimeout(listen, 4000); }); };
    listen();
    const poll = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 30_000);
    return () => { on = false; stop?.(); clearTimeout(timer); clearTimeout(later); clearInterval(poll); };
  }, [reload]);
  useEffect(() => { setFound(null); const text = find.trim(); if (text.length < 2) return; let on = true; const timer = setTimeout(() => void get<{ people: Person[]; rooms: { id: string; title: string }[] }>(`/circle/find?q=${q(text)}`).then((row) => { if (on) setFound(row); }).catch(() => {}), 260); return () => { on = false; clearTimeout(timer); }; }, [find]);
  if (!all) return load.error ? <Page><Trouble error={load.error} retry={() => void reload()} onLogin={onLogin} /></Page> : <div className="split"><aside className="list-col"><Bones rows={9} tall={62} /></aside><section className="talk" /></div>;
  const change = async (one: Room, action: string, on = true) => {
    set((now) => ({ ...now, rooms: action === "drop" ? now.rooms.filter((row) => row.id !== one.id) : now.rooms.map((row) => (row.id === one.id ? { ...row, ...(action === "pin" ? { pinned: on } : action === "mute" ? { muted: on } : { unread: on ? Math.max(1, row.unread) : 0 }) } : row)) }));
    if (action === "drop" && room === one.id) go({ at: "chat" });
    try { await act({ action, roomId: one.id, on }); } catch (error) { fail(error); }
    await reload();
  };
  const roomMenu = (event: React.MouseEvent, one: Room) => openMenu(event, [
    { icon: "keep", label: one.pinned ? "Открепить" : "Закрепить", onClick: () => void change(one, "pin", !one.pinned) }, { icon: one.muted ? "notifications" : "notifications_off", label: one.muted ? "Включить уведомления" : "Без уведомлений", onClick: () => void change(one, "mute", !one.muted) },
    { icon: one.unread ? "mark_chat_read" : "mark_chat_unread", label: one.unread ? "Прочитано" : "Отметить непрочитанным", onClick: () => void change(one, "unread", !one.unread) }, one.peerId ? { icon: "person", label: "Профиль", onClick: () => setPerson(one.peerId!) } : null, null,
    { icon: "delete", label: "Убрать из списка", danger: true, onClick: () => void sure("Убрать чат?", "Переписка скроется у вас. У собеседника она останется.", "Убрать").then((yes) => { if (yes) void change(one, "drop"); }) },
  ]);
  const start = async (id: string | null) => { const known = all.rooms.find((one) => (id ? one.peerId === id : one.saved)); if (known) { go({ at: "chat", id: known.id }); return; } try { const row = await act<{ id: string }>({ action: "open", personId: id }); await reload(); go({ at: "chat", id: row.id }); } catch (error) { fail(error); } };
  const text = find.trim().toLowerCase(), rooms = all.rooms.filter((one) => !text || one.title.toLowerCase().includes(text)).sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || time(b.at) - time(a.at)), open = all.rooms.find((one) => one.id === room);
  return (
    <div className="split">
      <aside className="list-col">
        <div className="list-top"><div className="gf-box grow"><Icon name="search" size={18} /><input value={find} onChange={(event) => setFind(event.target.value)} placeholder="Чаты и люди" aria-label="Найти чат или человека" /></div><Key icon="edit_square" label="Новый чат" onClick={() => setSheet("new")} /></div>
        {!text && <Stories me={all.me} onPerson={setPerson} />}
        <div className="list-rows">
          {all.requests.length > 0 && !text && <div className="requests">{all.requests.map((one) => <div key={one.id} className="request glass"><Avatar name={one.name} image={one.image} size={38} /><span><b>{one.name}</b><small>хочет дружить</small></span><Key icon="check" label="Принять" className="on" onClick={() => void act({ action: "accept", personId: one.id }).then(reload).catch(fail)} /><Key icon="close" label="Отклонить" onClick={() => void act({ action: "decline", personId: one.id }).then(reload).catch(fail)} /></div>)}</div>}
          {!text && <button type="button" className={cx("room-row", room === AGENT && "on")} onClick={() => go({ at: "chat", id: AGENT })}><span className="room-agent"><Icon name="smart_toy" size={24} /></span><span><b>VVVion Agent</b><small>Новости сервиса и поддержка</small></span></button>}
          {rooms.map((one) => (
            <button type="button" key={one.id} className={cx("room-row", one.id === room && "on")} onClick={() => go({ at: "chat", id: one.id })} onContextMenu={(event) => roomMenu(event, one)}>
              {one.saved ? <span className="room-agent saved"><Icon name="bookmark" size={24} /></span> : <Avatar name={one.title} image={one.image} size={46} online={one.online} ring={ringOf(one.peerId, all.marks)} />}
              <span><b>{one.title}{one.muted && <Icon name="notifications_off" size={14} />}</b><small>{one.mine && one.preview ? "Вы: " : ""}{one.preview || (one.files ? "Файл" : "Сообщений пока нет")}</small></span>
              <span className="chat-side"><time>{when(one.at)}</time>{one.unread ? <i className={cx("badge", one.muted && "pale")}>{one.unread > 99 ? "99+" : one.unread}</i> : one.pinned ? <Icon name="keep" size={15} /> : null}</span>
            </button>))}
          {!rooms.length && !text && <Empty icon="chat_bubble" title="Чатов пока нет" text="Найдите человека по имени или юзернейму." />}
          {found && found.people.length > 0 && <><p className="list-label">Люди</p>{found.people.map((one) => <button type="button" key={one.id} className="room-row" onClick={() => setPerson(one.id)}><Avatar name={one.name} image={one.image} size={46} /><span><b>{one.name}</b><small>{one.relation === "friend" ? "Друг" : one.relation === "pending-in" ? "Хочет дружить" : one.relation === "pending-out" ? "Заявка отправлена" : one.handle ? `@${one.handle}` : "Участник"}</small></span></button>)}</>}
          {text.length > 1 && found && !found.people.length && !rooms.length && <p className="muted pad">Никого не нашлось</p>}
        </div>
      </aside>
      {room === AGENT ? <AgentTalk key="agent" /> : open ? <RoomTalk key={open.id} room={open} all={all} go={go} onPerson={setPerson} onChange={change} onList={reload} /> : room ? <section className="talk"><Bones rows={5} tall={60} /><Unknown id={room} rooms={all.rooms} onMiss={() => go({ at: "chat" })} reload={reload} /></section>
        : <section className="talk none"><Empty icon="forum" title="Выберите чат" text="Или начните новый разговор."><Button look="main" icon="edit_square" onClick={() => setSheet("new")}>Новый чат</Button></Empty></section>}
      {sheet === "new" && <Sheet title="Новый чат" onClose={() => setSheet("")}><Line icon="group_add" title="Создать группу" note="До 12 участников" onClick={() => setSheet("group")} /><Line icon="bookmark" title="Избранное" note="Заметки и файлы для себя" onClick={() => { setSheet(""); void start(null); }} />{all.friends.length ? <><h3>Друзья</h3><div className="lines">{all.friends.map((one) => <Line key={one.id} lead={<Avatar name={one.name} image={one.image} size={40} />} title={one.name} onClick={() => { setSheet(""); void start(one.id); }} />)}</div></> : <p className="muted">Друзей пока нет. Найдите человека в строке поиска над чатами.</p>}</Sheet>}
      {sheet === "group" && <NewGroup friends={all.friends} onClose={() => setSheet("")} onDone={(id) => { setSheet(""); void reload().then(() => go({ at: "chat", id })); }} />}
      {person && <PersonSheet id={person} me={all.me.id} onClose={() => setPerson("")} onWrite={(id) => { setPerson(""); void start(id); }} onChange={() => void reload()} />}
      {menu}
    </div>
  );
}
function Unknown({ id, rooms, onMiss, reload }: { id: string; rooms: Room[]; onMiss: () => void; reload: () => Promise<void> }) { const done = useRef(onMiss); useEffect(() => { let on = true; void reload().then(() => setTimeout(() => { if (on && !rooms.some((one) => one.id === id)) { toast("Этого чата больше нет"); done.current(); } }, 600)); return () => { on = false; }; }, [id]); return null; } // eslint-disable-line react-hooks/exhaustive-deps

function NewGroup({ friends, onClose, onDone }: { friends: Person[]; onClose: () => void; onDone: (id: string) => void }) {
  const [title, setTitle] = useState(""), [who, setWho] = useState<string[]>([]), [busy, setBusy] = useState(false);
  return <Sheet title="Новая группа" onClose={onClose} foot={<Button look="main" busy={busy} disabled={!title.trim() || !who.length} onClick={() => { setBusy(true); void act<{ id: string }>({ action: "group", title: title.trim(), members: who }).then((row) => onDone(row.id)).catch((error) => { fail(error); setBusy(false); }); }}>Создать</Button>}>
    <Field label="Название" value={title} maxLength={48} onChange={(event) => setTitle(event.target.value)} /><div className="lines">{friends.map((one) => <Line key={one.id} lead={<Avatar name={one.name} image={one.image} size={38} />} title={one.name} chosen={who.includes(one.id)} trail={who.includes(one.id) ? <Icon name="check_circle" size={22} /> : <Icon name="circle" size={22} />} onClick={() => setWho(who.includes(one.id) ? who.filter((id) => id !== one.id) : [...who, one.id].slice(0, 11))} />)}{!friends.length && <p className="muted pad">В группу можно позвать только друзей.</p>}</div></Sheet>;
}

interface Card1 extends Person { country?: string | null; city?: string | null; birthDate?: string | null; joinedAt?: string; admin?: boolean; premium?: boolean; care?: number | null; gifts?: { sku: string; title: string; count: number }[]; relation?: string }
export function PersonSheet({ id, me, onClose, onWrite, onChange }: { id: string; me?: string; onClose: () => void; onWrite?: (id: string) => void; onChange?: () => void }) {
  const [row, setRow] = useState<Card1 | null>(null), [error, setError] = useState(""), [turn, setTurn] = useState(0);
  useEffect(() => { let on = true; void act<{ person: Card1 }>({ action: "person", personId: id }).then((answer) => { if (on) setRow(answer.person); }).catch((e) => { if (on) setError(words(e)); }); return () => { on = false; }; }, [id, turn]);
  const rooms = useLoad<Rooms>("/circle/rooms"), [sent, setSent] = useState(false), write = onWrite ?? ((to: string) => void act<{ id: string }>({ action: "open", personId: to }).then((answer) => { onClose(); window.dispatchEvent(new CustomEvent("vv-open", { detail: `/messages/${answer.id}` })); }).catch(fail));
  const mine = me ?? rooms.data?.me.id, relation = rooms.data?.friends.some((one) => one.id === id) ? "friend" : rooms.data?.requests.some((one) => one.id === id) ? "pending-in" : sent ? "pending-out" : "";
  const doIt = (action: string, said: string) => void act({ action, personId: id }).then(() => { toast(said); if (action === "friend") setSent(true); setTurn((now) => now + 1); void rooms.reload(); onChange?.(); }).catch(fail);
  return <Sheet onClose={onClose} className="person-sheet">{error ? <Empty icon="person_off" title="Профиль недоступен" text={error} /> : !row ? <Bones rows={3} tall={70} /> : <>
    <div className="person-top"><Avatar name={row.name} image={row.image} size={104} ring={row.premium ? "violet" : row.admin ? "gold" : null} /><h2>{row.name}</h2>{row.handle && <button type="button" className="link" onClick={() => copy(`@${row.handle}`)}>@{row.handle}</button>}<div className="row center">{row.admin && <span className="tag gold">Администратор</span>}{row.premium && <span className="tag">Premium</span>}{(row.care ?? 0) >= 7 && <span className="tag ok">{row.care! >= 30 ? "Лучший друг виона" : "Заботливый друг"}</span>}</div></div>
    {mine && id !== mine && <div className="row center"><Button look="main" icon="chat_bubble" onClick={() => write(id)}>Написать</Button>{relation === "friend" ? <Button icon="person_remove" onClick={() => doIt("unfriend", "Удалён из друзей")}>Убрать из друзей</Button> : relation === "pending-in" ? <Button icon="person_add" onClick={() => doIt("accept", "Теперь вы друзья")}>Принять заявку</Button> : relation === "pending-out" ? <Button disabled>Заявка отправлена</Button> : <Button icon="person_add" onClick={() => doIt("friend", "Заявка отправлена")}>В друзья</Button>}<Key icon="block" label="Заблокировать" onClick={() => void sure("Заблокировать?", `${row.name} не сможет писать и звонить вам.`, "Заблокировать").then((yes) => { if (yes) { doIt("block", "Заблокирован"); onClose(); } })} /></div>}
    <div className="lines">{(row.city || row.country) && <Line icon="location_on" title={[row.city, /^[A-Z]{2}$/.test(row.country ?? "") ? new Intl.DisplayNames(["ru"], { type: "region" }).of(row.country!) : row.country].filter(Boolean).join(", ")} note="Живёт" />}{row.birthDate && <Line icon="cake" title={new Date(row.birthDate).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })} note="День рождения" />}{row.joinedAt && <Line icon="calendar_month" title={`В VVVion с ${day(row.joinedAt)}`} />}</div>
    {row.gifts?.length ? <div className="gifts-row">{row.gifts.map((gift) => <span key={gift.sku} title={gift.title}><img src={media(`/gifts/${gift.sku.replace(/^gift[:-]/, "")}-v2-144.webp`)} alt={gift.title} />{gift.count > 1 && <i className="badge">{gift.count}</i>}</span>)}</div> : null}
  </>}</Sheet>;
}

// ---------- stories ----------
interface Story { id: string; author: Person; kind: string; createdAt: string; seen: boolean }
interface Pile { author: Person; mine: boolean; stories: Story[] }
function Stories({ me, onPerson }: { me: Person; onPerson: (id: string) => void }) {
  const load = useLoad<{ viewerId: string; stories: Story[] }>("/circle/stories", 40_000), [open, setOpen] = useState(-1), [busy, setBusy] = useState(false);
  const piles = useMemo<Pile[]>(() => { const map = new Map<string, Story[]>(); for (const story of load.data?.stories ?? []) map.set(story.author.id, [...(map.get(story.author.id) ?? []), story]); return [...map.values()].map((stories) => ({ author: stories[0]!.author, mine: stories[0]!.author.id === load.data?.viewerId, stories: stories.sort((a, b) => time(a.createdAt) - time(b.createdAt)) })).sort((a, b) => Number(b.mine) - Number(a.mine) || Number(b.stories.some((one) => !one.seen)) - Number(a.stories.some((one) => !one.seen))); }, [load.data]);
  if (!load.data) return null;
  const add = async () => { const [file] = await pickFiles("image/*,video/mp4,video/webm"); if (!file) return; setBusy(true); try { if (file.type.startsWith("video/") && file.size > 50 * 1048576) throw new Error("Видео больше 50 МБ"); await send("/circle/stories", file.type.startsWith("video/") ? file : await shrink(file, 1920, 6_000_000)); toast("История опубликована на 24 часа"); await load.reload(); } catch (error) { fail(error); } setBusy(false); };
  return <div className="stories"><button type="button" onClick={() => void add()} disabled={busy}><span className="story-add">{busy ? <span className="spinner" /> : <Icon name="add" size={26} />}</span><small>{busy ? "Публикую" : "Добавить"}</small></button>
    {piles.map((pile, at) => <button type="button" key={pile.author.id} onClick={() => setOpen(at)}><span className={cx("story-ring", pile.stories.every((one) => one.seen) && "seen")}><Avatar name={pile.author.name} image={pile.author.image ?? (pile.mine ? me.image : null)} size={48} /></span><small>{pile.mine ? "Вы" : pile.author.name.split(" ")[0]}</small></button>)}
    {open >= 0 && piles[open] && <StoryView piles={piles} start={open} onClose={() => { setOpen(-1); void load.reload(); }} onPerson={(id) => { setOpen(-1); onPerson(id); }} />}</div>;
}
function StoryView({ piles, start, onClose, onPerson }: { piles: Pile[]; start: number; onClose: () => void; onPerson: (id: string) => void }) {
  const [pileAt, setPileAt] = useState(start), pile = piles[pileAt]!, [at, setAt] = useState(() => Math.max(0, pile.stories.findIndex((one) => !one.seen))), [part, setPart] = useState(0), [held, setHeld] = useState(false), [reply, setReply] = useState(""), [views, setViews] = useState<{ viewers?: Person[]; count?: number } | null>(null), story = pile.stories[at], film = story?.kind === "video", src = useMediaSrc(story ? api1(`/circle/story?id=${q(story.id)}`) : null), video = useRef<HTMLVideoElement>(null);
  useLayer(onClose);
  const step = useCallback((by: number) => { setPart(0); setViews(null); const next = at + by; if (next >= 0 && next < pile.stories.length) { setAt(next); return; } const other = piles[pileAt + by]; if (!other) { onClose(); return; } setPileAt(pileAt + by); setAt(by > 0 ? 0 : other.stories.length - 1); }, [at, pile, pileAt, piles, onClose]);
  useEffect(() => { if (!story) return; if (pile.mine) void act<{ viewers?: Person[]; count?: number }>({ action: "story-views", storyId: story.id }).then(setViews).catch(() => {}); else if (!story.seen) void act({ action: "story-view", storyId: story.id }).catch(() => {}); }, [story, pile.mine]);
  useEffect(() => { if (film || held || !src) return; const began = performance.now() - part * 6000; let frame = 0; const tick = () => { const now = (performance.now() - began) / 6000; if (now >= 1) { step(1); return; } setPart(now); frame = requestAnimationFrame(tick); }; frame = requestAnimationFrame(tick); return () => cancelAnimationFrame(frame); }, [film, held, src, step]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (video.current) { if (held) video.current.pause(); else void video.current.play().catch(() => {}); } }, [held]);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.target instanceof HTMLInputElement) return; if (event.key === "ArrowRight") step(1); else if (event.key === "ArrowLeft") step(-1); }; window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key); }, [step]);
  if (!story) return null;
  return createPortal(<div className="viewer story-view" role="dialog" aria-modal="true" aria-label={`История: ${pile.author.name}`}><div className="story-card" onPointerDown={(event) => { if (!(event.target as HTMLElement).closest("button, input")) setHeld(true); }} onPointerUp={() => setHeld(false)}>
    {film ? <video ref={video} src={src || undefined} autoPlay playsInline onTimeUpdate={(event) => setPart(event.currentTarget.currentTime / (event.currentTarget.duration || 1))} onEnded={() => step(1)} /> : <img key={story.id} src={src} alt="" />}
    <div className="story-bars">{pile.stories.map((one, index) => <i key={one.id}><b style={{ width: `${index < at ? 100 : index === at ? part * 100 : 0}%` }} /></i>)}</div>
    <header><button type="button" onClick={() => onPerson(pile.author.id)}><Avatar name={pile.author.name} image={pile.author.image} size={34} /><b>{pile.mine ? "Ваша история" : pile.author.name}</b><small>{when(story.createdAt)}</small></button>{pile.mine && <Key icon="delete" label="Удалить историю" onClick={() => void act({ action: "story-delete", storyId: story.id }).then(() => { toast("История удалена"); onClose(); }).catch(fail)} />}<Key icon="close" label="Закрыть" onClick={onClose} /></header>
    {pile.mine ? <footer><Icon name="visibility" size={20} />{views ? count(views.count ?? views.viewers?.length ?? 0, "просмотр", "просмотра", "просмотров") : "…"}{views?.viewers?.slice(0, 6).map((one) => <Avatar key={one.id} name={one.name} image={one.image} size={28} />)}</footer> : <form onSubmit={(event) => { event.preventDefault(); if (reply.trim()) void act({ action: "story-reply", storyId: story.id, text: reply.trim() }).then(() => { toast("Ответ отправлен"); setReply(""); setHeld(false); }).catch(fail); }}><input value={reply} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)} onChange={(event) => setReply(event.target.value)} placeholder="Ответить" aria-label="Ответить на историю" /><Key type="submit" icon="send" label="Отправить" /></form>}
  </div><Key className="viewer-side left" icon="chevron_left" size={30} label="Назад" onClick={() => step(-1)} /><Key className="viewer-side right" icon="chevron_right" size={30} label="Дальше" onClick={() => step(1)} /></div>, document.body);
}

// ---------- one conversation ----------
const drafts = new Map<string, string>(), histories = new Map<string, Message[]>();
function RoomTalk({ room, all, go, onPerson, onChange, onList }: { room: Room; all: Rooms; go: Go; onPerson: (id: string) => void; onChange: (room: Room, action: string, on?: boolean) => Promise<void>; onList: () => Promise<void> }) {
  const [rows, setRows] = useState<Message[] | null>(histories.get(room.id) ?? null), [mineNow, setMineNow] = useState<Message[]>([]), [more, setMore] = useState(false), [error, setError] = useState<WireError | null>(null), [draft, setDraft] = useState(drafts.get(room.id) ?? ""), [reply, setReply] = useState<Message | null>(null), [editing, setEditing] = useState<Message | null>(null), [panel, setPanel] = useState<"" | "info" | "stickers" | "find">(""), [shown, setShown] = useState<{ items: { url: string; name: string; kind?: "image" | "video"; note?: string }[]; at: number } | null>(null), [forward, setForward] = useState<Message | null>(null), [digest, setDigest] = useState<{ question: string; text?: string; error?: string } | null>(null), [over, setOver] = useState(false), [menu, openMenu] = useMenu(), [rec, setRec] = useState<{ kind: "voice" | "round"; take: Awaited<ReturnType<typeof record>>; from: number } | null>(null), [mode, setMode] = useStored<"voice" | "round">("rec", "voice"), [, beat] = useState(0);
  const box = useRef<HTMLDivElement>(null), area = useRef<HTMLTextAreaElement>(null), stuck = useRef(true), inner = useStick(stuck), hold = useRef(0), id = room.id;
  const load = useCallback(async () => {
    try { const page = await get<{ rows: Message[]; hasMore: boolean }>(`/circle/room?id=${q(id)}`); setError(null); setRows((now) => { const first = page.rows[0], older = now && first ? now.filter((row) => time(row.createdAt) < time(first.createdAt) && !page.rows.some((one) => one.id === row.id)) : [], next = [...older, ...page.rows]; histories.set(id, next); if (!older.length) setMore(page.hasMore); return next; }); setMineNow((now) => now.filter((one) => !page.rows.some((row) => row.id === one.id))); }
    catch (e) { if (e instanceof WireError) setError(e); }
  }, [id]);
  useEffect(() => {
    void load().then(() => onList());
    let stop: (() => void) | null = null, on = true, timer = 0;
    const listen = () => { stop = stream({ path: `/circle/stream?room=${q(id)}` }, (event) => { if (event.name === "invalidate") void load(); }, () => { if (on) timer = window.setTimeout(() => { void load(); listen(); }, 3500); }); };
    listen();
    return () => { on = false; stop?.(); clearTimeout(timer); };
  }, [id, load]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { drafts.set(id, editing ? "" : draft); }, [draft, id, editing]);
  useEffect(() => { area.current?.focus(); }, [id, reply, editing]);
  useEffect(() => { if (!rec) return; const timer = setInterval(() => { beat((now) => now + 1); if (Date.now() - rec.from > (rec.kind === "round" ? 60_000 : 15 * 60_000)) void finish(true); }, 250); return () => clearInterval(timer); }); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { const node = area.current; if (node) { node.style.height = "0"; node.style.height = `${Math.min(180, node.scrollHeight)}px`; } }, [draft]);
  const list = useMemo(() => [...(rows ?? []), ...mineNow], [rows, mineNow]);
  useLayoutEffect(() => { const node = box.current; if (!node) return; if (hold.current) { node.scrollTop = node.scrollHeight - hold.current; hold.current = 0; } else if (stuck.current) node.scrollTop = node.scrollHeight; }, [list]);
  const older = async () => { const first = rows?.[0], node = box.current; if (!first || !more || hold.current) return; hold.current = node ? node.scrollHeight - node.scrollTop : 1; try { const page = await get<{ rows: Message[]; hasMore: boolean }>(`/circle/room?id=${q(id)}&before=${q(first.id)}&beforeAt=${q(first.createdAt)}`); setMore(page.hasMore); setRows((now) => [...page.rows, ...(now ?? [])]); } catch (e) { hold.current = 0; fail(e); } };
  const jump = async (messageId: string) => {
    let all = rows ?? [], left = more;
    // The history is read back page by page until the message is here.
    for (let page = 0; page < 20 && left && !all.some((row) => row.id === messageId); page++) { const first = all[0]; if (!first) break; try { const next = await get<{ rows: Message[]; hasMore: boolean }>(`/circle/room?id=${q(id)}&before=${q(first.id)}&beforeAt=${q(first.createdAt)}`); all = [...next.rows, ...all]; left = next.hasMore; } catch (e) { fail(e); return; } }
    stuck.current = false; hold.current = 0; setRows(all); setMore(left);
    setTimeout(() => { const node = document.getElementById(`m-${messageId}`); if (!node) { toast("Сообщение не нашлось: оно слишком старое или удалено"); return; } node.scrollIntoView({ block: "center" }); node.classList.add("found"); setTimeout(() => node.classList.remove("found"), 1800); }, 60);
  };
  const patch = (messageId: string, change: (row: Message) => Message | null) => setRows((now) => now?.flatMap((row) => { if (row.id !== messageId) return [row]; const next = change(row); return next ? [next] : []; }) ?? null);
  const run = async (body: Record<string, unknown>, said?: string) => { try { await act({ roomId: id, ...body }); if (said) toast(said); } catch (e) { fail(e); } await load(); };
  const local = (more: Partial<Message>): Message => ({ id: uid(), userId: all.me.id, name: all.me.name, image: all.me.image, body: "", mine: true, createdAt: new Date().toISOString(), likes: 0, liked: false, local: true, ...more });

  const say = (text: string, sticker?: { code: string; url: string; label: string }) => {
    const message = local({ body: sticker ? "" : text, sticker: sticker ?? null, replyTo: reply ? { id: reply.id, name: reply.name, body: reply.body || "Вложение" } : null }), replyToId = reply?.id ?? null, key = uid();
    const go2 = async () => { setMineNow((now) => [...now.filter((one) => one.id !== message.id), { ...message, problem: undefined }]); try { const answer = await patiently(() => post<{ id?: string }>("/circle/act", { action: "send", roomId: id, text, sticker: sticker?.code, replyToId }, key)); setMineNow((now) => now.map((one) => (one.id === message.id && answer.id ? { ...one, id: answer.id } : one))); await load(); setMineNow((now) => now.filter((one) => one.id !== message.id && one.id !== answer.id)); void onList(); } catch (e) { setMineNow((now) => now.map((one) => (one.id === message.id ? { ...one, problem: words(e), again: () => void go2() } : one))); } };
    stuck.current = true; setReply(null); void go2();
  };
  const sendFiles = (files: File[], body = "") => {
    for (const [index, file] of files.slice(0, 10).entries()) {
      let off = false;
      const messageId = uid(), local1 = URL.createObjectURL(file), message = local({ id: messageId, body: index ? "" : body, files: [{ id: messageId, name: file.name, mime: file.type || "application/octet-stream", size: file.size, local: local1 }], part: 0 }), replyToId = index ? null : reply?.id ?? null, look = (next: Partial<Message>) => setMineNow((now) => now.map((one) => (one.id === messageId ? { ...one, ...next } : one)));
      const go2 = async () => { setMineNow((now) => [...now.filter((one) => one.id !== messageId), { ...message, stop: () => { off = true; setMineNow((all1) => all1.filter((one) => one.id !== messageId)); } }]); try { const fileId = await upload(file, { roomId: id }, (part) => look({ part }), () => off); await patiently(() => post("/circle/upload", { op: "finish", id: fileId, body: index ? "" : body, messageId, replyToId })); await load(); setMineNow((now) => now.filter((one) => one.id !== messageId)); URL.revokeObjectURL(local1); void onList(); } catch (e) { if (!off) look({ problem: words(e), part: undefined, again: () => void go2() }); } };
      stuck.current = true; void go2();
    }
    setReply(null);
  };
  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    if (text.length > 4000) { toast("Сообщение длиннее 4000 знаков"); return; }
    setDraft("");
    if (editing) { const row = editing; setEditing(null); if (text !== row.body) { patch(row.id, (now) => ({ ...now, body: text, editedAt: new Date().toISOString() })); void run({ action: "edit", messageId: row.id, text }); } return; }
    if (/^\/ai\s+\S/i.test(text)) { const question = text.replace(/^\/ai\s+/i, ""); setDigest({ question }); void post<{ text: string }>("/circle/ask", { roomId: id, question, lang: "ru" }, undefined, 150).then((row) => setDigest({ question, text: row.text })).catch((e) => setDigest({ question, error: words(e) })); return; }
    say(text);
  };
  const react = (row: Message, kind: string) => {
    if (kind === "heart") { const on = !row.liked; patch(row.id, (now) => ({ ...now, liked: on, likes: Math.max(0, now.likes + (on ? 1 : -1)) })); void run({ action: "heart", messageId: row.id, on }); return; }
    const old = row.reactions?.find((one) => one.reaction === kind), on = !old?.mine;
    patch(row.id, (now) => ({ ...now, reactions: [...(now.reactions ?? []).filter((one) => one.reaction !== kind), { reaction: kind, count: (old?.count ?? 0) + (on ? 1 : -1), mine: on }].filter((one) => one.count > 0) }));
    void run({ action: "react", messageId: row.id, reaction: kind, on });
  };
  const begin = async (kind: "voice" | "round") => { try { setRec({ kind, take: await record(kind === "round"), from: Date.now() }); } catch (e) { fail(e); } };
  const finish = async (keep: boolean) => { if (!rec) return; const seconds = (Date.now() - rec.from) / 1000; setRec(null); const file = await rec.take.stop(keep && seconds > 0.8); if (file) { const ext = file.name.split(".").pop(); sendFiles([new File([file], rec.kind === "round" ? `circle-${Math.round(seconds)}.${ext}` : `voice.${ext}`, { type: file.type })]); } };
  const pictures = list.flatMap((row) => (row.files ?? []).filter((file) => (file.mime.startsWith("image/") || file.mime.startsWith("video/")) && !isRound(file)).map((file) => ({ url: urlOf(file), name: file.name, kind: file.mime.startsWith("video/") ? "video" as const : "image" as const, note: `${row.name}, ${when(row.createdAt)}` })));
  const look = (file: ChatFile) => setShown({ items: pictures, at: Math.max(0, pictures.findIndex((one) => one.url === urlOf(file))) });
  const openFile = (file: ChatFile) => window.dispatchEvent(new CustomEvent("vv-file", { detail: { url: urlOf(file), name: file.name, mime: file.mime, size: file.size } }));
  const rowMenu = (event: React.MouseEvent, row: Message) => {
    if (row.local || window.getSelection()?.toString()) return;
    const file = row.files?.[0], items: (MenuItem | null)[] = [{ icon: "reply", label: "Ответить", onClick: () => setReply(row) }];
    if (row.body) items.push({ icon: "content_copy", label: "Скопировать", onClick: () => copy(row.body) }, { icon: "forward", label: "Переслать", onClick: () => setForward(row) });
    if (file) items.push({ icon: "download", label: "Скачать", onClick: () => void save(urlOf(file), file.name).then(() => toast("Скачиваю в папку загрузок")).catch(fail) });
    if (row.mine && row.body && !row.ai) items.push({ icon: "edit", label: "Изменить", onClick: () => { setEditing(row); setDraft(row.body); } });
    items.push(null, { icon: "visibility_off", label: "Удалить у меня", onClick: () => { patch(row.id, () => null); void run({ action: "hide", messageId: row.id }); } });
    if (row.mine) items.push({ icon: "delete", label: "Удалить у всех", danger: true, onClick: () => { patch(row.id, () => null); void run({ action: "delete", messageId: row.id }); } }); else items.push({ icon: "flag", label: "Пожаловаться", danger: true, onClick: () => void run({ action: "report", messageId: row.id, reason: "other" }, "Жалоба отправлена") });
    openMenu(event, items, <div className="react-row">{REACTIONS.map(([kind, sign]) => <button type="button" key={kind} aria-label={kind} className={(kind === "heart" ? row.liked : row.reactions?.some((one) => one.reaction === kind && one.mine)) ? "on" : ""} onClick={() => { react(row, kind); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); }}>{sign}</button>)}</div>);
  };
  const call = (video: boolean) => void invoke("wire_ring", { room: id, peer: room.peerId, title: room.title, image: room.image, video }).catch(fail), group = room.kind === "group";
  let lastDay = "", lastWho = "", lastAt = 0;
  return (
    <section className={cx("talk", over && "over")} onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setOver(true); } }} onDragLeave={(event) => { if (event.currentTarget === event.target) setOver(false); }} onDrop={(event) => { event.preventDefault(); setOver(false); sendFiles(filesOf(event.dataTransfer)); }}>
      <header className="talk-head"><button type="button" className="talk-who" onClick={() => (room.peerId ? onPerson(room.peerId) : setPanel(panel === "info" ? "" : "info"))}>{room.saved ? <span className="room-agent saved small"><Icon name="bookmark" size={20} /></span> : <Avatar name={room.title} image={room.image} size={38} online={room.online} ring={ringOf(room.peerId, all.marks)} />}<span><b>{room.title}</b><small>{room.saved ? "Видите только вы" : group ? "Группа" : room.online ? "В сети" : "Не в сети"}</small></span></button><span className="push" />
        {room.peerId && !room.saved && <><Key icon="call" label="Позвонить" onClick={() => call(false)} /><Key icon="videocam" label="Видеозвонок" onClick={() => call(true)} /></>}
        <Key icon="search" label="Найти в чате" on={panel === "find"} onClick={() => setPanel(panel === "find" ? "" : "find")} /><Key icon="right_panel_open" label="О чате" on={panel === "info"} onClick={() => setPanel(panel === "info" ? "" : "info")} /></header>
      <div className="talk-mid"><div className="talk-main">
        <div className="talk-scroll" ref={box} onScroll={(event) => { const node = event.currentTarget; stuck.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80; if (node.scrollTop < 120) void older(); }}>
          <div className="talk-flow" ref={inner}>
          {!rows ? error ? <Trouble error={error} retry={() => void load()} /> : <Bones rows={6} tall={54} /> : list.length === 0 ? <Empty icon={room.saved ? "bookmark" : "waving_hand"} title={room.saved ? "Место для заметок" : "Начните разговор"} text={room.saved ? "Пишите себе и складывайте файлы." : "Напишите первым или отправьте стикер."} /> : <div className="messages">
            {more && <Button className="small" look="plain" onClick={() => void older()}>Показать раньше</Button>}
            {list.map((row) => {
              const at = time(row.createdAt), dayName = new Date(at).toDateString(), newDay = dayName !== lastDay, first = newDay || lastWho !== row.userId || at - lastAt > 300_000;
              lastDay = dayName; lastWho = row.userId; lastAt = at;
              return <div key={row.id} id={`m-${row.id}`} className="msg-wrap">{newDay && <p className="day-line">{day(at)}</p>}<MessageRow row={row} first={first} group={group} onMenu={rowMenu} onLook={look} onFile={openFile} onReact={react} onPerson={onPerson} onReply={() => setReply(row)} onJump={jump} /></div>;
            })}</div>}
          </div>
        </div>
        {digest && <div className="digest glass"><header><Icon name="auto_awesome" size={19} /><b>{digest.question}</b><Key icon="close" size={18} label="Закрыть" onClick={() => setDigest(null)} /></header>{digest.error ? <p className="err">{digest.error}</p> : digest.text ? <><Markdown text={digest.text} /><div className="row"><Button className="small" onClick={() => { say(`✦ VVVion AI\n${digest.text!}`.slice(0, 4000)); setDigest(null); }}>Отправить в чат</Button><Button className="small" onClick={() => copy(digest.text!)}>Скопировать</Button></div></> : <span className="dots"><i /><i /><i /></span>}</div>}
        {panel === "stickers" && <StickerPanel onPick={(item) => { say("", item); }} onEmoji={(sign) => { setDraft(draft + sign); area.current?.focus(); }} onClose={() => setPanel("")} />}
        <div className="composer-wrap"><form className="composer glass chat" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          {(reply || editing) && <div className="composer-note"><Icon name={editing ? "edit" : "reply"} size={17} /><span><b>{editing ? "Изменение" : reply!.name}</b><small>{(editing ?? reply)!.body || "Вложение"}</small></span><Key icon="close" size={17} label="Отменить" onClick={() => { if (editing) setDraft(""); setReply(null); setEditing(null); }} /></div>}
          {rec ? <div className="rec-row">{rec.kind === "round" && <RoundLook stream={rec.take.stream} />}<i className="rec-dot" /><b>{clock((Date.now() - rec.from) / 1000)}</b><span className="muted">{rec.kind === "round" ? "Кружок, до минуты" : "Голосовое сообщение"}</span><span className="push" /><Key icon="delete" label="Не отправлять" onClick={() => void finish(false)} /><Key className="send" icon="arrow_upward" label="Отправить" onClick={() => void finish(true)} /></div>
            : <div className="composer-row"><Key icon="attach_file" label="Приложить файлы" onClick={() => void pickFiles("", true).then((files) => { if (files.length) { sendFiles(files, draft.trim()); setDraft(""); } })} />
              <textarea ref={area} rows={1} value={draft} placeholder="Сообщение. /ai спросит о переписке" aria-label="Сообщение" onChange={(event) => setDraft(event.target.value)} onPaste={(event) => { const files = filesOf(event.clipboardData); if (files.length) { event.preventDefault(); sendFiles(files); } }}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } else if (event.key === "ArrowUp" && !draft) { const last = [...(rows ?? [])].reverse().find((row) => row.mine && row.body); if (last) { event.preventDefault(); setEditing(last); setDraft(last.body); } } }} />
              <Key icon="sticky_note_2" label="Стикеры и эмодзи" on={panel === "stickers"} onClick={() => setPanel(panel === "stickers" ? "" : "stickers")} />
              {draft.trim() || editing ? <Key type="submit" className="send" icon={editing ? "check" : "arrow_upward"} label={editing ? "Сохранить" : "Отправить"} /> : <Key icon={mode === "voice" ? "mic" : "radio_button_checked"} label={`${mode === "voice" ? "Записать голосовое" : "Записать кружок"}. Правой кнопкой переключить`} onClick={() => void begin(mode)} onContextMenu={(event) => { event.preventDefault(); const next = mode === "voice" ? "round" : "voice"; setMode(next); toast(next === "voice" ? "Теперь кнопка пишет голосовые" : "Теперь кнопка пишет кружки"); }} />}</div>}
        </form></div></div>
        {(panel === "info" || panel === "find") && <RoomPanel key={panel} kind={panel} room={room} all={all} onClose={() => setPanel("")} onPerson={onPerson} onChange={onChange} onFile={openFile} onJump={jump} onShow={(items, at) => setShown({ items, at })} onCleared={() => { setRows([]); histories.delete(id); }} onLeft={() => { go({ at: "chat" }); void onList(); }} onList={onList} />}
      </div>
      {over && <div className="drop-here"><Icon name="attach_file" size={32} />Отпустите, чтобы отправить</div>}
      {shown && shown.items.length > 0 && <Viewer items={shown.items} start={shown.at} onClose={() => setShown(null)} />}
      {forward && <Sheet title="Переслать" onClose={() => setForward(null)}><div className="lines">{all.rooms.filter((one) => one.id !== id).map((one) => <Line key={one.id} lead={<Avatar name={one.title} image={one.image} size={40} />} title={one.title} onClick={() => { void run({ action: "forward", messageId: forward.id, toRoomId: one.id }, "Переслано"); setForward(null); }} />)}</div></Sheet>}
      {menu}
    </section>
  );
}
const linked = (text: string): ReactNode[] => text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)])/g).map((part, at) => (at % 2 ? <a key={at} href={part} onClick={(event) => { event.preventDefault(); openLink(part); }}>{part}</a> : part));
function MessageRow({ row, first, group, onMenu, onLook, onFile, onReact, onPerson, onReply, onJump }: { row: Message; first: boolean; group: boolean; onMenu: (event: React.MouseEvent, row: Message) => void; onLook: (file: ChatFile) => void; onFile: (file: ChatFile) => void; onReact: (row: Message, kind: string) => void; onPerson: (id: string) => void; onReply: () => void; onJump: (id: string) => Promise<void> }) {
  const files = row.files ?? [], seen = files.filter((file) => /^(image|video)\//.test(file.mime) && !isRound(file)), rest = files.filter((file) => !seen.includes(file)), only = /^\p{Extended_Pictographic}(?:[\p{Extended_Pictographic}\u200d\ufe0f\s])*$/u.test(row.body) && [...row.body].length <= 8 && !files.length, bare = Boolean(row.sticker) || (rest.length === 1 && isRound(rest[0]!) && !row.body);
  return (
    <div className={cx("msg", row.mine && "mine", first && "first", row.local && "local")} onContextMenu={(event) => onMenu(event, row)} onDoubleClick={() => { if (!row.local) onReply(); }}>
      {group && !row.mine && (first ? <button type="button" className="msg-face" onClick={() => onPerson(row.userId)} aria-label={row.name}><Avatar name={row.name} image={row.image} size={34} /></button> : <span className="msg-face" />)}
      <div className={cx("msg-body", bare || only ? "bare" : "", row.ai && "ai")}>
        {group && !row.mine && first && <b className="msg-name">{row.name}</b>}{row.ai && <span className="tag"><Icon name="auto_awesome" size={13} />VVVion AI</span>}
        {row.replyTo && <button type="button" className="quote" onClick={() => void onJump(row.replyTo!.id)}><b>{row.replyTo.name}</b><small>{row.replyTo.body || "Вложение"}</small></button>}
        {row.sticker && <img className="big-sticker" src={media(row.sticker.url)} alt={row.sticker.label} />}
        {seen.length > 0 && <div className={cx("album", `n${Math.min(4, seen.length)}`)}>{seen.map((file) => file.mime.startsWith("video/") ? <button type="button" className="film" key={file.id} onClick={() => onLook(file)} aria-label={`Видео ${file.name}`}><Icon name="play_arrow" size={34} /><small>{size(file.size)}</small></button> : <Img key={file.id} src={urlOf(file)} alt={file.name} onClick={() => onLook(file)} />)}</div>}
        {rest.map((file) => isRound(file) ? <Round key={file.id} file={file} /> : isVoice(file) ? <Voice key={file.id} file={file} /> : isMusic(file) ? <Sound key={file.id} url={urlOf(file)} name={file.name} note={size(file.size)} /> : <button type="button" key={file.id} className="msg-file" onClick={() => onFile(file)}><span className="line-ico"><Icon name={fileIcon(file.mime, file.name)} size={22} /></span><span><b>{file.name}</b><small>{size(file.size)}</small></span></button>)}
        {row.cards?.map((card) => <button type="button" key={`${card.kind}${card.path}`} className="msg-file" onClick={() => openLink(`https://vvvion.space${card.path}`)}>{card.thumb ? <img src={media(card.thumb)} alt="" /> : <span className="line-ico"><Icon name={card.kind === "book" ? "menu_book" : card.kind === "post" ? "dynamic_feed" : card.kind === "video" ? "smart_display" : "cloud"} size={22} /></span>}<span><b>{card.title}</b><small>{card.note}</small></span></button>)}
        {row.body && (row.ai ? <Markdown text={row.body} /> : <p className={only ? "emoji" : ""}>{linked(row.body)}</p>)}
        {row.part !== undefined && !row.problem && <div className="msg-send"><div className="meter"><i style={{ width: `${row.part * 100}%` }} /></div><Key icon="close" size={16} label="Отменить отправку" onClick={row.stop} /></div>}
        {row.problem && <button type="button" className="msg-problem" onClick={row.again}><Icon name="error" size={17} />{row.problem}. Повторить</button>}
        <span className="msg-meta">{(row.likes > 0 || row.reactions?.length) ? <span className="msg-reacts">{row.likes > 0 && <button type="button" className={cx("react", row.liked && "mine")} onClick={() => onReact(row, "heart")}>❤️{row.likes > 1 && row.likes}</button>}{row.reactions?.map((one) => <button type="button" key={one.reaction} className={cx("react", one.mine && "mine")} onClick={() => onReact(row, one.reaction)}>{REACTIONS.find(([kind]) => kind === one.reaction)?.[1]}{one.count > 1 && one.count}</button>)}</span> : null}{row.editedAt && <small>изменено</small>}<time>{new Date(time(row.createdAt)).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>{row.mine && <Icon name={row.local ? "schedule" : row.read ? "done_all" : "check"} size={15} />}</span>
      </div>
    </div>
  );
}
function Voice({ file }: { file: ChatFile }) {
  const [text, setText] = useState(""), [busy, setBusy] = useState(false);
  return <div className="col tight"><Sound url={urlOf(file)} voice note={size(file.size)} />{text ? <p className="voice-text">{text}</p> : !file.local && <button type="button" className="link small" disabled={busy} onClick={() => { setBusy(true); void post<{ text: string }>("/circle/ask", { fileId: file.id }, undefined, 120).then((row) => setText(row.text || "Слов не слышно")).catch(fail).finally(() => setBusy(false)); }}>{busy ? "Расшифровываю…" : "Показать текстом"}</button>}</div>;
}
function Round({ file }: { file: ChatFile }) {
  const [wanted, setWanted] = useState(false), src = useMediaSrc(urlOf(file), true), node = useRef<HTMLVideoElement>(null);
  return <button type="button" className={cx("round", wanted && "on")} aria-label="Видеосообщение" onClick={() => { const video = node.current; if (!video) return; if (wanted) { setWanted(false); video.muted = true; } else { setWanted(true); video.muted = false; video.currentTime = 0; void video.play().catch(() => {}); } }}><video ref={node} src={src || undefined} muted loop={!wanted} playsInline autoPlay onEnded={() => { setWanted(false); const video = node.current; if (video) { video.muted = true; void video.play().catch(() => {}); } }} />{!wanted && <Icon name="volume_off" size={20} />}</button>;
}
function RoundLook({ stream: live }: { stream: MediaStream }) { const node = useRef<HTMLVideoElement>(null); useEffect(() => { if (node.current) node.current.srcObject = live; }, [live]); return <video ref={node} className="round-look" autoPlay muted playsInline />; }

interface Shelf { items: { id: string; messageId: string; name: string; mime: string; size?: number; bytes?: number; at?: string; from?: string; url?: string | null }[]; }
function RoomPanel({ kind, room, all, onClose, onPerson, onChange, onFile, onJump, onShow, onCleared, onLeft, onList }: { kind: "info" | "find"; room: Room; all: Rooms; onClose: () => void; onPerson: (id: string) => void; onChange: (room: Room, action: string, on?: boolean) => Promise<void>; onFile: (file: ChatFile) => void; onJump: (id: string) => Promise<void>; onShow: (items: { url: string; name: string; kind?: "image" | "video" }[], at: number) => void; onCleared: () => void; onLeft: () => void; onList: () => Promise<void> }) {
  const [tab, setTab] = useState<"media" | "files" | "links">("media"), shelf = useLoad<Shelf>(kind === "info" ? `/circle/shelf?room=${q(room.id)}&tab=${tab}` : null), [members, setMembers] = useState<(Person & { owner: boolean })[] | null>(null), [find, setFind] = useState(""), [hits, setHits] = useState<{ messageId: string; at: string; snippet: string; name?: string }[] | null>(null), [add, setAdd] = useState(false), group = room.kind === "group";
  const readMembers = useCallback(() => { if (group) void act<{ members: (Person & { owner: boolean })[] }>({ action: "members", roomId: room.id }).then((row) => setMembers(row.members)).catch(() => {}); }, [group, room.id]);
  useEffect(readMembers, [readMembers]);
  useEffect(() => { setHits(null); const text = find.trim(); if (text.length < 2) return; let on = true; const timer = setTimeout(() => void get<{ messages: { messageId: string; at: string; snippet: string }[] }>(`/circle/find?room=${q(room.id)}&q=${q(text)}`).then((row) => { if (on) setHits(row.messages); }).catch(fail), 280); return () => { on = false; clearTimeout(timer); }; }, [find, room.id]);
  const owner = members?.some((one) => one.owner && one.id === all.me.id), file = (row: Shelf["items"][number]): ChatFile => ({ id: row.id, name: row.name, mime: row.mime, size: row.size ?? row.bytes ?? 0 });
  if (kind === "find") return <aside className="side-panel"><header><h2>Поиск в чате</h2><Key icon="close" label="Закрыть" onClick={onClose} /></header><Field icon="search" aria-label="Что найти" autoFocus value={find} onChange={(event) => setFind(event.target.value)} /><div className="list-rows">{hits?.map((hit) => <button type="button" key={hit.messageId} className="chat-row" onClick={() => void onJump(hit.messageId)}><span><b>{hit.snippet}</b><small>{hit.name ? `${hit.name}, ` : ""}{when(hit.at)}</small></span></button>)}{hits?.length === 0 && <p className="muted pad">Ничего не нашлось</p>}</div></aside>;
  const pictures = shelf.data?.items ?? [];
  return (
    <aside className="side-panel"><header><h2>О чате</h2><Key icon="close" label="Закрыть" onClick={onClose} /></header>
      <div className="list-rows"><div className="person-top"><Avatar name={room.title} image={room.image} size={78} /><b>{room.title}</b></div>
        <div className="lines"><Line icon="notifications" title="Уведомления" trail={<button type="button" role="switch" aria-checked={!room.muted} aria-label="Уведомления" className={cx("sw", !room.muted && "on")} onClick={() => void onChange(room, "mute", !room.muted)}><i /></button>} />
          {group && owner && <Line icon="edit" title="Название группы" onClick={() => void askFor({ title: "Название группы", yes: "Сохранить", input: { value: room.title, label: "Название", most: 48 } }).then((title) => { if (title) void act({ action: "rename", roomId: room.id, title }).then(onList).catch(fail); })} />}
          <Line icon="mop" title="Очистить у себя" onClick={() => void sure("Очистить переписку?", "Сообщения скроются только у вас.", "Очистить").then((yes) => { if (yes) void act({ action: "clear", roomId: room.id }).then(() => { onCleared(); void onList(); }).catch(fail); })} />
          {group && <Line icon="logout" danger title="Выйти из группы" onClick={() => void sure("Выйти из группы?", room.title, "Выйти").then((yes) => { if (yes) void act({ action: "leave", roomId: room.id }).then(onLeft).catch(fail); })} />}</div>
        {group && members && <><div className="g-title"><h2>{count(members.length, "участник", "участника", "участников")}</h2>{owner && members.length < 12 && <Key icon="person_add" label="Добавить" onClick={() => setAdd(true)} />}</div><div className="lines">{members.map((one) => <Line key={one.id} lead={<Avatar name={one.name} image={one.image} size={36} />} title={one.name} note={one.owner ? "Создатель" : undefined} onClick={() => onPerson(one.id)} trail={owner && !one.owner ? <Key icon="person_remove" size={18} label={`Убрать: ${one.name}`} onClick={() => void sure("Убрать из группы?", one.name, "Убрать").then((yes) => { if (yes) void act({ action: "remove", roomId: room.id, personId: one.id }).then(readMembers).catch(fail); })} /> : undefined} />)}</div></>}
        <Tabs label="Вложения" value={tab} onChange={setTab} items={[["media", "Фото и видео"], ["files", "Файлы"], ["links", "Ссылки"]] as const} />
        {!shelf.data ? <Bones rows={2} tall={70} /> : !pictures.length ? <p className="muted pad">Пока пусто</p> : tab === "media" ? <div className="shelf">{pictures.map((row, at) => row.mime.startsWith("video/") ? <button type="button" className="film" key={row.id} onClick={() => onShow(pictures.map((one) => ({ url: urlOf(file(one)), name: one.name, kind: one.mime.startsWith("video/") ? "video" : "image" })), at)}><Icon name="play_arrow" size={26} /></button> : <Img key={row.id} src={urlOf(file(row))} alt={row.name} onClick={() => onShow(pictures.map((one) => ({ url: urlOf(file(one)), name: one.name, kind: one.mime.startsWith("video/") ? "video" : "image" })), at)} />)}</div>
          : <div className="lines">{pictures.map((row) => <Line key={row.id} icon={tab === "links" ? "link" : fileIcon(row.mime ?? "", row.name)} title={row.name || row.url} note={tab === "links" ? row.url : size(row.size ?? row.bytes ?? 0)} onClick={() => (tab === "links" && row.url ? openLink(row.url) : onFile(file(row)))} />)}</div>}
      </div>
      {add && <Sheet title="Добавить в группу" onClose={() => setAdd(false)}><div className="lines">{all.friends.filter((one) => !members?.some((row) => row.id === one.id)).map((one) => <Line key={one.id} lead={<Avatar name={one.name} image={one.image} size={38} />} title={one.name} onClick={() => { setAdd(false); void act({ action: "add", roomId: room.id, personId: one.id }).then(readMembers).catch(fail); }} />)}</div></Sheet>}
    </aside>
  );
}

const EMOJI = "😀 😂 🥹 😊 😍 😘 😎 🤔 😏 😢 😭 😡 🤯 🥳 😴 🤗 🙄 😱 🤝 👍 👎 👏 🙏 💪 👀 🔥 ✨ 🎉 ❤️ 💜 💔 💯 ✅ ❌ ⚡ ☕ 🍕 🎂 🌸 🌙 ☀️ ❄️ 🐱 🐶 🦊 🚀 🎮 🎧 📎 💡 🎁 🏆".split(" ");
interface Pack { id: string; title: string; own?: boolean; mine?: boolean; added?: boolean; items: { code: string; url: string; label: string }[] }
function StickerPanel({ onPick, onEmoji, onClose }: { onPick: (item: Pack["items"][number]) => void; onEmoji: (sign: string) => void; onClose: () => void }) {
  const load = useLoad<{ packs: Pack[] }>("/circle/stickers"), packs = (load.data?.packs ?? []).filter((pack) => pack.own || pack.items.length), [tab, setTab] = useStored("stickers", "emoji"), pack = packs.find((one) => one.id === tab), [busy, setBusy] = useState(false);
  useLayer(onClose);
  const change = async (body: Record<string, unknown>) => { setBusy(true); try { await act(body); await load.reload(); } catch (error) { fail(error); } setBusy(false); };
  const add = async (to: Pack) => { const files = await pickFiles("image/png,image/webp,image/jpeg", true); setBusy(true); try { for (const file of files) { const image = await createImageBitmap(file), canvas = document.createElement("canvas"), scale = Math.min(1, 512 / Math.max(image.width, image.height)); canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale); canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height); const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.86)); if (blob) await send(`/circle/sticker?pack=${q(to.id)}`, blob, blob.type); } await load.reload(); } catch (error) { fail(error); } setBusy(false); };
  return <div className="sticker-panel glass"><div className="sticker-tabs"><button type="button" aria-pressed={tab === "emoji"} aria-label="Эмодзи" onClick={() => setTab("emoji")}>😊</button>{packs.map((one) => <button type="button" key={one.id} title={one.title} aria-label={one.title} aria-pressed={tab === one.id} onClick={() => setTab(one.id)}>{one.items[0] ? <img src={media(one.items[0].url)} alt="" /> : <Icon name="sticky_note_2" size={22} />}</button>)}<Key icon="add" label="Новый набор" onClick={() => void askFor({ title: "Новый набор стикеров", yes: "Создать", input: { value: "", label: "Название", most: 40 } }).then((title) => { if (title) void act<{ pack: Pack }>({ action: "pack-new", title }).then(async (row) => { await load.reload(); setTab(row.pack.id); }).catch(fail); })} /></div>
    <div className="sticker-grid" data-emoji={!pack || undefined}>{!pack ? EMOJI.map((sign) => <button type="button" key={sign} onClick={() => onEmoji(sign)}>{sign}</button>) : <>{pack.mine && <button type="button" className="sticker-add" disabled={busy} onClick={() => void add(pack)} aria-label="Добавить картинки">{busy ? <span className="spinner" /> : <Icon name="add_photo_alternate" size={30} />}</button>}{pack.items.map((item) => <button type="button" key={item.code} title={item.label} onClick={() => onPick(item)} onContextMenu={(event) => { if (!pack.mine) return; event.preventDefault(); void sure("Удалить стикер?", "Он исчезнет из набора.", "Удалить").then((yes) => { if (yes) void change({ action: "pack-drop-sticker", packId: pack.id, stickerId: item.code.replace(/^u-/, "") }); }); }}><img src={media(item.url)} alt={item.label} loading="lazy" /></button>)}</>}</div>
    {pack?.own && <div className="row pad"><b className="grow">{pack.title}</b>{pack.mine ? <><Key icon="edit" size={18} label="Переименовать набор" onClick={() => void askFor({ title: "Название набора", yes: "Сохранить", input: { value: pack.title, label: "Название", most: 40 } }).then((title) => { if (title) void change({ action: "pack-rename", packId: pack.id, title }); })} /><Key icon="delete" size={18} label="Удалить набор" onClick={() => void sure("Удалить набор?", pack.title, "Удалить").then((yes) => { if (yes) { setTab("emoji"); void change({ action: "pack-delete", packId: pack.id }); } })} /></> : <Button className="small" onClick={() => { setTab("emoji"); void change({ action: "pack-remove", packId: pack.id }); }}>Убрать набор</Button>}</div>}
  </div>;
}

// ---------- the agent of the service and the support ----------
interface Support { agent: { name: string; image: string | null } | null; news: { id: string; title: string; text: string; at: number }[]; tickets: { id: string; subject: string; status: string; category: string; at: number }[]; categories: { id: string; name: string }[] }
interface Ticket { ticket: { id: string; subject: string; status: string; category: string }; messages: { id: string; mine: boolean; text: string; at: number; pictures: string[] }[] }
const pictureOf = async (file: File) => { const blob = await shrink(file, 1400, 900_000); return new Promise<string>((done) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.readAsDataURL(blob); }); };
function AgentTalk() {
  const load = useLoad<Support>("/support", 45_000), [tab, setTab] = useState<"news" | "help">("news"), [open, setOpen] = useState(""), [make, setMake] = useState(false), row = load.data;
  return <section className="talk"><header className="talk-head"><span className="room-agent small"><Icon name="smart_toy" size={20} /></span><h1>VVVion Agent</h1><span className="push" /><Tabs label="Раздел" value={tab} onChange={setTab} items={[["news", "Новости"], ["help", "Поддержка"]] as const} /></header>
    <div className="talk-scroll"><div className="talk-inner">{!row ? load.error ? <Trouble error={load.error} retry={() => void load.reload()} /> : <Bones rows={4} tall={90} /> : tab === "news" ? row.news.length ? row.news.map((one) => <Card key={one.id}><b>{one.title}</b><Markdown text={one.text} /><small className="muted">{when(one.at)}</small></Card>) : <Empty icon="campaign" title="Новостей пока нет" /> : open ? <TicketView id={open} onBack={() => setOpen("")} onChange={() => void load.reload()} /> : <><Button look="main" icon="add" onClick={() => setMake(true)}>Написать в поддержку</Button>{row.tickets.length ? <Card className="lines">{row.tickets.map((one) => <Line key={one.id} icon="confirmation_number" title={one.subject} note={`${one.category}, ${when(one.at)}`} trail={<span className={cx("tag", one.status !== "closed" && "ok")}>{one.status === "closed" ? "Закрыто" : one.status === "answered" ? "Есть ответ" : "Открыто"}</span>} onClick={() => setOpen(one.id)} />)}</Card> : <Empty icon="support_agent" title="Обращений нет" text="Опишите, что случилось, и мы ответим здесь." />}</>}</div></div>
    {make && row && <NewTicket categories={row.categories} onClose={() => setMake(false)} onDone={() => { setMake(false); void load.reload(); }} />}</section>;
}
function NewTicket({ categories, onClose, onDone }: { categories: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const [category, setCategory] = useState(categories[0]?.id ?? ""), [subject, setSubject] = useState(""), [body, setBody] = useState(""), [images, setImages] = useState<string[]>([]), [busy, setBusy] = useState(false);
  return <Sheet title="Обращение в поддержку" onClose={onClose} foot={<Button look="main" busy={busy} disabled={subject.trim().length < 3 || body.trim().length < 5} onClick={() => { setBusy(true); void post("/support", { action: "open", category, subject: subject.trim(), body: body.trim(), images }).then(() => { toast("Обращение отправлено"); onDone(); }).catch((error) => { fail(error); setBusy(false); }); }}>Отправить</Button>}><Pick label="О чём" value={category} onChange={setCategory} options={categories.map((one) => [one.id, one.name] as const)} /><Field label="Коротко" value={subject} maxLength={120} onChange={(event) => setSubject(event.target.value)} /><Area label="Что случилось" rows={4} value={body} maxLength={4000} onChange={(event) => setBody(event.target.value)} /><div className="row">{images.map((src) => <img key={src.slice(-40)} className="mini-pic" src={src} alt="" />)}{images.length < 3 && <Button className="small" icon="add_photo_alternate" onClick={() => void pickFiles("image/*").then(async ([file]) => { if (file) setImages([...images, await pictureOf(file)]); }).catch(fail)}>Снимок экрана</Button>}</div></Sheet>;
}
function TicketView({ id, onBack, onChange }: { id: string; onBack: () => void; onChange: () => void }) {
  const load = useLoad<Ticket>(`/support?id=${q(id)}`, 20_000), [text, setText] = useState(""), [busy, setBusy] = useState(false), row = load.data;
  const doIt = (body: Record<string, unknown>) => { setBusy(true); void post("/support", { id, ...body }).then(async () => { setText(""); await load.reload(); onChange(); }).catch(fail).finally(() => setBusy(false)); };
  return <div className="col"><div className="row"><Key icon="arrow_back" label="К обращениям" onClick={onBack} /><h2 className="grow">{row?.ticket.subject ?? "Обращение"}</h2>{row && <Button className="small" busy={busy} onClick={() => doIt({ action: "state", reopen: row.ticket.status === "closed" })}>{row.ticket.status === "closed" ? "Открыть снова" : "Закрыть"}</Button>}</div>
    {!row ? load.error ? <Trouble error={load.error} retry={() => void load.reload()} /> : <Bones rows={3} /> : <div className="messages">{row.messages.map((one) => <div key={one.id} className={cx("msg first", one.mine && "mine")}><div className="msg-body"><p>{linked(one.text)}</p>{one.pictures.map((src) => <img key={src.slice(-32)} className="mini-pic" src={src} alt="Снимок" />)}<span className="msg-meta"><time>{when(one.at)}</time></span></div></div>)}</div>}
    {row && row.ticket.status !== "closed" && <form className="row" onSubmit={(event) => { event.preventDefault(); if (text.trim()) doIt({ action: "reply", body: text.trim() }); }}><div className="gf-box grow"><input value={text} onChange={(event) => setText(event.target.value)} placeholder="Ответить" aria-label="Ответить" /></div><Button look="main" type="submit" busy={busy} disabled={!text.trim()}>Отправить</Button></form>}</div>;
}
