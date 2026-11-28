"use strict";

/* ============================================================
   1. ДВА КЛЮCHA SUPABASE — ВСТАВЬТЕ СВОИ ЗНАЧЕНИЯ ЗДЕСЬ
   Supabase → Project Settings → API:
     Project URL  → SUPABASE_URL
     anon public  → SUPABASE_ANON_KEY
   (в новых проектах может называться publishable key: sb_publishable_...)
   НЕ используйте service_role — он секретный и открывает доступ без RLS.
   ============================================================ */
const SUPABASE_URL = "https://jsbbkwcwuzorakpmjghk.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_usIzZmZe_zDwzJ8LLBJShA_l8odZKQH";

// Имена 4 участников команды. Демо-данных в приложении нет.
const TEAM_MEMBERS = [
  "Егор Андреевских",
  "Елизавета Голощапова",
  "Семен Казанцев",
  "Алмаз Бекимов",
];

const TITLES = {
  overview: ["Сводка", "Общая картина по расчётам команды"],
  results: ["Результаты расчётов", "Фильтруйте по температуре, автору, сырью и дате"],
  feedstocks: ["Сырьё", "Справочник материалов для моделирования"],
  parameters: ["Параметры процесса", "Режимы пиролиза и условия экспериментов"],
  runs: ["Журнал запусков", "Кто, когда и зачем запускал расчёт"],
  import: ["Импорт CSV", "Загрузка результатов из файла в общую базу"],
  export: ["Экспорт Excel", "Сводная таблица для отчёта команды"],
};

const $ = (id) => document.getElementById(id);

const state = {
  supabase: null,
  configured: false,
  feedstocks: [],
  parameters: [],
  runs: [],
  results: [], // уже соединённые строки: запуск + сырьё + режим + расчёт
  editingFeedstock: null,
  editingParameters: null,
  file: null,
};

/* ------------------------------------------------------------
   Утилиты
   ------------------------------------------------------------ */

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);
}

function num(value, digits = 1) {
  return value === null || value === undefined || value === "" ? "—" : Number(value).toFixed(digits);
}

function dt(value) {
  return value ? String(value).replace("T", " ").slice(0, 16) : "—";
}

function statusTag(status) {
  const cls = status === "completed" ? "" : status === "failed" ? "fail" : "warn";
  return `<span class="tag ${cls}">${esc(status)}</span>`;
}

let toastTimer;
function toast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, 4000);
}

function setBadge(text, kind = "") {
  const badge = $("connection-badge");
  badge.textContent = text;
  badge.className = "badge" + (kind ? " " + kind : "");
}

function switchSection(name) {
  document.querySelectorAll(".section").forEach((s) => s.classList.remove("active"));
  $("section-" + name).classList.add("active");
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.section === name));
  $("page-title").textContent = TITLES[name][0];
  $("page-subtitle").textContent = TITLES[name][1];
}

function fillSelect(el, items, valueKey, labelFn, placeholder = "") {
  if (!el) return;
  const previous = el.value;
  el.innerHTML = (placeholder ? `<option value="">${esc(placeholder)}</option>` : "") +
    items.map((item) => `<option value="${esc(item[valueKey])}">${esc(labelFn(item))}</option>`).join("");
  if (previous && [...el.options].some((o) => o.value === previous)) el.value = previous;
}

function populateSelects() {
  fillSelect($("f-author"), TEAM_MEMBERS.map((name) => ({ author: name })), "author", (x) => x.author, "Все авторы");
  fillSelect($("f-feedstock"), state.feedstocks, "id", (x) => x.name, "Всё сырьё");
  fillSelect($("run-author"), TEAM_MEMBERS.map((name) => ({ author: name })), "author", (x) => x.author);
  fillSelect($("result-run"), state.runs, "id", (x) => `${x.run_code} · ${x.author} · ${dt(x.started_at)}`);
  fillSelect($("result-feedstock"), state.feedstocks, "id", (x) => x.name);
  fillSelect($("result-parameters"), state.parameters, "id", (x) => `${x.name} (${num(x.temperature_c, 0)} °C)`);
  $("team-list").innerHTML = TEAM_MEMBERS.map((name) => `<li>${esc(name)}</li>`).join("");
}

function emptyTable(cols, message) {
  return `<thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody><tr class="empty-row"><td colspan="${cols.length}">${esc(message)}</td></tr></tbody>`;
}

/* ------------------------------------------------------------
   Supabase: подключение и запросы
   ------------------------------------------------------------ */

function keysConfigured() {
  const url = String(SUPABASE_URL || "").trim();
  const key = String(SUPABASE_ANON_KEY || "").trim();
  return url.startsWith("https://") && !/YOUR_PROJECT|example/i.test(url) &&
    key.length > 20 && !/YOUR_ANON|PASTE|example/i.test(key);
}

function errorMessage(error) {
  if (!error) return "Неизвестная ошибка Supabase";
  return [error.message, error.details, error.hint].filter(Boolean).join(" · ");
}

function check(result) {
  if (result.error) throw new Error(errorMessage(result.error));
  return result.data;
}

async function selectAll(table, orderField) {
  let query = state.supabase.from(table).select("*");
  if (orderField) query = query.order(orderField, { ascending: false });
  return check(await query);
}

