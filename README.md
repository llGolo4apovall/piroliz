# Лаборатория пиролиза — веб-приложение для команды

FastAPI + веб-интерфейс + 4 связанные таблицы (Сырьё, Параметры процесса, Результаты расчётов, Журнал запусков). Локально работает на SQLite, в облаке — на PostgreSQL, поэтому данные не стираются при перезапуске сервера.

## Что уже настроено в проекте

- **Имена 4 участников** хранятся в `app/config.py` → `DEFAULT_TEAM_MEMBERS`:
  Егор Андреевских, Елизавета Голощапова, Семен Казанцев, Алмаз Бекимов. Выпадающий список автора и CSV-импорт используют именно их.
- **Демо-данные отключены**: `PYROLYSIS_SEED` по умолчанию `0`. При подключении облачной БД таблицы создаются пустыми. Чтобы вернуть примеры в пустую базу, задайте `PYROLYSIS_SEED=1`.
- **Переключение БД**: если задан `DATABASE_URL` (ссылка вида `postgres://...` или `postgresql://...`), приложение использует PostgreSQL; если нет — локальный файл `data/pyrolysis.db`.
- **Готовые файлы для облака**: `Dockerfile`, `render.yaml`, `.dockerignore`, health-check на `/health`.
- Загрузка CSV, фильтр по температуре, экспорт сводной таблицы в Excel — работают в обоих режимах.

---

# Пошаговый запуск: Neon (база) + Render (сервер) — рекомендуемый вариант

Все действия — в браузере, по кнопкам. Понадобятся аккаунты GitHub, Neon и Render (все бесплатные).

## Шаг 1. Положите проект на GitHub

1. Откройте <https://github.com/new> → войдите в аккаунт.
2. **Repository name:** `pyrolysis-lab` → выберите Public или Private → нажмите **Create repository**.
3. На странице нового репозитория нажмите **uploading an existing file** (или «Upload files»).
4. Перетащите файлы проекта: `app/`, `requirements.txt`, `Dockerfile`, `render.yaml`, `.dockerignore`, `README.md`, `examples`/`пример_результатов.csv`, `tests/`, `run.bat`, `.gitignore`.
   **Не загружайте папку `data/`** — это локальная база SQLite.
5. Нажмите **Commit changes**.

> Альтернатива через терминал: `git init`, `git add .`, `git commit -m "init"`, `git remote add origin <URL репозитория>`, `git push -u origin main`.

## Шаг 2. Создайте бесплатную базу Neon

1. Откройте <https://neon.tech> → **Sign Up** (можно через GitHub) → подтвердите почту.
2. В панели нажмите **Create a project**.
3. Заполните: **Project name** — `pyrolysis`, **Region** — ближайший (например, Europe / Frankfurt), остальное не меняйте → **Create project**.
4. Таблицы создавать не нужно — приложение сделает это при первом запуске.
5. На странице проекта найдите блок **Connection string** / вкладку **Connect**:
   - включите/выберите **Pooled connection** (в адресе будет `-pooler`);
   - нажмите **Copy** рядом со строкой вида
     `postgresql://neondb_owner:ПАРОЛЬ@ep-xxxx-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require`.
6. Сохраните эту строку в безопасном месте. Пароль может показываться только один раз. **Не добавляйте её в репозиторий.**

## Шаг 3. Разверните приложение на Render

1. Откройте <https://render.com> → **Sign Up with GitHub** → разрешите доступ к репозиториям.
2. В панели нажмите **New +** → **Web Service**.
3. **Connect a repository** → **Configure account** → выберите `pyrolysis-lab` → **Connect**.
4. Заполните форму:
   - **Name:** `pyrolysis-lab`
   - **Region:** ближайший (например, Frankfurt)
   - **Branch:** `main`
   - **Runtime:** `Python 3`
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Instance Type / Plan:** `Free`
5. Ниже найдите раздел **Environment** → нажмите **Add Environment Variable** и добавьте две переменные:
   - `DATABASE_URL` = строка из Neon (шаг 2);
   - `PYROLYSIS_SEED` = `0`.
   Переменную `TEAM_MEMBERS` задавать не нужно — имена уже в `config.py`.
6. Нажмите **Create Web Service**.
7. Дождитесь статуса **Live** (зелёный). Нажмите на выданный адрес вида `https://pyrolysis-lab.onrender.com` — откроется интерфейс.

> Если на шаге 4 выбрать **Runtime: Docker**, Render сам использует `Dockerfile`. Переменные окружения добавляются точно так же.

## Шаг 4. Проверьте, что всё работает и данные сохраняются

1. Откройте `https://ваш-адрес.onrender.com/health`. Должно быть:
   `{"status":"ok","backend":"postgresql","database":"PostgreSQL (DATABASE_URL)"}`.
   Если `backend` равен `sqlite` — переменная `DATABASE_URL` не задана или имеет опечатку.
2. В интерфейсе добавьте сырьё, режим, запуск (автор из 4 имён) и расчёт.
3. Зайдите в Neon → **Tables** → `public.calculation_results` → **Rows** — запись видна.
4. Вернитесь в Render → откройте сервис → **Manual Deploy** → **Restart** (или просто дождитесь автодеплоя) → обновите сайт. Данные остались на месте — значит, хранение в облачной БД работает.

**Особенность бесплатного плана Render:** сервис засыпает после ~15 минут без запросов. Первое открытие может занять 30–60 секунд — это нормально. База при этом не очищается.

---

# Альтернатива: Koyeb + Supabase

## Koyeb (сервер)

