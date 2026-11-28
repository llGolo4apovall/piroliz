"""Хранилище: SQLite локально или PostgreSQL в облаке (DATABASE_URL).

4 связанные таблицы, общий сводный запрос и необязательные демо-данные.
"""

from __future__ import annotations

import re
import sqlite3
from contextlib import contextmanager
from typing import Any, Iterator, Sequence

from .config import DATABASE_URL, DB_PATH, SEED_DEMO, TEAM_MEMBERS, USE_POSTGRES


def _schema(pg: bool) -> str:
    """Одна схема для двух диалектов: отличия только в типах и NOW()."""
    id_def = "SERIAL PRIMARY KEY" if pg else "INTEGER PRIMARY KEY AUTOINCREMENT"
    now = "CURRENT_TIMESTAMP" if pg else "(datetime('now'))"
    real = "DOUBLE PRECISION" if pg else "REAL"
    ts = "TIMESTAMP" if pg else "TEXT"
    pragma = "" if pg else "PRAGMA foreign_keys = ON;\n"
    return pragma + f"""
CREATE TABLE IF NOT EXISTS feedstocks (
    id {id_def},
    name TEXT NOT NULL UNIQUE,
    feedstock_type TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT '',
    moisture_pct {real} NOT NULL DEFAULT 0,
    ash_pct {real} NOT NULL DEFAULT 0,
    volatile_pct {real} NOT NULL DEFAULT 0,
    fixed_carbon_pct {real} NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at {ts} NOT NULL DEFAULT {now}
);

CREATE TABLE IF NOT EXISTS process_parameters (
    id {id_def},
    name TEXT NOT NULL UNIQUE,
    temperature_c {real} NOT NULL,
    heating_rate_c_min {real} NOT NULL DEFAULT 0,
    residence_time_min {real} NOT NULL DEFAULT 0,
    carrier_gas TEXT NOT NULL DEFAULT 'N2',
    gas_flow_ml_min {real} NOT NULL DEFAULT 0,
    particle_size_mm {real} NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at {ts} NOT NULL DEFAULT {now}
);

CREATE TABLE IF NOT EXISTS run_log (
    id {id_def},
    run_code TEXT NOT NULL UNIQUE,
    author TEXT NOT NULL,
    started_at {ts} NOT NULL DEFAULT {now},
    finished_at {ts},
    status TEXT NOT NULL DEFAULT 'completed',
    description TEXT NOT NULL DEFAULT '',
    created_at {ts} NOT NULL DEFAULT {now}
);

CREATE TABLE IF NOT EXISTS calculation_results (
    id {id_def},
    run_id INTEGER NOT NULL REFERENCES run_log(id) ON DELETE CASCADE,
    feedstock_id INTEGER NOT NULL REFERENCES feedstocks(id) ON DELETE RESTRICT,
    parameters_id INTEGER NOT NULL REFERENCES process_parameters(id) ON DELETE RESTRICT,
    char_yield_pct {real} NOT NULL DEFAULT 0,
    bio_oil_yield_pct {real} NOT NULL DEFAULT 0,
    gas_yield_pct {real} NOT NULL DEFAULT 0,
    hhv_mj_kg {real},
    conversion_pct {real},
    notes TEXT NOT NULL DEFAULT '',
    created_at {ts} NOT NULL DEFAULT {now}
);

CREATE INDEX IF NOT EXISTS idx_results_run ON calculation_results(run_id);
CREATE INDEX IF NOT EXISTS idx_results_feedstock ON calculation_results(feedstock_id);
CREATE INDEX IF NOT EXISTS idx_results_parameters ON calculation_results(parameters_id);
CREATE INDEX IF NOT EXISTS idx_runs_author ON run_log(author);
CREATE INDEX IF NOT EXISTS idx_params_temperature ON process_parameters(temperature_c);
"""


# Сводный запрос, используемый и для фильтрации, и для экспорта.
SUMMARY_SQL = """
SELECT
    r.id AS result_id,
    run.run_code,
    run.author,
    run.started_at,
    run.status AS run_status,
    run.description AS run_description,
    f.id AS feedstock_id,
    f.name AS feedstock,
    f.feedstock_type,
    p.id AS parameters_id,
    p.name AS parameters,
    p.temperature_c,
    p.heating_rate_c_min,
    p.residence_time_min,
    p.carrier_gas,
    p.gas_flow_ml_min,
    p.particle_size_mm,
    r.char_yield_pct,
    r.bio_oil_yield_pct,
    r.gas_yield_pct,
    r.hhv_mj_kg,
    r.conversion_pct,
    r.notes,
    r.created_at
FROM calculation_results r
JOIN run_log run ON run.id = r.run_id
JOIN feedstocks f ON f.id = r.feedstock_id
JOIN process_parameters p ON p.id = r.parameters_id
"""