async function insertRow(table, payload) {
  return check(await state.supabase.from(table).insert(payload).select().single());
}

async function updateRow(table, id, payload) {
  return check(await state.supabase.from(table).update(payload).eq("id", id).select().single());
}

async function deleteRow(table, id) {
  check(await state.supabase.from(table).delete().eq("id", id));
}

function joinRows(rawResults, runs, feedstocks, parameters) {
  const runById = new Map(runs.map((r) => [r.id, r]));
  const feedById = new Map(feedstocks.map((f) => [f.id, f]));
  const paramsById = new Map(parameters.map((p) => [p.id, p]));
  return rawResults.map((r) => {
    const run = runById.get(r.run_id) || {};
    const feed = feedById.get(r.feedstock_id) || {};
    const param = paramsById.get(r.parameters_id) || {};
    return {
      ...r,
      result_id: r.id,
      run_code: run.run_code || "—",
      author: run.author || "—",
      started_at: run.started_at || null,
      run_status: run.status || "—",
      run_description: run.description || "",
      feedstock: feed.name || "—",
      feedstock_type: feed.feedstock_type || "",
      parameters: param.name || "—",
      temperature_c: param.temperature_c ?? null,
      heating_rate_c_min: param.heating_rate_c_min ?? null,
      residence_time_min: param.residence_time_min ?? null,
      carrier_gas: param.carrier_gas || "",
      gas_flow_ml_min: param.gas_flow_ml_min ?? null,
      particle_size_mm: param.particle_size_mm ?? null,
    };
  });
}

async function refreshData() {
  if (!state.supabase) {
    renderAll();
    return;
  }
  const [feedstocks, parameters, runs, rawResults] = await Promise.all([
    selectAll("feedstocks", "name"),
    selectAll("process_parameters", "temperature_c"),
    selectAll("run_log", "started_at"),
    selectAll("calculation_results", "created_at"),
  ]);

  state.feedstocks = feedstocks;
  state.parameters = parameters;
  state.runs = runs.map((run) => ({
    ...run,
    results_count: rawResults.filter((r) => r.run_id === run.id).length,
  }));
  state.results = joinRows(rawResults, runs, feedstocks, parameters);
  renderAll();
  setBadge("● Supabase подключено");
}

/* ------------------------------------------------------------
   Отрисовка
   ------------------------------------------------------------ */

function renderKPIs() {
  const results = state.results;
  const avg = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const temps = results.map((r) => r.temperature_c).filter((v) => v !== null && v !== undefined);
  const oils = results.map((r) => r.bio_oil_yield_pct).filter((v) => v !== null && v !== undefined);
  const cards = [
    ["Расчётов в базе", results.length, `${state.feedstocks.length} видов сырья`],
    ["Запусков в журнале", state.runs.length, `${TEAM_MEMBERS.length} участника команды`],
    ["Средняя температура", num(avg(temps), 0) + " °C", "по всем расчётам"],
    ["Средний выход био-масла", num(avg(oils)) + " %", "жидкая фракция"],
  ];
  $("kpi-cards").innerHTML = cards.map(([label, value, note]) =>
    `<div class="card"><div class="card-label">${esc(label)}</div>
     <div class="card-value">${esc(value)}</div><div class="card-note">${esc(note)}</div></div>`).join("");
}

function renderRecentRuns() {
  const cols = ["Код", "Автор", "Дата запуска", "Статус", "Описание"];
  const rows = state.runs.slice(0, 5);
  $("recent-runs-table").innerHTML = rows.length
    ? `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
      rows.map((r) => `<tr><td>${esc(r.run_code)}</td><td>${esc(r.author)}</td>
        <td>${esc(dt(r.started_at))}</td><td>${statusTag(r.status)}</td>
        <td>${esc(r.description || "—")}</td></tr>`).join("") + "</tbody>"
    : emptyTable(cols, "Запусков пока нет — добавьте его в журнале");
}

function renderByTemperature() {
  const cols = ["Температура", "Расчётов", "Твёрдый, %", "Био-масло, %", "Газ, %"];
  const groups = {};
  state.results.forEach((r) => {
    const key = num(r.temperature_c, 0) + " °C";
    (groups[key] ||= []).push(r);
  });
  const keys = Object.keys(groups).sort((a, b) => parseFloat(a) - parseFloat(b));
  const avg = (rows, field) => rows.reduce((sum, r) => sum + (Number(r[field]) || 0), 0) / rows.length;
  $("overview-by-temp").innerHTML = keys.length
    ? `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
      keys.map((key) => `<tr><td>${esc(key)}</td><td class="num">${groups[key].length}</td>
        <td class="num">${num(avg(groups[key], "char_yield_pct"))}</td>
        <td class="num">${num(avg(groups[key], "bio_oil_yield_pct"))}</td>
        <td class="num">${num(avg(groups[key], "gas_yield_pct"))}</td></tr>`).join("") + "</tbody>"
    : emptyTable(cols, "Нет данных");
}

