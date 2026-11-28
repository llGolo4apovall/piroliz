"""FastAPI-приложение «Лаборатория пиролиза»: API + веб-интерфейс."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import DB_PATH, TEAM_MEMBERS, USE_POSTGRES
from .csv_import import import_csv, template_csv
from .db import SUMMARY_SQL, build_result_filters, get_conn, init_db, is_unique_error
from .excel_export import build_excel

STATIC_DIR = __import__("pathlib").Path(__file__).resolve().parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(title="Лаборатория пиролиза", version="1.0.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


class FeedstockIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    feedstock_type: str = ""
    origin: str = ""
    moisture_pct: float = 0
    ash_pct: float = 0
    volatile_pct: float = 0
    fixed_carbon_pct: float = 0
    notes: str = ""


class ParametersIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    temperature_c: float = Field(ge=0, le=3000)
    heating_rate_c_min: float = 0
    residence_time_min: float = 0
    carrier_gas: str = "N2"
    gas_flow_ml_min: float = 0
    particle_size_mm: float = 0
    notes: str = ""


class RunIn(BaseModel):
    run_code: str = Field(min_length=1, max_length=100)
    author: str
    started_at: str | None = None
    status: str = "completed"
    description: str = ""


class ResultIn(BaseModel):
    run_id: int
    feedstock_id: int
    parameters_id: int
    char_yield_pct: float = 0
    bio_oil_yield_pct: float = 0
    gas_yield_pct: float = 0
    hhv_mj_kg: float | None = None
    conversion_pct: float | None = None
    notes: str = ""


def _as_dict(row: Any) -> dict[str, Any]:
    return dict(row)


def _author_or_400(author: str) -> str:
    for member in TEAM_MEMBERS:
        if author.strip().casefold() == member.casefold():
            return member
    raise HTTPException(
        status_code=400,
        detail=f"Автор должен быть одним из участников команды: {', '.join(TEAM_MEMBERS)}",
    )


@app.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "backend": "postgresql" if USE_POSTGRES else "sqlite",
        "database": "PostgreSQL (DATABASE_URL)" if USE_POSTGRES else str(DB_PATH),
    }


@app.get("/health", include_in_schema=False)
def health_alias() -> dict[str, str]:
    """Короткий адрес для мониторинга и проверки доступности сервера."""
    return health()


@app.get("/favicon.ico", include_in_schema=False)
def favicon() -> Response:
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
           '<rect width="64" height="64" rx="14" fill="#ff9d4d"/>'
           '<text x="32" y="43" font-size="34" font-family="Arial" font-weight="bold" '
           'text-anchor="middle" fill="#15242a">Py</text></svg>')
    return Response(content=svg, media_type="image/svg+xml")


@app.get("/api/team")
def team() -> dict[str, list[str]]:
    return {"members": TEAM_MEMBERS}


@app.get("/api/feedstocks")
def list_feedstocks() -> list[dict[str, Any]]:
    with get_conn() as conn:
        return [_as_dict(r) for r in conn.execute("SELECT * FROM feedstocks ORDER BY name")]


@app.post("/api/feedstocks", status_code=201)
def create_feedstock(item: FeedstockIn) -> dict[str, Any]:
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM feedstocks WHERE name = ?", (item.name,)).fetchone():
            raise HTTPException(status_code=409, detail="Сырьё с таким названием уже есть")
        try:
            cursor = conn.execute(
                """INSERT INTO feedstocks
                   (name, feedstock_type, origin, moisture_pct, ash_pct, volatile_pct,
                    fixed_carbon_pct, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (item.name, item.feedstock_type, item.origin, item.moisture_pct, item.ash_pct,
                 item.volatile_pct, item.fixed_carbon_pct, item.notes),
            )
        except Exception as exc:
            if is_unique_error(exc):
                raise HTTPException(409, "Сырьё с таким названием уже есть") from exc
            raise
        return _as_dict(conn.execute("SELECT * FROM feedstocks WHERE id = ?", (cursor.lastrowid,)).fetchone())


