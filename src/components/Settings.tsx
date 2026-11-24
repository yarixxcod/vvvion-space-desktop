import { useEffect, useState } from "react";
import { api, type AppInfo, type AppSettings, type TorrentSettings, type UpdateInfo } from "../api";
import { Icon } from "./Icon";
import { toast } from "./Toasts";

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="setting">
      <span>
        <b>{label}</b>
        {hint && <small className="muted">{hint}</small>}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Num({ label, hint, value, min, max, step = 1, suffix, onChange }: { label: string; hint?: string; value: number; min: number; max: number; step?: number; suffix?: string; onChange: (v: number) => void }) {
  return (
    <label className="setting">
      <span>
        <b>{label}</b>
        {hint && <small className="muted">{hint}</small>}
      </span>
      <span className="num">
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
          }}
        />
        {suffix && <small className="muted">{suffix}</small>}
      </span>
    </label>
  );
}

function Folder({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="setting">
      <span>
        <b>{label}</b>
        <small className="muted mono">{value || "—"}</small>
      </span>
      <button className="btn" onClick={() => void api.pickFolder(value).then((p) => p && onChange(p)).catch((e) => toast(String(e)))}>
        <Icon name="folder" size={16} /> Изменить
      </button>
    </div>
  );
}

export function SettingsPanel({ appSettings, onAppSettings }: { appSettings: AppSettings | null; onAppSettings: (s: AppSettings) => void }) {
  const [app, setApp] = useState<AppSettings | null>(appSettings);
  const [tor, setTor] = useState<TorrentSettings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [restart, setRestart] = useState(false);

  useEffect(() => {
    void api.appSettings().then(setApp).catch(() => {});
    void api.torrentSettings().then(setTor).catch(() => {});
    void api.appInfo().then(setInfo).catch(() => {});
  }, []);

  const saveApp = (patch: Partial<AppSettings>) => {
    if (!app) return;
    const next = { ...app, ...patch };
    setApp(next);
    api
      .setAppSettings(next)
      .then((s) => (setApp(s), onAppSettings(s)))
      .catch((e) => toast(String(e)));
  };
  const saveTor = (patch: Partial<TorrentSettings>) => {
    if (!tor) return;
    const next = { ...tor, ...patch };
    setTor(next);
    api
      .setTorrentSettings(next)
      .then((r) => {
        setTor(r.settings);
        if (r.restartRequired) setRestart(true);
      })
      .catch((e) => toast(String(e)));
  };

  return (
    <div className="settings">
      <header className="panel-head">
        <div>
          <h1>Настройки</h1>
          <p className="muted small">Аккаунт, профиль, язык и оформление сайта настраиваются в самом VVVion Space и синхронизируются с аккаунтом.</p>
        </div>
      </header>

      {app && (
        <section>
          <h2>Приложение</h2>
          <Toggle label="Сворачивать в трей при закрытии" hint="Музыка и загрузки продолжаются в фоне" checked={app.closeToTray} onChange={(v) => saveApp({ closeToTray: v })} />
          <div className="setting">
            <span>
              <b>Тема панелей приложения</b>
              <small className="muted">Тема сайта переключается в настройках сайта</small>
            </span>
            <select value={app.theme} onChange={(e) => saveApp({ theme: e.target.value as AppSettings["theme"] })}>
              <option value="system">Как в Windows</option>
              <option value="dark">Тёмная</option>
              <option value="light">Светлая</option>
            </select>
          </div>
          <div className="setting">
            <span>
              <b>Масштаб сайта</b>
              <small className="muted">Также Ctrl + колесо мыши, Ctrl + «+» / «−»</small>
            </span>
            <span className="num">
              <input type="range" min={0.5} max={2} step={0.05} value={app.zoom} onChange={(e) => saveApp({ zoom: Number(e.target.value) })} />
              <small>{Math.round(app.zoom * 100)}%</small>
            </span>
          </div>
          <Toggle label="Компактная боковая панель" checked={app.sidebarCompact} onChange={(v) => saveApp({ sidebarCompact: v })} />
          <Toggle label="Запускать вместе с Windows" hint="Запуск свёрнутым в трей" checked={app.autostart} onChange={(v) => saveApp({ autostart: v })} />
          <Toggle label="Всегда запускать свёрнутым" checked={app.startMinimized} onChange={(v) => saveApp({ startMinimized: v })} />
          <Toggle label="Открывать magnet-ссылки в VVVion" hint="Регистрирует приложение как обработчик magnet: в Windows" checked={app.magnetHandler} onChange={(v) => saveApp({ magnetHandler: v })} />
          <Toggle
            label="Глобальные медиаклавиши"
            hint="Клавиши ⏯ ⏭ ⏮ управляют плеером, даже если окно не активно. Включайте, только если клавиши не работают сами"
            checked={app.globalMediaKeys}
            onChange={(v) => saveApp({ globalMediaKeys: v })}
          />
          <Toggle label="Уведомлять о скачанных файлах" checked={app.notifyDownloads} onChange={(v) => saveApp({ notifyDownloads: v })} />
          <Folder label="Папка для файлов с сайта" value={app.downloadsDir} onChange={(v) => saveApp({ downloadsDir: v })} />
        </section>
      )}

      <section>
        <h2>Обновления</h2>
        {app && <Toggle label="Автоматические обновления" hint="Проверка при запуске и каждые 4 часа; обновление скачивается, проверяется подписью и ставится само, когда приложение свёрнуто и свободно" checked={app.checkUpdates} onChange={(v) => saveApp({ checkUpdates: v })} />}
        <div className="setting">
          <span>
            <b>Версия {info?.version ?? "…"}</b>
            <small className="muted">
              {update === undefined
                ? "Версии публикуются на vvvion.space. Перед установкой проверяется подпись файла."
                : update
                  ? `Доступна версия ${update.version}`
                  : "Доступных обновлений нет"}
            </small>
          </span>
          {update ? (
            <button className="btn primary" onClick={() => void api.installUpdate().catch((e) => toast(String(e)))}>
              Установить и перезапустить
            </button>
          ) : (
            <button
              className="btn"
              disabled={checking}
              onClick={() => {
                setChecking(true);
                api
                  .checkUpdate()
                  .then(setUpdate)
                  .catch((e) => toast(String(e)))
                  .finally(() => setChecking(false));
              }}
            >
              {checking ? "Проверка…" : "Проверить сейчас"}
            </button>
          )}
        </div>
      </section>

      {tor && (
        <section>
          <h2>Торренты</h2>
          <Folder label="Папка загрузок по умолчанию" value={tor.downloadDir} onChange={(v) => saveTor({ downloadDir: v })} />
          <Num label="Одновременных загрузок" hint="Остальные ждут в очереди. 0 — без ограничений" value={tor.maxActiveDownloads} min={0} max={50} onChange={(v) => saveTor({ maxActiveDownloads: v })} />
          <Num label="Ограничение загрузки" hint="0 — без ограничений" value={tor.downloadLimitKib} min={0} max={10_000_000} step={128} suffix="КБ/с" onChange={(v) => saveTor({ downloadLimitKib: v })} />
          <Num label="Ограничение отдачи" hint="0 — без ограничений" value={tor.uploadLimitKib} min={0} max={10_000_000} step={64} suffix="КБ/с" onChange={(v) => saveTor({ uploadLimitKib: v })} />
          <Toggle label="Раздавать после завершения" checked={tor.seedAfterComplete} onChange={(v) => saveTor({ seedAfterComplete: v })} />
          <Num label="Остановить раздачу при рейтинге" hint="0 — раздавать без ограничения" value={tor.seedRatioLimit} min={0} max={100} step={0.1} onChange={(v) => saveTor({ seedRatioLimit: v })} />
          <Toggle label="Уведомление о завершении загрузки" checked={tor.notifyOnComplete} onChange={(v) => saveTor({ notifyOnComplete: v })} />
          <p className="muted small">
            <Icon name="shield" size={14} /> BitTorrent показывает ваш IP-адрес участникам раздачи. VVVion Torrents не обеспечивает анонимность. Скачанные файлы
            остаются только на этом компьютере и не отправляются на сервер VVVion.
          </p>

          <button className="btn ghost" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            {advanced ? "Скрыть расширенные параметры" : "Расширенные параметры…"}
          </button>
          {advanced && (
            <div className="advanced">
              <Toggle
                label="Расписание скорости"
                hint="В заданные часы действуют отдельные ограничения"
                checked={tor.schedule.enabled}
                onChange={(v) => saveTor({ schedule: { ...tor.schedule, enabled: v } })}
              />
              {tor.schedule.enabled && (
                <>
                  <Num label="С (час)" value={tor.schedule.startHour} min={0} max={23} onChange={(v) => saveTor({ schedule: { ...tor.schedule, startHour: v } })} />
                  <Num label="До (час)" value={tor.schedule.endHour} min={0} max={23} onChange={(v) => saveTor({ schedule: { ...tor.schedule, endHour: v } })} />
                  <Num label="Загрузка в это время" value={tor.schedule.downloadLimitKib} min={0} max={10_000_000} step={128} suffix="КБ/с" onChange={(v) => saveTor({ schedule: { ...tor.schedule, downloadLimitKib: v } })} />
                  <Num label="Отдача в это время" value={tor.schedule.uploadLimitKib} min={0} max={10_000_000} step={64} suffix="КБ/с" onChange={(v) => saveTor({ schedule: { ...tor.schedule, uploadLimitKib: v } })} />
                </>
              )}
              <Toggle label="Приватный режим" hint="Отключает DHT, локальный поиск пиров (LSD) и UPnP для всех торрентов. IP-адрес всё равно виден участникам раздачи. Приватные торренты их не используют всегда" checked={tor.privacyMode} onChange={(v) => saveTor({ privacyMode: v })} />
              <Toggle label="uTP" hint="Протокол поверх UDP в дополнение к TCP" checked={tor.enableUtp} onChange={(v) => saveTor({ enableUtp: v })} />
              <Toggle label="UPnP" hint="Попросить роутер открыть порт" checked={tor.enableUpnp} onChange={(v) => saveTor({ enableUpnp: v })} />
              <Num label="Входящий порт" hint="0 — случайный" value={tor.listenPort} min={0} max={65535} onChange={(v) => saveTor({ listenPort: v })} />
              <Num label="Соединений на торрент" value={tor.peerLimit} min={5} max={500} onChange={(v) => saveTor({ peerLimit: v })} />
            </div>
          )}
          {restart && <div className="banner warn">Часть сетевых параметров применится после перезапуска приложения (Выход в трее → запуск).</div>}
        </section>
      )}

      <section>
        <h2>О приложении</h2>
        <p className="muted small">
          VVVion Space Desktop {info?.version} · сайт {info?.site} · данные приложения: <span className="mono">{info?.dataDir}</span>
        </p>
        <p className="muted small">Горячие клавиши: Ctrl+1…8 — разделы, Ctrl+T — торренты, Ctrl+J — загрузки, Ctrl+, — настройки, Ctrl+O — открыть .torrent, Esc — вернуться к сайту.</p>
        <button className="btn danger" onClick={() => void api.quit()}>
          Выйти из приложения
        </button>
      </section>
    </div>
  );
}
