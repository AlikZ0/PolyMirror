# CLAUDE.md

Руководство по проекту PolyMirror для Claude Code и разработчиков: архитектура, правила, запуск на Windows, Linux, macOS и серверах. Подробности для пользователей — в [README.ru.md](README.ru.md) и [README.en.md](README.en.md).

## Что это

PolyMirror — расширение Chrome (Manifest V3) и backend. Находит крупных трейдеров Polymarket, следит за их сделками и предлагает повторить сделку **своей** ограниченной суммой после явного подтверждения.

Два режима (`DATA_MODE`):

| Режим             | Данные                                  | Исполнение                                                                                      |
| ----------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `demo` (основной) | Детерминированный генератор, без сети   | `DemoExecutionAdapter` — локальная симуляция                                                    |
| `live`            | Публичные API Polymarket, только чтение | `AssistedExecutionAdapter` — ордер ставит сам пользователь, backend ищет сделку по его кошельку |

## Быстрый старт

Нужны Node.js 22 LTS (≥ 22.13; подходит и 20.19+), pnpm 10, PostgreSQL 14+ или Docker, Chrome ≥ 116.

```bash
corepack enable                      # даёт pnpm нужной версии из package.json
pnpm install
docker compose up -d postgres
cp .env.example apps/backend/.env    # PowerShell: Copy-Item .env.example apps/backend/.env
pnpm db:deploy
pnpm dev                             # backend :4000 + пересборка расширения
```

Затем `chrome://extensions` → «Режим разработчика» → «Загрузить распакованное» → `apps/extension/dist`. Проверка backend: <http://localhost:4000/health>.

## Команды

| Команда                                   | Назначение                                                            |
| ----------------------------------------- | --------------------------------------------------------------------- |
| `pnpm dev`                                | Backend (`tsx watch`) и расширение (`apps/extension/scripts/dev.mjs`) |
| `pnpm build`                              | `apps/backend/dist` и `apps/extension/dist`                           |
| `pnpm format:check` / `pnpm format`       | Prettier                                                              |
| `pnpm lint`, `pnpm typecheck`             | ESLint, `tsc` во всех пакетах                                         |
| `pnpm test`                               | Vitest во всех пакетах                                                |
| `pnpm test:e2e`                           | Playwright: собранное расширение против mock-сервера (порт 4010)      |
| `pnpm db:migrate`                         | Создать и применить миграцию (разработка)                             |
| `pnpm db:deploy`                          | Применить готовые миграции                                            |
| `pnpm db:seed`                            | Demo-рынки, трейдеры и пользователь                                   |
| `pnpm --filter @polymirror/backend start` | Запустить собранный backend                                           |

Один тест: `pnpm --filter @polymirror/backend exec vitest run src/__tests__/copyEngine.test.ts` (или `-t "имя"`).

Перед коммитом прогоняйте то же, что CI: `format:check`, `lint`, `typecheck`, `test`, `build`, `test:e2e`.

## Архитектура

Монорепозиторий pnpm, TypeScript, ESM.

```
apps/backend       Fastify 5 + Prisma 6 + PostgreSQL, WebSocket
apps/extension     React 19 + Vite 7 + Tailwind 4, Manifest V3
packages/shared    типы, контракт API, zod-схемы, константы, чистая математика
packages/ui        UI-компоненты
deploy/            Caddyfile для production
```

`shared` и `ui` не собираются отдельно: `exports` указывает на `src/index.ts`, исходники включаются в бандлы приложений.

```
API Polymarket / demo-генератор
  → PolymarketAdapter → TradeWatcher (опрос) → Trade (дедупликация по sourceId)
  → CopyEngine.propose: сумма → лимиты → CopyOrder PENDING
  → WebSocket copy.pending → service worker → уведомление, бейдж, dashboard
  → пользователь нажимает COPY → POST /api/copy/confirm
  → CopyEngine.execute: повторная проверка всех лимитов под блокировкой пользователя
  → ExecutionAdapter.submit → verify → CONFIRMED
```

### Backend (`apps/backend/src`)