@app.put("/api/feedstocks/{item_id}")
def update_feedstock(item_id: int, item: FeedstockIn) -> dict[str, Any]:
    with get_conn() as conn:
        if not conn.execute("SELECT 1 FROM feedstocks WHERE id = ?", (item_id,)).fetchone():
            raise HTTPException(404, "Сырьё не найдено")
        try:
            conn.execute(
                """UPDATE feedstocks SET name=?, feedstock_type=?, origin=?, moisture_pct=?,
                   ash_pct=?, volatile_pct=?, fixed_carbon_pct=?, notes=? WHERE id=?""",
                (item.name, item.feedstock_type, item.origin, item.moisture_pct, item.ash_pct,
                 item.volatile_pct, item.fixed_carbon_pct, item.notes, item_id),
            )
        except Exception as exc:
            if is_unique_error(exc):
                raise HTTPException(409, "Сырьё с таким названием уже есть") from exc
            raise
        return _as_dict(conn.execute("SELECT * FROM feedstocks WHERE id = ?", (item_id,)).fetchone())


@app.delete("/api/feedstocks/{item_id}")
def delete_feedstock(item_id: int) -> dict[str, str]:
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM calculation_results WHERE feedstock_id = ?", (item_id,)).fetchone():
            raise HTTPException(409, "Сырьё используется в результатах — сначала удалите расчёты")
        conn.execute("DELETE FROM feedstocks WHERE id = ?", (item_id,))
    return {"status": "deleted"}


@app.get("/api/parameters")
def list_parameters() -> list[dict[str, Any]]:
    with get_conn() as conn:
        return [_as_dict(r) for r in conn.execute("SELECT * FROM process_parameters ORDER BY temperature_c, name")]


