import { useCallback, useEffect, useState } from "react";
import { api, type TorrentDetails } from "../api";
import { bytes, date, eta, speed, STATUS_LABEL } from "../format";
import { Icon } from "./Icon";
import { toast } from "./Toasts";

const regions = new Intl.DisplayNames(["ru"], { type: "region" });

export function DetailsDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const [d, setD] = useState<TorrentDetails | null>(null);
  const [sel, setSel] = useState<Set<number> | null>(null);
  const [high, setHigh] = useState<Set<number> | null>(null);

  const load = useCallback(() => {
    api
      .details(id)
      .then((x) => {
        setD(x);
        setSel((s) => s ?? new Set(x.files.filter((f) => f.selected).map((f) => f.index)));
        setHigh((s) => s ?? new Set(x.files.filter((f) => f.highPriority).map((f) => f.index)));
      })
      .catch((e) => toast(String(e)));
  }, [id]);

  useEffect(() => {
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [load]);

  if (!d || !sel || !high) return null;
  const showCountries = d.peerList.some(p => p.country);
  const changed =
    d.files.some((f) => f.selected !== sel.has(f.index)) || d.files.some((f) => f.highPriority !== high.has(f.index));

  const toggle = (s: Set<number>, i: number) => {
    const n = new Set(s);
    if (n.has(i)) n.delete(i);
    else n.add(i);
    return n;
  };

  return (
    <div className="modal-back drawer-back" onClick={onClose}>
      <aside className="modal drawer" role="dialog" aria-modal="true" aria-label="Подробности" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <header className="modal-head">
          <div>
            <h2 title={d.name}>{d.name}</h2>
            <p className="muted small">{STATUS_LABEL[d.status]}</p>
          </div>
          <button className="icon-btn" onClick={onClose} title="Закрыть" aria-label="Закрыть">
            <Icon name="close" />
          </button>
        </header>
        <dl className="kv">
          <dt>Прогресс</dt>
          <dd>{(d.progress * 100).toFixed(1)}%</dd>
          <dt>Скачано</dt>
          <dd>
            {bytes(d.downloadedBytes)} из {bytes(d.totalBytes)}
          </dd>
          <dt>Отдано</dt>
          <dd>
            {bytes(d.uploadedBytes)} (рейтинг {d.ratio.toFixed(2)})
          </dd>
          <dt>Скорость</dt>
          <dd>
            ↓ {speed(d.downloadBps)} · ↑ {speed(d.uploadBps)}
          </dd>
          <dt>Сиды / пиры</dt>
          <dd>
            {d.seeds} / {d.peers}
          </dd>
          <dt>Осталось</dt>
          <dd>{d.status === "downloading" ? eta(d.etaSecs) : "—"}</dd>
          <dt>Папка</dt>
          <dd className="mono">{d.outputFolder}</dd>
          <dt>Хеш</dt>
          <dd className="mono">{d.infoHash}</dd>
          <dt>Добавлен</dt>
          <dd>{date(d.addedAt)}</dd>
          <dt>Завершён</dt>
          <dd>{date(d.completedAt)}</dd>
          {d.trackersHint.length > 0 && (
            <>
              <dt>Трекеры</dt>
              <dd className="mono small">{d.trackersHint.join("\n")}</dd>
            </>
          )}
        </dl>
        <h3>Подключённые пиры ({d.peerList.length})</h3>
        {d.peerList.length ? <div style={{ overflowX: "auto" }}><table>
          <thead><tr><th>IP и порт</th><th>Клиент</th>{showCountries && <th>Страна</th>}<th>Приём</th><th>Отдача</th></tr></thead>
          <tbody>{d.peerList.map(p => <tr key={p.ip + "/" + p.port}>
            <td className="mono">{p.ip.includes(":") ? "[" + p.ip + "]" : p.ip}:{p.port}</td>
            <td>{p.client || "—"}</td>
            {showCountries && <td>{p.country && (p.country + " · " + regions.of(p.country))}</td>}
            <td>{p.downloadBps === null ? "—" : speed(p.downloadBps)}</td><td>{p.uploadBps === null ? "—" : speed(p.uploadBps)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="muted small">Активных соединений пока нет.</p>}
        <h3>Файлы ({d.files.length})</h3>
        <p className="muted small">Снимите галочку, чтобы не скачивать файл. Звёздочка — скачать раньше остальных.</p>
        <div className="files">
          {d.files.slice(0, 3000).map((f) => (
            <div key={f.index} className={`file-row ${sel.has(f.index) ? "" : "off"}`}>
              <input type="checkbox" checked={sel.has(f.index)} onChange={() => setSel(toggle(sel, f.index))} />
              <span className="path" title={f.path}>
                {f.risky && <Icon name="warn" size={14} className="warn-ico" />} {f.path}
              </span>
              <span className="muted small">
                {bytes(f.downloaded)} / {bytes(f.length)}
              </span>
              {d.files.length > 1 && (
                <button className={`icon-btn star ${high.has(f.index) ? "on" : ""}`} title="В первую очередь" onClick={() => setHigh(toggle(high, f.index))}>
                  <Icon name="star" size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
        <footer className="modal-actions">
          <button className="btn" onClick={() => void api.openFolder(d.id).catch((e) => toast(String(e)))}>
            <Icon name="folder" size={16} /> Открыть папку
          </button>
          <span className="grow" />
          <button
            className="btn primary"
            disabled={!changed || sel.size === 0}
            onClick={() =>
              void api
                .setFiles(d.id, [...sel], [...high])
                .then(() => (toast("Выбор файлов сохранён"), load()))
                .catch((e) => toast(String(e)))
            }
          >
            Применить выбор файлов
          </button>
        </footer>
      </aside>
    </div>
  );
}