| Путь                     | Роль                                                                     |
| ------------------------ | ------------------------------------------------------------------------ |
| `server.ts`              | Точка входа, обработка SIGINT/SIGTERM                                    |
| `bootstrap.ts`           | Сборка приложения, запуск watcher и maintenance                          |
| `context.ts`             | Ручной DI: здесь создаются и связываются все сервисы                     |
| `app.ts`                 | Fastify: CORS, rate limit, WebSocket, маршруты                           |
| `config/`                | Проверка переменных окружения через zod                                  |
| `adapters/polymarket/`   | Чтение данных: `live/` (HTTP, парсеры) и `demo/`                         |
| `adapters/execution/`    | Исполнение: `demoExecution.ts`, `assistedExecution.ts`                   |
| `modules/copy/engine.ts` | Главная логика: предложения, подтверждение, проверка сделки, maintenance |
| `modules/copy/*Store.ts` | `prismaStore` для работы, `memoryStore` для unit-тестов                  |
| `modules/tracking/`      | `TradeWatcher` и watchlist                                               |
| `modules/…`              | `traders`, `trades`, `markets`, `analytics`, `users`, `notifications`    |
| `websocket/`             | `WsHub` и `/ws`; токен передаётся первым сообщением, не в URL            |
| `lib/`                   | Ошибки, авторизация, `RateLimiter`, `TtlCache`                           |

HTTP API:

- Без токена: `GET /health`, `GET /api/system`, `POST /api/users/register`, `/ws` (токен первым сообщением).
- С `Authorization: Bearer`:
  - `GET /api/traders`, `/api/traders/:address` и её `/trades`, `/analytics`, `/performance`;
  - `GET|POST /api/watchlist`, `PATCH|DELETE /api/watchlist/:id`;
  - `GET|PUT /api/copy/settings`, `GET /api/copy/pending`, `GET /api/copy/history`;
  - `POST /api/copy/preview`, `/confirm`, `/skip`, `/verify`;
  - `GET /api/statistics`, `GET /api/dashboard`, `GET /api/notifications`, `POST /api/notifications/read`.

Схема БД: `apps/backend/prisma/schema.prisma`.

### Расширение (`apps/extension/src`)

| Путь                                        | Роль                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `background/`                               | Service worker: единственное WebSocket-соединение, уведомления, бейдж                  |
| `content/`                                  | Панель на polymarket.com, только показывает данные                                     |
| `popup/`, `pages/`                          | Popup и dashboard (HashRouter, маршруты в `pages/App.tsx`)                             |
| `services/`                                 | `apiClient`, `session` (анонимная регистрация, токен), `reconnectingSocket`            |
| `hooks/`, `stores/`                         | TanStack Query и Zustand; `useBackgroundBridge` доставляет события worker в интерфейс  |
| `vite.config.ts` / `vite.content.config.ts` | Две сборки: страницы и worker (ESM), затем content script (IIFE). Для `dist` нужны обе |

### Жизненный цикл копии

```
PENDING → EXECUTING → SUBMITTED → CONFIRMED
PENDING → SKIPPED | CANCELLED        EXECUTING | SUBMITTED → FAILED
```

## Правила, которые нельзя нарушать

1. Никаких приватных ключей и seed-фраз: ни в коде, ни в БД, ни в логах. Допустим только публичный адрес кошелька.
2. Отправленный запрос — не успех. `CONFIRMED` ставится только после `ExecutionAdapter.verify`.
3. Лимиты проверяет backend непосредственно перед отправкой (`evaluateCopyLimits`). Расширение только показывает превью.
4. Статус `CopyOrder` меняется только через `store.transition(id, from, patch)` (compare-and-set).
5. Одна сделка кита — максимум одно предложение пользователю (уникальный `idempotencyKey`).
6. Уведомления, content script и события WebSocket никогда не исполняют сделку.
7. К Polymarket обращается только `PolymarketAdapter`. Новый источник или способ исполнения — новый адаптер, подключённый в `context.ts`.
8. Неизвестная метрика — `null` (в интерфейсе N/A), а не ноль и не оценка.
9. Расчёты живут в `packages/shared` чистыми функциями с тестами.
10. `SAFETY_LIMITS` — жёсткие потолки; пользовательские настройки обрезаются по ним при записи.

Как вносить типовые изменения:

- **Endpoint:** схема и тип в `packages/shared` → маршрут в `modules/*/routes.ts` → `services/api.ts` и hook → ответ в `e2e/mock-server.ts`.
- **Схема БД:** правка `schema.prisma` → `pnpm db:migrate --name <имя>` → закоммитить миграцию. Применённые миграции не редактировать.
- **Переменная окружения:** `config/index.ts` → `.env.example` и `apps/backend/.env.example` → README; для Docker ещё `docker-compose.yml`.

