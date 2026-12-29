import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fileIcon } from "./ai";
import { askFor, Bones, Button, Card, Chips, copy, count, cx, day, Empty, fail, Icon, Img, Key, Line, Page, pickFiles, Sheet, size, sure, Tabs, toast, Trouble, useMenu, Viewer, vubles, when, type Shown } from "./kit";
import type { Go } from "./route";
import { filesOf, patiently } from "./upload";
import { get, post, q, save, send, uid, useLoad, useStored, WireError, words } from "./wire";

type Place = "disk" | "mega";
export interface Stored { id: string; folder: boolean; name: string; size: number; mime: string; at: string; count?: number; link?: string | null; place?: Place; parent?: string | null; parentName?: string | null }
interface Shelf { place: Place; used: number; quota: number; price: number; step: number; days: number; until?: string | null; active: boolean; verified: boolean; ready: boolean; uploadMax: number; chunk?: number; crumbs: { id: string; name: string }[]; share?: string | null; items: Stored[] }
const kind = (row: Stored) => {
  if (/^(image|video|audio)\//.test(row.mime)) return row.mime;
  const ext = row.name.split(".").pop()?.toLowerCase() ?? "", map: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif", svg: "image/svg+xml", mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", flac: "audio/flac" };
  return map[ext] ?? (row.mime || "application/octet-stream");
};
const sort = (row: Stored) => row.folder ? "folder" : kind(row).startsWith("image/") ? "picture" : kind(row).startsWith("video/") ? "video" : kind(row).startsWith("audio/") ? "sound" : "paper";
const at = (row: Stored, place: Place) => row.place ?? place;
const urlOf = (row: Stored, place: Place) => (at(row, place) === "mega" ? `/api/mega/${row.id}?view=1` : `/api/disk/${row.id}`), small = (row: Stored, place: Place) => (at(row, place) === "mega" ? `/api/mega/${row.id}?small=1` : `/api/disk/${row.id}?small=1`), fileUrl = (row: Stored, place: Place) => (at(row, place) === "mega" ? `/api/mega/${row.id}` : `/api/disk/${row.id}?dl=1`);
interface Sending { id: string; file: File; name: string; place: Place; folder: string | null; part: number; problem?: string; done?: boolean }