@app.post("/api/parameters", status_code=201)
def create_parameters(item: ParametersIn) -> dict[str, Any]:
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM process_parameters WHERE name = ?", (item.name,)).fetchone():
            raise HTTPException(409, "Режим с таким названием уже есть")
        try:
            cursor = conn.execute(
                """INSERT INTO process_parameters
                   (name, temperature_c, heating_rate_c_min, residence_time_min, carrier_gas,
                    gas_flow_ml_min, particle_size_mm, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (item.name, item.temperature_c, item.heating_rate_c_min, item.residence_time_min,
                 item.carrier_gas, item.gas_flow_ml_min, item.particle_size_mm, item.notes),
            )
        except Exception as exc:
            if is_unique_error(exc):
                raise HTTPException(409, "Режим с таким названием уже есть") from exc
            raise
        return _as_dict(conn.execute("SELECT * FROM process_parameters WHERE id = ?", (cursor.lastrowid,)).fetchone())


@app.put("/api/parameters/{item_id}")
def update_parameters(item_id: int, item: ParametersIn) -> dict[str, Any]:
    with get_conn() as conn:
        if not conn.execute("SELECT 1 FROM process_parameters WHERE id = ?", (item_id,)).fetchone():
            raise HTTPException(404, "Режим не найден")
        try:
            conn.execute(
                """UPDATE process_parameters SET name=?, temperature_c=?, heating_rate_c_min=?,
                   residence_time_min=?, carrier_gas=?, gas_flow_ml_min=?, particle_size_mm=?,
                   notes=? WHERE id=?""",
                (item.name, item.temperature_c, item.heating_rate_c_min, item.residence_time_min,
                 item.carrier_gas, item.gas_flow_ml_min, item.particle_size_mm, item.notes, item_id),
            )
        except Exception as exc:
            if is_unique_error(exc):
                raise HTTPException(409, "Режим с таким названием уже есть") from exc
            raise
        return _as_dict(conn.execute("SELECT * FROM process_parameters WHERE id = ?", (item_id,)).fetchone())


@app.delete("/api/parameters/{item_id}")
def delete_parameters(item_id: int) -> dict[str, str]:
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM calculation_results WHERE parameters_id = ?", (item_id,)).fetchone():
            raise HTTPException(409, "Режим используется в результатах — сначала удалите расчёты")
        conn.execute("DELETE FROM process_parameters WHERE id = ?", (item_id,))
    return {"status": "deleted"}


@app.get("/api/runs")
def list_runs() -> list[dict[str, Any]]:
    with get_conn() as conn:
        return [_as_dict(r) for r in conn.execute(
            """SELECT run.*, (SELECT COUNT(*) FROM calculation_results r WHERE r.run_id = run.id) AS results_count
               FROM run_log run ORDER BY run.started_at DESC"""
        )]


@app.post("/api/runs", status_code=201)
def create_run(item: RunIn) -> dict[str, Any]:
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM run_log WHERE run_code = ?", (item.run_code,)).fetchone():
            raise HTTPException(409, "Запуск с таким кодом уже есть")
        try:
            cursor = conn.execute(
                """INSERT INTO run_log (run_code, author, started_at, status, description)
                   VALUES (?, ?, COALESCE(?, datetime('now')), ?, ?)""",
                (item.run_code, _author_or_400(item.author), item.started_at, item.status, item.description),
            )
        except Exception as exc:
            if is_unique_error(exc):
                raise HTTPException(409, "Запуск с таким кодом уже есть") from exc
            raise
        return _as_dict(conn.execute("SELECT * FROM run_log WHERE id = ?", (cursor.lastrowid,)).fetchone())


@app.delete("/api/runs/{item_id}")
def delete_run(item_id: int) -> dict[str, str]:
    with get_conn() as conn:
        conn.execute("DELETE FROM run_log WHERE id = ?", (item_id,))
    return {"status": "deleted"}


@app.get("/api/results")
def list_results(
    temp_min: float | None = None,
    temp_max: float | None = None,
    author: str | None = None,
    feedstock_id: int | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    status: str | None = None,
    limit: int = Query(1000, ge=1, le=10000),
) -> dict[str, Any]:
    where, values = build_result_filters(temp_min, temp_max, author, feedstock_id, date_from, date_to, status)
    with get_conn() as conn:
        rows = conn.execute(
            SUMMARY_SQL + where + " ORDER BY run.started_at DESC LIMIT ?", [*values, limit]
        ).fetchall()
        total = conn.execute(
            "SELECT COUNT(*) FROM calculation_results r JOIN run_log run ON run.id = r.run_id "
            "JOIN feedstocks f ON f.id = r.feedstock_id "
            "JOIN process_parameters p ON p.id = r.parameters_id" + where,
            values,
        ).fetchone()[0]
    return {"items": [_as_dict(r) for r in rows], "total": total}


@app.post("/api/results", status_code=201)
def create_result(item: ResultIn) -> dict[str, Any]:
    with get_conn() as conn:
        for table, row_id, label in (
            ("run_log", item.run_id, "запуск"),
            ("feedstocks", item.feedstock_id, "сырьё"),
            ("process_parameters", item.parameters_id, "режим"),
        ):
            if not conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (row_id,)).fetchone():
                raise HTTPException(400, f"Указанный {label} не найден")
        cursor = conn.execute(
            """INSERT INTO calculation_results
               (run_id, feedstock_id, parameters_id, char_yield_pct, bio_oil_yield_pct,
                gas_yield_pct, hhv_mj_kg, conversion_pct, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (item.run_id, item.feedstock_id, item.parameters_id, item.char_yield_pct,
             item.bio_oil_yield_pct, item.gas_yield_pct, item.hhv_mj_kg, item.conversion_pct, item.notes),
        )
        return _as_dict(conn.execute("SELECT * FROM calculation_results WHERE id = ?", (cursor.lastrowid,)).fetchone())


@app.delete("/api/results/{item_id}")
def delete_result(item_id: int) -> dict[str, str]:
    with get_conn() as conn:
        conn.execute("DELETE FROM calculation_results WHERE id = ?", (item_id,))
    return {"status": "deleted"}


@app.get("/api/template/csv")
def csv_template() -> Response:
    return Response(
        content=template_csv(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="pyrolysis_template.csv"'},
    )


@app.post("/api/import/csv")
async def csv_upload(file: UploadFile = File(...)) -> dict[str, Any]:
    if not file.filename or not file.filename.lower().endswith(".csv"):
        raise HTTPException(400, "Нужен файл с расширением .csv")
    raw = await file.read()
    try:
        return import_csv(raw)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/export/excel")
def export_excel(
    temp_min: float | None = None,
    temp_max: float | None = None,
    author: str | None = None,
    feedstock_id: int | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    status: str | None = None,
) -> StreamingResponse:
    filters = {
        "temp_min": temp_min, "temp_max": temp_max, "author": author,
        "feedstock_id": feedstock_id, "date_from": date_from, "date_to": date_to,
        "status": status,
    }
    stream = build_excel(filters)
    return StreamingResponse(
        stream,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="pyrolysis_summary.xlsx"'},
    )
