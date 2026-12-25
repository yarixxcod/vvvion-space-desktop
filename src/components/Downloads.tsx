import { Fragment, useEffect, useMemo, useState } from "react";
import { api, on, type SiteDownload } from "../api";
import { day } from "../format";
import { Icon } from "./Icon";
import { MaterialIcon } from "./MaterialIcon";
import { toast } from "./Toasts";

const KINDS: [RegExp, string][] = [
  [/\.(pdf)$/i, "picture_as_pdf"],
  [/\.(docx?|odt|rtf|txt|md)$/i, "description"],
  [/\.(xlsx?|ods|csv)$/i, "table_chart"],
  [/\.(pptx?|odp)$/i, "slideshow"],
  [/\.(png|jpe?g|webp|gif|svg|heic|avif)$/i, "image"],
  [/\.(mp3|flac|wav|ogg|m4a|opus)$/i, "music_note"],
  [/\.(mp4|mkv|webm|mov|avi)$/i, "movie"],
  [/\.(zip|rar|7z|tar|gz)$/i, "folder_zip"],
];
const kind = (name: string) => KINDS.find(([test]) => test.test(name))?.[1] ?? "draft";
const clock = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });

export function DownloadsPanel() {
  const [items, setItems] = useState<SiteDownload[]>([]);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const load = () => void api.downloads().then(setItems).catch(() => {});
    load();
    const un = on("downloads-changed", load);
    return () => void un.then((f) => f());
  }, []);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    const found = words ? items.filter((item) => item.fileName.toLowerCase().includes(words)) : items;
    return [...found.filter((item) => item.state === "active"), ...found.filter((item) => item.state !== "active")];
  }, [items, query]);
  const finished = items.some((item) => item.state !== "active");
  let heading = "";
  return (
    <div className="downloads">
      <header className="panel-head">
        <div>
          <h1>Загрузки</h1>
          <p className="muted small">Файлы, скачанные с VVVion Space. Папка меняется в настройках, раздел «Интеграция».</p>
        </div>
        {finished && (
          <button className="btn" title="Файлы на диске останутся" onClick={() => void api.clearDownloads().then(api.downloads).then(setItems).catch((e) => toast(String(e)))}>
            Очистить список
          </button>
        )}
      </header>
      {items.length > 5 && (
        <input className="dl-search" type="search" placeholder="Найти по имени" aria-label="Найти загрузку по имени" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {shown.length === 0 && (
        <div className="empty">
          <Icon name="downloads" size={40} />
          <p>{items.length ? "Ничего не нашлось" : "Здесь появятся файлы, которые вы скачаете с сайта"}</p>
        </div>
      )}
      <div className="list">
        {shown.map((d) => {
          const group = d.state === "active" ? "Скачивается" : day(d.finishedAt ?? d.startedAt);
          const first = group !== heading;
          heading = group;
          return (
            <Fragment key={d.id}>
              {first && <h2 className="dl-day">{group}</h2>}
              <div className={`dl-row st-${d.state}`}>
                <span className="dl-kind"><MaterialIcon name={kind(d.fileName)} size={22} /></span>
                <div className="grow">
                  <div className="name">{d.fileName}</div>
                  <div className="muted small">
                    {d.state === "active" ? "Скачивается…" : d.state === "done" ? clock(d.finishedAt ?? d.startedAt) : "Не скачался. Попробуйте скачать ещё раз с сайта"}
                    {d.risky && <span className="pill warn">программа</span>}
                  </div>
                  {d.state === "active" && <progress className="dl-bar" aria-label="Скачивается" />}
                </div>
                {d.state === "done" && (
                  <>
                    <button className="btn" onClick={() => void api.openDownload(d.id).catch(() => toast("Файл не открылся: возможно, его переместили или удалили"))} title={d.risky ? "Программы не запускаются сами: откроется папка с файлом" : "Открыть"}>
                      {d.risky ? "Показать" : "Открыть"}
                    </button>
                    {!d.risky && (
                      <button className="icon-btn" title="Показать в папке" aria-label={`Показать в папке: ${d.fileName}`} onClick={() => void api.revealDownload(d.id).catch(() => toast("Папка не открылась: файл переместили или удалили"))}>
                        <Icon name="folder" />
                      </button>
                    )}
                  </>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