export function StorageSection({ go, start }: { go: Go; start?: string }) {
  const [place, setPlace] = useStored<Place>("disk.place", "disk"), [folder, setFolder] = useState<string | null>(null), [order, setOrder] = useStored("disk.order", "new"), [tiles, setTiles] = useStored("disk.tiles", true), [filter, setFilter] = useState("all"), [find, setFind] = useState(""), [found, setFound] = useState<Stored[] | null>(null), [chosen, setChosen] = useState<Set<string>>(new Set()), [shown, setShown] = useState<{ items: Shown[]; at: number } | null>(null), [move, setMove] = useState<Stored[] | null>(null), [buying, setBuying] = useState(false), [over, setOver] = useState(false), [sending, setSending] = useState<Sending[]>([]), [menu, openMenu] = useMenu(), line = useRef(Promise.resolve()), stopped = useRef(new Set<string>());
  useEffect(() => { if (start === "mega" || start === "disk") { setPlace(start); setFolder(null); } }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  const path = `/storage?place=${place}${folder ? `&folder=${q(folder)}` : ""}`, load = useLoad<Shelf>(path, 60_000), shelf = load.data, reload = load.reload;
  useEffect(() => { if (load.error?.status === 404 && folder) setFolder(null); }, [load.error, folder]);
  useEffect(() => { setFound(null); const text = find.trim(); if (text.length < 2) return; let on = true; const timer = setTimeout(() => void get<{ items: Stored[] }>(`/storage?place=find&q=${q(text)}`).then((row) => { if (on) setFound(row.items); }).catch(fail), 260); return () => { on = false; clearTimeout(timer); }; }, [find]);
  const enter = (id: string | null) => { setFolder(id); setChosen(new Set()); setFilter("all"); };
  const rows = useMemo(() => {
    const all = found ?? shelf?.items ?? [], list = all.filter((row) => filter === "all" || row.folder || sort(row) === filter), by = (a: Stored, b: Stored) => order === "name" ? a.name.localeCompare(b.name, "ru") : order === "size" ? b.size - a.size : order === "kind" ? sort(a).localeCompare(sort(b)) || a.name.localeCompare(b.name, "ru") : Date.parse(b.at) - Date.parse(a.at);
    return [...list.filter((row) => row.folder).sort((a, b) => a.name.localeCompare(b.name, "ru")), ...list.filter((row) => !row.folder).sort(by)];
  }, [shelf, found, filter, order]);
  const ask = async (body: Record<string, unknown>, said?: string) => { try { const row = await post<Record<string, unknown>>("/storage", body); if (said) toast(said); await reload(); return row; } catch (error) { fail(error); await reload(); return null; } };
  const open = (row: Stored) => {
    if (row.folder) { setFind(""); setPlace(at(row, place)); enter(row.id); return; }
    const type = kind(row);
    if (/^(image|video)\//.test(type)) { const all = rows.filter((one) => /^(image|video)\//.test(kind(one))); setShown({ items: all.map((one) => ({ url: urlOf(one, place), name: one.name, kind: kind(one).startsWith("video/") ? "video" : "image", note: size(one.size) })), at: all.indexOf(row) }); }
    else window.dispatchEvent(new CustomEvent("vv-file", { detail: { url: urlOf(row, place), name: row.name, mime: type, size: row.size } }));
  };
  const remove = (all: Stored[]) => void sure(all.length === 1 ? `Удалить «${all[0]!.name}»?` : `Удалить ${count(all.length, "файл", "файла", "файлов")}?`, all.some((row) => row.folder) ? "Папка удалится вместе с содержимым." : "Вернуть удалённое нельзя.", "Удалить").then((yes) => { if (!yes) return; const ids = all.map((row) => row.id), where = at(all[0]!, place); setChosen(new Set()); setFound((now) => now?.filter((row) => !ids.includes(row.id)) ?? null); load.set((now) => ({ ...now, items: now.items.filter((row) => !ids.includes(row.id)) })); void ask({ action: `${where}-delete`, ids }); });
  const download = (all: Stored[]) => { for (const row of all.filter((one) => !one.folder)) void save(fileUrl(row, place), row.name).catch(fail); toast("Скачиваю в папку загрузок"); };
  const share = async (row: Stored | null) => { const answer = await ask(row ? { action: "mega-share", id: row.id } : { action: "disk-share" }); if (typeof answer?.url === "string") copy(answer.url.startsWith("/") ? `https://vvvion.space${answer.url}` : answer.url, "Ссылка скопирована"); };
  const rowMenu = (event: React.MouseEvent, row: Stored) => { event.stopPropagation(); const where = at(row, place), all = chosen.has(row.id) ? rows.filter((one) => chosen.has(one.id)) : [row]; openMenu(event, [
    { icon: "open_in_new", label: "Открыть", onClick: () => open(row) }, !row.folder ? { icon: "download", label: all.length > 1 ? `Скачать ${all.length}` : "Скачать", onClick: () => download(all) } : null,
    ...(where === "mega" && !row.folder ? [row.link ? { icon: "link_off", label: "Закрыть ссылку", onClick: () => void ask({ action: "mega-unshare", id: row.id }, "Ссылка закрыта") } : { icon: "link", label: "Поделиться ссылкой", onClick: () => void share(row) }] : []), ...(row.link ? [{ icon: "content_copy", label: "Скопировать ссылку", onClick: () => copy(row.link!.startsWith("/") ? `https://vvvion.space${row.link}` : row.link!) }] : []), null,
    { icon: "edit", label: "Переименовать", onClick: () => void askFor({ title: "Новое имя", yes: "Сохранить", input: { value: row.name, label: "Имя", most: 80 } }).then((name) => { if (name && name !== row.name) void ask({ action: `${where}-rename`, id: row.id, name, isFolder: row.folder }); }) },
    { icon: "drive_file_move", label: "Переместить", onClick: () => setMove(all) }, { icon: "check_circle", label: "Выбрать", onClick: () => setChosen(new Set(chosen).add(row.id)) }, null, { icon: "delete", label: all.length > 1 ? `Удалить ${all.length}` : "Удалить", danger: true, onClick: () => remove(all) },
  ]); };
  const note = (id: string, next: Partial<Sending>) => setSending((now) => now.map((one) => (one.id === id ? { ...one, ...next } : one)));
  const carry = useCallback(async (one: Sending) => {
    const gone = () => stopped.current.has(one.id);
    try {
      if (one.place === "disk") {
        if (one.file.size > 3 * 1048576) throw new WireError(413, "Больше 3 МБ. Загрузите на Мегадиск");
        await patiently(() => send(`/storage/upload?place=disk&name=${q(one.name)}${one.folder ? `&folder=${q(one.folder)}` : ""}`, one.file, "application/octet-stream"));
      } else {
        const step = Math.min(4 * 1048576, Math.max(65536, shelf?.chunk ?? 1572864));
        let sent = (await patiently(() => post<{ received: number }>("/storage", { action: "mega-begin", id: one.id, name: one.name, folder: one.folder, mime: one.file.type || "application/octet-stream", size: one.file.size }))).received ?? 0;
        while (sent < one.file.size) {
          if (gone()) return;
          const piece = one.file.slice(sent, sent + step), from = sent;
          try { await patiently(() => send(`/storage/upload?place=mega&id=${one.id}&offset=${from}`, piece, "application/octet-stream")); sent = from + piece.size; }
          // After a break the server knows better how much of the file it has.
          catch (error) { const has = (await post<{ received: number }>("/storage", { action: "mega-status", id: one.id })).received; if (has > from) sent = has; else throw error; }
          note(one.id, { part: sent / one.file.size });
        }
        if (gone()) return;
        await patiently(() => post("/storage", { action: "mega-finish", id: one.id }, undefined, 120));
      }
      note(one.id, { part: 1, done: true });
      await reload();
      setTimeout(() => setSending((now) => now.filter((row) => row.id !== one.id)), 900);
    } catch (error) { if (!gone()) note(one.id, { problem: words(error) }); }
  }, [reload, shelf?.chunk]);
  const add = (files: File[]) => { if (!files.length) return; const taken = new Set([...(shelf?.items ?? []).map((row) => row.name)]); const next = files.map((file): Sending => { let name = file.name.replace(/[/\\]/g, " ").trim() || "file"; const dot = name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length, base = name.slice(0, dot), ext = name.slice(dot); for (let n = 2; taken.has(name); n++) name = `${base} (${n})${ext}`; taken.add(name); return { id: uid(), file, name, place, folder, part: 0 }; }); setSending((now) => [...now, ...next]); for (const one of next) line.current = line.current.then(() => (stopped.current.has(one.id) ? undefined : carry(one))); };
  const stop = (one: Sending) => { stopped.current.add(one.id); setSending((now) => now.filter((row) => row.id !== one.id)); if (one.place === "mega") void post("/storage", { action: "mega-cancel", id: one.id }).catch(() => {}); };
  const picked = rows.filter((row) => chosen.has(row.id)), toggle = (row: Stored) => { const next = new Set(chosen); if (!next.delete(row.id)) next.add(row.id); setChosen(next); }, closed = shelf && place === "mega" && !shelf.active;
  return (
    <div className={cx("drop-zone", over && "over")} onDragOver={(event) => { if (event.dataTransfer.types.includes("Files") && !closed) { event.preventDefault(); setOver(true); } }} onDragLeave={(event) => { if (event.currentTarget === event.target) setOver(false); }} onDrop={(event) => { event.preventDefault(); setOver(false); add(filesOf(event.dataTransfer)); }}>
      <Page size="wide" title="Хранилище" actions={shelf && !closed && <><Button icon="create_new_folder" onClick={() => void askFor({ title: "Новая папка", yes: "Создать", input: { value: "", label: "Название", most: 60 } }).then((name) => { if (name) void ask({ action: `${place}-folder`, name, folder }); })}>Папка</Button><Button look="main" icon="upload" onClick={() => void pickFiles("", true).then(add)}>Загрузить</Button></>}>
        <div className="row store-bar"><Tabs label="Диск" value={place} onChange={(next) => { setPlace(next); enter(null); }} items={[["disk", "Диск"], ["mega", "Мегадиск"]] as const} /><div className="gf-box grow"><Icon name="search" size={18} /><input value={find} onChange={(event) => setFind(event.target.value)} placeholder="Найти на обоих дисках" aria-label="Найти файл" />{find && <Key icon="close" size={17} label="Очистить" onClick={() => setFind("")} />}</div><Key icon={tiles ? "view_list" : "grid_view"} label={tiles ? "Списком" : "Плиткой"} onClick={() => setTiles(!tiles)} /><Key icon="sort" label="Порядок" onClick={(event) => openMenu(event, ([["new", "Сначала новые"], ["name", "По имени"], ["size", "По размеру"], ["kind", "По виду"]] as const).map(([id, label]) => ({ icon: order === id ? "check" : "", label, onClick: () => setOrder(id) })))} /></div>
        {!shelf ? load.error ? <Trouble error={load.error} retry={() => void reload()} onLogin={() => go({ at: "login" })} /> : <Bones rows={5} tall={80} /> : closed ? <MegaOffer shelf={shelf} onBuy={() => setBuying(true)} /> : <>
          <Card className="space"><div><b>{size(shelf.used)}</b> из {size(shelf.quota)}{shelf.until && <small className="muted"> до {day(shelf.until)}</small>}</div><div className={cx("meter", shelf.used / shelf.quota > 0.92 && "full")}><i style={{ width: `${Math.min(100, (shelf.used / Math.max(1, shelf.quota)) * 100)}%` }} /></div><div className="row"><Button className="small" icon="add" onClick={() => setBuying(true)}>{place === "mega" ? "Продлить" : `Ещё ${size(shelf.step)}`}</Button>{place === "disk" && (shelf.share ? <Button className="small" icon="link_off" onClick={() => void ask({ action: "disk-unshare" }, "Общий доступ закрыт")}>Закрыть общий доступ</Button> : <Button className="small" icon="link" onClick={() => void share(null)}>Открыть по ссылке</Button>)}{shelf.share && <Key icon="content_copy" size={18} label="Скопировать ссылку" onClick={() => copy(shelf.share!.startsWith("/") ? `https://vvvion.space${shelf.share}` : shelf.share!, "Ссылка скопирована")} />}</div></Card>
          {!find && <div className="crumbs"><button type="button" onClick={() => enter(null)}>{place === "mega" ? "Мегадиск" : "Диск"}</button>{shelf.crumbs.map((one) => <span key={one.id}><Icon name="chevron_right" size={18} /><button type="button" onClick={() => enter(one.id)}>{one.name}</button></span>)}</div>}
          <Chips value={filter} onChange={setFilter} items={[["all", "Всё"], ["picture", "Фото"], ["video", "Видео"], ["sound", "Музыка"], ["paper", "Документы"]] as const} />
          {chosen.size > 0 && <div className="select-bar glass"><b>{count(chosen.size, "выбран", "выбрано", "выбрано")}</b><span className="push" /><Button className="small" icon="download" onClick={() => download(picked)}>Скачать</Button><Button className="small" icon="drive_file_move" onClick={() => setMove(picked)}>Переместить</Button><Button className="small" look="danger" icon="delete" onClick={() => remove(picked)}>Удалить</Button><Key icon="close" label="Снять выбор" onClick={() => setChosen(new Set())} /></div>}
          {rows.length ? <div className={tiles ? "tiles" : "glass lines"}>{rows.map((row) => { const type = sort(row), on = chosen.has(row.id), click = (event: React.MouseEvent) => { if (event.ctrlKey || chosen.size) toggle(row); else open(row); }; return tiles
            ? <div key={row.id} className={cx("tile-file glass", on && "on")} onContextMenu={(event) => rowMenu(event, row)}><button type="button" onClick={click}>{type === "picture" && !/\.svg$/i.test(row.name) ? <Img src={small(row, place)} alt="" /> : <span className={cx("tile-ico", type)}><Icon name={row.folder ? "folder" : fileIcon(kind(row), row.name)} size={40} /></span>}<b>{row.name}</b><small>{row.folder ? count(row.count ?? 0, "файл", "файла", "файлов") : size(row.size)}{row.link ? " · по ссылке" : ""}</small></button><Key icon={on ? "check_circle" : "more_vert"} size={18} label="Действия" onClick={(event) => (chosen.size ? toggle(row) : rowMenu(event, row))} /></div>
            : <div key={row.id} onContextMenu={(event) => rowMenu(event, row)}><Line lead={type === "picture" && !/\.svg$/i.test(row.name) ? <Img src={small(row, place)} className="line-pic" /> : <span className={cx("line-ico", type)}><Icon name={row.folder ? "folder" : fileIcon(kind(row), row.name)} size={21} /></span>} title={row.name} note={`${row.folder ? count(row.count ?? 0, "файл", "файла", "файлов") : size(row.size)}, ${when(row.at)}${row.parentName ? `, в папке «${row.parentName}»` : ""}${row.link ? ", открыт по ссылке" : ""}`} chosen={on} onClick={() => (chosen.size ? toggle(row) : open(row))} trail={<Key icon={on ? "check_circle" : "more_vert"} size={18} label="Действия" onClick={(event) => (chosen.size ? toggle(row) : rowMenu(event, row))} />} /></div>; })}</div>
            : <Empty icon={find ? "search_off" : "cloud_upload"} title={find ? (found ? "Ничего не нашлось" : "Ищу…") : filter === "all" ? "Здесь пусто" : "Таких файлов нет"} text={find ? undefined : "Перетащите файлы в окно или нажмите «Загрузить»."} />}</>}
      </Page>
      {sending.length > 0 && <div className="sending glass">{sending.map((one) => <div key={one.id}><Icon name={one.done ? "check_circle" : one.problem ? "error" : "upload_file"} size={20} /><span><b>{one.name}</b>{one.problem ? <small className="err">{one.problem}</small> : <div className="meter"><i style={{ width: `${Math.max(4, one.part * 100)}%` }} /></div>}</span>{one.problem && <Key icon="refresh" size={18} label="Повторить" onClick={() => { note(one.id, { problem: undefined }); line.current = line.current.then(() => carry(one)); }} />}{!one.done && <Key icon="close" size={18} label="Отменить" onClick={() => stop(one)} />}</div>)}</div>}
      {over && <div className="drop-here"><Icon name="cloud_upload" size={32} />Отпустите, чтобы загрузить</div>}
      {shown && <Viewer items={shown.items} start={Math.max(0, shown.at)} onClose={() => setShown(null)} />}
      {move && <MoveTo place={at(move[0]!, place)} without={new Set(move.map((row) => row.id))} onClose={() => setMove(null)} onPick={(to) => { const ids = move.map((row) => row.id); setMove(null); setChosen(new Set()); void ask({ action: `${at(move[0]!, place)}-move`, ids, folder: to }, "Перемещено"); }} />}
      {buying && shelf && <Buy shelf={shelf} onClose={() => setBuying(false)} onDone={() => { setBuying(false); void reload(); }} onBank={() => go({ at: "bank", sub: "topup" })} />}
      {menu}
    </div>
  );
}
function MegaOffer({ shelf, onBuy }: { shelf: Shelf; onBuy: () => void }) { return <Empty icon="cloud" title="Мегадиск" text={`${size(shelf.quota || shelf.step)} для больших файлов на ${count(shelf.days, "день", "дня", "дней")}. Файлы можно открывать по ссылке.`}><Button look="main" onClick={onBuy}>Подключить за {vubles(shelf.price)}</Button></Empty>; }
function Buy({ shelf, onClose, onDone, onBank }: { shelf: Shelf; onClose: () => void; onDone: () => void; onBank: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), once = useRef(uid()), mega = shelf.place === "mega";
  return <Sheet title={mega ? "Мегадиск" : "Больше места"} onClose={onClose} foot={<>{/хват/i.test(error) && <Button onClick={onBank}>Пополнить</Button>}<Button look="main" busy={busy} disabled={!shelf.verified || !shelf.ready} onClick={() => { setBusy(true); setError(""); void post("/storage", { action: `${shelf.place}-buy`, once: once.current }, once.current).then(() => { toast("Готово"); onDone(); }).catch((e) => { setError(words(e)); setBusy(false); }); }}>Оплатить {vubles(shelf.price)}</Button></>}><p className="muted">{mega ? `${size(shelf.quota || shelf.step)} на ${count(shelf.days, "день", "дня", "дней")}.` : `Добавится ${size(shelf.step)} навсегда.`}</p>{!shelf.verified && <p className="err">Сначала подтвердите почту в профиле.</p>}{error && <p className="err">{error}</p>}</Sheet>;
}
function MoveTo({ place, without, onClose, onPick }: { place: Place; without: Set<string>; onClose: () => void; onPick: (id: string | null) => void }) { const load = useLoad<{ folders: { id: string; name: string; depth: number }[] }>(`/storage?place=${place}&folders=1`); return <Sheet title="Куда переместить" onClose={onClose}><div className="lines"><Line icon="home" title={place === "mega" ? "Мегадиск" : "Диск"} note="Верхний уровень" onClick={() => onPick(null)} />{load.data?.folders.filter((one) => !without.has(one.id)).map((one) => <div key={one.id} style={{ marginLeft: one.depth * 18 }}><Line icon="folder" title={one.name} onClick={() => onPick(one.id)} /></div>)}</div></Sheet>; }
