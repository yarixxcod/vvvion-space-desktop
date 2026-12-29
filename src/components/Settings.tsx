import { LINUX } from "../platform";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, type AppInfo, type AppSettings, type TorrentSettings, type UpdateInfo } from "../api";
import type { ReadyUpdate } from "../update-status";
import { ago } from "../format";
import { Icon } from "./Icon";
import { toast } from "./Toasts";

/* ---------- Material 3 building blocks ---------- */

/** M3 switch: track + thumb with a check icon when on. Native checkbox underneath for a11y. */
function Switch({ checked, onChange, labelledBy, describedBy }: { checked: boolean; onChange: (v: boolean) => void; labelledBy: string; describedBy?: string }) {
  return (
    <span className={`m3-switch${checked ? " on" : ""}`}>
      <input type="checkbox" role="switch" checked={checked} aria-labelledby={labelledBy} aria-describedby={describedBy} onChange={(e) => onChange(e.target.checked)} />
      <span className="m3-switch-thumb" aria-hidden="true">
        {checked && <Icon name="check" size={14} />}
      </span>
    </span>
  );
}

/** One list item: leading icon, headline + supporting text, trailing control. */
export function Item({ icon, label, hint, children, mono, onClick }: { icon?: string; label: ReactNode; hint?: ReactNode; children?: (ids: { label: string; hint?: string }) => ReactNode; mono?: boolean; onClick?: () => void }) {
  const id = useId();
  const ids = { label: `${id}-l`, hint: hint ? `${id}-h` : undefined };
  return (
    <div className={`m3-item${onClick ? " clickable" : ""}`} onClick={onClick}>
      {icon && (
        <span className="m3-lead" aria-hidden="true">
          <Icon name={icon} size={20} />
        </span>
      )}
      <span className="m3-text">
        <span className="m3-headline" id={ids.label}>
          {label}
        </span>
        {hint && (
          <span className={`m3-support${mono ? " mono" : ""}`} id={ids.hint}>
            {hint}
          </span>
        )}
      </span>
      {children && <span className="m3-trail">{children(ids)}</span>}
    </div>
  );
}

export function ToggleItem({ icon, label, hint, checked, onChange }: { icon?: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <Item icon={icon} label={label} hint={hint} onClick={() => onChange(!checked)}>
      {(ids) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Switch checked={checked} onChange={onChange} labelledBy={ids.label} describedBy={ids.hint} />
        </span>
      )}
    </Item>
  );
}

export function NumItem({ icon, label, hint, value, min, max, step = 1, suffix, onChange }: { icon?: string; label: string; hint?: string; value: number; min: number; max: number; step?: number; suffix?: string; onChange: (v: number) => void }) {
  return (
    <Item icon={icon} label={label} hint={hint}>
      {(ids) => (
        <span className="m3-field">
          <input
            type="number"
            value={value}
            min={min}
            max={max}
            step={step}
            aria-labelledby={ids.label}
            aria-describedby={ids.hint}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
            }}
          />
          {suffix && <span className="m3-suffix">{suffix}</span>}
        </span>
      )}
    </Item>
  );
}

function FolderItem({ icon = "folder", label, value, onChange }: { icon?: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <Item icon={icon} label={label} hint={value || "—"} mono>
      {() => (
        <button className="m3-btn tonal" onClick={() => void api.pickFolder(value).then((p) => p && onChange(p)).catch((e) => toast(String(e)))}>
          Изменить
        </button>
      )}
    </Item>
  );
}

export function Segmented<T extends string>({ value, options, onChange, labelledBy, disabled }: { value: T; disabled?: boolean; options: { value: T; label: string }[]; onChange: (v: T) => void; labelledBy: string }) {
  return (
    <span className="m3-segmented" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map((o) => (
        <button key={o.value} disabled={disabled} role="radio" aria-checked={value === o.value} className={value === o.value ? "sel" : ""} onClick={() => onChange(o.value)}>
          {value === o.value && <Icon name="check" size={16} />}
          {o.label}
        </button>
      ))}
    </span>
  );
}