def _adapt(sql: str, pg: bool) -> str:
    """Привести SQL SQLite к синтаксису PostgreSQL."""
    if not pg:
        return sql
    adapted = sql.replace("datetime('now')", "CURRENT_TIMESTAMP")
    return adapted.replace("?", "%s")


class _Cursor:
    """Тонкая обёртка, чтобы lastrowid работал и в SQLite, и в PostgreSQL."""

    def __init__(self, raw: Any, pg: bool, returns_id: bool = False) -> None:
        self._raw = raw
        self._pg = pg
        self._returns_id = returns_id
        self._lastrowid: int | None = None

    def fetchone(self) -> Any:
        return self._raw.fetchone()

    def fetchall(self) -> list[Any]:
        return self._raw.fetchall()

    def __iter__(self) -> Any:
        return iter(self._raw)

    @property
    def rowcount(self) -> int:
        return self._raw.rowcount

    @property
    def lastrowid(self) -> int | None:
        if self._lastrowid is not None:
            return self._lastrowid
        if not self._pg:
            self._lastrowid = self._raw.lastrowid
        elif self._returns_id:
            row = self._raw.fetchone()
            if row is not None:
                self._lastrowid = row[0] if isinstance(row, (tuple, list)) else next(iter(row.values()))
        return self._lastrowid


class _Conn:
    def __init__(self, raw: Any, pg: bool) -> None:
        self.raw = raw
        self.pg = pg

    def execute(self, sql: str, params: Sequence[Any] = ()) -> _Cursor:
        adapted = _adapt(sql, self.pg)
        returns_id = (
            self.pg
            and adapted.lstrip().upper().startswith("INSERT")
            and "RETURNING" not in adapted.upper()
        )
        if returns_id:
            adapted += " RETURNING id"
        cursor = self.raw.cursor()
        if self.pg:
            cursor.execute(adapted, tuple(params) if params else None)
        else:
            # sqlite3 не принимает None в качестве параметров.
            cursor.execute(adapted, tuple(params))
        return _Cursor(cursor, self.pg, returns_id)

    def executemany(self, sql: str, rows: Sequence[Sequence[Any]]) -> _Cursor:
        cursor = self.raw.cursor()
        cursor.executemany(_adapt(sql, self.pg), rows)
        return _Cursor(cursor, self.pg)

    def executescript(self, script: str) -> None:
        if self.pg:
            # psycopg3 разрешает несколько операторов в одном execute без параметров.
            self.raw.execute(script)
        else:
            self.raw.executescript(script)

    def commit(self) -> None:
        self.raw.commit()

    def rollback(self) -> None:
        self.raw.rollback()

    def close(self) -> None:
        self.raw.close()


def is_unique_error(exc: Exception) -> bool:
    """Различаем нарушение UNIQUE в SQLite и PostgreSQL."""
    if isinstance(exc, sqlite3.IntegrityError):
        return True
    try:
        from psycopg import errors
        return isinstance(exc, errors.UniqueViolation)
    except ImportError:
        return False


def _pg_dsn() -> str:
    # Render/Neon часто выдают postgres://, psycopg ожидает postgresql://.
    return re.sub(r"^postgres://", "postgresql://", DATABASE_URL)


@contextmanager
def get_conn() -> Iterator[_Conn]:
    """Соединение на запрос: подходит и для локальной сети, и для облака."""
    if USE_POSTGRES:
        import psycopg
        from psycopg.rows import dict_row

        # prepare_threshold=None — совместимость с пулерами Supabase/Neon.
        raw = psycopg.connect(_pg_dsn(), row_factory=dict_row, prepare_threshold=None)
    else:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        raw = sqlite3.connect(DB_PATH, timeout=15, check_same_thread=False)
        raw.row_factory = sqlite3.Row
        raw.execute("PRAGMA foreign_keys = ON")
        raw.execute("PRAGMA busy_timeout = 15000")

    conn = _Conn(raw, USE_POSTGRES)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(_schema(USE_POSTGRES))
        if SEED_DEMO and conn.execute("SELECT COUNT(*) AS n FROM run_log").fetchone()["n"] == 0:
            _seed_demo(conn)


def _member(index: int) -> str:
    return TEAM_MEMBERS[index % len(TEAM_MEMBERS)]


