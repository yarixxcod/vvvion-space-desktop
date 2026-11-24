# Обновления VVVion Space Desktop

## Как устроено

* Плагин Tauri updater. Через ~20 секунд после запуска (если в настройках включено «Проверять
  обновления») и по кнопке «Проверить обновления» приложение запрашивает
  `https://github.com/yarixxcod/vvvion-space-desktop/releases/latest/download/latest.json`.
* В `latest.json` — версия, ссылка на установщик и **подпись** (minisign/ed25519). Приложение
  проверяет подпись встроенным публичным ключом (`plugins.updater.pubkey` в
  `src-tauri/tauri.conf.json`). Неподписанное или подменённое обновление не установится.
* Установка — только после подтверждения пользователя, режим NSIS `passive`, затем перезапуск.
* Это **не** подпись кода Windows: подпись обновлений защищает канал обновлений, но SmartScreen
  её не учитывает.

## Ключи

Ключевая пара сгенерирована локально (`tauri signer generate`):

* публичный ключ — в `tauri.conf.json` (не секрет);
* **приватный ключ и пароль — НЕ в git**, лежат в `/workspace/vvvion/desktop/secret/`
  (`updater.key`, `updater-key-password.txt`) на машине сборки агента. Сохраните их в менеджер
  паролей. Потеря ключа = невозможность выпускать обновления для уже установленных копий
  (придётся вручную ставить новую версию с новым ключом).

## Что нужно сделать один раз (владелец репозитория)

GitHub → репозиторий → Settings → Secrets and variables → Actions → New repository secret:

| Имя | Значение |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | содержимое файла `updater.key` целиком |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | содержимое `updater-key-password.txt` |

Без этих секретов CI собирает установщики, но без `.sig` и `latest.json` (обновление через
updater не будет работать).

## Выпуск новой версии

1. Поднимите версию в трёх местах (одинаково): `src-tauri/tauri.conf.json` (`version`),
   `Cargo.toml` (`[workspace.package] version`), `package.json`.
2. Закоммитьте и запушьте в `main`, дождитесь зелёной сборки.
3. Создайте тег: `git tag v0.1.1 && git push origin v0.1.1`.
4. CI соберёт NSIS + MSI, подпишет артефакты обновления, создаст **pre-release** с файлами,
   `SHA256SUMS.txt` и `latest.json`.
5. Проверьте установщик на реальном Windows. Только после проверки снимите отметку
   «pre-release» (сделайте релиз «Latest») — `releases/latest/download/latest.json` указывает
   только на последний **не**-pre-release.

## Важно: репозиторий приватный

Updater скачивает `latest.json` и установщик анонимно. Пока репозиторий
`yarixxcod/vvvion-space-desktop` приватный, эти URL возвращают 404 и проверка обновлений
покажет ошибку. Варианты:

* сделать репозиторий (или отдельный репозиторий только для релизов) публичным;
* или публиковать `latest.json` и установщики на публичном хостинге и поменять `endpoints` в
  `tauri.conf.json`.

## Подпись кода Windows (необязательно, но желательно)

Чтобы убрать предупреждение SmartScreen, нужен сертификат подписи кода (OV/EV, либо Azure
Trusted Signing). После покупки: добавить сертификат в секреты Actions и шаг `signtool`/
`bundle.windows.signCommand` в сборку. Сейчас установщик не подписан.
