import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { fileIcon } from "./ai";
import { Area, Avatar, Bones, Button, Card, Chips, copy, count, cx, Empty, fail, Icon, Img, Key, Page, Pick, pickFiles, Sheet, size, Sound, sure, toast, Trouble, useMenu, Viewer, when, type Shown } from "./kit";
import { PersonSheet } from "./people";
import { openLink } from "./rich";
import type { Go } from "./route";
import { form, get, media, post, q, useLoad, WireError, words } from "./wire";

interface Style { c?: string; bg?: string | { angle: number; stops: [string, number][] }; b?: [number, string]; r?: number; p?: number; a?: string; w?: number; i?: boolean; ls?: number; o?: number }
type Node = string | { t: string; s?: Style; k?: Node[]; href?: string; src?: string; alt?: string; open?: boolean };
interface PostFile { id: string; name: string; mime: string; size: number; url: string }
export interface Post { id: string; parentId: string | null; createdAt: string; mine: boolean; author: { id: string; name: string; image: string | null; admin: boolean; premium: boolean }; text?: string; nodes?: Node[]; likes: number; liked: boolean; replies: number; files: PostFile[]; cards?: { kind: string; id: string; title: string; note: string; path: string; thumb?: string | null; embed?: string | null }[] }

const colour = (value: string | undefined) => !value ? undefined : /^#[0-9a-f]{8}$/i.test(value) ? `#${value.slice(3)}${value.slice(1, 3)}` : value.startsWith("@") ? `var(--${value.slice(1)})` : undefined;
function lookOf(s: Style | undefined): CSSProperties | undefined {
  if (!s) return undefined;
  const bg = typeof s.bg === "object" ? `linear-gradient(${Number(s.bg.angle)}deg, ${s.bg.stops.map(([one, at]) => `${colour(one) ?? "transparent"} ${Math.round(at * 100)}%`).join(", ")})` : colour(s.bg);
  return { color: colour(s.c), background: bg, border: s.b ? `${s.b[0]}px solid ${colour(s.b[1]) ?? "currentColor"}` : undefined, borderRadius: s.r, padding: s.p, textAlign: s.a as CSSProperties["textAlign"], fontWeight: s.w || undefined, fontStyle: s.i ? "italic" : undefined, letterSpacing: s.ls, opacity: s.o };
}
const TAGS = new Set(["b", "i", "u", "s", "mark", "small", "sub", "sup", "code", "span", "div", "p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "pre", "table", "tr", "td", "th", "dl", "dt", "dd", "section", "article", "header", "footer", "details", "summary", "figure"]);
/** The text of a post comes as a tree of known marks: nothing in it can run. */
function draw(nodes: Node[], depth = 0): ReactNode[] {
  if (depth > 44) return [];
  return nodes.map((node, at) => {
    if (typeof node === "string") return node;
    const style = lookOf(node.s), inside = node.k ? draw(node.k, depth + 1) : null;
    if (node.t === "br") return <br key={at} />;
    if (node.t === "hr") return <hr key={at} style={style} />;
    if (node.t === "img") return node.src ? <img key={at} src={media(node.src)} alt={node.alt ?? ""} style={style} loading="lazy" /> : null;
    if (node.t === "a") return <a key={at} href={node.href} style={style} onClick={(event) => { event.preventDefault(); if (node.href) openLink(node.href.startsWith("/") ? `https://vvvion.space${node.href}` : node.href); }}>{inside}</a>;
    if (!TAGS.has(node.t)) return <span key={at} style={style}>{inside}</span>;
    const Tag = node.t as "div";
    return node.t === "details" ? <details key={at} open={node.open} style={style}>{inside}</details> : <Tag key={at} style={style}>{inside}</Tag>;
  });
}
const plain = (nodes: Node[]): string => nodes.map((node) => (typeof node === "string" ? node : node.t === "br" ? "\n" : plain(node.k ?? []) + (/^(div|p|h\d|li)$/.test(node.t) ? "\n" : ""))).join("");
const act = <T,>(body: Record<string, unknown>) => post<T>("/circle/act", body);
interface Filter { sort: string; q: string; liked: boolean; days: string; likes: string }
const FIRST: Filter = { sort: "newest", q: "", liked: false, days: "", likes: "" };
const address = (f: Filter, offset = 0) => `/circle/wall?sort=${f.sort}${f.q.trim() ? `&q=${q(f.q.trim())}` : ""}${f.liked ? "&liked=1" : ""}${f.days ? `&after=${q(new Date(Math.floor(Date.now() / 3600000) * 3600000 - Number(f.days) * 86400000).toISOString())}` : ""}${f.likes ? `&minLikes=${f.likes}` : ""}${offset ? `&offset=${offset}` : ""}`;
interface Wall { posts: Post[]; hasMore: boolean; nextOffset: number }

export function FeedSection({ go, open }: { go: Go; open?: string }) {
  const [filter, setFilter] = useState(FIRST), [typed, setTyped] = useState(""), load = useLoad<Wall>(address(filter), 60_000), [more, setMore] = useState(false), [narrow, setNarrow] = useState(false), [writing, setWriting] = useState(false), [person, setPerson] = useState(""), wall = load.data, end = useRef<HTMLDivElement>(null);
  useEffect(() => { const timer = setTimeout(() => setFilter((now) => (now.q === typed ? now : { ...now, q: typed })), 350); return () => clearTimeout(timer); }, [typed]);
  const next = useCallback(async () => {
    if (!wall?.hasMore || more) return;
    setMore(true);
    // Pages meet at their edges when somebody writes between two requests: a post is never shown twice.
    try { const page = await get<Wall>(address(filter, wall.nextOffset)); load.set((now) => ({ ...page, posts: [...now.posts, ...page.posts.filter((one) => !now.posts.some((old) => old.id === one.id))] })); } catch (error) { fail(error); }
    setMore(false);
  }, [wall, more, filter, load]);
  useEffect(() => { const node = end.current; if (!node) return; const watch = new IntersectionObserver((all) => { if (all[0]?.isIntersecting) void next(); }, { rootMargin: "600px" }); watch.observe(node); return () => watch.disconnect(); }, [next]);
  const change = (id: string, look: (now: Post) => Post | null) => load.set((now) => ({ ...now, posts: now.posts.flatMap((one) => { const row = one.id === id ? look(one) : one; return row ? [row] : []; }) }));
  if (open) return <><Thread id={open} go={go} onPerson={setPerson} onChange={change} />{person && <PersonSheet id={person} onClose={() => setPerson("")} onWrite={() => go({ at: "chat" })} />}</>;
  return (
    <Page size="narrow" title="Лента" actions={<Button look="main" icon="edit" onClick={() => setWriting(true)}>Написать</Button>}>
      <div className="row feed-tools"><div className="gf-box grow"><Icon name="search" size={18} /><input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Найти в ленте" aria-label="Найти в ленте" /></div><Key icon="tune" label="Отбор" on={narrow} onClick={() => setNarrow(!narrow)} /></div>
      <Chips value={filter.liked ? "liked" : filter.sort} onChange={(sort) => setFilter({ ...filter, liked: sort === "liked", sort: sort === "liked" ? "newest" : sort })} items={[["newest", "Новое"], ["likes", "Популярное"], ["replies", "Обсуждают"], ["liked", "Понравилось"]] as const} />
      <div className={cx("fold", narrow && "open")}><div className="row pad"><Pick label="Когда" value={filter.days} onChange={(days) => setFilter({ ...filter, days })} options={[["", "За всё время"], ["1", "За сутки"], ["7", "За неделю"], ["30", "За месяц"]]} /><Pick label="Отметок «нравится»" value={filter.likes} onChange={(likes) => setFilter({ ...filter, likes })} options={[["", "Любое число"], ["3", "От 3"], ["10", "От 10"], ["50", "От 50"]]} /></div></div>
      {!wall ? load.error ? <Trouble error={load.error} retry={() => void load.reload()} onLogin={() => go({ at: "login" })} /> : <Bones rows={4} tall={170} /> : wall.posts.length ? <div className="posts">{wall.posts.map((one) => <PostCard key={one.id} post={one} onOpen={() => go({ at: "feed", id: one.id })} onChange={change} onPerson={setPerson} />)}</div> : <Empty icon="dynamic_feed" title={filter.q ? "Ничего не нашлось" : "Записей пока нет"} text={filter.q ? "Попробуйте другие слова." : "Напишите первую."} />}
      <div ref={end} className="feed-end">{more && <span className="spinner" />}</div>
      {writing && <Editor onClose={() => setWriting(false)} onDone={() => { setWriting(false); void load.reload(); }} />}
      {person && <PersonSheet id={person} onClose={() => setPerson("")} onWrite={() => go({ at: "chat" })} />}
    </Page>
  );
}

function PostCard({ post: one, onOpen, onChange, onPerson, reply }: { post: Post; onOpen?: () => void; onChange: (id: string, look: (now: Post) => Post | null) => void; onPerson: (id: string) => void; reply?: () => void }) {
  const [shown, setShown] = useState(-1), [menu, openMenu] = useMenu(), [long, setLong] = useState(false), [full, setFull] = useState(!onOpen), body = useRef<HTMLDivElement>(null);
  useEffect(() => { setLong((body.current?.scrollHeight ?? 0) > 430); }, [one.id]);
  const like = async () => { const on = !one.liked; onChange(one.id, (now) => ({ ...now, liked: on, likes: Math.max(0, now.likes + (on ? 1 : -1)) })); try { const said = await act<{ likes: number }>({ action: "post-like", postId: one.id, on }); onChange(one.id, (now) => ({ ...now, likes: said.likes })); } catch (error) { onChange(one.id, () => one); fail(error); } };
  const share = () => void act<{ path: string }>({ action: "post-share", postId: one.id }).then((row) => copy(`https://vvvion.space${row.path}`, "Ссылка скопирована")).catch(fail);
  const pictures: Shown[] = one.files.filter((file) => /^(image|video)\//.test(file.mime)).map((file) => ({ url: file.url, name: file.name, kind: file.mime.startsWith("video/") ? "video" : "image" })), rest = one.files.filter((file) => !/^(image|video)\//.test(file.mime));
  const more = (event: React.MouseEvent) => openMenu(event, [
    { icon: "link", label: "Скопировать ссылку", onClick: share }, { icon: "content_copy", label: "Скопировать текст", onClick: () => copy(one.text ?? plain(one.nodes ?? []).trim()) }, null,
    one.mine ? { icon: "delete", label: "Удалить", danger: true, onClick: () => void sure("Удалить запись?", "Ответы под ней тоже исчезнут.", "Удалить").then((yes) => { if (yes) void act({ action: "post-delete", postId: one.id }).then(() => onChange(one.id, () => null)).catch(fail); }) } : { icon: "flag", label: "Пожаловаться", danger: true, onClick: () => void act({ action: "post-report", postId: one.id, reason: "other", comment: "" }).then(() => toast("Жалоба отправлена")).catch(fail) },
  ]);
  return (
    <article className="post glass" onContextMenu={(event) => { if (!window.getSelection()?.toString()) more(event); }}>
      <header><button type="button" onClick={() => onPerson(one.author.id)}><Avatar name={one.author.name} image={one.author.image} size={42} ring={one.author.premium ? "violet" : one.author.admin ? "gold" : null} /><span><b>{one.author.name}</b><small>{when(one.createdAt)}</small></span></button><Key icon="more_horiz" label="Ещё" onClick={more} /></header>
      {(one.text || one.nodes) && <div className={cx("post-body", long && !full && "cut")} ref={body}>{one.nodes ? draw(one.nodes) : <p>{one.text!.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)])/g).map((part, at) => (at % 2 ? <a key={at} href={part} onClick={(event) => { event.preventDefault(); openLink(part); }}>{part}</a> : part))}</p>}</div>}
      {long && !full && <Button look="plain" className="small" onClick={() => setFull(true)}>Показать целиком</Button>}
      {pictures.length > 0 && <div className={cx("album wide", `n${Math.min(4, pictures.length)}`)}>{pictures.slice(0, 4).map((file, at) => file.kind === "video" ? <button type="button" className="film" key={file.url} onClick={() => setShown(at)}><Icon name="play_arrow" size={40} /></button> : <Img key={file.url} src={file.url} alt={file.name} onClick={() => setShown(at)} />)}{pictures.length > 4 && <button type="button" className="album-more" onClick={() => setShown(4)}>+{pictures.length - 4}</button>}</div>}
      {rest.map((file) => file.mime.startsWith("audio/") ? <Sound key={file.id} url={file.url} name={file.name} note={size(file.size)} /> : <button type="button" key={file.id} className="msg-file" onClick={() => window.dispatchEvent(new CustomEvent("vv-file", { detail: file }))}><span className="line-ico"><Icon name={fileIcon(file.mime, file.name)} size={22} /></span><span><b>{file.name}</b><small>{size(file.size)}</small></span></button>)}
      {one.cards?.map((card) => <button type="button" key={`${card.kind}${card.id}`} className="msg-file" onClick={() => openLink(card.kind === "video" && card.embed?.startsWith("https://") ? card.embed : `https://vvvion.space${card.path}`)}>{card.thumb ? <img src={media(card.thumb)} alt="" /> : <span className="line-ico"><Icon name={card.kind === "book" ? "menu_book" : card.kind === "video" ? "smart_display" : "cloud"} size={22} /></span>}<span><b>{card.title}</b><small>{card.note}</small></span></button>)}
      <footer><button type="button" className={cx("deed", one.liked && "liked")} aria-pressed={one.liked} onClick={() => void like()}><Icon name="favorite" size={20} />{one.likes || ""}</button><button type="button" className="deed" onClick={onOpen ?? reply}><Icon name="chat_bubble" size={19} />{one.replies || (reply ? "Ответить" : "")}</button><button type="button" className="deed" onClick={share} aria-label="Скопировать ссылку"><Icon name="ios_share" size={19} /></button></footer>
      {shown >= 0 && <Viewer items={pictures} start={shown} onClose={() => setShown(-1)} />}{menu}
    </article>
  );
}

