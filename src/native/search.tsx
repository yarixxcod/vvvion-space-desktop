import { useEffect, useMemo, useState, type ReactNode } from "react";
import { fileIcon } from "./ai";
import { Avatar, Bones, Button, Card, Empty, Icon, Img, Key, Line, Page, size, Sound, Title, Trouble } from "./kit";
import { PersonSheet } from "./people";
import { fromSite, type Go } from "./route";
import { q, useLoad, useStored } from "./wire";

interface Place { id: string; title: string; text: string; icon: string; path: string; cover: string }
interface Item { id: string; title: string; note: string; path: string; image?: string; icon?: string; song?: { src: string; title: string; artist: string }; artist?: string; person?: { id: string; name: string; image: string | null }; file?: { place: "disk" | "mega"; id: string; mime: string; size: number; folder: boolean } }
interface Found { places: Place[]; turned: string; groups: { kind: string; items: Item[] }[] }
const KINDS: Record<string, [string, string]> = { people: ["Люди", "person"], chats: ["Сообщения", "chat_bubble"], ai: ["Диалоги с ИИ", "forum"], projects: ["Проекты", "category"], files: ["Файлы", "description"], music: ["Музыка", "music_note"], posts: ["Лента", "dynamic_feed"], books: ["Книги и видео", "menu_book"] };
const ICONS: Record<string, string> = { ai: "forum", play: "play_circle", book: "menu_book", film: "movie", music: "headphones", game: "sports_esports", services: "explore", service: "explore", bank: "account_balance_wallet", shop: "shopping_bag", apps: "apps", settings: "settings", support: "support_agent", updates: "update", legal: "gavel", chat: "chat_bubble", people: "group", feed: "dynamic_feed", disk: "cloud", forge: "code_blocks", studio: "movie_edit", artifacts: "category", profile: "person", account: "person" };

