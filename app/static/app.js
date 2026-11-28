"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  team: [], feedstocks: [], parameters: [], runs: [], results: [],
  editingFeedstock: null, editingParameters: null, file: null,
};

const TITLES = {
  overview: ["Сводка", "Общая картина по расчётам команды"],
  results: ["Результаты расчётов", "Фильтруйте по температуре, автору, сырью и дате"],
  feedstocks: ["Сырьё", "Справочник материалов для моделирования"],
  parameters: ["Параметры процесса", "Режимы пиролиза и условия экспериментов"],
  runs: ["Журнал запусков", "Кто, когда и зачем запускал расчёт"],
  import: ["Импорт CSV", "Загрузка результатов из файла в общую базу"],
  export: ["Экспорт Excel", "Сводная таблица для отчёта команды"],
};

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

async function api(path, options = {}) {
  const response = await fetch(path, options);
  let data = {};
  try { data = await response.json(); } catch (_) { /* пустой ответ */ }
  if (!response.ok) throw new Error(data.detail || `Ошибка сервера: ${response.status}`);
  return data;
}

let toastTimer;
function toast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, 4000);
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
  fillSelect($("f-author"), state.team.map((name) => ({ author: name })), "author", (x) => x.author, "Все авторы");
  fillSelect($("f-feedstock"), state.feedstocks, "id", (x) => x.name, "Всё сырьё");
  fillSelect($("run-author"), state.team.map((name) => ({ author: name })), "author", (x) => x.author);
  fillSelect($("result-run"), state.runs, "id", (x) => `${x.run_code} · ${x.author} · ${dt(x.started_at)}`);
  fillSelect($("result-feedstock"), state.feedstocks, "id", (x) => x.name);
  fillSelect($("result-parameters"), state.parameters, "id", (x) => `${x.name} (${num(x.temperature_c, 0)} °C)`);
  $("team-list").innerHTML = state.team.map((name) => `<li>${esc(name)}</li>`).join("");
}

function emptyTable(cols, message) {
  return `<thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody><tr class="empty-row"><td colspan="${cols.length}">${esc(message)}</td></tr></tbody>`;
}

function renderKPIs() {
  const results = state.results;
  const avg = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const temps = results.map((r) => r.temperature_c).filter((v) => v !== null);
  const oils = results.map((r) => r.bio_oil_yield_pct).filter((v) => v !== null);
  const cards = [
    ["Расчётов в базе", results.length, `${state.feedstocks.length} видов сырья`],
    ["Запусков в журнале", state.runs.length, `${state.team.length} участника команды`],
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
  const rows = state.team.map((author) => {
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
  const params = new URLSearchParams(q);
  const labels = {
    temp_min: "T от", temp_max: "T до", author: "Автор", feedstock_id: "Сырьё",
    date_from: "Дата от", date_to: "Дата до", status: "Статус",
  };
  const chips = [...params.entries()].map(([key, value]) => {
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
  renderResults(state.results);
  renderFeedstocks();
  renderParameters();
  renderRuns();
  renderExportSummary();
}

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

async function refreshData() {
  const [team, feedstocks, parameters, runs, results] = await Promise.all([
    api("/api/team"), api("/api/feedstocks"), api("/api/parameters"),
    api("/api/runs"), api("/api/results?limit=1000"),
  ]);
  state.team = team.members;
  state.feedstocks = feedstocks;
  state.parameters = parameters;
  state.runs = runs;
  state.results = results.items;
  renderAll();
}

function formDataJson(form, numericFields = []) {
  const data = {};
  for (const [key, value] of new FormData(form).entries()) {
    data[key] = numericFields.includes(key) ? Number(value || 0) : String(value).trim();
  }
  return data;
}

async function submitForm(formId, url, method, payload, onDone) {
  try {
    await api(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    toast("Сохранено в базу данных");
    if (onDone) onDone();
    await refreshData();
  } catch (error) {
    toast(error.message, true);
  }
}

// Навигация
document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => switchSection(button.dataset.section));
});
$("refresh-btn").addEventListener("click", async () => {
  try { await refreshData(); toast("Данные обновлены"); }
  catch (error) { toast(error.message, true); }
});

// Фильтры и экспорт
$("apply-filters").addEventListener("click", async () => {
  try {
    const query = new URLSearchParams(filterQuery());
    const data = await api("/api/results?" + query.toString());
    renderResults(data.items);
    renderExportSummary();
    toast(`Найдено расчётов: ${data.items.length}`);
  } catch (error) { toast(error.message, true); }
});
$("reset-filters").addEventListener("click", () => {
  ["f-temp-min", "f-temp-max", "f-date-from", "f-date-to"].forEach((id) => { $(id).value = ""; });
  ["f-author", "f-feedstock", "f-status"].forEach((id) => { $(id).value = ""; });
  renderResults(state.results);
  renderExportSummary();
});
function downloadExcel() {
  const query = new URLSearchParams(filterQuery()).toString();
  window.location.href = "/api/export/excel" + (query ? "?" + query : "");
  toast("Excel-отчёт формируется…");
}
$("export-inline").addEventListener("click", downloadExcel);
$("export-full").addEventListener("click", downloadExcel);

// Формы справочников
const feedstockNumbers = ["moisture_pct", "ash_pct", "volatile_pct", "fixed_carbon_pct"];
$("feedstock-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = formDataJson(event.target, feedstockNumbers);
  const id = state.editingFeedstock;
  submitForm("feedstock-form", id ? `/api/feedstocks/${id}` : "/api/feedstocks", id ? "PUT" : "POST",
    payload, resetFeedstockForm);
});
function resetFeedstockForm() {
  $("feedstock-form").reset();
  $("feedstock-form-title").textContent = "Новое сырьё";
  $("feedstock-cancel").hidden = true;
  state.editingFeedstock = null;
}
$("feedstock-cancel").addEventListener("click", resetFeedstockForm);

const parameterNumbers = ["temperature_c", "heating_rate_c_min", "residence_time_min", "gas_flow_ml_min", "particle_size_mm"];
$("parameters-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = formDataJson(event.target, parameterNumbers);
  const id = state.editingParameters;
  submitForm("parameters-form", id ? `/api/parameters/${id}` : "/api/parameters", id ? "PUT" : "POST",
    payload, resetParametersForm);
});
function resetParametersForm() {
  $("parameters-form").reset();
  $("parameters-form-title").textContent = "Новый режим";
  $("parameters-cancel").hidden = true;
  state.editingParameters = null;
}
$("parameters-cancel").addEventListener("click", resetParametersForm);

$("run-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = formDataJson(event.target);
  if (payload.started_at) payload.started_at = payload.started_at.replace("T", " ") + ":00";
  else delete payload.started_at;
  submitForm("run-form", "/api/runs", "POST", payload, () => event.target.reset());
});

