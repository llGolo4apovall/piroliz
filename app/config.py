"""Конфигурация приложения моделирования пиролиза.

Локально без переменных окружения используется SQLite (data/pyrolysis.db).
В облаке задайте DATABASE_URL — тогда приложение подключается к PostgreSQL
(Neon / Supabase / любая другая совместимая база) и данные сохраняются
между перезапусками сервера.
"""

import json
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("PYROLYSIS_DATA_DIR", BASE_DIR / "data"))
DB_PATH = Path(os.getenv("PYROLYSIS_DB", DATA_DIR / "pyrolysis.db"))

DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
USE_POSTGRES = DATABASE_URL.lower().startswith(("postgres://", "postgresql://"))

# Имена четырёх участников команды хранятся здесь. В облаке их можно
# переопределить переменной окружения TEAM_MEMBERS (JSON-массив строк).
DEFAULT_TEAM_MEMBERS = [
    "Егор Андреевских",
    "Елизавета Голощапова",
    "Семен Казанцев",
    "Алмаз Бекимов",
]
_team_override = os.getenv("TEAM_MEMBERS", "").strip()
if _team_override:
    TEAM_MEMBERS = json.loads(_team_override)
else:
    TEAM_MEMBERS = DEFAULT_TEAM_MEMBERS

# Демонстрационные данные по умолчанию выключены. Чтобы записать примеры
# в пустую базу, задайте PYROLYSIS_SEED=1.
SEED_DEMO = os.getenv("PYROLYSIS_SEED", "0") == "1"
