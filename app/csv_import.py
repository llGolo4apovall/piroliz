"""Импорт CSV с результатами расчётов и шаблон для загрузки."""

from __future__ import annotations

import csv
import io
import re
import uuid
from datetime import datetime
from typing import Any

from .config import TEAM_MEMBERS
from .db import get_conn

# Канонические列名 шаблона (английские) плюс часто используемые русские заголовки.
COLUMNS = [
    "run_code", "author", "started_at", "status", "description",
    "feedstock", "feedstock_type", "origin",
    "moisture_pct", "ash_pct", "volatile_pct", "fixed_carbon_pct",
    "parameters", "temperature_c", "heating_rate_c_min", "residence_time_min",
    "carrier_gas", "gas_flow_ml_min", "particle_size_mm",
    "char_yield_pct", "bio_oil_yield_pct", "gas_yield_pct",
    "hhv_mj_kg", "conversion_pct", "notes",
]

EXACT_ALIASES = {
    "code": "run_code", "run": "run_code", "runid": "run_code", "запуск": "run_code",
    "автор": "author", "author": "author", "исполнитель": "author",
    "дата": "started_at", "датазапуска": "started_at", "startedat": "started_at",
    "статус": "status", "status": "status",
    "описание": "description", "description": "description",
    "сырье": "feedstock", "feedstockname": "feedstock", "материал": "feedstock",
    "типсырья": "feedstock_type", "тип": "feedstock_type", "видсырья": "feedstock_type",
    "происхождение": "origin", "регион": "origin",
    "влага": "moisture_pct", "влажность": "moisture_pct",
    "зольность": "ash_pct", "зола": "ash_pct",
    "летучие": "volatile_pct", "летучиевещества": "volatile_pct",
    "фиксированныйуглерод": "fixed_carbon_pct", "углерод": "fixed_carbon_pct",
    "режим": "parameters", "параметры": "parameters", "параметрыпроцесса": "parameters",
    "температура": "temperature_c", "температурапроцесса": "temperature_c",
    "скоростьнагрева": "heating_rate_c_min", "нагрев": "heating_rate_c_min",
    "времявыдержки": "residence_time_min", "выдержка": "residence_time_min",
    "газноситель": "carrier_gas", "атмосфера": "carrier_gas", "carriergas": "carrier_gas",
    "расходгаза": "gas_flow_ml_min", "потокгаза": "gas_flow_ml_min",
    "размерчастиц": "particle_size_mm", "фракция": "particle_size_mm",
    "выходтврдого": "char_yield_pct", "выходкокса": "char_yield_pct", "чар": "char_yield_pct",
    "выходжидкости": "bio_oil_yield_pct", "выходбиомасла": "bio_oil_yield_pct", "биомасло": "bio_oil_yield_pct",
    "выходгаза": "gas_yield_pct", "газ": "gas_yield_pct",
    "теплотворность": "hhv_mj_kg", "теплотворнаяспособность": "hhv_mj_kg",
    "конверсия": "conversion_pct", "степеньпревращения": "conversion_pct",
    "примечание": "notes", "заметки": "notes", "комментарий": "notes",
}


def _normalise(header: str) -> str:
    text = header.strip().lower().replace("ё", "е")
    text = re.sub(r"[^a-z0-9a-я]+", "", text)
    return text


def _canonical(header: str) -> str | None:
    key = _normalise(header)
    if key in COLUMNS:
        return key
    if key in EXACT_ALIASES:
        return EXACT_ALIASES[key]
    # Мягкое сопоставление заголовков вроде "Температура, °C" или "Выход био-масла, %".
    rules = [
        (("температур", "temp"), "temperature_c"),
        (("скорост", "нагрев", "heating"), "heating_rate_c_min"),
        (("выдерж", "residence"), "residence_time_min"),
        (("расход", "газ"), "gas_flow_ml_min"),
        (("размер", "частиц", "particle"), "particle_size_mm"),
        (("теплотвор", "hhv", "калор"), "hhv_mj_kg"),
        (("конверс", "превращ", "conversion"), "conversion_pct"),
        (("био", "масл", "жидк", "oil"), "bio_oil_yield_pct"),
        (("тверд", "кокс", "char"), "char_yield_pct"),
        (("выход", "газ"), "gas_yield_pct"),
        (("влаж", "влага"), "moisture_pct"),
        (("зол",), "ash_pct"),
        (("летуч",), "volatile_pct"),
        (("углерод", "carbon"), "fixed_carbon_pct"),
        (("сырь", "feedstock"), "feedstock"),
        (("режим", "параметр"), "parameters"),
        (("автор", "author"), "author"),
        (("код", "code"), "run_code"),
        (("дата", "запуск", "started"), "started_at"),
        (("статус", "status"), "status"),
        (("примеч", "замет", "note", "comment"), "notes"),
        (("описани", "description"), "description"),
    ]
    for needles, canonical in rules:
        if any(n in key for n in needles):
            return canonical
    return None


def template_csv() -> str:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(COLUMNS)
    writer.writerow([
        "RUN-101", TEAM_MEMBERS[0], "2026-11-20 10:00:00", "completed", "Опыт из CSV",
        "Щепа сосновая", "древесина", "Карелия",
        8.5, 0.6, 76.0, 14.9,
        "Режим 450C", 450, 10, 30, "N2", 100, 2.0,
        24.8, 47.6, 20.3, 23.1, 83.0, "Загружено из шаблона",
    ])
    return "\ufeff" + out.getvalue()


def _num(value: Any, default: float | None = 0.0) -> float | None:
    if value is None or str(value).strip() == "":
        return default
    text = str(value).strip().replace(",", ".").replace("%", "")
    try:
        return float(text)
    except ValueError:
        raise ValueError(f"не число: {value!r}")


