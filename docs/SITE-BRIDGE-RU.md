# Мост сайт ↔ приложение (`window.VvvionDesktop`, API v1)

## Импорт подписки VPN

`window.VvvionDesktop.has("vpn")` обозначает поддержку `importVpn(url, name?) → Promise<boolean>`. Мост v1 принимает только точную форму `https://vvvion.space/api/vpn/<token>` с 20–80 символами `[A-Za-z0-9_-]`. Частота вызовов с сайта ограничена тремя за 30 секунд.

Тот же URL можно передать через `vvvion://vpn/import?url=<URL-encoded>&name=VVVION`. Оба пути открывают предпросмотр. Пользователь подтверждает добавление и подключение в локальном интерфейсе.

Init-скрипт `src-tauri/src/site-init.js` выполняется в WebView2 сайта **до** скриптов
страницы и только на `https://vvvion.space` / `https://www.vvvion.space` (главный фрейм).
Он не читает cookie, хранилище и содержимое страницы.

```ts
window.VvvionDesktop: {
  isDesktop: true;
  platform: "windows" | "linux";
  version: string;            // версия приложения
  apiVersion: 1;
  features: readonly string[]; // ["notify","torrent","media","downloads","shortcuts"]
  has(feature: string): boolean;
  notify(p: { id: string; title: string; body?: string; onlyWhenBackground?: boolean }): Promise<boolean>;
  openTorrent(magnet: string): Promise<boolean>;
}
```

* `notify` → уведомление Windows. `onlyWhenBackground` (по умолчанию `true`): не показывать,
  если окно видно, в фокусе и показан сайт. Не больше 6 уведомлений за 30 с. Заголовок ≤80,
  текст ≤180 символов, управляющие символы удаляются.
* `openTorrent` → окно предпросмотра в VVVion Torrents (ничего не скачивается без
  подтверждения). Только `magnet:?xt=urn:btih:…`, ≤8192 символов.
* Класс `vv-desktop` на `<html>`, событие `vvvion-desktop-ready` на `window`.
* Перетаскивание `.torrent` на страницу уходит в торрент-клиент, **кроме** элементов внутри
  `[data-vv-upload]` (зоны загрузки сайта).
* Начиная с 0.2.2 WebView2 добавляет `VVVionDesktop/<версия>` к штатному User-Agent
  перед первым запросом сайта. Маркер используется для выбора раскладки. Android продолжает
  использовать отдельный токен `vvvionApp/`. Если WebView2 не примет новый User-Agent,
  сайт откроется со штатным User-Agent, а мост останется доступен.

В Rust все вызовы идут через единственную команду `site_bridge` (capability `site.json`,
только для webview `site` и только с origin vvvion.space; команда дополнительно проверяет
метку webview и URL). Типы действий: `shortcut`, `torrentFile`, `path`, `media`, `notify`,
`magnet`.

Задача на раскладку сайта описана в [промпте для Grok Build](GROK-BUILD-WEB-DESKTOP-RU.md).

## Добавлено в 0.5.0

Новые признаки в `features`: `notifyUrl`, `badge`, `ask`, `checkUpdates`.

* `notify({ …, url })` — путь сайта (`/?chat=…`), который откроется по нажатию на уведомление.
* `badge(count)` — число непрочитанных на кнопке в панели задач, `0` убирает.
* `checkUpdates()` — открывает раздел «Обновления» в настройках приложения.
* Событие `vv-desktop-ask` на `window` — пользователь нажал сочетание «Новый вопрос»: сайту нужно
  открыть пустой чат и поставить курсор в поле ввода.
* Страница внутри приложения не бывает `document.hidden`, даже когда окно в трее. Для «человек
  не смотрит» проверяйте `document.hasFocus()`.

## Добавлено в 0.7.0

Новые признаки: `bars`, `call`, только в Linux `peer`.

* `bars(state | null)` — что показать в шапке и меню программы: `tab`, `title`, `back`, `unread`, `admin`, `search`, `me {name, image}`.
  Программа чистит и обрезает поля, картинка принимается только с адресом `/api/avatar/…`. Сайт в ответ прячет свою шапку.
* `call(state | null)` — звонок: `phase` (`incoming`, `dialing`, `connecting`, `talking`, `weak`), `name`, `image`, `video`, `since`, `microphone`.
* События от программы: `vv-native-act` (`search`, `back`, `account`) и `vv-call-act` (`answer`, `answer-voice`, `end`, `microphone`, `open`).
* `peer(op)` и событие `vv-peer` — движок звонков для Linux, см. начало `native/call/vvvion-call.c`. Микрофон и камера включаются
  после вопроса пользователю, как и в самой странице.

## Добавлено в 1.0.0

* Событие `vv-call-act` получило действие `dial` с полями `room` и `video`: программа просит сайт позвонить в этот диалог.
  Старый сайт его не знает, тогда программа открывает `/messages/<room>`.
* Разделы, которые рисует сама программа, работают через `https://backend.vvvion.space/api/mobile/v1`, см. `src-tauri/src/wire.rs`.