function renderByAuthor() {
  const cols = ["Участник", "Расчётов", "Запусков", "Средняя T, °C"];
  const rows = TEAM_MEMBERS.map((author) => {
    const runs = state.runs.filter((r) => r.author === author).map((r) => r.id);
    const results = state.results.filter((r) => runs.includes(r.run_id));
    const avgT = results.length ? results.reduce((s, r) => s + Number(r.temperature_c || 0), 0) / results.length : 0;
    return [author, results.length, runs.length, results.length ? num(avgT, 0) : "—"];
  });
  $("overview-by-author").innerHTML =
    `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((r) => `<tr><td>${esc(r[0])}</td><td class="num">${r[1]}</td>
      <td class="num">${r[2]}</td><td class="num">${esc(r[3])}</td></tr>`).join("") + "</tbody>";
}

function renderResults(rows) {
  const cols = ["ID", "Запуск", "Автор", "Дата", "Сырьё", "Режим", "T, °C",
    "Твёрдый, %", "Био-масло, %", "Газ, %", "HHV", "Конверсия, %", "Статус", ""];
  $("results-count").textContent = `${rows.length} записей`;
  $("results-table").innerHTML = rows.length
    ? `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
      rows.map((r) => `<tr>
        <td>${r.result_id}</td><td>${esc(r.run_code)}</td><td>${esc(r.author)}</td>
        <td>${esc(dt(r.started_at))}</td><td>${esc(r.feedstock)}</td>
        <td>${esc(r.parameters)}</td><td class="num">${num(r.temperature_c, 0)}</td>
        <td class="num">${num(r.char_yield_pct)}</td><td class="num">${num(r.bio_oil_yield_pct)}</td>
        <td class="num">${num(r.gas_yield_pct)}</td><td class="num">${num(r.hhv_mj_kg)}</td>
        <td class="num">${num(r.conversion_pct)}</td><td>${statusTag(r.run_status)}</td>
        <td><div class="row-actions"><button class="btn danger" data-delete-result="${r.result_id}">✕</button></div></td>
      </tr>`).join("") + "</tbody>"
    : emptyTable(cols, "По выбранным условиям расчётов нет — измените фильтр или загрузите CSV");
}

function renderFeedstocks() {
  const cols = ["ID", "Название", "Тип", "Влага, %", "Зола, %", "Летучие, %", "C фикс., %", ""];
  $("feedstocks-count").textContent = `${state.feedstocks.length} записей`;
  $("feedstocks-table").innerHTML = state.feedstocks.length
    ? `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
      state.feedstocks.map((f) => `<tr>
        <td>${f.id}</td><td>${esc(f.name)}</td><td>${esc(f.feedstock_type || "—")}</td>
        <td class="num">${num(f.moisture_pct)}</td><td class="num">${num(f.ash_pct)}</td>
        <td class="num">${num(f.volatile_pct)}</td><td class="num">${num(f.fixed_carbon_pct)}</td>
        <td><div class="row-actions">
          <button class="btn" data-edit-feedstock="${f.id}">Изм.</button>
          <button class="btn danger" data-delete-feedstock="${f.id}">✕</button></div></td>
      </tr>`).join("") + "</tbody>"
    : emptyTable(cols, "Справочник пуст");
}

function renderParameters() {
  const cols = ["ID", "Режим", "T, °C", "Нагрев", "Выдержка", "Газ", "Частицы, мм", ""];
  $("parameters-count").textContent = `${state.parameters.length} записей`;
  $("parameters-table").innerHTML = state.parameters.length
    ? `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
      state.parameters.map((p) => `<tr>
        <td>${p.id}</td><td>${esc(p.name)}</td><td class="num">${num(p.temperature_c, 0)}</td>
        <td class="num">${num(p.heating_rate_c_min)}</td><td class="num">${num(p.residence_time_min)}</td>
        <td>${esc(p.carrier_gas)}</td><td class="num">${num(p.particle_size_mm, 2)}</td>
        <td><div class="row-actions">
          <button class="btn" data-edit-parameters="${p.id}">Изм.</button>
          <button class="btn danger" data-delete-parameters="${p.id}">✕</button></div></td>
      </tr>`).join("") + "</tbody>"
    : emptyTable(cols, "Режимов пока нет");
}