// Диалог добавления расчёта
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
  const payload = formDataJson(event.target,
    ["run_id", "feedstock_id", "parameters_id", "char_yield_pct", "bio_oil_yield_pct",
     "gas_yield_pct", "hhv_mj_kg", "conversion_pct"]);
  submitForm("result-form", "/api/results", "POST", payload, () => $("result-dialog").close());
});

// Кнопки удаления и редактирования (делегирование)
document.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-delete-result], button[data-delete-feedstock], button[data-delete-parameters], button[data-delete-run], button[data-edit-feedstock], button[data-edit-parameters]");
  if (!button) return;
  const d = button.dataset;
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
    let url = null;
    let label = "запись";
    if (d.deleteResult) { url = `/api/results/${d.deleteResult}`; label = "расчёт"; }
    if (d.deleteFeedstock) { url = `/api/feedstocks/${d.deleteFeedstock}`; label = "сырьё"; }
    if (d.deleteParameters) { url = `/api/parameters/${d.deleteParameters}`; label = "режим"; }
    if (d.deleteRun) { url = `/api/runs/${d.deleteRun}`; label = "запуск (и все его расчёты)"; }
    if (url && confirm(`Удалить ${label}? Это действие нельзя отменить.`)) {
      await api(url, { method: "DELETE" });
      toast("Удалено");
      await refreshData();
    }
  } catch (error) { toast(error.message, true); }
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
$("upload-csv").addEventListener("click", async () => {
  if (!state.file) return;
  const panel = $("import-result");
  panel.hidden = false;
  panel.className = "import-result";
  panel.innerHTML = "Загружаем и проверяем строки…";
  try {
    const body = new FormData();
    body.append("file", state.file);
    const result = await api("/api/import/csv", { method: "POST", body });
    panel.innerHTML = `<strong>Готово:</strong> добавлено расчётов — ${result.inserted},
      новых запусков — ${result.runs_created}, строк с ошибками — ${result.errors.length}.` +
      (result.errors.length ? `<ul>${result.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : "");
    if (result.errors.length) panel.classList.add("error");
    toast(`Импортировано расчётов: ${result.inserted}`);
    await refreshData();
  } catch (error) {
    panel.classList.add("error");
    panel.textContent = error.message;
    toast(error.message, true);
  }
});

refreshData().catch((error) => {
  $("connection-badge").textContent = "● нет связи";
  $("connection-badge").classList.add("error");
  toast("Не удалось подключиться к API: " + error.message, true);
});