export function Group({ title, children, note }: { title?: string; children: ReactNode; note?: ReactNode }) {
  return (
    <section className="m3-group">
      {title && <h3 className="m3-group-title">{title}</h3>}
      <div className="m3-card">{children}</div>
      {note && <p className="m3-note">{note}</p>}
    </section>
  );
}

/* ---------- categories ---------- */

type Cat = "look" | "window" | "windows" | "updates" | "torrents" | "network" | "about";
const CATS: { id: Cat; label: string; icon: string; hint: string }[] = [
  { id: "look", label: "Оформление", icon: "palette", hint: "Тема, масштаб, панель" },
  { id: "window", label: "Окно и запуск", icon: "window", hint: "Трей, автозапуск, экран" },
  { id: "windows", label: "Интеграция", icon: "bell", hint: "Magnet, клавиши, файлы" },
  { id: "updates", label: "Обновления", icon: "reload", hint: "Автообновление" },
  { id: "torrents", label: "Торренты", icon: "torrent", hint: "Папка, очередь, скорость" },
  { id: "network", label: "Сеть", icon: "network", hint: "Порт, DHT, расписание" },
  { id: "about", label: "О приложении", icon: "info", hint: "Версия, клавиши" },
];

export function SettingsPanel({ appSettings, onAppSettings, updatesRequested, downloadActive, ready }: { ready: ReadyUpdate | null; updatesRequested: number; downloadActive: boolean; appSettings: AppSettings | null; onAppSettings: (s: AppSettings) => void }) {
  const [app, setApp] = useState<AppSettings | null>(appSettings);
  const [tor, setTor] = useState<TorrentSettings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const [restart, setRestart] = useState(false);
  const [cat, setCat] = useState<Cat>(updatesRequested ? "updates" : "look");
  useEffect(() => { if (updatesRequested) setCat("updates"); }, [updatesRequested]);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const themeId = useId();

  useEffect(() => {
    void api.appSettings().then(setApp).catch(() => {});
    let timer = 0;
    const loadTor = () => void api.torrentSettings().then(setTor).catch(() => { timer = window.setTimeout(loadTor, 2000); });
    loadTor();
    void api.appInfo().then(setInfo).catch(() => {});
    return () => window.clearTimeout(timer);
  }, []);

  const saveApp = (patch: Partial<AppSettings>) => {
    if (!app) return;
    const next = { ...app, ...patch };
    setApp(next);
    api
      .setAppSettings(next)
      .then((s) => (setApp(s), onAppSettings(s)))
      .catch((e) => {
        toast(String(e));
        // The app may have refused a part of it: show what is really saved.
        void api.appSettings().then((s) => (setApp(s), onAppSettings(s))).catch(() => {});
      });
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

  // arrow keys move between categories (WAI-ARIA tabs, vertical)
  const onTabKey = (e: KeyboardEvent, i: number) => {
    let n = -1;
    if (e.key === "ArrowDown") n = (i + 1) % CATS.length;
    else if (e.key === "ArrowUp") n = (i - 1 + CATS.length) % CATS.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = CATS.length - 1;
    if (n < 0) return;
    e.preventDefault();
    setCat(CATS[n].id);
    tabs.current[n]?.focus();
  };

  const offered: ReadyUpdate | null = ready ?? update ?? null;
  const check = () => {
    setChecking(true);
    api
      .checkUpdate()
      .then(setUpdate)
      .then(() => api.appInfo().then(setInfo))
      .catch((e) => toast(String(e)))
      .finally(() => setChecking(false));
  };

  const restartBanner = restart && (
    <div className="banner warn" role="status">
      <Icon name="warn" size={18} /> Часть сетевых параметров применится после перезапуска приложения (Выход в трее → запуск).
    </div>
  );

  const current = CATS.find((c) => c.id === cat)!;

  return (
    <div className="settings m3-settings">
      <header className="panel-head">
        <div>
          <h1>Настройки</h1>
          <p className="muted small">Настройки этой программы. Имя, пароль, уведомления и ИИ меняются в профиле.</p>
        </div>
      </header>

      <div className="m3-layout">
        <nav className="m3-cats" role="tablist" aria-orientation="vertical" aria-label="Разделы настроек">
          {CATS.map((c, i) => (
            <button
              key={c.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              role="tab"
              title={c.label}
              aria-label={c.label}
              id={`set-tab-${c.id}`}
              aria-controls="set-panel"
              aria-selected={cat === c.id}
              tabIndex={cat === c.id ? 0 : -1}
              className={`m3-cat${cat === c.id ? " sel" : ""}`}
              onClick={() => setCat(c.id)}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              <span className="m3-cat-icon">
                <Icon name={c.icon} size={20} />
              </span>
              <span className="m3-cat-text">
                <span>{c.label}</span>
                <small>{c.hint}</small>
              </span>
            </button>
          ))}
        </nav>

        <div className="m3-pane" role="tabpanel" id="set-panel" aria-labelledby={`set-tab-${cat}`} key={cat}>
          <h2 className="m3-pane-title">{current.label}</h2>

          {cat === "look" && app && (
            <>
              <Group title="Тема">
                <Item icon="palette" label="Тема программы" hint="«Как на сайте» повторяет тему страницы VVVion" />
                <div className="m3-item-below">
                  <span id={themeId} hidden>
                    Тема панелей приложения
                  </span>
                  <Segmented
                    labelledBy={themeId}
                    value={app.theme}
                    onChange={(v) => saveApp({ theme: v })}
                    options={[
                      { value: "system", label: "Как на сайте" },
                      { value: "light", label: "Светлая" },
                      { value: "dark", label: "Тёмная" },
                    ]}
                  />
                </div>
              </Group>
              <Group title="Сайт и панель">
                <Item icon="zoom" label="Масштаб" hint="Также Ctrl + колесо мыши, Ctrl + «+» / «−»">
                  {(ids) => (
                    <span className="m3-slider-wrap">
                      <input
                        className="m3-slider"
                        type="range"
                        min={0.5}
                        max={2}
                        step={0.05}
                        value={app.zoom}
                        aria-labelledby={ids.label}
                        aria-valuetext={`${Math.round(app.zoom * 100)}%`}
                        style={{ ["--fill" as string]: `${((app.zoom - 0.5) / 1.5) * 100}%` }}
                        onChange={(e) => saveApp({ zoom: Number(e.target.value) })}
                      />
                      <button className="m3-chip" title="Сбросить до 100%" onClick={() => saveApp({ zoom: 1 })}>
                        {Math.round(app.zoom * 100)}%
                      </button>
                    </span>
                  )}
                </Item>
                <ToggleItem icon="sidebar" label="Компактная боковая панель" hint="Только значки, без названий. В узком окне так всегда" checked={app.sidebarCompact} onChange={(v) => saveApp({ sidebarCompact: v })} />
              </Group>
            </>
          )}

          {cat === "window" && app && (
            <>
              <Group title="Окно">
                <ToggleItem icon="tray" label="Сворачивать в трей при закрытии" hint="Музыка и загрузки продолжаются в фоне" checked={app.closeToTray} onChange={(v) => saveApp({ closeToTray: v })} />
                <Item icon="fullscreen" label="Во весь экран" hint="F11 или кнопка в заголовке окна; Esc — выйти. В развёрнутом окне панель задач Windows остаётся видна">
                  {() => (
                    <button className="m3-btn tonal" onClick={() => void api.windowControl("toggleFullscreen").catch((e) => toast(String(e)))}>
                      F11
                    </button>
                  )}
                </Item>
              </Group>
              <Group title="Быстрый доступ">
                <Item icon="keyboard" label="Новый вопрос из любой программы" hint="Сочетание открывает VVVion Space с пустым чатом. Повторное нажатие сворачивает окно">
                  {(ids) => (
                    <select className="m3-select" value={app.quickKey} aria-labelledby={ids.label} aria-describedby={ids.hint} onChange={(e) => saveApp({ quickKey: e.target.value })}>
                      <option value="">Выключено</option>
                      {["Ctrl+Alt+Space", "Ctrl+Shift+Space", "Alt+Shift+V"].map((key) => <option key={key} value={key}>{key.replace("Space", "Пробел").replace(/\+/g, " + ")}</option>)}
                    </select>
                  )}
                </Item>
                <ToggleItem icon="downloads" label="Ход загрузки на панели задач" hint="Полоса на кнопке приложения, пока скачиваются торренты или обновление" checked={app.taskbarProgress} onChange={(v) => saveApp({ taskbarProgress: v })} />
              </Group>
              <Group title="Запуск">
                <ToggleItem icon="power" label={LINUX ? "Запускать при входе в систему" : "Запускать вместе с Windows"} hint="Запуск свёрнутым в трей" checked={app.autostart} onChange={(v) => saveApp({ autostart: v })} />
                <ToggleItem icon="window" label="Всегда запускать свёрнутым" hint="Окно откроется по значку в трее" checked={app.startMinimized} onChange={(v) => saveApp({ startMinimized: v })} />
              </Group>
            </>
          )}

          {cat === "windows" && app && (
            <>
              <Group title="Ссылки и клавиши">
                <ToggleItem icon="magnet" label="Открывать magnet-ссылки в VVVion" hint="Регистрирует приложение как обработчик magnet: в системе" checked={app.magnetHandler} onChange={(v) => saveApp({ magnetHandler: v })} />
                <ToggleItem
                  icon="keyboard"
                  label="Глобальные медиаклавиши"
                  hint="Клавиши ⏯ ⏭ ⏮ управляют плеером, даже если окно не активно. Включайте, только если клавиши не работают сами"
                  checked={app.globalMediaKeys}
                  onChange={(v) => saveApp({ globalMediaKeys: v })}
                />
              </Group>
              <Group title="Скачанные файлы">
                <ToggleItem icon="bell" label="Уведомлять о скачанных файлах" checked={app.notifyDownloads} onChange={(v) => saveApp({ notifyDownloads: v })} />
                <FolderItem label="Папка для скачанных файлов" value={app.downloadsDir} onChange={(v) => saveApp({ downloadsDir: v })} />
              </Group>
            </>
          )}

          {(cat === "torrents" || cat === "network") && !tor && (
            <div className="empty">
              <Icon name="torrent" size={36} />
              <p>Торрент-движок ещё запускается. Откройте раздел через несколько секунд.</p>
            </div>
          )}

          {cat === "updates" && (
            <>
              {info?.updateFailed && (
                <div className="banner warn" role="status">
                  <Icon name="warn" size={18} />
                  <span>
                    Версия {info.updateFailed} скачивалась, но не установилась. {LINUX ? "Обычно это значит, что окно с паролем закрыли. Попробуйте ещё раз и введите пароль." : "Обычно это значит, что в окне Windows «Разрешить изменения?» нажали «Нет». Попробуйте ещё раз и нажмите «Да»."}
                  </span>
                </div>
              )}
              <section className="m3-group">
                <div className="m3-card update-card">
                  <div className="update-head">
                    <span className={`update-mark${offered ? " new" : ""}`} aria-hidden="true"><Icon name={offered ? "downloads" : "check"} size={24} /></span>
                    <div className="grow" role="status">
                      <strong>{offered ? `Доступна версия ${offered.version}` : checking ? "Проверяем…" : "У вас последняя версия"}</strong>
                      <span className="muted small">
                        Сейчас установлена {info?.version ?? "…"}
                        {info?.updateCheckedAt ? ` · проверено ${ago(info.updateCheckedAt)}` : ""}
                      </span>
                    </div>
                    {offered ? (
                      <button className="m3-btn filled" disabled={downloadActive} onClick={() => void api.installUpdate().catch((e) => toast(String(e)))}>
                        {downloadActive ? "Скачивается…" : ready ? "Перезапустить и обновить" : "Скачать и обновить"}
                      </button>
                    ) : (
                      <button className="m3-btn tonal" disabled={checking} onClick={check}>Проверить</button>
                    )}
                  </div>
                  {offered?.notes?.trim() && (
                    <div className="update-notes">
                      <h3>Что нового</h3>
                      <p>{offered.notes.trim()}</p>
                    </div>
                  )}
                </div>
                <p className="m3-note">Новые версии появляются в релизах GitHub, приложение получает их через vvvion.space. Перед установкой проверяется подпись файла.</p>
              </section>
              {app && (
                <Group>
                  <ToggleItem
                    icon="reload"
                    label="Обновлять автоматически"
                    hint="Проверка при запуске и каждый час. Установка — когда окно свёрнуто, музыка не играет и ничего не скачивается"
                    checked={app.checkUpdates}
                    onChange={(v) => saveApp({ checkUpdates: v })}
                  />
                </Group>
              )}
            </>
          )}

          {cat === "torrents" && tor && (
            <>
              <Group title="Загрузки">
                <FolderItem label="Папка загрузок по умолчанию" value={tor.downloadDir} onChange={(v) => saveTor({ downloadDir: v })} />
                <NumItem icon="grid" label="Одновременных загрузок" hint="Остальные ждут в очереди. 0 — без ограничений" value={tor.maxActiveDownloads} min={0} max={50} onChange={(v) => saveTor({ maxActiveDownloads: v })} />
                <ToggleItem icon="bell" label="Уведомление о завершении загрузки" checked={tor.notifyOnComplete} onChange={(v) => saveTor({ notifyOnComplete: v })} />
              </Group>
              <Group title="Скорость">
                <NumItem icon="down" label="Ограничение загрузки" hint="0 — без ограничений" value={tor.downloadLimitKib} min={0} max={10_000_000} step={128} suffix="КБ/с" onChange={(v) => saveTor({ downloadLimitKib: v })} />
                <NumItem icon="up" label="Ограничение отдачи" hint="0 — без ограничений" value={tor.uploadLimitKib} min={0} max={10_000_000} step={64} suffix="КБ/с" onChange={(v) => saveTor({ uploadLimitKib: v })} />
              </Group>
              <Group
                title="Раздача"
                note={
                  <>
                    <Icon name="shield" size={14} /> BitTorrent показывает ваш IP-адрес участникам раздачи. VVVion Torrents не обеспечивает анонимность. Скачанные файлы остаются только на этом компьютере и не отправляются на сервер VVVion.
                  </>
                }
              >
                <ToggleItem icon="up" label="Раздавать после завершения" checked={tor.seedAfterComplete} onChange={(v) => saveTor({ seedAfterComplete: v })} />
                <NumItem icon="star" label="Остановить раздачу при рейтинге" hint="0 — раздавать без ограничения" value={tor.seedRatioLimit} min={0} max={100} step={0.1} onChange={(v) => saveTor({ seedRatioLimit: v })} />
              </Group>
              {restartBanner}
            </>
          )}

          {cat === "network" && tor && (
            <>
              <Group title="Расписание скорости">
                <ToggleItem
                  icon="clock"
                  label="Расписание скорости"
                  hint="В заданные часы действуют отдельные ограничения"
                  checked={tor.schedule.enabled}
                  onChange={(v) => saveTor({ schedule: { ...tor.schedule, enabled: v } })}
                />
                {tor.schedule.enabled && (
                  <>
                    <NumItem label="С (час)" value={tor.schedule.startHour} min={0} max={23} onChange={(v) => saveTor({ schedule: { ...tor.schedule, startHour: v } })} />
                    <NumItem label="До (час)" value={tor.schedule.endHour} min={0} max={23} onChange={(v) => saveTor({ schedule: { ...tor.schedule, endHour: v } })} />
                    <NumItem label="Загрузка в это время" value={tor.schedule.downloadLimitKib} min={0} max={10_000_000} step={128} suffix="КБ/с" onChange={(v) => saveTor({ schedule: { ...tor.schedule, downloadLimitKib: v } })} />
                    <NumItem label="Отдача в это время" value={tor.schedule.uploadLimitKib} min={0} max={10_000_000} step={64} suffix="КБ/с" onChange={(v) => saveTor({ schedule: { ...tor.schedule, uploadLimitKib: v } })} />
                  </>
                )}
              </Group>
              <Group title="Конфиденциальность">
                <ToggleItem
                  icon="shield"
                  label="Торренты через VPN"
                  hint="В режиме системного прокси исходящие соединения идут через локальный SOCKS VPN. Если VPN выключен, загрузки ставятся на паузу и не идут напрямую. Входящие раздачи в этом режиме недоступны. В режиме TUN переключатель не используется: трафик уже забирает туннель."
                  checked={tor.viaVpn}
                  onChange={(v) => saveTor({ viaVpn: v })}
                />
                <ToggleItem
                  icon="shield"
                  label="Приватный режим"
                  hint="Отключает DHT, локальный поиск пиров (LSD) и UPnP для всех торрентов. IP-адрес всё равно виден участникам раздачи. Приватные торренты их не используют всегда"
                  checked={tor.privacyMode}
                  onChange={(v) => saveTor({ privacyMode: v })}
                />
              </Group>
              <Group title="Соединения">
                <ToggleItem icon="network" label="uTP" hint="Протокол поверх UDP в дополнение к TCP" checked={tor.enableUtp} onChange={(v) => saveTor({ enableUtp: v })} />
                <ToggleItem icon="network" label="UPnP" hint="Попросить роутер открыть порт" checked={tor.enableUpnp} onChange={(v) => saveTor({ enableUpnp: v })} />
                <NumItem icon="plug" label="Входящий порт" hint="0 — случайный" value={tor.listenPort} min={0} max={65535} onChange={(v) => saveTor({ listenPort: v })} />
                {(["preferredCountries", "undesiredCountries"] as const).map(key => (
                  <label key={key} className="m3-item">{key === "preferredCountries" ? "Предпочитаемые страны" : "Нежелательные страны"}
                    <input key={tor[key].join(",")} defaultValue={tor[key].join(", ")} placeholder="RU, DE, US"
                      onBlur={e => {
                        const codes = [...new Set(e.target.value.toUpperCase().split(/[ ,]+/).filter(Boolean))];
                        if (codes.some(code => !/^[A-Z]{2}$/.test(code))) {
                          toast("Укажите двухбуквенные коды стран через запятую");
                          e.target.value = tor[key].join(", ");
                        } else if (codes.join() !== tor[key].join()) saveTor({ [key]: codes });
                      }} />
                  </label>
                ))}
                <p className="muted small">При наличии локальной базы GeoIP меняется порядок первых подключений. Все пиры остаются доступны.</p>
                <NumItem icon="services" label="Соединений на торрент" value={tor.peerLimit} min={5} max={500} onChange={(v) => saveTor({ peerLimit: v })} />
              </Group>
              {restartBanner}
            </>
          )}

          {cat === "about" && (
            <>
              <Group title="VVVion Space Desktop">
                <Item icon="info" label={`Версия ${info?.version ?? "…"}`} hint={`Сайт ${info?.site ?? "…"}`} />
                <Item icon="window" label="Программа" hint={info?.exe ?? "…"} mono />
                <Item icon="folder" label="Данные приложения" hint={info?.dataDir ?? "…"} mono />
              </Group>
              <Group title="Горячие клавиши">
                <dl className="m3-keys">
                  {[
                    ...(app?.quickKey ? [[app.quickKey.replace("Space", "Пробел"), "Новый вопрос из любой программы"]] : []),
                    ["Ctrl+1…9", "Разделы в порядке меню"],
                    ["Ctrl+K", "Поиск"],
                    ["Ctrl+N", "Новый диалог с ИИ"],
                    ["Alt+←", "Назад"],
                    ["Ctrl+T", "VVVion Torrents"],
                    ["Ctrl+Shift+V", "Connect"],
                    ["Ctrl+J", "Загрузки"],
                    ["Ctrl+,", "Настройки"],
                    ["Ctrl+O", "Открыть .torrent"],
                    ["F11", "Во весь экран"],
                    ["Esc", "Закрыть окошко или выйти из полноэкранного режима"],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt>
                        {k.split("+").map((p, i) => (
                          <kbd key={i}>{p}</kbd>
                        ))}
                      </dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </Group>
              <div className="m3-actions">
                <button className="m3-btn danger" onClick={() => void api.quit()}>
                  <Icon name="power" size={18} /> Выйти из приложения
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