1. <https://www.koyeb.com> → **Sign up with GitHub** → **Create App**.
2. **Deploy** → **GitHub repository** → выберите `pyrolysis-lab`, ветка `main`.
3. Builder определится как **Dockerfile** (файл уже в проекте). Выберите **Instance type: Nano** (бесплатный) и регион.
4. Нажмите **Environment variables** → **Add variable**:
   - `DATABASE_URL` = строка подключения;
   - `PYROLYSIS_SEED` = `0`.
5. Нажмите **Create App** / **Deploy**. Готово: публичный адрес вида `https://pyrolysis-lab-xxxx.koyeb.app`.

## Supabase (база вместо Neon)

1. <https://supabase.com> → **Start your project** → **New project** → имя, пароль БД, регион → **Create new project**.
2. **Project Settings** → **Database** → раздел **Connection string** → вкладка **Transaction pooler** → **Copy**.
3. Вставьте скопированную строку в `DATABASE_URL` на Render/Koyeb. Не забудьте заменить `[YOUR-PASSWORD]` на реальный пароль.

> Supabase и Neon бесплатны в базовом объёме; для активной работы 4 человек этого достаточно.

---

# Быстрый вариант через Blueprint Render

Если не хотите вручную заполнять Build/Start Command:

1. Render → **New +** → **Blueprint**.
2. **Connect a repository** → выберите `pyrolysis-lab` → **Connect**.
3. При запросе переменных введите `DATABASE_URL` (поле помечено как `sync: false`); `PYROLYSIS_SEED=0` уже прописан в `render.yaml`.
4. **Apply** → дождитесь **Live**.

---

# Локальный запуск (без облака)

```powershell
cd D:\ПИРОЛИЗ
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Откройте <http://localhost:8000>. Или запустите `run.bat`. Документация API: `/docs`.

Если в локальном `data/pyrolysis.db` остались старые демонстрационные строки — это не связано с облаком: новая запись демо-данных теперь выключена. Для полностью пустой локальной базы удалите `data/pyrolysis.db` при остановленном сервере (только если там нет нужных вам данных).

Подключить локальный запуск к облачной базе можно так:

```powershell
$env:DATABASE_URL = "postgresql://..."
$env:PYROLYSIS_SEED = "0"
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

---

# Настройки

| Что | Где | Как изменить |
|---|---|---|
| Имена команды | `app/config.py`, `DEFAULT_TEAM_MEMBERS` | отредактируйте список и сделайте push в GitHub — Render/Koyeb пересоберут приложение. Либо задайте переменную `TEAM_MEMBERS` с JSON-массивом, например `["Егор Андреевских","Елизавета Голощапова","Семен Казанцев","Алмаз Бекимов"]` |
| Демо-данные | `PYROLYSIS_SEED` | `0` (по умолчанию) — выключены, `1` — записать примеры в пустую БД |
| База данных | `DATABASE_URL` | есть — PostgreSQL; нет — SQLite `data/pyrolysis.db` (переопределяется `PYROLYSIS_DB`) |
| Порт | `PORT` | облачные платформы задают сами; локально по умолчанию 8000 |

---

# Как пользоваться после деплоя

- **Сводка** — метрики, последние запуски, средние выходы по режимам, активность участников.
- **Результаты расчётов** — фильтры по температуре (от/до), автору, сырью, статусу и датам; кнопка **⇩ Excel** выгружает отфильтрованные строки.
- **Сырьё / Параметры процесса / Журнал запусков** — добавление, редактирование, удаление. Автор выбирается из 4 участников.
- **Импорт CSV** — кнопка **Скачать шаблон CSV** и пример `пример_результатов.csv` (русские заголовки, `;`, десятичные запятые). Неверные строки пропускаются с указанием номера.
- **Экспорт Excel** — листы «Сводка», «Сырье», «Параметры процесса», «Журнал запусков», «О фильтре».

---

# Устранение неполадок

| Симптом | Что делать |
|---|---|
| `/health` показывает `backend: sqlite` | Проверьте имя и значение `DATABASE_URL` в Render/Koyeb, затем **Restart** сервис |
| Ошибка подключения к БД | Используйте **pooled** connection string; проверьте, что пароль вставлен и специальные символы в нём URL-экранированы (`@` → `%40`, `#` → `%23`) |
| `SSL connection required` | Добавьте/сохраните `?sslmode=require` в конце `DATABASE_URL` |
| Первый запрос после долгого перерыва долгий | Бесплатный план Render засыпает — подождите 30–60 секунд |
| Сайт открывается, но нет стилей | Убедитесь, что папка `app/static/` есть в репозитории (Dockerfile копирует всю папку `app/`) |
| `409 Сырьё с таким названием уже есть` | Это защита от дублей: переименуйте запись или отредактируйте существующую |
| Нужны примеры данных | Временно задайте `PYROLYSIS_SEED=1` **в пустой базе** и перезапустите сервис, затем снова выключите |

**Важно:** в приложении пока нет авторизации — любой, кто знает публичный адрес, может изменить данные. Для реального рабочего использования добавьте вход по паролю или ограничьте доступ (VPN, reverse proxy с basic auth).

---

# Структура проекта

```
app/
  main.py          FastAPI: API и HTML-интерфейс
  db.py            SQLite/PostgreSQL-адаптер, схема, сводный запрос
  config.py        DATABASE_URL, имена команды, PYROLYSIS_SEED
  csv_import.py    импорт CSV
  excel_export.py  экспорт .xlsx
  static/          index.html, app.js, style.css
data/pyrolysis.db  только локальный SQLite (в репозиторий не попадает)
Dockerfile         образ для Render/Koyeb
render.yaml        Blueprint для Render
requirements.txt   зависимости, включая psycopg[binary]
пример_результатов.csv
tests/smoke_test.py
```