const wordsOf = (text: string) => text.toLowerCase().replaceAll("ё", "е").split(/\s+/).filter(Boolean).slice(0, 6);
function Marked({ text, words }: { text: string; words: string[] }) {
  const out: ReactNode[] = [], low = text.toLowerCase().replaceAll("ё", "е");
  if (low.length !== text.length) return <>{text}</>;
  for (let from = 0; from < text.length;) {
    const next = words.map((word) => [low.indexOf(word, from), word.length] as const).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0] || b[1] - a[1])[0];
    if (!next) { out.push(text.slice(from)); break; }
    out.push(text.slice(from, next[0]), <mark key={next[0]}>{text.slice(next[0], next[0] + next[1])}</mark>);
    from = next[0] + next[1];
  }
  return <>{out}</>;
}
export function SearchSection({ go, start }: { go: Go; start?: string }) {
  const [typed, setTyped] = useState(start ?? ""), [find, setFind] = useState((start ?? "").trim()), [kind, setKind] = useState(""), [recent, setRecent] = useStored<string[]>("search", []), [person, setPerson] = useState(""), load = useLoad<Found>(`/search?lang=ru${find.length > 1 ? `&q=${q(find)}${kind ? `&kind=${kind}` : ""}` : ""}`), data = load.data, words = useMemo(() => wordsOf(data?.turned || find), [data, find]);
  useEffect(() => { const timer = setTimeout(() => setFind(typed.trim().slice(0, 120)), 240); return () => clearTimeout(timer); }, [typed]);
  useEffect(() => { if (start !== undefined) setTyped(start); }, [start]);
  const keep = () => { if (find.length > 1) setRecent([find, ...recent.filter((one) => one.toLowerCase() !== find.toLowerCase())].slice(0, 8)); };
  const open = (path: string) => { keep(); if (path === "act:settings") { go({ at: "account" }); return; } if (path === "act:support") { go({ at: "chat", id: "vvvion-agent-notices" }); return; } go(fromSite(path) ?? { at: "site", q: path }); };
  const show = (one: Item) => { if (one.person) { keep(); setPerson(one.person.id); return; } if (one.file && !one.file.folder) { keep(); window.dispatchEvent(new CustomEvent("vv-file", { detail: { url: one.file.place === "mega" ? `/api/mega/${one.file.id}?view=1` : `/api/disk/${one.file.id}`, name: one.title, mime: one.file.mime, size: one.file.size } })); return; } open(one.path); };
  return <Page size="narrow">
    <div className="gf-box search-big"><Icon name="search" size={26} /><input autoFocus value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Люди, диалоги, файлы, музыка, разделы" aria-label="Поиск по VVVion" onKeyDown={(event) => { if (event.key === "Enter") { const first = data?.groups[0]?.items[0], place = data?.places[0]; if (place) open(place.path); else if (first) show(first); } }} />{typed && <Key icon="close" label="Очистить" onClick={() => { setTyped(""); setKind(""); }} />}</div>
    {find.length < 2 ? <>{recent.length > 0 && <><Title more={<Button look="plain" className="small" onClick={() => setRecent([])}>Очистить</Button>}>Недавнее</Title><div className="chips">{recent.map((one) => <button type="button" className="chip" key={one} onClick={() => setTyped(one)}>{one}</button>)}</div></>}
      <Title>Разделы</Title>{!data ? load.error ? <Trouble error={load.error} retry={() => void load.reload()} /> : <Bones rows={3} tall={60} /> : <div className="places">{data.places.map((one) => <button type="button" key={one.id} className="glass" onClick={() => open(one.path)}><Icon name={ICONS[one.icon] ?? "explore"} size={24} />{one.title}</button>)}</div>}</>
      : <><div className="chips pad-y">{Object.entries(KINDS).map(([id, [label]]) => <button type="button" className="chip" key={id} aria-pressed={kind === id} onClick={() => setKind(kind === id ? "" : id)}>{label}</button>)}</div>
        {!data ? load.error ? <Trouble error={load.error} retry={() => void load.reload()} /> : <Bones rows={5} tall={58} /> : <>{data.turned && <p className="muted">Показано по запросу «{data.turned}»</p>}
          {data.places.length > 0 && <Card className="lines">{data.places.map((one) => <Line key={one.id} lead={one.cover ? <Img src={one.cover} className="line-pic" /> : undefined} icon={ICONS[one.icon] ?? "explore"} title={<Marked text={one.title} words={words} />} note={one.text || "Раздел"} onClick={() => open(one.path)} />)}</Card>}
          {data.groups.map((group) => <section key={group.kind}><Title more={!kind && group.items.length > 3 ? <Button look="plain" className="small" onClick={() => setKind(group.kind)}>Все</Button> : undefined}>{KINDS[group.kind]?.[0] ?? group.kind}</Title><Card className="lines">{group.items.map((one) => one.song ? <div className="pad" key={one.id}><Sound url={one.song.src} name={`${one.song.artist ? `${one.song.artist}: ` : ""}${one.song.title}`} /></div> : <Line key={one.id} lead={one.person ? <Avatar name={one.person.name} image={one.person.image} size={40} /> : one.image ? <Img src={one.image} className="line-pic" /> : undefined} icon={one.file ? one.file.folder ? "folder" : fileIcon(one.file.mime, one.title) : KINDS[group.kind]?.[1]} title={<Marked text={one.title} words={words} />} note={<><Marked text={one.note} words={words} />{one.file && !one.file.folder ? `, ${size(one.file.size)}` : ""}</>} onClick={() => show(one)} />)}</Card></section>)}
          {!data.places.length && !data.groups.length && !load.busy && <Empty icon="search_off" title="Ничего не нашлось" text="Попробуйте другие слова или короче." />}</>}</>}
    {person && <PersonSheet id={person} onClose={() => setPerson("")} onWrite={() => go({ at: "chat" })} />}
  </Page>;
}
