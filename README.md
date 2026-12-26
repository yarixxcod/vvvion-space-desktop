# VVVion Space Desktop

Нативное приложение VVVion Space для Windows 10/11 и Linux, x64 (Tauri 2 + Rust + React/TypeScript +
WebView2): весь сайт vvvion.space в окне приложения плюс нативные функции Windows и встроенный
торрент-клиент **VVVion Torrents** (движок librqbit).

Документация:
* [Установка](docs/INSTALL-RU.md)
* [Обновления и ключи](docs/UPDATES-RU.md)
* [Архитектура](docs/ARCHITECTURE-RU.md)
* [Что проверено](docs/TESTED-RU.md)
* [Ограничения](docs/LIMITATIONS-RU.md)
* [Матрица функций](docs/FEATURE-MATRIX-RU.md)

## Сборка для разработчика

```bash
npm ci
npm run tauri dev          # разработка
npx tauri build            # установщики (на Windows)
cargo test --workspace     # тесты движка и оболочки
```

Сборка Windows-установщиков — GitHub Actions (`.github/workflows/build.yml`), артефакт
`vvvion-space-desktop-windows-x64`. Установщик не подписан сертификатом подписи кода.

## Права

© 2026 VVVion Space. Все права защищены. Исходный код в этом репозитории не лицензирован
для копирования и распространения (`UNLICENSED` в `Cargo.toml`), пока владелец не выберет лицензию.
