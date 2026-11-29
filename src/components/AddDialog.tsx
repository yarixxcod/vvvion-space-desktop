import { useEffect, useMemo, useState } from "react";
import { api, type TorrentPreview } from "../api";
import { bytes } from "../format";
import { Icon } from "./Icon";
import { toast } from "./Toasts";

export function AddDialog({ preview, onClose, onAdded }: { preview: TorrentPreview; onClose: () => void; onAdded: () => void }) {
  const [folder, setFolder] = useState(preview.defaultFolder);
  const [free, setFree] = useState<number | null>(preview.freeSpace);
  const [sel, setSel] = useState<Set<number>>(() => new Set(preview.files.map((f) => f.index)));
  const [high, setHigh] = useState<Set<number>>(new Set());
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    void api.freeSpace(folder).then(setFree).catch(() => setFree(null));
  }, [folder]);

  const need = useMemo(() => preview.files.filter((f) => sel.has(f.index)).reduce((a, f) => a + f.length, 0), [preview, sel]);
  const risky = preview.files.filter((f) => f.risky && sel.has(f.index));
  const visible = preview.files.filter((f) => !filter || f.path.toLowerCase().includes(filter.toLowerCase())).slice(0, 2000);
  const noSpace = free != null && need > free;

  const toggle = (set: Set<number>, i: number) => {
    const n = new Set(set);
    if (n.has(i)) n.delete(i);
    else n.add(i);
    return n;
  };

  const submit = async () => {
    setBusy(true);
    try {
      await api.add({ previewId: preview.previewId, folder, selected: [...sel], highPriority: [...high], startPaused: paused });
      toast(`Добавлено: ${preview.name}`);
      onAdded();
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Добавление торрента" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <header className="modal-head">
          <div>
            <h2 title={preview.name}>{preview.name}</h2>
            <p className="muted small">
              {preview.fileCount} {preview.fileCount === 1 ? "файл" : "файлов"} · всего {bytes(preview.totalBytes)} · выбрано {bytes(need)}
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} title="Закрыть (Esc)" aria-label="Закрыть">
            <Icon name="close" />
          </button>
        </header>

        {preview.alreadyAdded && <div className="banner warn">Этот торрент уже есть в списке.</div>}
        {preview.private && <div className="banner">Приватный торрент: DHT, PEX и локальный поиск пиров для него отключены, используются только трекеры.</div>}
        {risky.length > 0 && (
          <div className="banner warn">
            <Icon name="warn" size={16} /> Среди файлов есть исполняемые ({risky.slice(0, 3).map((f) => f.path.split("/").pop()).join(", ")}
            {risky.length > 3 ? "…" : ""}). Они никогда не запускаются автоматически — проверьте их антивирусом перед открытием.
          </div>
        )}

        <div className="folder-row">
          <label className="field grow">
            <span className="small muted">Папка для сохранения</span>
            <input value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} />
          </label>
          <button
            className="btn"
            onClick={() =>
              void api.pickFolder(folder).then((p) => {
                if (p) setFolder(p);
              })
            }
          >
            <Icon name="folder" size={16} /> Выбрать…
          </button>
        </div>
        <p className={`small ${noSpace ? "err" : "muted"}`}>
          Свободно на диске: {bytes(free)} {noSpace && "— недостаточно места для выбранных файлов"}
        </p>

        {preview.files.length > 1 && (
          <div className="files-tools">
            <input placeholder="Фильтр файлов" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <button className="btn ghost" onClick={() => setSel(new Set(preview.files.map((f) => f.index)))}>
              Выбрать все
            </button>
            <button className="btn ghost" onClick={() => setSel(new Set())}>
              Снять все
            </button>
          </div>
        )}
        <div className="files">
          {visible.map((f) => (
            <div key={f.index} className={`file-row ${sel.has(f.index) ? "" : "off"}`}>
              <input type="checkbox" checked={sel.has(f.index)} onChange={() => setSel((s) => toggle(s, f.index))} aria-label={`Скачать ${f.path}`} />
              <span className="path" title={f.path}>
                {f.risky && <Icon name="warn" size={14} className="warn-ico" />} {f.path}
              </span>
              <span className="muted small">{bytes(f.length)}</span>
              {preview.files.length > 1 && (
                <button
                  className={`icon-btn star ${high.has(f.index) ? "on" : ""}`}
                  title="Скачать в первую очередь"
                  onClick={() => setHigh((s) => toggle(s, f.index))}
                  disabled={!sel.has(f.index)}
                >
                  <Icon name="star" size={15} />
                </button>
              )}
            </div>
          ))}
          {preview.files.length > visible.length && <p className="muted small">Показаны первые {visible.length} файлов.</p>}
        </div>

        <footer className="modal-actions">
          <label className="check">
            <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} /> Добавить на паузе
          </label>
          <span className="grow" />
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button className="btn primary" disabled={busy || sel.size === 0 || preview.alreadyAdded || noSpace || !folder} onClick={() => void submit()}>
            {busy ? "Добавление…" : "Скачать"}
          </button>
        </footer>
      </div>
    </div>
  );
}
