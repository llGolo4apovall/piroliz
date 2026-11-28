"""Экспорт сводной таблицы и справочников в Excel (.xlsx)."""

from __future__ import annotations

import io
from datetime import datetime
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from .db import SUMMARY_SQL, build_result_filters, get_conn

SUMMARY_COLUMNS: list[tuple[str, str, str]] = [
    ("result_id", "ID расчёта", "int"),
    ("run_code", "Код запуска", "text"),
    ("author", "Автор", "text"),
    ("started_at", "Дата запуска", "text"),
    ("run_status", "Статус", "text"),
    ("feedstock", "Сырьё", "text"),
    ("feedstock_type", "Тип сырья", "text"),
    ("parameters", "Режим", "text"),
    ("temperature_c", "Температура, °C", "num"),
    ("heating_rate_c_min", "Скорость нагрева, °C/мин", "num"),
    ("residence_time_min", "Время выдержки, мин", "num"),
    ("carrier_gas", "Газ-носитель", "text"),
    ("gas_flow_ml_min", "Расход газа, мл/мин", "num"),
    ("particle_size_mm", "Размер частиц, мм", "num"),
    ("char_yield_pct", "Выход твёрдого, %", "pct"),
    ("bio_oil_yield_pct", "Выход био-масла, %", "pct"),
    ("gas_yield_pct", "Выход газа, %", "pct"),
    ("hhv_mj_kg", "Теплотворность, МДж/кг", "num"),
    ("conversion_pct", "Конверсия, %", "pct"),
    ("notes", "Примечание", "text"),
]

TABLE_SHEETS = [
    ("Сырье", "SELECT id, name, feedstock_type, origin, moisture_pct, ash_pct, volatile_pct, "
              "fixed_carbon_pct, notes, created_at FROM feedstocks",
     ["id", "name", "feedstock_type", "origin", "moisture_pct", "ash_pct", "volatile_pct",
      "fixed_carbon_pct", "notes", "created_at"],
     ["ID", "Название", "Тип", "Происхождение", "Влага, %", "Зола, %", "Летучие, %",
      "Фикс. углерод, %", "Примечание", "Создано"]),
    ("Параметры процесса", "SELECT id, name, temperature_c, heating_rate_c_min, "
                           "residence_time_min, carrier_gas, gas_flow_ml_min, particle_size_mm, "
                           "notes, created_at FROM process_parameters",
     ["id", "name", "temperature_c", "heating_rate_c_min", "residence_time_min", "carrier_gas",
      "gas_flow_ml_min", "particle_size_mm", "notes", "created_at"],
     ["ID", "Режим", "Температура, °C", "Нагрев, °C/мин", "Выдержка, мин", "Газ-носитель",
      "Расход, мл/мин", "Частицы, мм", "Примечание", "Создано"]),
    ("Журнал запусков", "SELECT id, run_code, author, started_at, finished_at, status, "
                        "description, created_at FROM run_log",
     ["id", "run_code", "author", "started_at", "finished_at", "status", "description", "created_at"],
     ["ID", "Код запуска", "Автор", "Начало", "Окончание", "Статус", "Описание", "Создано"]),
]

HEADER_FILL = PatternFill("solid", fgColor="12303A")
HEADER_FONT = Font(color="FFFFFF", bold=True)


def _write_sheet(ws: Any, rows: list[Any], keys: list[str], labels: list[str], kinds: list[str] | None = None) -> None:
    ws.append(labels)
    for cell in ws[1]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(vertical="center")
    ws.row_dimensions[1].height = 28

    kinds = kinds or ["text"] * len(keys)
    for row in rows:
        ws.append([row[k] for k in keys])

    for index, kind in enumerate(kinds, start=1):
        letter = get_column_letter(index)
        longest = len(str(labels[index - 1]))
        for cell in ws[letter]:
            value = str(cell.value) if cell.value is not None else ""
            longest = max(longest, min(len(value), 45))
            if cell.row > 1 and kind in ("num", "pct") and isinstance(cell.value, (int, float)):
                cell.number_format = "0.0" if kind == "num" else '0.0"%"'
        ws.column_dimensions[letter].width = min(max(longest + 3, 12), 46)

    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions


def build_excel(filters: dict[str, Any]) -> io.BytesIO:
    where, values = build_result_filters(**filters)
    with get_conn() as conn:
        summary = [dict(row) for row in conn.execute(SUMMARY_SQL + where + " ORDER BY run.started_at DESC", values)]
        extra = {name: [dict(row) for row in conn.execute(sql)] for name, sql, _, _ in TABLE_SHEETS}

    wb = Workbook()
    ws = wb.active
    ws.title = "Сводка"
    _write_sheet(
        ws,
        summary,
        [col[0] for col in SUMMARY_COLUMNS],
        [col[1] for col in SUMMARY_COLUMNS],
        [col[2] for col in SUMMARY_COLUMNS],
    )

    for name, _, keys, labels in TABLE_SHEETS:
        _write_sheet(wb.create_sheet(name), extra[name], keys, labels)

    info = wb.create_sheet("О фильтре")
    info.append(["Параметр", "Значение"])
    for cell in info[1]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
    info_rows = [
        ("Дата выгрузки", datetime.now().strftime("%Y-%m-%d %H:%M:%S")),
        ("Строк в сводке", len(summary)),
    ] + [(label, str(filters.get(key) or "—")) for key, label in [
        ("temp_min", "Температура от, °C"),
        ("temp_max", "Температура до, °C"),
        ("author", "Автор"),
        ("feedstock_id", "ID сырья"),
        ("date_from", "Дата от"),
        ("date_to", "Дата до"),
        ("status", "Статус"),
    ]]
    for row in info_rows:
        info.append(list(row))
    info.column_dimensions["A"].width = 26
    info.column_dimensions["B"].width = 40

    stream = io.BytesIO()
    wb.save(stream)
    stream.seek(0)
    return stream