## Окружение

Полный список — в [.env.example](.env.example).

| Файл                        | Кто читает                                                        |
| --------------------------- | ----------------------------------------------------------------- |
| `apps/backend/.env`         | Backend и Prisma CLI                                              |
| `.env` в корне              | Только `docker compose`                                           |
| `apps/extension/.env.local` | Vite: `VITE_API_URL`, `VITE_WEBSOCKET_URL` (вшиваются при сборке) |

`DATABASE_URL` обязателен. Адрес backend также меняется без пересборки: Settings → API URL override.

## Запуск на Windows

Вариант A — PowerShell. Нужны [Node.js 22](https://nodejs.org), Git и Docker Desktop.

```powershell
corepack enable          # от администратора; альтернатива: npm install -g pnpm@10.33.0
git clone https://github.com/AlikZ0/PolyMirror.git
cd PolyMirror
pnpm install
Copy-Item .env.example apps/backend/.env
docker compose up -d postgres
pnpm db:deploy
pnpm dev
```

Вариант B — WSL2: выполните раздел для Linux внутри Ubuntu и держите проект в файловой системе WSL (`~/PolyMirror`), а не в `/mnt/c`: там не работает отслеживание файлов. Папка расширения для Chrome: `\\wsl$\Ubuntu\home\<user>\PolyMirror\apps\extension\dist`.

Особенности:

- Запись `VAR=value команда` в PowerShell не работает. Используйте `$env:VAR = 'value'` или `.env`-файлы.
- Если PowerShell запрещает `pnpm.ps1`: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- Клон сделан до появления `.gitattributes` и `format:check` ругается на все файлы — при чистом рабочем дереве выполните `git rm --cached -r -q .` и `git reset --hard`. Вторая команда удаляет незакоммиченные изменения.

## Запуск на Linux и macOS

```bash
# Node 22 через nvm (https://github.com/nvm-sh/nvm); на macOS можно: brew install node@22
nvm install 22 && corepack enable

git clone https://github.com/AlikZ0/PolyMirror.git && cd PolyMirror
pnpm install
cp .env.example apps/backend/.env
docker compose up -d postgres
pnpm db:deploy
pnpm dev
```

### PostgreSQL без Docker (любая ОС)

Выполните в `psql` под администратором (Linux: `sudo -u postgres psql`):

```sql
CREATE ROLE polymirror LOGIN PASSWORD 'polymirror' CREATEDB;
CREATE DATABASE polymirror OWNER polymirror;
```

`CREATEDB` нужен только для `pnpm db:migrate`: Prisma создаёт временную shadow-базу.

## Запуск на сервере

Требования к любой площадке:

- Процесс работает постоянно: watcher и maintenance — таймеры внутри него. Функции (Lambda, Vercel Functions) и засыпающие бесплатные тарифы не подходят.
- **Ровно один экземпляр.** `WsHub`, кэши и demo-журнал исполнения хранятся в памяти.
- HTTPS и WebSocket на одном домене.
- В `live` нужен исходящий доступ к `data-api`, `gamma-api` и `clob.polymarket.com`.

### VPS с Docker (AWS EC2, Google Compute Engine, Azure, DigitalOcean, Hetzner и другие)

1. Направьте A-запись домена на сервер, откройте порты 22, 80 и 443.
2. Установите Docker Engine с плагином Compose.
3. Создайте `.env` в корне репозитория:

   ```dotenv
   DOMAIN=api.example.com
   # только буквы и цифры: пароль подставляется в URL. Например: openssl rand -hex 24
   POSTGRES_PASSWORD=замените
   CORS_ORIGINS=chrome-extension://<id-расширения>
   DATA_MODE=demo
   ```

4. Запустите и проверьте:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   curl https://api.example.com/health
   ```

Caddy сам получает сертификат. Миграции применяются при старте контейнера. PostgreSQL и порт 4000 доступны только с самого сервера. `POSTGRES_PASSWORD` действует при первом создании тома `pgdata`; позже пароль меняют через `ALTER ROLE`.

Обновление: `git pull`, затем та же команда `up -d --build`. Резервная копия:

```bash
docker compose exec -T postgres pg_dump -U polymirror polymirror | gzip > backup.sql.gz
```

### Linux без Docker (systemd)

```bash
pnpm install --frozen-lockfile && pnpm build && pnpm db:deploy
```

В `apps/backend/.env` задайте `APP_ENV=production`, `HOST=127.0.0.1`, `TRUST_PROXY=true`, `DATABASE_URL`, `CORS_ORIGINS`. Файл `/etc/systemd/system/polymirror.service`:

```ini
[Unit]
Description=PolyMirror backend
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=polymirror
WorkingDirectory=/opt/polymirror/apps/backend
ExecStart=/usr/bin/node --env-file=.env dist/server.js
Restart=always

[Install]
WantedBy=multi-user.target
```

`sudo systemctl enable --now polymirror`. HTTPS — любой reverse proxy с поддержкой WebSocket на `127.0.0.1:4000`.

### PaaS (Render, Railway, Fly.io, Cloud Run, ECS)

Не проверялось на конкретных платформах; общие настройки:

- Dockerfile: `apps/backend/Dockerfile`, контекст сборки — **корень репозитория**.
- Управляемый PostgreSQL в `DATABASE_URL`; если провайдер требует TLS, добавьте `sslmode=require`.
- `APP_ENV=production`, `TRUST_PROXY=true`, `CORS_ORIGINS`, `DATA_MODE`. `PORT` платформы учитывается.
- Минимум и максимум экземпляров — 1, health check — `/health`. В Cloud Run включите «CPU always allocated».

### Расширение для своего сервера

1. `apps/extension/.env.local`:

   ```dotenv
   VITE_API_URL=https://api.example.com
   VITE_WEBSOCKET_URL=wss://api.example.com/ws
   ```

2. Замените `http://localhost:4000/*` в `host_permissions` (`apps/extension/public/manifest.json`) на `https://api.example.com/*`.
3. `pnpm --filter @polymirror/extension build`, загрузите `apps/extension/dist`.
4. Скопируйте ID из `chrome://extensions` в `CORS_ORIGINS` и перезапустите backend. ID распакованного расширения зависит от пути к папке.

## Тесты и CI

- Интеграционный тест backend **молча пропускается**, если база из `DATABASE_URL` недоступна или без миграций. Vitest не читает `.env`: задайте переменную в оболочке.
- E2E требует полный Chromium. Браузер Playwright по умолчанию (`chrome-headless-shell`) не загружает расширения, поэтому в `e2e/fixtures.ts` указан `channel: 'chromium'` — не убирайте. Установка: `pnpm --filter @polymirror/extension exec playwright install chromium` (на Linux с `--with-deps`). Свой браузер: `CHROMIUM_PATH`.
- `.github/workflows/ci.yml`: `check` (формат, lint, типы, миграции, тесты, сборка, e2e) и `docker` (сборка образа, запуск compose, smoke-тест). Отчёт упавшего e2e — артефакт `playwright-report`.

## Частые проблемы

| Симптом                                      | Решение                                                                                |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| `bad option: --env-file-if-exists`           | Обновите Node.js до 22 LTS                                                             |
| `DATABASE_URL is required`                   | Нет `apps/backend/.env`                                                                |
| Prisma `P1001`                               | PostgreSQL не запущен: `docker compose up -d postgres`                                 |
| Порт 5432 или 4000 занят                     | Остановите другой процесс или смените порт (`PORT`, `DATABASE_URL`, `ports` в compose) |
| Chrome: не удалось загрузить `content.js`    | Неполный `dist`: `pnpm build` или дождитесь второй сборки в `pnpm dev`                 |
| `Origin not allowed`                         | ID расширения не совпадает с `CORS_ORIGINS`                                            |
| E2E: таймаут `waitForEvent('serviceworker')` | Запущен headless shell, а не полный Chromium                                           |
| В demo нет предложений                       | Подпишитесь на трейдеров; сделки меньше `minWhaleTrade` ($10 000) отфильтровываются    |

## Известные ограничения

- В assisted-режиме `verify` не помечает найденную сделку как использованную: два подтверждённых ордера на один исход могут засчитать одну и ту же покупку. Исправить до серьёзного использования `live`.
- `pnpm db:seed` советует вставить токен в Settings, но такого поля в интерфейсе нет. Расширение регистрируется само.
- Продажи кита только показываются, не копируются.
- После перезапуска в demo ордера в `SUBMITTED` станут `FAILED`: журнал симуляции хранится в памяти.
