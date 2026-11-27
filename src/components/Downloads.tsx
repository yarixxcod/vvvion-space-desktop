import { useEffect, useState } from "react";
import { api, on, type SiteDownload } from "../api";
import { date } from "../format";
import { Icon } from "./Icon";
import { toast } from "./Toasts";

export function DownloadsPanel() {
  const [items, setItems] = useState<SiteDownload[]>([]);
  useEffect(() => {
    const load = () => void api.downloads().then(setItems).catch(() => {});
    load();
    const un = on("downloads-changed", load);
    const t = setInterval(load, 4000);
    return () => {
      clearInterval(t);
      void un.then((f) => f());
    };
  }, []);
  return (
    <div className="downloads">
      <header className="panel-head">
        <div>
          <h1>Загрузки</h1>
          <p className="muted small">Файлы, скачанные с VVVion Space (Диск, вложения, музыка). Папку можно изменить в настройках.</p>
        </div>
        <button className="btn" onClick={() => void api.clearDownloads().then(api.downloads).then(setItems).catch((e) => toast(String(e)))}>
          Очистить список
        </button>
      </header>
      {items.length === 0 && (
        <div className="empty">
          <Icon name="downloads" size={40} />
          <p>Пока ничего не скачано</p>
        </div>
      )}
      <div className="list">
        {items.map((d) => (
          <div key={d.id} className={`dl-row st-${d.state}`}>
            <Icon name="file" />
            <div className="grow">
              <div className="name">
                {d.fileName} {d.risky && <span className="pill warn">исполняемый файл</span>}
              </div>
              <div className="muted small">
                {d.state === "active" ? "Скачивается…" : d.state === "done" ? `Готово · ${date(d.finishedAt)}` : "Ошибка загрузки"}
              </div>
            </div>
            {d.state === "done" && (
              <>
                <button className="btn" onClick={() => void api.openDownload(d.id).catch((e) => toast(String(e)))} title={d.risky ? "Исполняемые файлы не запускаются — будет показана папка" : "Открыть"}>
                  {d.risky ? "Показать" : "Открыть"}
                </button>
                <button className="icon-btn" title="Показать в папке" aria-label="Показать в папке" onClick={() => void api.revealDownload(d.id).catch((e) => toast(String(e)))}>
                  <Icon name="folder" />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