def _seed_demo(conn: _Conn) -> None:
    """Примеры записей включаются только при PYROLYSIS_SEED=1."""
    feedstocks = [
        ("Щепа сосновая", "древесина", "Карелия", 8.5, 0.6, 76.0, 14.9, "Фракция 2–5 мм"),
        ("Солома пшеничная", "сельхозотходы", "Ростовская обл.", 10.2, 4.1, 68.5, 17.2, ""),
        ("Торф низинный", "торф", "Тверская обл.", 12.0, 9.5, 55.0, 23.5, "Высушен до постоянной массы"),
        ("Скважинный шлам", "нефтеотходы", "Татарстан", 2.4, 18.0, 42.0, 37.6, "Предварительная дегидратация"),
    ]
    conn.executemany(
        """INSERT INTO feedstocks
           (name, feedstock_type, origin, moisture_pct, ash_pct, volatile_pct, fixed_carbon_pct, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        feedstocks,
    )

    params = [
        ("Режим 350C", 350, 10, 30, "N2", 100, 2.0, "Мягкий пиролиз"),
        ("Режим 450C", 450, 10, 30, "N2", 100, 2.0, "Оптимум по био-маслу"),
        ("Режим 550C", 550, 15, 20, "N2", 150, 1.0, ""),
        ("Режим 650C", 650, 20, 15, "CO2", 200, 0.5, "Усиленный газовыход"),
        ("Быстрый 500C", 500, 100, 5, "N2", 300, 0.25, "Fast pyrolysis"),
    ]
    conn.executemany(
        """INSERT INTO process_parameters
           (name, temperature_c, heating_rate_c_min, residence_time_min, carrier_gas,
            gas_flow_ml_min, particle_size_mm, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        params,
    )

    runs = [
        ("RUN-001", _member(0), "2026-11-02 10:15:00", "completed", "Калибровка реактора"),
        ("RUN-002", _member(1), "2026-11-03 12:40:00", "completed", "Повтор RUN-001"),
        ("RUN-003", _member(2), "2026-11-05 09:05:00", "completed", "Торф, низкая температура"),
        ("RUN-004", _member(3), "2026-11-07 15:30:00", "completed", "Сравнение режимов"),
        ("RUN-005", _member(0), "2026-11-10 11:00:00", "completed", "Быстрый пиролиз"),
        ("RUN-006", _member(1), "2026-11-12 14:20:00", "in_progress", "Повтор с CO2"),
    ]
    conn.executemany(
        """INSERT INTO run_log (run_code, author, started_at, status, description)
           VALUES (?, ?, ?, ?, ?)""",
        runs,
    )

    results = [
        (1, 1, 1, 32.4, 41.2, 18.1, 21.3, 78.5, "Выход био-масла выше ожидания"),
        (2, 1, 2, 24.8, 47.6, 20.3, 23.1, 83.0, ""),
        (3, 2, 2, 28.1, 39.4, 22.0, 19.7, 76.2, "Зольность влияет на выход"),
        (4, 3, 3, 41.5, 26.8, 19.4, 17.2, 69.8, ""),
        (5, 4, 4, 18.9, 20.5, 48.7, 28.4, 91.3, "Газовый режим"),
        (6, 1, 5, 15.2, 60.1, 17.4, 24.8, 88.6, "Лучший выход жидкой фракции"),
    ]
    conn.executemany(
        """INSERT INTO calculation_results
           (run_id, feedstock_id, parameters_id, char_yield_pct, bio_oil_yield_pct,
            gas_yield_pct, hhv_mj_kg, conversion_pct, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        results,
    )


def build_result_filters(
    temp_min: float | None = None,
    temp_max: float | None = None,
    author: str | None = None,
    feedstock_id: int | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    status: str | None = None,
) -> tuple[str, list[object]]:
    clauses: list[str] = []
    values: list[object] = []
    if temp_min is not None:
        clauses.append("p.temperature_c >= ?")
        values.append(temp_min)
    if temp_max is not None:
        clauses.append("p.temperature_c <= ?")
        values.append(temp_max)
    if author:
        clauses.append("run.author = ?")
        values.append(author)
    if feedstock_id is not None:
        clauses.append("f.id = ?")
        values.append(feedstock_id)
    # Сравнение ISO-строк работает и в SQLite, и в PostgreSQL.
    if date_from:
        clauses.append("run.started_at >= ?")
        values.append(f"{date_from} 00:00:00")
    if date_to:
        clauses.append("run.started_at <= ?")
        values.append(f"{date_to} 23:59:59")
    if status:
        clauses.append("run.status = ?")
        values.append(status)
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    return where, values