def _text(value: Any, default: str = "") -> str:
    return "" if value is None else str(value).strip()


def _datetime(value: Any) -> str:
    text = _text(value)
    if not text:
        return datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    text = text.replace("T", " ").replace(".", "-") if re.match(r"^\d{2}\.\d{2}\.\d{4}", text) else text.replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M", "%d-%m-%Y"):
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    raise ValueError(f"не распознана дата: {value!r}")


def _author(value: str) -> str:
    raw = _text(value)
    for member in TEAM_MEMBERS:
        if raw.casefold() == member.casefold():
            return member
    if raw.isdigit() and 1 <= int(raw) <= len(TEAM_MEMBERS):
        return TEAM_MEMBERS[int(raw) - 1]
    raise ValueError(
        f"неизвестный автор {raw!r}. Допустимо: {', '.join(TEAM_MEMBERS)} или номер 1–4"
    )


def import_csv(raw: bytes) -> dict[str, Any]:
    """Создаёт записи в 4 таблицах из строк CSV; битые строки не прерывают импорт."""
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1251")

    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO(text), dialect)
    try:
        header = next(reader)
    except StopIteration:
        raise ValueError("CSV-файл пуст")

    mapping: dict[int, str] = {}
    seen: set[str] = set()
    for index, title in enumerate(header):
        canonical = _canonical(title)
        if canonical and canonical not in seen:
            mapping[index] = canonical
            seen.add(canonical)
    if "feedstock" not in seen or "temperature_c" not in seen:
        raise ValueError(
            "В CSV нужны колонки «Сырьё/feedstock» и «Температура/temperature_c». "
            "Скачайте шаблон через кнопку «Скачать шаблон CSV»."
        )

    inserted = 0
    runs_created = 0
    errors: list[str] = []

    with get_conn() as conn:
        for row_number, row in enumerate(reader, start=2):
            if not any(_text(cell) for cell in row):
                continue
            data: dict[str, str] = {
                canonical: _text(row[i]) if i < len(row) else ""
                for i, canonical in mapping.items()
            }
            try:
                feedstock = _text(data.get("feedstock"))
                temperature = _num(data.get("temperature_c"), None)
                if not feedstock:
                    raise ValueError("не указано сырьё")
                if temperature is None:
                    raise ValueError("не указана температура")

                params_name = _text(data.get("parameters")) or f"T={temperature:g} °C"
                run_code = _text(data.get("run_code")) or f"IMP-{uuid.uuid4().hex[:8]}"
                started_at = _datetime(data.get("started_at"))
                author_name = _author(data.get("author")) if _text(data.get("author")) else TEAM_MEMBERS[0]

                feedstock_id = _upsert_feedstock(conn, data, feedstock)
                parameters_id = _upsert_parameters(conn, data, params_name, temperature)

                run = conn.execute(
                    "SELECT id FROM run_log WHERE run_code = ?", (run_code,)
                ).fetchone()
                if run:
                    run_id = run["id"]
                else:
                    cursor = conn.execute(
                        """INSERT INTO run_log
                           (run_code, author, started_at, status, description)
                           VALUES (?, ?, ?, ?, ?)""",
                        (
                            run_code,
                            author_name,
                            started_at,
                            _text(data.get("status")) or "completed",
                            _text(data.get("description")),
                        ),
                    )
                    run_id = cursor.lastrowid
                    runs_created += 1

                conn.execute(
                    """INSERT INTO calculation_results
                       (run_id, feedstock_id, parameters_id, char_yield_pct,
                        bio_oil_yield_pct, gas_yield_pct, hhv_mj_kg, conversion_pct, notes)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        run_id,
                        feedstock_id,
                        parameters_id,
                        _num(data.get("char_yield_pct")),
                        _num(data.get("bio_oil_yield_pct")),
                        _num(data.get("gas_yield_pct")),
                        _num(data.get("hhv_mj_kg"), None),
                        _num(data.get("conversion_pct"), None),
                        _text(data.get("notes")),
                    ),
                )
                inserted += 1
            except Exception as exc:  # одна плохая строка не портит весь файл
                errors.append(f"Строка {row_number}: {exc}")

    return {
        "inserted": inserted,
        "runs_created": runs_created,
        "errors": errors,
        "total_rows": inserted + len(errors),
    }


def _upsert_feedstock(conn: Any, data: dict[str, str], name: str) -> int:
    row = conn.execute("SELECT id FROM feedstocks WHERE name = ?", (name,)).fetchone()
    if row:
        return row["id"]
    cursor = conn.execute(
        """INSERT INTO feedstocks
           (name, feedstock_type, origin, moisture_pct, ash_pct, volatile_pct, fixed_carbon_pct)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (
            name,
            _text(data.get("feedstock_type")),
            _text(data.get("origin")),
            _num(data.get("moisture_pct")),
            _num(data.get("ash_pct")),
            _num(data.get("volatile_pct")),
            _num(data.get("fixed_carbon_pct")),
        ),
    )
    return cursor.lastrowid


def _upsert_parameters(conn: Any, data: dict[str, str], name: str, temperature: float) -> int:
    row = conn.execute("SELECT id FROM process_parameters WHERE name = ?", (name,)).fetchone()
    if row:
        return row["id"]
    cursor = conn.execute(
        """INSERT INTO process_parameters
           (name, temperature_c, heating_rate_c_min, residence_time_min, carrier_gas,
            gas_flow_ml_min, particle_size_mm)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (
            name,
            temperature,
            _num(data.get("heating_rate_c_min")),
            _num(data.get("residence_time_min")),
            _text(data.get("carrier_gas")) or "N2",
            _num(data.get("gas_flow_ml_min")),
            _num(data.get("particle_size_mm")),
        ),
    )
    return cursor.lastrowid