function renderRuns() {
  const cols = ["ID", "Код", "Автор", "Дата", "Статус", "Описание", "Расчётов", ""];
  $("runs-count").textContent = `${state.runs.length} записей`;
  $("runs-table").innerHTML = state.runs.length
    ? `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
      state.runs.map((r) => `<tr>
        <td>${r.id}</td><td>${esc(r.run_code)}</td><td>${esc(r.author)}</td>
        <td>${esc(dt(r.started_at))}</td><td>${statusTag(r.status)}</td>
        <td>${esc(r.description || "—")}</td><td class="num">${r.results_count}</td>
        <td><div class="row-actions"><button class="btn danger" data-delete-run="${r.id}">✕</button></div></td>
      </tr>`).join("") + "</tbody>"
    : emptyTable(cols, "Журнал пуст");
}

function renderExportSummary() {
  const q = filterQuery();
  const labels = {
    temp_min: "T от", temp_max: "T до", author: "Автор", feedstock_id: "Сырьё",
    date_from: "Дата от", date_to: "Дата до", status: "Статус",
  };
  const chips = Object.entries(q).map(([key, value]) => {
    let shown = value;
    if (key === "feedstock_id") {
      const f = state.feedstocks.find((x) => String(x.id) === value);
      shown = f ? f.name : value;
    }
    return `<span>${esc(labels[key] || key)}: <b>${esc(shown)}</b></span>`;
  });
  $("export-summary").innerHTML = chips.length ? chips.join("") : "<span>Без фильтров — все расчёты</span>";
}

function renderAll() {
  populateSelects();
  renderKPIs();
  renderRecentRuns();
  renderByTemperature();
  renderByAuthor();
  renderResults(filteredRows());
  renderFeedstocks();
  renderParameters();
  renderRuns();
  renderExportSummary();
}

/* ------------------------------------------------------------
   Фильтры (вычисляются в браузере, без запросов к серверу)
   ------------------------------------------------------------ */

function filterQuery() {
  const q = {};
  const pairs = {
    temp_min: "f-temp-min", temp_max: "f-temp-max", author: "f-author",
    feedstock_id: "f-feedstock", status: "f-status", date_from: "f-date-from", date_to: "f-date-to",
  };
  for (const [key, id] of Object.entries(pairs)) {
    const value = $(id).value.trim();
    if (value) q[key] = value;
  }
  return q;
}

function filteredRows() {
  const q = filterQuery();
  return state.results.filter((r) => {
    if (q.temp_min && Number(r.temperature_c) < Number(q.temp_min)) return false;
    if (q.temp_max && Number(r.temperature_c) > Number(q.temp_max)) return false;
    if (q.author && r.author !== q.author) return false;
    if (q.feedstock_id && String(r.feedstock_id) !== q.feedstock_id) return false;
    if (q.status && r.run_status !== q.status) return false;
    const day = String(r.started_at || "").slice(0, 10);
    if (q.date_from && day < q.date_from) return false;
    if (q.date_to && day > q.date_to) return false;
    return true;
  });
}

/* ------------------------------------------------------------
   Формы и CRUD в Supabase
   ------------------------------------------------------------ */

function formDataJson(form, numericFields = []) {
  const data = {};
  for (const [key, value] of new FormData(form).entries()) {
    data[key] = numericFields.includes(key)
      ? (value === "" ? null : Number(value))
      : String(value).trim();
  }
  return data;
}

async function savePayload(table, payload, id, onDone) {
  if (!state.supabase) {
    toast("Сначала вставьте URL и anon key Supabase в app.js", true);
    return;
  }
  try {
    if (id !== null && id !== undefined) await updateRow(table, id, payload);
    else await insertRow(table, payload);
    toast("Сохранено в Supabase");
    if (onDone) onDone();
    await refreshData();
  } catch (error) {
    toast(error.message, true);
  }
}

function resetFeedstockForm() {
  $("feedstock-form").reset();
  $("feedstock-form-title").textContent = "Новое сырьё";
  $("feedstock-cancel").hidden = true;
  state.editingFeedstock = null;
}

function resetParametersForm() {
  $("parameters-form").reset();
  $("parameters-form-title").textContent = "Новый режим";
  $("parameters-cancel").hidden = true;
  state.editingParameters = null;
}

const feedstockNumbers = ["moisture_pct", "ash_pct", "volatile_pct", "fixed_carbon_pct"];
const parameterNumbers = ["temperature_c", "heating_rate_c_min", "residence_time_min", "gas_flow_ml_min", "particle_size_mm"];
const resultNumbers = ["run_id", "feedstock_id", "parameters_id", "char_yield_pct",
  "bio_oil_yield_pct", "gas_yield_pct", "hhv_mj_kg", "conversion_pct"];

/* ------------------------------------------------------------
   CSV: шаблон, разбор и импорт
   ------------------------------------------------------------ */

const CSV_COLUMNS = [
  "run_code", "author", "started_at", "status", "description",
  "feedstock", "feedstock_type", "origin",
  "moisture_pct", "ash_pct", "volatile_pct", "fixed_carbon_pct",
  "parameters", "temperature_c", "heating_rate_c_min", "residence_time_min",
  "carrier_gas", "gas_flow_ml_min", "particle_size_mm",
  "char_yield_pct", "bio_oil_yield_pct", "gas_yield_pct",
  "hhv_mj_kg", "conversion_pct", "notes",
];

const CSV_ALIASES = {
  code: "run_code", run: "run_code", runid: "run_code", запуск: "run_code",
  автор: "author", author: "author", исполнитель: "author",
  дата: "started_at", датазапуска: "started_at", startedat: "started_at",
  статус: "status", status: "status",
  описание: "description", description: "description",
  сырье: "feedstock", feedstockname: "feedstock", материал: "feedstock",
  типсырья: "feedstock_type", тип: "feedstock_type", видсырья: "feedstock_type",
  происхождение: "origin", регион: "origin",
  влага: "moisture_pct", влажность: "moisture_pct",
  зольность: "ash_pct", зола: "ash_pct",
  летучие: "volatile_pct", летучиевещества: "volatile_pct",
  фиксированныйуглерод: "fixed_carbon_pct", углерод: "fixed_carbon_pct",
  режим: "parameters", параметры: "parameters", параметрыпроцесса: "parameters",
  температура: "temperature_c", температурапроцесса: "temperature_c",
  скоростьнагрева: "heating_rate_c_min", нагрев: "heating_rate_c_min",
  времявыдержки: "residence_time_min", выдержка: "residence_time_min",
  газноситель: "carrier_gas", атмосфера: "carrier_gas", carriergas: "carrier_gas",
  расходгаза: "gas_flow_ml_min", потокгаза: "gas_flow_ml_min",
  размерчастиц: "particle_size_mm", фракция: "particle_size_mm",
  выходтврдого: "char_yield_pct", выходкокса: "char_yield_pct", чар: "char_yield_pct",
  выходжидкости: "bio_oil_yield_pct", выходбиомасла: "bio_oil_yield_pct", биомасло: "bio_oil_yield_pct",
  выходгаза: "gas_yield_pct", газ: "gas_yield_pct",
  теплотворность: "hhv_mj_kg", теплотворнаяспособность: "hhv_mj_kg",
  конверсия: "conversion_pct", степеньпревращения: "conversion_pct",
  примечание: "notes", заметки: "notes", комментарий: "notes",
};

const CSV_RULES = [
  [["температур", "temp"], "temperature_c"],
  [["скорост", "нагрев", "heating"], "heating_rate_c_min"],
  [["выдерж", "residence"], "residence_time_min"],
  [["расход", "газ"], "gas_flow_ml_min"],
  [["размер", "частиц", "particle"], "particle_size_mm"],
  [["теплотвор", "hhv", "калор"], "hhv_mj_kg"],
  [["конверс", "превращ", "conversion"], "conversion_pct"],
  [["био", "масл", "жидк", "oil"], "bio_oil_yield_pct"],
  [["тверд", "твёрд", "кокс", "char"], "char_yield_pct"],
  [["выход", "газ"], "gas_yield_pct"],
  [["влаж"], "moisture_pct"],
  [["зол"], "ash_pct"],
  [["летуч"], "volatile_pct"],
  [["углерод", "carbon"], "fixed_carbon_pct"],
  [["сырь", "feedstock"], "feedstock"],
  [["режим", "параметр"], "parameters"],
  [["автор", "author"], "author"],
  [["код", "code"], "run_code"],
  [["дата", "запуск", "started"], "started_at"],
  [["статус", "status"], "status"],
  [["примеч", "замет", "note", "comment"], "notes"],
  [["описани", "description"], "description"],
];

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadTemplate() {
  const csv = CSV_COLUMNS.join(";") + "\r\n"; // только заголовок, без демо-строк
  downloadBlob(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }), "шаблон_пиролиз.csv");
  toast("Шаблон CSV скачан (пустой, без демо-данных)");
}

function countOutsideQuotes(text, delimiter) {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (text[i] === delimiter && !quoted) count++;
  }
  return count;
}

function parseCsv(text) {
  const sample = text.slice(0, 4096);
  const delimiters = [",", ";", "\t"];
  const counts = delimiters.map((d) => countOutsideQuotes(sample, d));
  const delimiter = delimiters[counts.indexOf(Math.max(...counts))] || ",";

  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

async function readCsvText(file) {
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch (_) {
    return new TextDecoder("windows-1251").decode(buffer);
  }
}

function normalizeHeader(header) {
  return String(header).trim().toLowerCase().replace(/ё/g, "е").replace(/[^a-z0-9а-я]+/gi, "");
}

function canonicalHeader(header) {
  const key = normalizeHeader(header);
  if (CSV_COLUMNS.includes(key)) return key;
  if (CSV_ALIASES[key]) return CSV_ALIASES[key];
  for (const [needles, canonical] of CSV_RULES) {
    if (needles.some((n) => key.includes(n))) return canonical;
  }
  return null;
}

function csvNum(value, fallback = 0) {
  const text = String(value ?? "").trim().replace(/\s/g, "").replace(",", ".").replace("%", "");
  if (!text) return fallback;
  const result = Number(text);
  if (Number.isNaN(result)) throw new Error(`не число: ${value}`);
  return result;
}

function csvDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return new Date().toISOString();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  const ru = text.match(/^(\d{2})[.-](\d{2})[.-](\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  let date = null;
  if (iso) {
    date = new Date(+iso[1], +iso[2] - 1, +iso[3], +(iso[4] || 0), +(iso[5] || 0), +(iso[6] || 0));
  } else if (ru) {
    date = new Date(+ru[3], +ru[2] - 1, +ru[1], +(ru[4] || 0), +(ru[5] || 0), +(ru[6] || 0));
  }
  if (!date || Number.isNaN(date.getTime())) throw new Error(`не распознана дата: ${value}`);
  return date.toISOString();
}

function csvAuthor(value) {
  const raw = String(value ?? "").trim();
  const found = TEAM_MEMBERS.find((member) => member.toLowerCase() === raw.toLowerCase());
  if (found) return found;
  if (/^\d+$/.test(raw)) {
    const index = Number(raw) - 1;
    if (index >= 0 && index < TEAM_MEMBERS.length) return TEAM_MEMBERS[index];
  }
  throw new Error(`неизвестный автор ${raw}. Допустимо: ${TEAM_MEMBERS.join(", ")} или номер 1–4`);
}

async function findOrCreate(tableKey, field, value, buildPayload) {
  const existing = state[tableKey].find((row) => String(row[field]) === String(value));
  if (existing) return existing.id;
  const payload = buildPayload();
  const created = await insertRow(tableKey === "feedstocks" ? "feedstocks"
    : tableKey === "parameters" ? "process_parameters" : "run_log", payload);
  state[tableKey].push(created);
  return created.id;
}

async function importCsv(file) {
  if (!state.supabase) throw new Error("Сначала вставьте URL и anon key Supabase в app.js");
  await refreshData();

  const text = await readCsvText(file);
  const rows = parseCsv(text);
  if (!rows.length) throw new Error("CSV-файл пуст");

  const mapping = new Map();
  const seen = new Set();
  rows[0].forEach((title, index) => {
    const canonical = canonicalHeader(title);
    if (canonical && !seen.has(canonical)) {
      mapping.set(index, canonical);
      seen.add(canonical);
    }
  });
  if (!seen.has("feedstock") || !seen.has("temperature_c")) {
    throw new Error("В CSV нужны колонки «Сырьё/feedstock» и «Температура/temperature_c». Скачайте шаблон.");
  }

  let inserted = 0;
  let runsCreated = 0;
  const errors = [];

  for (let rowIndex = 1; rowIndex < rows.length; rowIndex++) {
    const cells = rows[rowIndex];
    if (!cells.some((cell) => String(cell).trim())) continue;
    const data = {};
    mapping.forEach((canonical, index) => { data[canonical] = String(cells[index] ?? "").trim(); });

    try {
      const feedstockName = String(data.feedstock || "").trim();
      const temperature = csvNum(data.temperature_c, null);
      if (!feedstockName) throw new Error("не указано сырьё");
      if (temperature === null) throw new Error("не указана температура");

      const paramsName = String(data.parameters || "").trim() || `T=${temperature} °C`;
      const runCode = String(data.run_code || "").trim() || `IMP-${Date.now().toString(36)}-${rowIndex}`;
      const authorName = String(data.author || "").trim() ? csvAuthor(data.author) : TEAM_MEMBERS[0];

      const feedstockId = await findOrCreate("feedstocks", "name", feedstockName, () => ({
        name: feedstockName,
        feedstock_type: String(data.feedstock_type || ""),
        origin: String(data.origin || ""),
        moisture_pct: csvNum(data.moisture_pct),
        ash_pct: csvNum(data.ash_pct),
        volatile_pct: csvNum(data.volatile_pct),
        fixed_carbon_pct: csvNum(data.fixed_carbon_pct),
      }));

      const parametersId = await findOrCreate("parameters", "name", paramsName, () => ({
        name: paramsName,
        temperature_c: temperature,
        heating_rate_c_min: csvNum(data.heating_rate_c_min),
        residence_time_min: csvNum(data.residence_time_min),
        carrier_gas: String(data.carrier_gas || "").trim() || "N2",
        gas_flow_ml_min: csvNum(data.gas_flow_ml_min),
        particle_size_mm: csvNum(data.particle_size_mm),
      }));

      let run = state.runs.find((r) => r.run_code === runCode);
      let runId;
      if (run) {
        runId = run.id;
      } else {
        run = await insertRow("run_log", {
          run_code: runCode,
          author: authorName,
          started_at: csvDate(data.started_at),
          status: String(data.status || "").trim() || "completed",
          description: String(data.description || ""),
        });
        state.runs.push(run);
        runsCreated++;
        runId = run.id;
      }

      await insertRow("calculation_results", {
        run_id: runId,
        feedstock_id: feedstockId,
        parameters_id: parametersId,
        char_yield_pct: csvNum(data.char_yield_pct),
        bio_oil_yield_pct: csvNum(data.bio_oil_yield_pct),
        gas_yield_pct: csvNum(data.gas_yield_pct),
        hhv_mj_kg: csvNum(data.hhv_mj_kg, null),
        conversion_pct: csvNum(data.conversion_pct, null),
        notes: String(data.notes || ""),
      });
      inserted++;
    } catch (error) {
      errors.push(`Строка ${rowIndex + 1}: ${error.message}`);
    }
  }

  await refreshData();
  return { inserted, runs_created: runsCreated, errors, total_rows: inserted + errors.length };
}

/* ------------------------------------------------------------
   Excel: экспорт целиком в браузере через SheetJS
   ------------------------------------------------------------ */

const SUMMARY_COLUMNS = [
  ["result_id", "ID расчёта"], ["run_code", "Код запуска"], ["author", "Автор"],
  ["started_at", "Дата запуска"], ["run_status", "Статус"], ["feedstock", "Сырьё"],
  ["feedstock_type", "Тип сырья"], ["parameters", "Режим"],
  ["temperature_c", "Температура, °C"], ["heating_rate_c_min", "Скорость нагрева, °C/мин"],
  ["residence_time_min", "Время выдержки, мин"], ["carrier_gas", "Газ-носитель"],
  ["gas_flow_ml_min", "Расход газа, мл/мин"], ["particle_size_mm", "Размер частиц, мм"],
  ["char_yield_pct", "Выход твёрдого, %"], ["bio_oil_yield_pct", "Выход био-масла, %"],
  ["gas_yield_pct", "Выход газа, %"], ["hhv_mj_kg", "Теплотворность, МДж/кг"],
  ["conversion_pct", "Конверсия, %"], ["notes", "Примечание"],
];

function addSheet(workbook, name, rows, columns, widths) {
  const aoa = [columns.map((c) => c[1])];
  rows.forEach((row) => aoa.push(columns.map((c) => row[c[0]] ?? "")));
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  sheet["!cols"] = (widths || columns.map(() => 16)).map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(workbook, sheet, name);
}

function exportExcel() {
  if (typeof XLSX === "undefined") {
    toast("Не загрузилась библиотека Excel (XLSX). Проверьте интернет-соединение.", true);
    return;
  }
  const workbook = XLSX.utils.book_new();
  addSheet(workbook, "Сводка", filteredRows(), SUMMARY_COLUMNS,
    [10, 15, 22, 20, 13, 18, 14, 16, 14, 18, 16, 13, 16, 15, 15, 17, 13, 17, 14, 26]);

  addSheet(workbook, "Сырье", state.feedstocks, [
    ["id", "ID"], ["name", "Название"], ["feedstock_type", "Тип"], ["origin", "Происхождение"],
    ["moisture_pct", "Влага, %"], ["ash_pct", "Зола, %"], ["volatile_pct", "Летучие, %"],
    ["fixed_carbon_pct", "Фикс. углерод, %"], ["notes", "Примечание"], ["created_at", "Создано"],
  ], [8, 22, 16, 18, 12, 12, 12, 16, 28, 22]);

  addSheet(workbook, "Параметры процесса", state.parameters, [
    ["id", "ID"], ["name", "Режим"], ["temperature_c", "Температура, °C"],
    ["heating_rate_c_min", "Нагрев, °C/мин"], ["residence_time_min", "Выдержка, мин"],
    ["carrier_gas", "Газ-носитель"], ["gas_flow_ml_min", "Расход, мл/мин"],
    ["particle_size_mm", "Частицы, мм"], ["notes", "Примечание"], ["created_at", "Создано"],
  ], [8, 18, 16, 18, 16, 14, 16, 14, 28, 22]);

  addSheet(workbook, "Журнал запусков", state.runs, [
    ["id", "ID"], ["run_code", "Код запуска"], ["author", "Автор"], ["started_at", "Начало"],
    ["finished_at", "Окончание"], ["status", "Статус"], ["description", "Описание"], ["created_at", "Создано"],
  ], [8, 16, 22, 22, 22, 14, 32, 22]);

  const q = filterQuery();
  const labels = {
    temp_min: "Температура от, °C", temp_max: "Температура до, °C", author: "Автор",
    feedstock_id: "Сырьё", date_from: "Дата от", date_to: "Дата до", status: "Статус",
  };
  const info = [["Параметр", "Значение"], ["Дата выгрузки", new Date().toLocaleString("ru-RU")],
    ["Строк в сводке", filteredRows().length]];
  Object.entries(labels).forEach(([key, label]) => {
    let value = q[key] || "—";
    if (key === "feedstock_id" && q[key]) {
      const feed = state.feedstocks.find((f) => String(f.id) === q[key]);
      value = feed ? feed.name : q[key];
    }
    info.push([label, value]);
  });
  addSheet(workbook, "О фильтре", info, [["0", "Параметр"], ["1", "Значение"]], [26, 42]);

  const now = new Date();
  const stamp = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")].join("-");
  XLSX.writeFile(workbook, `пиролиз_отчёт_${stamp}.xlsx`);
  toast("Excel-отчёт сохранён");
}

/* ------------------------------------------------------------
   Обработчики событий
   ------------------------------------------------------------ */

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => switchSection(button.dataset.section));
});

$("refresh-btn").addEventListener("click", async () => {
  if (!state.supabase) {
    toast("Сначала вставьте URL и anon key Supabase в app.js", true);
    return;
  }
  try {
    await refreshData();
    toast("Данные обновлены из Supabase");
  } catch (error) {
    setBadge("● нет связи", "error");
    toast(error.message, true);
  }
});

$("apply-filters").addEventListener("click", () => {
  renderResults(filteredRows());
  renderExportSummary();
  toast(`Найдено расчётов: ${filteredRows().length}`);
});

$("reset-filters").addEventListener("click", () => {
  ["f-temp-min", "f-temp-max", "f-date-from", "f-date-to"].forEach((id) => { $(id).value = ""; });
  ["f-author", "f-feedstock", "f-status"].forEach((id) => { $(id).value = ""; });
  renderResults(state.results);
  renderExportSummary();
});

$("export-inline").addEventListener("click", exportExcel);
$("export-full").addEventListener("click", exportExcel);

$("feedstock-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = formDataJson(event.target, feedstockNumbers);
  const id = state.editingFeedstock;
  savePayload("feedstocks", payload, id, resetFeedstockForm);
});
$("feedstock-cancel").addEventListener("click", resetFeedstockForm);

$("parameters-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = formDataJson(event.target, parameterNumbers);
  const id = state.editingParameters;
  savePayload("process_parameters", payload, id, resetParametersForm);
});
$("parameters-cancel").addEventListener("click", resetParametersForm);

$("run-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = formDataJson(event.target);
  if (payload.started_at) payload.started_at = new Date(payload.started_at).toISOString();
  else delete payload.started_at;
  savePayload("run_log", payload, null, () => event.target.reset());
});

$("new-result-btn").addEventListener("click", () => {
  if (!state.runs.length || !state.feedstocks.length || !state.parameters.length) {
    toast("Сначала добавьте запуск, сырьё и режим процесса", true);
    return;
  }
  $("result-dialog").showModal();
});
$("close-result-dialog").addEventListener("click", () => $("result-dialog").close());
$("result-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = formDataJson(event.target, resultNumbers);
  payload.run_id = Number(payload.run_id) || 0;
  payload.feedstock_id = Number(payload.feedstock_id) || 0;
  payload.parameters_id = Number(payload.parameters_id) || 0;
  savePayload("calculation_results", payload, null, () => $("result-dialog").close());
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-delete-result], button[data-delete-feedstock], button[data-delete-parameters], button[data-delete-run], button[data-edit-feedstock], button[data-edit-parameters]");
  if (!button) return;
  const d = button.dataset;
  if (!state.supabase) {
    toast("Сначала вставьте URL и anon key Supabase в app.js", true);
    return;
  }
  try {
    if (d.editFeedstock) {
      const item = state.feedstocks.find((x) => x.id === Number(d.editFeedstock));
      const form = $("feedstock-form");
      for (const key of ["name", "feedstock_type", "origin", ...feedstockNumbers, "notes"]) {
        form.elements[key].value = item[key] ?? "";
      }
      state.editingFeedstock = item.id;
      $("feedstock-form-title").textContent = `Редактирование: ${item.name}`;
      $("feedstock-cancel").hidden = false;
      switchSection("feedstocks");
      return;
    }
    if (d.editParameters) {
      const item = state.parameters.find((x) => x.id === Number(d.editParameters));
      const form = $("parameters-form");
      for (const key of ["name", ...parameterNumbers, "carrier_gas", "notes"]) {
        form.elements[key].value = item[key] ?? "";
      }
      state.editingParameters = item.id;
      $("parameters-form-title").textContent = `Редактирование: ${item.name}`;
      $("parameters-cancel").hidden = false;
      switchSection("parameters");
      return;
    }

    let table = null;
    let label = "запись";
    if (d.deleteResult) { table = ["calculation_results", d.deleteResult]; label = "расчёт"; }
    if (d.deleteFeedstock) { table = ["feedstocks", d.deleteFeedstock]; label = "сырьё"; }
    if (d.deleteParameters) { table = ["process_parameters", d.deleteParameters]; label = "режим"; }
    if (d.deleteRun) { table = ["run_log", d.deleteRun]; label = "запуск (и все его расчёты)"; }
    if (table && confirm(`Удалить ${label}? Это действие нельзя отменить.`)) {
      await deleteRow(table[0], Number(table[1]));
      toast("Удалено из Supabase");
      await refreshData();
    }
  } catch (error) {
    toast(error.message, true);
  }
});

// Импорт CSV
$("choose-file").addEventListener("click", () => $("csv-file").click());
$("csv-file").addEventListener("change", (event) => {
  state.file = event.target.files[0] || null;
  $("upload-csv").disabled = !state.file;
  if (state.file) toast("Файл выбран: " + state.file.name);
});
const dropzone = $("dropzone");
["dragenter", "dragover"].forEach((type) => dropzone.addEventListener(type, (e) => {
  e.preventDefault(); dropzone.classList.add("over");
}));
["dragleave", "drop"].forEach((type) => dropzone.addEventListener(type, (e) => {
  e.preventDefault(); dropzone.classList.remove("over");
}));
dropzone.addEventListener("drop", (e) => {
  state.file = e.dataTransfer.files[0] || null;
  $("upload-csv").disabled = !state.file;
});
$("download-template").addEventListener("click", downloadTemplate);
$("upload-csv").addEventListener("click", async () => {
  if (!state.file) return;
  const panel = $("import-result");
  panel.hidden = false;
  panel.className = "import-result";
  panel.innerHTML = "Загружаем и проверяем строки…";
  try {
    const result = await importCsv(state.file);
    panel.innerHTML = `<strong>Готово:</strong> добавлено расчётов — ${result.inserted},
      новых запусков — ${result.runs_created}, строк с ошибками — ${result.errors.length}.` +
      (result.errors.length ? `<ul>${result.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : "");
    if (result.errors.length) panel.classList.add("error");
    toast(`Импортировано расчётов: ${result.inserted}`);
  } catch (error) {
    panel.classList.add("error");
    panel.textContent = error.message;
    toast(error.message, true);
  }
});

/* ------------------------------------------------------------
   Запуск приложения
   ------------------------------------------------------------ */

function boot() {
  renderAll(); // 4 имени и пустые таблицы видны даже без ключей; демо-данных нет

  if (!keysConfigured()) {
    $("config-warning").hidden = false;
    setBadge("● нужны ключи", "wait");
    return;
  }
  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    setBadge("● ошибка SDK", "error");
    toast("Не загрузился Supabase JS. Проверьте интернет-соединение.", true);
    return;
  }

  try {
    state.supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch (error) {
    setBadge("● ошибка ключей", "error");
    toast(error.message, true);
    return;
  }

  setBadge("● подключение…", "wait");
  refreshData().catch((error) => {
    setBadge("● нет связи", "error");
    toast("Не удалось прочитать Supabase: " + error.message, true);
  });
}

boot();