function Thread({ id, go, onPerson, onChange }: { id: string; go: Go; onPerson: (id: string) => void; onChange: (id: string, look: (now: Post) => Post | null) => void }) {
  const load = useLoad<{ posts: Post[] }>(`/circle/wall?id=${q(id)}`, 20_000), rows = load.data?.posts, [to, setTo] = useState<Post | null>(null), root = rows?.find((one) => one.id === id) ?? rows?.[0];
  const change = (postId: string, look: (now: Post) => Post | null) => { onChange(postId, look); load.set((now) => ({ posts: now.posts.flatMap((one) => { const row = one.id === postId ? look(one) : one; return row ? [row] : []; }) })); if (root?.id === postId && !look(root)) go({ at: "feed" }); };
  const tree = useMemo(() => { const out: [Post, number][] = [], walk = (parent: string, depth: number) => { for (const one of rows ?? []) if (one.parentId === parent && one.id !== root?.id) { out.push([one, depth]); walk(one.id, depth + 1); } }; if (root) walk(root.id, 0); return out; }, [rows, root]);
  return <Page size="narrow" title="Запись" actions={<Button icon="arrow_back" onClick={() => go({ at: "feed" })}>В ленту</Button>}>
    {!root ? load.error ? load.error.status === 404 ? <Empty icon="search_off" title="Записи больше нет" /> : <Trouble error={load.error} retry={() => void load.reload()} onLogin={() => go({ at: "login" })} /> : <Bones rows={3} tall={150} /> : <><PostCard post={root} onChange={change} onPerson={onPerson} reply={() => setTo(null)} />
      <Reply key={to?.id ?? "root"} parent={to ?? root} name={to?.author.name} onCancel={to ? () => setTo(null) : undefined} onDone={() => { setTo(null); onChange(root.id, (now) => ({ ...now, replies: now.replies + 1 })); void load.reload(); }} />
      <p className="muted pad">{tree.length ? count(tree.length, "ответ", "ответа", "ответов") : "Ответов пока нет"}</p><div className="posts replies">{tree.map(([one, depth]) => <div key={one.id} style={{ marginLeft: Math.min(4, depth) * 26 }}><PostCard post={one} onChange={change} onPerson={onPerson} reply={() => setTo(one)} /></div>)}</div></>}
  </Page>;
}
const FILES = 20 * 1048576;
async function publish(body: string, files: File[], parentId?: string) { if (files.reduce((sum, file) => sum + file.size, 0) > FILES) throw new WireError(413, "Вложения вместе больше 20 МБ"); await form("/circle/wall", { body, parentId }, files); }
function Reply({ parent, name, onCancel, onDone }: { parent: Post; name?: string; onCancel?: () => void; onDone: () => void }) {
  const [text, setText] = useState(""), [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false);
  return <form className="composer glass chat" onSubmit={(event) => { event.preventDefault(); if ((!text.trim() && !files.length) || busy) return; setBusy(true); void publish(text.trim(), files, parent.id).then(() => { setText(""); setFiles([]); onDone(); }).catch(fail).finally(() => setBusy(false)); }}>{name && <div className="composer-note"><Icon name="reply" size={17} /><span><b>Ответ: {name}</b></span><Key icon="close" size={17} label="Отменить" onClick={onCancel} /></div>}{files.length > 0 && <Picked files={files} set={setFiles} />}<div className="composer-row"><Key icon="attach_file" label="Приложить" onClick={() => void pickFiles("", true).then((all) => setFiles([...files, ...all].slice(0, 6)))} /><textarea rows={1} value={text} placeholder="Ваш ответ" aria-label="Ваш ответ" onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /><Key type="submit" className="send" icon="arrow_upward" label="Ответить" disabled={busy || (!text.trim() && !files.length)} /></div></form>;
}
const Picked = ({ files, set }: { files: File[]; set: (files: File[]) => void }) => <div className="picked">{files.map((file, at) => <span key={`${file.name}${at}`}><Icon name={fileIcon(file.type, file.name)} size={22} /><b>{file.name}</b><Key icon="close" size={16} label="Убрать" onClick={() => set(files.filter((_, index) => index !== at))} /></span>)}</div>;
const MARKS = [["format_bold", "Жирный", "<b>", "</b>"], ["format_italic", "Курсив", "<i>", "</i>"], ["title", "Заголовок", "<h2>", "</h2>"], ["format_quote", "Цитата", "<blockquote>", "</blockquote>"], ["ink_highlighter", "Выделить", "<mark>", "</mark>"], ["code", "Код", "<code>", "</code>"], ["format_list_bulleted", "Список", "<ul><li>", "</li></ul>"], ["expand_circle_down", "Под спойлер", "<details><summary>Подробнее</summary>", "</details>"]] as const;
/** The editor shows a post exactly as it will be: the server cleans it by its own rules. */
function Editor({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [from, setFrom] = useState<"" | "video" | "mega">(""), [marks, setMarks] = useState<{ id: string; title: string; tab: "video" | "mega" }[]>([]);
  const [text, setText] = useState(() => localStorage.getItem("vv.post") ?? ""), [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [look, setLook] = useState<{ nodes?: Node[]; text?: string } | null>(null), [problem, setProblem] = useState(""), box = useRef<HTMLDivElement>(null);
  useEffect(() => { localStorage.setItem("vv.post", text); setProblem(""); if (!/[<&]/.test(text)) { setLook(null); return; } let on = true; const timer = setTimeout(() => void act<{ nodes?: Node[]; text?: string }>({ action: "post-preview", text }).then((row) => { if (on) setLook(row); }).catch((error) => { if (on) setProblem(words(error)); }), 500); return () => { on = false; clearTimeout(timer); }; }, [text]);
  const mark = (open: string, close: string) => { const area = box.current?.querySelector("textarea"); if (!area) return; const { selectionStart: a, selectionEnd: b } = area; setText(text.slice(0, a) + open + text.slice(a, b) + close + text.slice(b)); requestAnimationFrame(() => { area.focus(); area.setSelectionRange(a + open.length, b + open.length); }); };
  return <Sheet wide title="Новая запись" onClose={onClose} foot={<Button look="main" busy={busy} disabled={!text.trim() && !files.length && !marks.length} onClick={() => { setBusy(true); void publish([text.trim(), ...marks.map((one) => `⟦${one.tab === "video" ? "screen" : "mega"}:${one.id}⟧`)].filter(Boolean).join("\n"), files).then(() => { localStorage.removeItem("vv.post"); toast("Опубликовано"); onDone(); }).catch((error) => { fail(error); setBusy(false); }); }}>Опубликовать</Button>}>
    <div className="row tight">{MARKS.map(([icon, label, open, close]) => <Key key={icon} icon={icon} label={label} onClick={() => mark(open, close)} />)}<span className="push" /><Button className="small" icon="attach_file" onClick={() => void pickFiles("", true).then((all) => setFiles([...files, ...all].slice(0, 10)))}>Файлы</Button><Button className="small" icon="smart_display" onClick={() => setFrom("video")}>Видео</Button><Button className="small" icon="cloud" onClick={() => setFrom("mega")}>Мегадиск</Button></div>
    {from && <Source tab={from} onPick={(one) => { setMarks([...marks.filter((old) => old.id !== one.id), { ...one, tab: from }].slice(0, 6)); setFrom(""); }} onClose={() => setFrom("")} />}
    {marks.length > 0 && <div className="picked">{marks.map((one) => <span key={one.id}><Icon name={one.tab === "video" ? "smart_display" : "cloud"} size={22} /><b>{one.title}</b><Key icon="close" size={16} label="Убрать" onClick={() => setMarks(marks.filter((old) => old !== one))} /></span>)}</div>}
    <div ref={box}><Area aria-label="Текст записи" placeholder="Что нового?" rows={6} most={380} value={text} onChange={(event) => setText(event.target.value)} /></div>
    {files.length > 0 && <Picked files={files} set={setFiles} />}{problem && <p className="err">{problem}</p>}
    {look?.nodes && <Card><small className="muted">Так увидят другие</small><div className="post-body">{draw(look.nodes)}</div></Card>}
  </Sheet>;
}
function Source({ tab, onPick, onClose }: { tab: "video" | "mega"; onPick: (one: { id: string; title: string }) => void; onClose: () => void }) {
  const load = useLoad<{ items: { id: string; title: string; note: string }[] }>(`/circle/wall?sources=${tab}`);
  return <Card className="source"><div className="row"><b className="grow">{tab === "video" ? "Видео из Досуга" : "Файлы с Мегадиска"}</b><Key icon="close" size={18} label="Закрыть" onClick={onClose} /></div>{!load.data ? <Bones rows={2} tall={44} /> : load.data.items.length ? <div className="lines">{load.data.items.map((one) => <button type="button" key={one.id} className="chat-row" onClick={() => onPick(one)}><span><b>{one.title}</b><small>{one.note}</small></span></button>)}</div> : <p className="muted">Здесь пока пусто</p>}</Card>;
}
