import { printGroupReport, printOwnReport, renderSensitivity, workbookParts } from "./reports.js";

const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");
const loginForm = document.querySelector("#login-form");
const authMessage = document.querySelector("#auth-message");
const loginPanel = loginForm.closest(".auth-panel");
const bootstrapPanel = document.querySelector("#bootstrap-panel");
const bootstrapForm = document.querySelector("#bootstrap-form");
const bootstrapMessage = document.querySelector("#bootstrap-message");
const dashboard = document.querySelector("#dashboard");
const dashboardMessage = document.querySelector("#dashboard-message");
const expertForm = document.querySelector("#expert-form");
const researchForm = document.querySelector("#research-form");
const adminGrid = document.querySelector(".admin-grid");
const researchListCard = document.querySelector(".research-list-card");
const researchEditor = document.querySelector("#research-editor");
const structureForm = document.querySelector("#structure-form");
const expertHome = document.querySelector("#expert-home");
let activeWorkspaceId = null;
let activeResearchId = null;
let activeResearchPresentation = "text";
let activeAssignmentId = null;
let assessmentEditable = false;
let saveTimer = null;
let saveChain = Promise.resolve();
let sessionRevision = 0;
let savedResponses = {};
let alternativeDrafts = [];
let passwordChangeRequired = false;
let selectedResearchExpertIds = new Set();
let researchExpertDirectory = new Map();

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, credentials: "same-origin", headers: { accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}), ...options.headers } });
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error || "Не удалось выполнить запрос."), { status: response.status });
  return payload;
}

function showDashboardMessage(message, isError = false) {
  dashboardMessage.classList.toggle("error", isError);
  dashboardMessage.textContent = message;
}

function renderList(container, entries, formatter) {
  container.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("li");
    empty.textContent = "Пока нет записей.";
    container.append(empty);
    return;
  }
  for (const entry of entries) {
    const item = document.createElement("li");
    item.textContent = formatter(entry);
    container.append(item);
  }
}

function downloadBlob(filename, parts, type) {
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob(parts, { type })); link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const fileName = (title) => title.replace(/[^\p{L}\p{N}-]+/gu, "_");
const reportUi = { makeTable, rankRows, matrixLabel: (matrix) => matrixLabel(matrix) };

// Buttons for the XLSX and PDF files and the sensitivity view of one research.
function reportTools(item) {
  const box = document.createElement("div"); box.className = "report-tools";
  const output = document.createElement("div"); output.className = "sensitivity"; output.hidden = true;
  const button = (label, action) => {
    const control = document.createElement("button"); control.type = "button"; control.textContent = label;
    control.addEventListener("click", async () => {
      control.disabled = true;
      try { await action(); } catch (error) { showDashboardMessage(error.message, true); }
      finally { control.disabled = false; }
    });
    box.append(control);
  };
  button("Анализ чувствительности", async () => {
    renderSensitivity(output, await api(`/api/researches/${item.id}/sensitivity`), reportUi);
    output.hidden = false;
  });
  button("Групповой отчёт (PDF)", async () => {
    const [data, sensitivity] = await Promise.all([api(`/api/researches/${item.id}/report`), api(`/api/researches/${item.id}/sensitivity`)]);
    printGroupReport(data, sensitivity, reportUi);
    showDashboardMessage("В окне печати выберите «Сохранить как PDF».");
  });
  button("Подробный экспорт (XLSX)", async () => {
    const [data, sensitivity] = await Promise.all([api(`/api/researches/${item.id}/export`), api(`/api/researches/${item.id}/sensitivity`)]);
    downloadBlob(`${fileName(data.research.title)}.xlsx`, workbookParts(data, sensitivity, reportUi), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  });
  return [box, output];
}

function downloadCsv(filename, rows) {
  const quote = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const text = "\ufeff" + rows.map((row) => row.map(quote).join(";")).join("\r\n");
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })); link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// Best first; objects with equal scores share a range of places, e.g. "1–2".
function rankRows(rows) {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const same = (a, b) => Math.abs(a.score - b.score) <= 1e-12;
  return sorted.map((item) => {
    const first = sorted.findIndex((other) => same(other, item));
    const last = sorted.findLastIndex((other) => same(other, item));
    return { ...item, place: first === last ? String(first + 1) : `${first + 1}–${last + 1}` };
  });
}

function makeTable(headers, rows) {
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const value of headers) { const th = document.createElement("th"); th.textContent = value; head.append(th); }
  const body = table.createTBody();
  for (const values of rows) { const tr = body.insertRow(); for (const value of values) tr.insertCell().textContent = value; }
  return table;
}

const GROUP_NOTE = "Групповой балл — среднее итоговых баллов экспертов. Средние веса критериев приводятся для описания: их произведение на средние оценки может не совпадать с групповым баллом.";

const consistencyCsvRow = (matrix) => [matrixLabel(matrix), matrix.cr ?? "н/д", matrix.consistencyWarning ? "CR выше 0,10" : ""];

function resultCsvRows(result) {
  return [["Раздел", "Критерий/объект", "Оценка", "Место", "Медиана", "Минимум", "Максимум", "Стандартное отклонение", "Первое место"],
    ["Критерии", "Критерий/подкритерий", "Средний вес экспертов"], ...result.criterionWeights.map((c) => ["Критерии", c.title, c.weight]),
    ["Объекты", "Объект", "Средняя оценка AIP", "Место", "Медиана", "Минимум", "Максимум", "Стандартное отклонение", "Первое место у экспертов"],
    ...rankRows(result.alternatives).map((a) => ["Объекты", a.title, a.score, a.rank, a.median, a.min, a.max, a.standardDeviation, a.firstPlaceCount]),
    ...(!result.comparisonMatrices ? [["Примечание", GROUP_NOTE]] : [["Согласованность", "Матрица", "CR", "Предупреждение"], ...result.comparisonMatrices.map((matrix) => ["Согласованность", ...consistencyCsvRow(matrix)])])];
}

function fullResearchCsvRows(payload) {
  const rows = [["ГРУППОВОЙ РЕЗУЛЬТАТ"], ["Завершённых анкет", payload.result.expertCount], ["Согласованность рангов (Kendall W)", payload.result.kendallW ?? "н/д"],
    ["Средние веса критериев"], [GROUP_NOTE], ["Критерий", "Вес"], ...payload.result.criterionWeights.map((c) => [c.title, c.weight]),
    ["Итог по объектам"], ["Объект", "Средний балл", "Место", "Медиана", "Минимум", "Максимум", "Стандартное отклонение", "Первые места"],
    ...rankRows(payload.result.alternatives).map((a) => [a.title, a.score, a.rank, a.median, a.min, a.max, a.standardDeviation, a.firstPlaceCount]), [],
    ["ИНДИВИДУАЛЬНЫЕ РЕЗУЛЬТАТЫ ВСЕХ ЭКСПЕРТОВ"], ["Эксперт", "Логин", "Раздел", "Критерий / объект", "Балл / вес", "Место"]];
  for (const expert of payload.individuals ?? []) {
    for (const criterion of expert.result.criterionWeights) rows.push([expert.displayName, expert.login, "Вес критерия", criterion.title, criterion.weight, ""]);
    for (const alternative of rankRows(expert.result.alternatives)) rows.push([expert.displayName, expert.login, "Оценка объекта", alternative.title, alternative.score, alternative.rank]);
    for (const matrix of expert.result.comparisonMatrices ?? []) rows.push([expert.displayName, expert.login, "Согласованность (CR)", ...consistencyCsvRow(matrix)]);
  }
  return rows;
}

function renderColumnChart(container, alternatives, title) {
  const section = document.createElement("section"); section.className = "chart-section";
  const heading = document.createElement("h4"); heading.textContent = title; section.append(heading);
  const note = document.createElement("p"); note.className = "chart-note"; note.textContent = "Высота столбца показана относительно максимального балла в этом рейтинге; исходные баллы подписаны над столбцами."; section.append(note);
  const scroll = document.createElement("div"); scroll.className = "chart-scroll";
  const chart = document.createElement("div"); chart.className = "column-chart"; chart.style.gridTemplateColumns = `repeat(${alternatives.length}, minmax(64px, 1fr))`; chart.setAttribute("role", "list"); chart.setAttribute("aria-label", title);
  const maxScore = Math.max(...alternatives.map((item) => Number(item.score)), 0.000001);
  for (const item of alternatives) {
    const column = document.createElement("figure"); column.className = "chart-column"; column.setAttribute("role", "listitem"); column.title = `${item.title}: ${Number(item.score).toFixed(4)}`;
    const area = document.createElement("div"); area.className = "chart-area";
    const barHeight = Math.max(2, Number(item.score) / maxScore * 88);
    area.style.setProperty("--bar-height", `${barHeight}%`);
    const bar = document.createElement("div"); bar.className = "chart-bar"; bar.style.height = `${barHeight}%`;
    const score = document.createElement("span"); score.className = "chart-score"; score.textContent = Number(item.score).toFixed(3);
    area.append(bar, score);
    const label = document.createElement("figcaption"); label.textContent = item.title;
    column.append(area, label); chart.append(column);
  }
  scroll.append(chart); section.append(scroll); container.append(section);
}

async function loadAdminLists() {
  const [experts, research] = await Promise.all([
    api(`/api/workspaces/${activeWorkspaceId}/experts`),
    api(`/api/workspaces/${activeWorkspaceId}/researches`),
  ]);
  renderExpertDirectory(experts.experts);
  const activeExperts = experts.experts.filter((item) => item.is_active && item.workspace_active);
  researchExpertDirectory = new Map(activeExperts.map((expert) => [expert.id, expert]));
  renderResearchExpertChecklist(activeExperts);
  const list = document.querySelector("#research-list");
  list.replaceChildren();
  if (!research.researches.length) {
    const empty = document.createElement("p"); empty.className = "list-empty"; empty.textContent = "Исследований пока нет."; list.append(empty);
  }
  for (const item of research.researches) {
    const row = document.createElement("article"); row.className = "research-row";
    const name = document.createElement("strong"); name.textContent = item.title;
    const statusNames = { draft: "Черновик", scheduled: "Запланировано", active: "В процессе", closed: "Завершено", archived: "В архиве" };
    const meta = document.createElement("span"); meta.textContent = `${statusNames[item.status] ?? item.status} · ${item.alternative_method === "pairwise" ? "Попарные сравнения" : "Шкала 1–7"} · ${item.alternative_presentation === "image" ? "изображения" : "подписи"}`;
    const objective = document.createElement("p"); objective.textContent = item.objective || "Цель не указана";
    const deadline = document.createElement("p"); deadline.textContent = item.closes_at ? `Срок: ${new Date(item.closes_at).toLocaleString()}` : "Срок не задан";
    const progress = document.createElement("p"); progress.textContent = `Оценили: ${item.submitted_count} из ${item.expert_count} · ожидают: ${item.pending_count} · незавершённых закрыто: ${item.incomplete_count}`;
    row.append(name, meta, objective, deadline, progress);
    if (item.status === "draft") {
      const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Настроить структуру"; edit.dataset.researchId = item.id;
      edit.addEventListener("click", () => openResearchEditor(item.id, item.title));
      const settings = document.createElement("button"); settings.type = "button"; settings.textContent = "Сроки и эксперты";
      settings.addEventListener("click", () => openResearchSettings(item.id));
      row.append(edit, settings);
    } else {
      const report = document.createElement("button"); report.type = "button"; report.textContent = "Просмотр результатов";
      report.addEventListener("click", async () => {
        try {
          const payload = await api(`/api/researches/${item.id}/results`);
          if (!payload.result) { showDashboardMessage("Результат ещё не рассчитан: дождитесь отправки всех анкет или окончания срока.", true); return; }
          let panel = row.querySelector(".admin-results"); if (!panel) { panel = document.createElement("div"); panel.className = "admin-results"; row.append(panel); }
          panel.replaceChildren();
          const intro = document.createElement("p"); intro.textContent = `Групповой результат · ${payload.result.expertCount} завершённых анкет · Kendall W: ${payload.result.kendallW == null ? "н/д" : payload.result.kendallW.toFixed(3)}`; panel.append(intro);
          const groupRows = rankRows(payload.result.alternatives);
          panel.append(makeTable(["Место", "Объект", "Средний балл", "Разброс (min–max)", "Первое место у экспертов"],
            groupRows.map((result) => [result.place, result.title, Number(result.score).toFixed(4), `${Number(result.min).toFixed(4)}–${Number(result.max).toFixed(4)}`, String(result.firstPlaceCount)])));
          const note = document.createElement("p"); note.className = "chart-note"; note.textContent = GROUP_NOTE; panel.append(note);
          renderColumnChart(panel, groupRows, "Столбчатая диаграмма группового результата");
          panel.append(...reportTools(item));
          const groupExport = document.createElement("button"); groupExport.type = "button"; groupExport.textContent = "Скачать общий CSV"; groupExport.addEventListener("click", () => downloadCsv(`${item.title.replace(/[^\p{L}\p{N}-]+/gu, "_")}-group.csv`, resultCsvRows(payload.result))); panel.append(groupExport);
          const fullExport = document.createElement("button"); fullExport.type = "button"; fullExport.textContent = "Скачать полный отчёт: группа и все эксперты";
          fullExport.addEventListener("click", () => downloadCsv(`${item.title.replace(/[^\p{L}\p{N}-]+/gu, "_")}-full-report.csv`, fullResearchCsvRows(payload))); panel.append(fullExport);
          const expertHeading = document.createElement("h4"); expertHeading.textContent = "Индивидуальные результаты экспертов"; panel.append(expertHeading);
          for (const expert of payload.individuals ?? []) {
            const expertDetails = document.createElement("details"); expertDetails.className = "individual-result";
            const matrices = expert.result.comparisonMatrices ?? [];
            const inconsistent = matrices.filter((matrix) => matrix.consistencyWarning).length;
            const expertSummary = document.createElement("summary"); expertSummary.textContent = `${expert.displayName} · ${expert.login}${inconsistent ? ` · матриц с CR > 0,10: ${inconsistent}` : ""}`; expertDetails.append(expertSummary);
            const expertRows = rankRows(expert.result.alternatives);
            expertDetails.append(makeTable(["Место", "Объект", "Индивидуальный балл"], expertRows.map((result) => [result.place, result.title, Number(result.score).toFixed(4)])));
            renderColumnChart(expertDetails, expertRows, "Индивидуальный рейтинг объектов");
            if (matrices.length) expertDetails.append(makeTable(["Матрица сравнений", "CR", "Предупреждение"], matrices.map((matrix) => [matrixLabel(matrix), matrix.cr == null ? "н/д" : matrix.cr.toFixed(3), matrix.consistencyWarning ? "выше 0,10" : "—"])));
            const weights = document.createElement("p"); weights.textContent = `Веса критериев: ${expert.result.criterionWeights.map((c) => `${c.title} — ${Number(c.weight).toFixed(4)}`).join("; ")}`; expertDetails.append(weights);
            const exportOne = document.createElement("button"); exportOne.type = "button"; exportOne.textContent = "Скачать CSV эксперта";
            exportOne.addEventListener("click", () => downloadCsv(`${item.title.replace(/[^\p{L}\p{N}-]+/gu, "_")}-${expert.login}.csv`, resultCsvRows({ criterionWeights: expert.result.criterionWeights, alternatives: expert.result.alternatives, comparisonMatrices: expert.result.comparisonMatrices })));
            expertDetails.append(exportOne); panel.append(expertDetails);
          }
          showDashboardMessage("Показан групповой и индивидуальные результаты; для каждого можно скачать отдельный CSV.");
        } catch (error) { showDashboardMessage(error.message, true); }
      });
      row.append(report);
    }
    if (item.status === "closed") {
      const archive = document.createElement("button"); archive.type = "button"; archive.textContent = "В архив";
      archive.addEventListener("click", async () => {
        try { await api(`/api/researches/${item.id}/archive`, { method: "POST", body: "{}" }); showDashboardMessage("Исследование перенесено в архив."); await loadAdminLists(); }
        catch (error) { showDashboardMessage(error.message, true); }
      });
      row.append(archive);
    }
    if ((item.status === "active" || item.status === "scheduled") && item.has_answers) {
      const note = document.createElement("p"); note.textContent = "Удаление недоступно: идёт оценивание и уже есть ответы экспертов."; row.append(note);
      list.append(row);
      continue;
    }
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "danger-button"; remove.textContent = "Удалить исследование";
    remove.addEventListener("click", async () => {
      if (!confirm(`Безвозвратно удалить исследование «${item.title}», все ответы, расчёты и загруженные изображения? Это действие нельзя отменить.`)) return;
      try { await api(`/api/researches/${item.id}`, { method: "DELETE" }); showDashboardMessage("Исследование и связанные с ним данные удалены."); await loadAdminLists(); }
      catch (error) { showDashboardMessage(error.message, true); }
    });
    row.append(remove);
    list.append(row);
  }
}

function renderResearchExpertChecklist(experts) {
  const container = document.querySelector("#research-expert-checklist"); container.replaceChildren();
  const active = experts.filter((expert) => expert.is_active && expert.workspace_active);
  if (!active.length) { const empty = document.createElement("p"); empty.className = "list-empty"; empty.textContent = "Подходящие эксперты не найдены."; container.append(empty); }
  for (const expert of active) {
    researchExpertDirectory.set(expert.id, expert);
    const label = document.createElement("label"); label.className = "expert-check-row";
    const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = selectedResearchExpertIds.has(expert.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedResearchExpertIds.add(expert.id); else selectedResearchExpertIds.delete(expert.id);
      renderSelectedResearchExperts();
    });
    const text = document.createElement("span"); text.textContent = `${expert.display_name} · ${expert.login}`;
    label.append(checkbox, text); container.append(label);
  }
  renderSelectedResearchExperts();
}

function renderSelectedResearchExperts() {
  const container = document.querySelector("#research-expert-selected"); container.replaceChildren();
  document.querySelector("#research-expert-count").textContent = `Выбрано экспертов: ${selectedResearchExpertIds.size}`;
  for (const id of selectedResearchExpertIds) {
    const expert = researchExpertDirectory.get(id); if (!expert) continue;
    const chip = document.createElement("button"); chip.type = "button"; chip.className = "expert-chip"; chip.textContent = `× ${expert.display_name}`; chip.title = `Убрать ${expert.display_name}`;
    chip.addEventListener("click", () => { selectedResearchExpertIds.delete(id); renderSelectedResearchExperts(); renderResearchExpertChecklist([...researchExpertDirectory.values()]); });
    container.append(chip);
  }
}

function renderExpertDirectory(experts) {
  const container = document.querySelector("#expert-list"); container.replaceChildren();
  if (!experts.length) { const empty = document.createElement("p"); empty.className = "list-empty"; empty.textContent = "Эксперты не найдены."; container.append(empty); return; }
  for (const expert of experts) {
    const row = document.createElement("article"); row.className = "directory-row";
    const info = document.createElement("div");
    const name = document.createElement("strong"); name.textContent = expert.display_name;
    const meta = document.createElement("span"); meta.textContent = `${expert.login}${expert.workspace_active ? "" : " · удалён из рабочего пространства"}${expert.is_active ? "" : " · учётная запись отключена"}`;
    info.append(name, meta); row.append(info);
    if (expert.workspace_active) {
      const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Изменить";
      edit.addEventListener("click", () => { const form = document.querySelector("#expert-edit-form"); form.elements.id.value = expert.id; form.elements.login.value = expert.login; form.elements.displayName.value = expert.display_name; document.querySelector("#expert-edit-dialog").showModal(); });
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Удалить"; remove.className = "danger-button";
      remove.addEventListener("click", async () => {
        if (!confirm(`Исключить эксперта «${expert.display_name}» из рабочего пространства? Исторические результаты сохранятся, незавершённое назначение будет закрыто.`)) return;
        try { await api(`/api/workspaces/${activeWorkspaceId}/experts/${expert.id}`, { method: "DELETE" }); showDashboardMessage("Эксперт исключён; история оценок сохранена."); await loadAdminLists(); }
        catch (error) { showDashboardMessage(error.message, true); }
      });
      const reset = document.createElement("button"); reset.type = "button"; reset.textContent = "Пароль";
      reset.addEventListener("click", () => {
        const form = document.querySelector("#password-reset-form"); form.reset(); form.elements.id.value = expert.id;
        document.querySelector("#password-reset-help").textContent = `Эксперт «${expert.display_name}» (${expert.login}) будет выведен из системы и при следующем входе задаст свой пароль. Передайте ему временный пароль безопасным способом.`;
        document.querySelector("#password-reset-message").textContent = "";
        document.querySelector("#password-reset-dialog").showModal();
      });
      row.append(edit, reset, remove);
    }
    container.append(row);
  }
}

let expertSearchTimer = null;
document.querySelector("#expert-search").addEventListener("input", (event) => {
  clearTimeout(expertSearchTimer);
  const query = event.currentTarget.value.trim();
  expertSearchTimer = setTimeout(async () => {
    try { const result = await api(`/api/workspaces/${activeWorkspaceId}/experts?q=${encodeURIComponent(query)}`); renderExpertDirectory(result.experts); }
    catch (error) { showDashboardMessage(error.message, true); }
  }, 250);
});

let assignmentExpertSearchTimer = null;
document.querySelector("#research-expert-search").addEventListener("input", (event) => {
  clearTimeout(assignmentExpertSearchTimer);
  const query = event.currentTarget.value.trim();
  assignmentExpertSearchTimer = setTimeout(async () => {
    try { const result = await api(`/api/workspaces/${activeWorkspaceId}/experts?q=${encodeURIComponent(query)}`); renderResearchExpertChecklist(result.experts); }
    catch (error) { showDashboardMessage(error.message, true); }
  }, 250);
});

document.querySelector("#expert-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = new FormData(event.currentTarget);
  try {
    await api(`/api/workspaces/${activeWorkspaceId}/experts/${form.get("id")}`, { method: "PATCH", body: JSON.stringify({ login: form.get("login"), displayName: form.get("displayName") }) });
    document.querySelector("#expert-edit-dialog").close(); showDashboardMessage("Данные эксперта обновлены."); await loadAdminLists();
  } catch (error) { showDashboardMessage(error.message, true); }
});
document.querySelector("#cancel-expert-edit").addEventListener("click", () => document.querySelector("#expert-edit-dialog").close());

// datetime-local inputs work in the browser's own time zone.
const toLocalInput = (iso) => iso ? new Date(Date.parse(iso) - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";

async function openResearchSettings(researchId) {
  try {
    const [data, directory] = await Promise.all([api(`/api/researches/${researchId}`), api(`/api/workspaces/${activeWorkspaceId}/experts`)]);
    const form = document.querySelector("#research-edit-form");
    form.elements.id.value = researchId;
    form.elements.title.value = data.research.title;
    form.elements.objective.value = data.research.objective;
    form.elements.opensAt.value = toLocalInput(data.research.opens_at);
    form.elements.closesAt.value = toLocalInput(data.research.closes_at);
    const assigned = new Set(data.assignments.filter((item) => item.status === "invited").map((item) => item.expert_id));
    const list = document.querySelector("#research-edit-experts"); list.replaceChildren();
    for (const expert of directory.experts.filter((item) => item.is_active && item.workspace_active)) {
      const label = document.createElement("label"); label.className = "expert-check-row";
      const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.name = "expert"; checkbox.value = expert.id; checkbox.checked = assigned.has(expert.id);
      const text = document.createElement("span"); text.textContent = `${expert.display_name} · ${expert.login}`;
      label.append(checkbox, text); list.append(label);
    }
    document.querySelector("#research-edit-message").textContent = "";
    document.querySelector("#research-edit-dialog").showModal();
  } catch (error) { showDashboardMessage(error.message, true); }
}

document.querySelector("#research-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = new FormData(event.currentTarget);
  const iso = (value) => value ? new Date(value).toISOString() : null;
  try {
    await api(`/api/researches/${form.get("id")}`, { method: "PATCH", body: JSON.stringify({ title: form.get("title"), objective: form.get("objective"), opensAt: iso(form.get("opensAt")), closesAt: iso(form.get("closesAt")), expertIds: form.getAll("expert") }) });
    document.querySelector("#research-edit-dialog").close(); showDashboardMessage("Сроки и эксперты черновика сохранены."); await loadAdminLists();
  } catch (error) { document.querySelector("#research-edit-message").textContent = error.message; }
});
document.querySelector("#cancel-research-edit").addEventListener("click", () => document.querySelector("#research-edit-dialog").close());

async function openResearchEditor(researchId, title) {
  try {
    const data = await api(`/api/researches/${researchId}`);
    activeResearchId = researchId;
    activeResearchPresentation = data.research.alternative_presentation ?? "text";
    researchEditor.hidden = false;
    document.querySelector("#editor-title").textContent = title;
    const goal = data.nodes.find((node) => node.node_type === "goal");
    structureForm.elements.goal.value = goal?.title ?? title;
    structureForm.elements.presentation.value = activeResearchPresentation;
    const criteria = data.nodes.filter((node) => node.node_type === "criterion").sort((a, b) => a.position - b.position);
    structureForm.elements.criteria.value = criteria.map((criterion) => {
      const subs = data.nodes.filter((node) => node.node_type === "subcriterion" && node.parent_id === criterion.id).sort((a, b) => a.position - b.position);
      return [criterion.title, ...subs.map((sub) => `  ${sub.title}`)].join("\n");
    }).join("\n");
    alternativeDrafts = (data.alternatives ?? []).map((item) => ({ id: item.id, title: item.title, hasImage: Boolean(item.has_image), imageUrl: item.imageUrl, file: null }));
    if (!alternativeDrafts.length) {
      const byId = new Map();
      for (const node of data.nodes.filter((item) => item.node_type === "alternative")) if (!byId.has(node.alternative_id)) byId.set(node.alternative_id, { id: node.alternative_id, title: node.title, hasImage: false, imageUrl: null, file: null });
      alternativeDrafts = [...byId.values()];
    }
    document.querySelector("#alternative-count").value = String(Math.max(2, alternativeDrafts.length));
    while (alternativeDrafts.length < 2) alternativeDrafts.push({ id: null, title: `Объект ${alternativeDrafts.length + 1}`, hasImage: false, imageUrl: null, file: null });
    renderAlternativeDrafts();
    researchEditor.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) { showDashboardMessage(error.message, true); }
}

function renderAlternativeDrafts() {
  const container = document.querySelector("#alternative-items");
  container.replaceChildren();
  const imageCount = alternativeDrafts.filter((item) => item.file || item.hasImage).length;
  document.querySelector("#alternative-image-summary").textContent = activeResearchPresentation === "image"
    ? `Изображения выбраны или загружены: ${imageCount} из ${alternativeDrafts.length}. Для запуска потребуется изображение у каждого объекта.`
    : "В текстовом режиме изображения не показываются экспертам.";
  alternativeDrafts.forEach((item, index) => {
    const row = document.createElement("div"); row.className = `alternative-item${activeResearchPresentation === "text" ? " text-only" : ""}`;
    const titleLabel = document.createElement("label"); titleLabel.textContent = `Объект ${index + 1} · подпись`;
    const titleInput = document.createElement("input"); titleInput.type = "text"; titleInput.required = true; titleInput.maxLength = 180; titleInput.value = item.title ?? `Объект ${index + 1}`;
    titleInput.addEventListener("input", () => { item.title = titleInput.value; }); titleLabel.append(titleInput);
    row.append(titleLabel);
    if (activeResearchPresentation === "image") {
      const uploadLabel = document.createElement("label"); uploadLabel.textContent = "Изображение (JPEG, PNG, WebP; до 5 МБ)";
      const fileInput = document.createElement("input"); fileInput.type = "file"; fileInput.accept = "image/jpeg,image/png,image/webp";
      fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) { showDashboardMessage("Размер одного изображения не должен превышать 5 МБ.", true); fileInput.value = ""; return; }
        item.file = file; item.previewUrl = URL.createObjectURL(file); renderAlternativeDrafts();
      }); uploadLabel.append(fileInput);
      const preview = item.previewUrl || (item.hasImage && item.imageUrl);
      const visual = preview ? document.createElement("img") : document.createElement("div");
      if (preview) { visual.className = "alternative-preview"; visual.src = preview; visual.alt = item.title || `Объект ${index + 1}`; }
      else { visual.className = "alternative-placeholder"; visual.textContent = "Изображение не загружено"; }
      row.append(uploadLabel, visual);
    }
    container.append(row);
  });
}

function parseCriteriaTree(text) {
  const rows = text.split(/\r?\n/).filter((line) => line.trim());
  const criteria = [];
  let current = null;
  for (const row of rows) {
    const indented = /^\s/.test(row);
    const title = row.trim();
    if (!indented) { current = { title, subcriteria: [] }; criteria.push(current); }
    else {
      if (!current || /^\s{1,1}\S/.test(row) || /^\s{3,}/.test(row)) throw new Error("Подкритерии должны начинаться ровно с двух пробелов и идти после критерия.");
      current.subcriteria.push(title);
    }
  }
  return criteria;
}

async function loadExpertAssignments() {
  const result = await api("/api/my/assignments");
  const list = document.querySelector("#my-assignments"); list.replaceChildren();
  if (!result.assignments.length) { const empty = document.createElement("p"); empty.className = "list-empty"; empty.textContent = "Вам пока не назначено исследований."; list.append(empty); return; }
  for (const assignment of result.assignments) {
    const row = document.createElement("article"); row.className = "research-row";
    const title = document.createElement("strong"); title.textContent = assignment.title;
    const status = document.createElement("span"); status.textContent = `${assignment.assignment_status === "submitted" ? "Завершено" : "Ожидает оценивания"} · ${assignment.alternative_method === "pairwise" ? "Попарные сравнения" : "Шкала 1–7"}`;
    const deadlineValue = [assignment.deadline_at, assignment.closes_at].filter(Boolean).map((value) => Date.parse(value));
    const closed = assignment.assignment_status !== "submitted" && (assignment.research_status === "closed" || assignment.research_status === "archived" || (deadlineValue.length && Math.min(...deadlineValue) <= Date.now()));
    const notStarted = assignment.research_status === "draft" || (assignment.research_status === "scheduled" && assignment.opens_at && Date.parse(assignment.opens_at) > Date.now());
    status.textContent = assignment.assignment_status === "submitted" ? "Анкета отправлена" : closed ? "Срок завершён · ответы доступны для просмотра" : notStarted ? "Ожидает начала оценивания" : "Ожидает оценивания";
    const deadline = document.createElement("p"); deadline.textContent = assignment.deadline_at || assignment.closes_at ? `Срок: ${new Date(assignment.deadline_at || assignment.closes_at).toLocaleString()}` : "Срок не задан";
    const open = document.createElement("button"); open.type = "button"; open.textContent = assignment.assignment_status === "submitted" || closed ? "Просмотреть ответы" : "Открыть анкету";
    open.disabled = notStarted;
    open.addEventListener("click", () => openAssessment(assignment.assignment_id));
    row.append(title, status, deadline, open); list.append(row);
  }
}

const saatySliderValues = [1/9, 1/8, 1/7, 1/6, 1/5, 1/4, 1/3, 1/2, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const formatSaaty = (value) => value < 1 ? `1/${Math.round(1 / value)}` : String(value);

function makeRatingControl(question, responses, editable) {
  const row = document.createElement("div"); row.className = "criterion-rating-row";
  const label = document.createElement("label"); label.textContent = question.groupTitle;
  const wrapper = document.createElement("div"); wrapper.className = "rating-control";
  const low = document.createElement("span"); low.textContent = "1 · не соответствует";
  const slider = document.createElement("input"); slider.type = "range"; slider.min = "1"; slider.max = "7"; slider.step = "1"; slider.value = String(responses[question.key] ?? 4); slider.dataset.responseKey = question.key; slider.dataset.kind = "rating"; slider.dataset.answered = question.key in responses ? "1" : "0"; slider.disabled = !editable;
  slider.setAttribute("aria-label", `${question.itemTitle}, критерий: ${question.groupTitle}, оценка от 1 до 7`);
  const value = document.createElement("output"); value.className = "rating-value"; value.textContent = question.key in responses ? String(responses[question.key]) : "—";
  slider.addEventListener("input", () => { slider.dataset.answered = "1"; value.textContent = slider.value; scheduleDraftSave(); });
  const high = document.createElement("span"); high.textContent = "7 · полностью соответствует";
  wrapper.append(low, slider, high, value); row.append(label, wrapper); return row;
}

// Slider positions run from "first object" (left, 9) to "second object" (right, 1/9), matching the heading.
const sliderPositions = [...saatySliderValues].reverse();
const describeComparison = (question, value) => value === 1 ? "Равная важность · 1"
  : value > 1 ? `Важнее «${question.firstTitle}» · ${value}` : `Важнее «${question.secondTitle}» · ${Math.round(1 / value)}`;

function makePairwiseSlider(question, responses, editable) {
  const wrapper = document.createElement("div"); wrapper.className = "pairwise-slider-wrap";
  const labels = document.createElement("div"); labels.className = "pairwise-slider-labels";
  const first = document.createElement("span"); first.textContent = `«${question.firstTitle}» важнее · 9`;
  const equal = document.createElement("span"); equal.textContent = "Равная важность · 1";
  const second = document.createElement("span"); second.textContent = `«${question.secondTitle}» важнее · 9`;
  labels.append(first, equal, second);
  const slider = document.createElement("input"); slider.type = "range"; slider.min = "0"; slider.max = "16"; slider.step = "1";
  slider.setAttribute("aria-label", `Сравнение критериев: ${question.firstTitle} и ${question.secondTitle}`);
  const savedIndex = sliderPositions.findIndex((value) => value === responses[question.key]);
  slider.value = String(savedIndex >= 0 ? savedIndex : 8); slider.dataset.responseKey = question.key; slider.dataset.kind = "pairwise-slider"; slider.dataset.answered = savedIndex >= 0 ? "1" : "0"; slider.disabled = !editable;
  const output = document.createElement("output"); output.className = "pairwise-value";
  const show = (text) => { output.textContent = text; slider.setAttribute("aria-valuetext", text); };
  show(savedIndex >= 0 ? describeComparison(question, responses[question.key]) : "не выбрано");
  wrapper.classList.toggle("unanswered", savedIndex < 0);
  const markAnswered = () => { slider.dataset.answered = "1"; wrapper.classList.remove("unanswered"); show(describeComparison(question, sliderPositions[Number(slider.value)])); scheduleDraftSave(); };
  slider.addEventListener("input", markAnswered);
  // A range input fires no event when the expert leaves it in the centre, so "equal" needs its own explicit control.
  const equalChoice = document.createElement("button"); equalChoice.type = "button"; equalChoice.className = "secondary-button equal-choice"; equalChoice.textContent = "Выбрать «равная важность»"; equalChoice.disabled = !editable;
  equalChoice.addEventListener("click", () => { slider.value = "8"; markAnswered(); });
  wrapper.append(labels, slider, output, equalChoice); return wrapper;
}

// Options for comparing two objects, listed from the first object to the second, with their names.
function comparisonOptions(question) {
  const strength = { 9: "значительно", 7: "очень сильно", 5: "сильно", 3: "умеренно" };
  return sliderPositions.map((value) => {
    if (value === 1) return [value, "Одинаковая важность — 1"];
    const steps = value > 1 ? value : Math.round(1 / value);
    const title = value > 1 ? question.firstTitle : question.secondTitle;
    return [value, strength[steps] ? `«${title}» ${strength[steps]} важнее — ${steps}` : `«${title}»: промежуточное значение — ${steps}`];
  });
}

const matrixLabel = (matrix) => matrix.kind === "criteria" ? "Критерии верхнего уровня"
  : matrix.kind === "subcriteria" ? `Подкритерии критерия «${matrix.parentTitle}»`
  : matrix.kind === "alternatives" ? `Объекты по критерию «${matrix.parentTitle}»` : `Сравнения для «${matrix.parentTitle}»`;
const formatCr = (matrix) => matrix.cr == null ? "CR не рассчитывается (слишком большая матрица)" : `CR = ${matrix.cr.toFixed(3)}`;

let lastConsistency = [];
function renderConsistency(matrices) {
  lastConsistency = matrices ?? [];
  const panel = document.querySelector("#assessment-consistency"); panel.replaceChildren(); panel.hidden = !lastConsistency.length;
  if (!lastConsistency.length) return;
  const heading = document.createElement("h4"); heading.textContent = "Согласованность ваших сравнений";
  const help = document.createElement("p"); help.className = "phase-help"; help.textContent = "CR показывает, насколько сравнения в одной группе не противоречат друг другу. Ориентир — не выше 0,10. Это не оценка правильности: анкету можно отправить и с предупреждением.";
  panel.append(heading, help);
  for (const matrix of lastConsistency) {
    const line = document.createElement("p"); line.className = matrix.consistencyWarning ? "consistency-warning" : "consistency-ok";
    line.textContent = `${matrixLabel(matrix)}: ${formatCr(matrix)}${matrix.consistencyWarning ? " — есть противоречия." : matrix.cr == null ? "." : " — в пределах ориентира."}`;
    if (matrix.worstPair) {
      line.append(` Сильнее всего расходится с остальными: «${matrix.worstPair.first} ↔ ${matrix.worstPair.second}». `);
      const show = document.createElement("button"); show.type = "button"; show.className = "secondary-button consistency-jump"; show.textContent = "Показать";
      show.addEventListener("click", () => document.querySelector(`[data-response-key="${matrix.worstPair.key}"]`)?.closest(".question-card")?.scrollIntoView({ behavior: "smooth", block: "center" }));
      line.append(show);
    }
    panel.append(line);
  }
}

async function openAssessment(assignmentId) {
  try {
    if (activeAssignmentId && activeAssignmentId !== assignmentId && saveTimer) {
      clearTimeout(saveTimer); saveTimer = null;
      await saveAssessmentDraft();
    }
    await saveChain;
    const data = await api(`/api/my/assignments/${assignmentId}`);
    activeAssignmentId = assignmentId;
    sessionRevision = data.revision;
    savedResponses = { ...data.responses };
    assessmentEditable = data.editable;
    document.querySelector("#assessment-title").textContent = data.assignment.title;
    const status = document.querySelector("#assessment-status");
    status.classList.remove("error");
    status.textContent = data.submitted ? "Анкета отправлена. Ответы доступны только для просмотра." : data.status === "closed" ? "Срок завершён. Можно просмотреть сохранённые ответы." : data.status === "scheduled" ? "Оценивание ещё не началось." : `Ответов: ${Object.keys(data.responses).length} из ${data.questions.length}. Изменения сохраняются в черновик.`;
    const container = document.querySelector("#assessment-questions"); container.replaceChildren();
    const instructions = document.querySelector("#assessment-instructions");
    instructions.textContent = "Оценивание проходит в два шага. Сначала сравните критерии между собой: для каждой пары укажите, какой критерий важнее. Здесь всегда используется шкала Саати 1/9–9, а центр 1 означает равную важность: двигайте ползунок в сторону того критерия, который важнее. Сравнение, которое вы не выбрали, не считается ответом: передвиньте ползунок или нажмите «Выбрать „равная важность“». Затем оцените объекты: выбранный администратором метод применяется только на этом шаге — попарные сравнения или шкала соответствия 1–7.";
    const resultPanel = document.querySelector("#assessment-results"); resultPanel.replaceChildren(); resultPanel.hidden = !data.ownResult && !data.groupResult;
    if (data.ownResult || data.groupResult) {
      const heading = document.createElement("h3"); heading.textContent = "Результаты"; resultPanel.append(heading);
      const renderTable = (title, rows) => {
        const label = document.createElement("h4"); label.textContent = title; resultPanel.append(label);
        const ranked = rankRows(rows);
        resultPanel.append(makeTable(["Место", "Объект", "Балл"], ranked.map((item) => [item.place, item.title, Number(item.score).toFixed(4)])));
        renderColumnChart(resultPanel, ranked, `${title} — столбчатая диаграмма`);
      };
      const tools = document.createElement("div"); tools.className = "report-tools";
      const pdfButton = (label, action) => {
        const control = document.createElement("button"); control.type = "button"; control.className = "secondary-button"; control.textContent = label;
        control.addEventListener("click", async () => { try { await action(); } catch (error) { await showAssessmentError(error); } });
        tools.append(control);
      };
      if (data.ownResult) pdfButton("Сохранить мой результат в PDF", () => printOwnReport(data, reportUi));
      if (data.groupResult) pdfButton("Групповой отчёт (PDF)", async () => printGroupReport(await api(`/api/researches/${data.assignment.research_id}/report`), null, reportUi));
      resultPanel.append(tools);
      if (data.ownResult) renderTable("Ваш рейтинг объектов", data.ownResult.alternatives);
      if (data.groupResult) renderTable(`Общий результат экспертов · ${data.groupResult.expertCount} анкет · Kendall W: ${data.groupResult.kendallW == null ? "н/д" : data.groupResult.kendallW.toFixed(3)}`, data.groupResult.alternatives);
      else if (data.ownResult) { const pending = document.createElement("p"); pending.textContent = "Общий результат появится, когда все эксперты отправят анкету или завершится срок оценивания."; resultPanel.append(pending); }
    }
    renderConsistency(data.consistency);
    const makePhase = (title, help) => {
      const phase = document.createElement("section"); phase.className = "assessment-phase";
      const heading = document.createElement("h4"); heading.textContent = title;
      const description = document.createElement("p"); description.className = "phase-help"; description.textContent = help;
      const body = document.createElement("div"); body.className = "assessment-questions";
      phase.append(heading, description, body); container.append(phase); return body;
    };
    const criterionQuestions = data.questions.filter((question) => question.type === "pairwise" && question.comparisonKind === "criteria");
    const criteriaBody = makePhase("Шаг 1. Сравнение критериев", "Эти сравнения всегда выполняются по шкале Саати 1/9–9. Рейтинговая шкала 1–7 относится только к оценке объектов на следующем шаге.");
    if (criterionQuestions.length) {
      for (const question of criterionQuestions) {
        const card = document.createElement("article"); card.className = "question-card";
        const context = document.createElement("p"); context.className = "question-context"; context.textContent = question.groupTitle;
        const heading = document.createElement("h4"); heading.textContent = `${question.firstTitle}  ↔  ${question.secondTitle}`;
        card.append(context, heading, makePairwiseSlider(question, data.responses, assessmentEditable)); criteriaBody.append(card);
      }
    } else {
      const empty = document.createElement("p"); empty.className = "list-empty"; empty.textContent = "У исследования один критерий, поэтому сравнивать критерии между собой не требуется."; criteriaBody.append(empty);
    }

    const alternativeQuestions = data.questions.filter((question) => question.type === "rating" || question.comparisonKind === "alternatives");
    const alternativeHelp = data.assignment.alternative_method === "rating_1_7"
      ? "Шаг 2. Оцените соответствие каждого объекта каждому конечному критерию от 1 (не соответствует) до 7 (полностью соответствует)."
      : "Шаг 2. Для каждой пары объектов отметьте, какой объект предпочтительнее по показанному критерию; используется та же шкала Саати.";
    const alternativesBody = makePhase("Шаг 2. Оценивание объектов", alternativeHelp);
    if (data.assignment.alternative_method === "rating_1_7") {
      const byAlternative = new Map();
      for (const question of alternativeQuestions) {
        if (!byAlternative.has(question.itemId)) byAlternative.set(question.itemId, []);
        byAlternative.get(question.itemId).push(question);
      }
      for (const questions of byAlternative.values()) {
        const firstQuestion = questions[0]; const card = document.createElement("article"); card.className = "question-card alternative-rating-card";
        const heading = document.createElement("h4"); heading.textContent = firstQuestion.itemTitle; card.append(heading);
        if (firstQuestion.itemImageUrl) { const image = document.createElement("img"); image.className = "question-image"; image.src = firstQuestion.itemImageUrl; image.alt = firstQuestion.itemTitle; image.loading = "lazy"; card.append(image); }
        for (const question of questions) card.append(makeRatingControl(question, data.responses, assessmentEditable));
        alternativesBody.append(card);
      }
    } else {
      for (const question of alternativeQuestions) {
        const card = document.createElement("article"); card.className = "question-card";
        const context = document.createElement("p"); context.className = "question-context"; context.textContent = question.groupTitle;
        const heading = document.createElement("h4"); heading.textContent = `${question.firstTitle}  ↔  ${question.secondTitle}`; card.append(context, heading);
        if (question.firstImageUrl || question.secondImageUrl) {
          const pair = document.createElement("div"); pair.className = "comparison-images";
          for (const [label, source] of [[question.firstTitle, question.firstImageUrl], [question.secondTitle, question.secondImageUrl]]) {
            const figure = document.createElement("figure"); figure.className = "comparison-image";
            const caption = document.createElement("figcaption"); caption.textContent = label;
            if (source) { const image = document.createElement("img"); image.src = source; image.alt = label; image.loading = "lazy"; figure.append(image); }
            else { const placeholder = document.createElement("div"); placeholder.className = "alternative-placeholder"; placeholder.textContent = "Изображение отсутствует"; figure.append(placeholder); }
            figure.append(caption); pair.append(figure);
          }
          card.append(pair);
        }
        const select = document.createElement("select"); select.className = "pairwise-control"; select.dataset.responseKey = question.key; select.dataset.kind = "pairwise"; select.disabled = !assessmentEditable;
        const prompt = document.createElement("option"); prompt.value = ""; prompt.textContent = "Выберите относительную важность"; select.append(prompt);
        for (const [value, label] of comparisonOptions(question)) { const option = document.createElement("option"); option.value = String(value); option.textContent = label; select.append(option); }
        if (question.key in data.responses) select.value = String(data.responses[question.key]);
        select.addEventListener("change", scheduleDraftSave); card.append(select); alternativesBody.append(card);
      }
    }
    document.querySelector("#save-assessment").hidden = !assessmentEditable;
    document.querySelector("#submit-assessment").hidden = !assessmentEditable;
    document.querySelector("#assessment-panel").hidden = false;
    document.querySelector("#assessment-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) { showDashboardMessage(error.message, true); }
}

function collectAssessmentResponses() {
  const responses = {};
  for (const control of document.querySelectorAll("[data-response-key]")) {
    if (control.dataset.kind === "rating" && control.dataset.answered !== "1") continue;
    if (control.dataset.kind === "pairwise" && !control.value) continue;
    if (control.dataset.kind === "pairwise-slider" && control.dataset.answered !== "1") continue;
    responses[control.dataset.responseKey] = control.dataset.kind === "pairwise-slider"
      ? sliderPositions[Number(control.value)]
      : Number(control.value);
  }
  return responses;
}

// Only answers changed in this tab are sent, together with the revision they were based on.
async function performSave() {
  if (!assessmentEditable || !activeAssignmentId) return;
  const assignmentId = activeAssignmentId;
  const changed = Object.fromEntries(Object.entries(collectAssessmentResponses()).filter(([key, value]) => savedResponses[key] !== value));
  if (!Object.keys(changed).length) return;
  const result = await api(`/api/my/assignments/${assignmentId}/save`, { method: "POST", body: JSON.stringify({ baseRevision: sessionRevision, responses: changed }) });
  if (assignmentId !== activeAssignmentId) return;
  sessionRevision = result.revision;
  Object.assign(savedResponses, changed);
  renderConsistency(result.consistency);
  const status = document.querySelector("#assessment-status");
  status.classList.remove("error"); status.textContent = `Черновик сохранён · ${Object.keys(savedResponses).length} ответов.`;
}

async function showAssessmentError(error) {
  // The server copy is newer than this tab: reload it instead of overwriting it.
  if (error.status === 409) { clearTimeout(saveTimer); saveTimer = null; await openAssessment(activeAssignmentId); }
  const status = document.querySelector("#assessment-status"); status.classList.add("error"); status.textContent = error.message;
}

async function saveAssessmentDraft() {
  const button = document.querySelector("#save-assessment");
  if (button) button.disabled = true;
  // Saves run one at a time, so each one is based on the revision returned by the previous one.
  const run = saveChain.then(performSave);
  saveChain = run.catch(() => {});
  try { await run; }
  catch (error) { await showAssessmentError(error); throw error; }
  finally { if (button) button.disabled = false; }
}

function scheduleDraftSave() {
  if (!assessmentEditable) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; saveAssessmentDraft().catch(() => {}); }, 900);
}

async function loadAccount() {
  try {
    const result = await api("/api/auth/me");
    loginPanel.hidden = true;
    bootstrapPanel.hidden = true;
    dashboard.hidden = false;
    document.querySelector("#signed-in-as").textContent = `Вы вошли как ${result.user.displayName} (${result.user.login}).`;
    passwordChangeRequired = Boolean(result.user.mustChangePassword);
    if (passwordChangeRequired) {
      adminGrid.hidden = researchListCard.hidden = expertHome.hidden = true;
      openPasswordDialog();
      return true;
    }
    const adminWorkspace = result.workspaces.find((space) => space.role === "admin");
    adminGrid.hidden = !adminWorkspace;
    researchListCard.hidden = !adminWorkspace;
    expertHome.hidden = Boolean(adminWorkspace);
    if (!adminWorkspace) {
      document.querySelector("#dashboard-title").textContent = "Кабинет эксперта";
      showDashboardMessage("Здесь отображаются только назначенные вам исследования.");
      await loadExpertAssignments();
      return true;
    }
    activeWorkspaceId = adminWorkspace.id;
    document.querySelector("#dashboard-title").textContent = `Управление: ${adminWorkspace.name}`;
    document.querySelector("input[name=timezone]").value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    showDashboardMessage("");
    await loadAdminLists();
    return true;
  } catch {
    // Not signed in; leave the public landing page and login form visible.
    return false;
  }
}

async function loadLocalSetup() {
  try {
    const state = await api("/api/setup/status");
    if (state.localSetupAvailable) {
      loginPanel.hidden = true;
      bootstrapPanel.hidden = false;
    }
  } catch { /* Local setup is unavailable until D1 migrations are applied. */ }
}

try {
  const response = await fetch("/api/health", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Service unavailable");
  const health = await response.json();
  if (health.status !== "ok") throw new Error("Service unavailable");
  statusDot.classList.add("online");
  statusText.textContent = "Сервис доступен";
} catch {
  statusDot.classList.add("offline");
  statusText.textContent = "Сервис временно недоступен";
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector("button");
  const form = new FormData(loginForm);
  button.disabled = true;
  authMessage.classList.remove("error");
  authMessage.textContent = "Выполняется вход…";
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ login: form.get("login"), password: form.get("password") }),
      credentials: "same-origin",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось выполнить вход.");
    loginForm.reset();
    await loadAccount();
  } catch (error) {
    authMessage.classList.add("error");
    authMessage.textContent = error instanceof Error ? error.message : "Не удалось выполнить вход.";
  } finally {
    button.disabled = false;
  }
});

expertForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(expertForm);
  const button = expertForm.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api(`/api/workspaces/${activeWorkspaceId}/experts`, { method: "POST", body: JSON.stringify({ login: form.get("login"), displayName: form.get("displayName"), ...(form.get("password") ? { password: form.get("password") } : {}) }) });
    expertForm.reset();
    showDashboardMessage("Эксперт добавлен.");
    await loadAdminLists();
  } catch (error) { showDashboardMessage(error.message, true); }
  finally { button.disabled = false; }
});

researchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(researchForm);
  const iso = (value) => value ? new Date(value).toISOString() : null;
  try {
    await api(`/api/workspaces/${activeWorkspaceId}/researches`, { method: "POST", body: JSON.stringify({ title: form.get("title"), objective: form.get("objective"), method: form.get("method"), presentation: form.get("presentation"), timezone: form.get("timezone"), opensAt: iso(form.get("opensAt")), closesAt: iso(form.get("closesAt")), expertIds: [...selectedResearchExpertIds] }) });
    researchForm.reset();
    selectedResearchExpertIds.clear();
    document.querySelector("#research-expert-search").value = "";
    document.querySelector("input[name=timezone]").value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    showDashboardMessage("Черновик исследования создан.");
    await loadAdminLists();
  } catch (error) { showDashboardMessage(error.message, true); }
});

const passwordDialog = document.querySelector("#password-dialog");
const passwordForm = document.querySelector("#password-form");

function openPasswordDialog() {
  passwordForm.reset();
  document.querySelector("#password-message").textContent = "";
  document.querySelector("#password-help").textContent = passwordChangeRequired
    ? "Вам выдан временный пароль. Задайте свой, чтобы продолжить работу."
    : "После смены пароля вход на других устройствах будет завершён.";
  document.querySelector("#cancel-password").textContent = passwordChangeRequired ? "Выйти" : "Отмена";
  passwordDialog.showModal();
}

async function signOut() {
  try { await api("/api/auth/logout", { method: "POST", body: "{}" }); } finally { location.reload(); }
}

document.querySelector("#change-password-button").addEventListener("click", openPasswordDialog);
passwordDialog.addEventListener("cancel", (event) => { if (passwordChangeRequired) event.preventDefault(); });
// Chrome closes a dialog on a repeated Escape even when "cancel" is prevented.
passwordDialog.addEventListener("close", () => { if (passwordChangeRequired) passwordDialog.showModal(); });
document.querySelector("#cancel-password").addEventListener("click", () => { if (passwordChangeRequired) signOut(); else passwordDialog.close(); });
passwordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(passwordForm);
  const message = document.querySelector("#password-message");
  if (form.get("newPassword") !== form.get("repeatPassword")) { message.textContent = "Новый пароль и повтор не совпадают."; return; }
  try {
    await api("/api/auth/password", { method: "POST", body: JSON.stringify({ currentPassword: form.get("currentPassword"), newPassword: form.get("newPassword") }) });
    const wasRequired = passwordChangeRequired;
    passwordChangeRequired = false;
    passwordDialog.close();
    if (wasRequired) await loadAccount();
    showDashboardMessage("Пароль изменён.");
  } catch (error) { message.textContent = error.message; }
});

document.querySelector("#password-reset-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = new FormData(event.currentTarget);
  try {
    await api(`/api/workspaces/${activeWorkspaceId}/experts/${form.get("id")}/password`, { method: "POST", body: JSON.stringify({ password: form.get("password") }) });
    document.querySelector("#password-reset-dialog").close(); showDashboardMessage("Временный пароль задан.");
  } catch (error) { document.querySelector("#password-reset-message").textContent = error.message; }
});
document.querySelector("#cancel-password-reset").addEventListener("click", () => document.querySelector("#password-reset-dialog").close());

document.querySelector("#logout-button").addEventListener("click", async () => {
  await signOut();
});

const accountReady = await loadAccount();
if (!accountReady) await loadLocalSetup();

bootstrapForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(bootstrapForm);
  const login = String(form.get("login")).trim();
  const password = String(form.get("password"));
  const button = bootstrapForm.querySelector("button");
  button.disabled = true;
  bootstrapMessage.classList.remove("error");
  bootstrapMessage.textContent = "Создаём администратора…";
  try {
    await api("/api/setup/bootstrap", { method: "POST", body: JSON.stringify({ login, displayName: login, password, workspaceName: "Моё рабочее пространство" }) });
    await api("/api/auth/login", { method: "POST", body: JSON.stringify({ login, password }) });
    bootstrapForm.reset();
    await loadAccount();
  } catch (error) {
    bootstrapMessage.classList.add("error");
    bootstrapMessage.textContent = error.message;
  } finally { button.disabled = false; }
});

structureForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const criteria = parseCriteriaTree(structureForm.elements.criteria.value);
    const alternatives = alternativeDrafts.map((item) => ({ ...(item.id ? { id: item.id } : {}), title: String(item.title ?? "").trim() }));
    const result = await api(`/api/researches/${activeResearchId}`, { method: "PUT", body: JSON.stringify({ goal: structureForm.elements.goal.value, presentation: activeResearchPresentation, criteria, alternatives }) });
    alternativeDrafts = result.alternatives.map((saved, index) => ({ ...alternativeDrafts[index], id: saved.id, title: saved.title, hasImage: saved.hasImage, imageUrl: saved.imageUrl }));
    renderAlternativeDrafts();
    let uploading = 0;
    const uploadTotal = alternativeDrafts.filter((item) => item.file && activeResearchPresentation === "image").length;
    for (const item of alternativeDrafts) {
      if (!item.file || activeResearchPresentation !== "image") continue;
      uploading++;
      showDashboardMessage(`Загружаю изображения: ${uploading} из ${uploadTotal}…`);
      const form = new FormData(); form.append("image", item.file, item.file.name);
      const response = await fetch(`/api/researches/${activeResearchId}/alternatives/${item.id}/image`, { method: "POST", credentials: "same-origin", body: form, headers: { accept: "application/json" } });
      const uploaded = await response.json();
      if (!response.ok) throw new Error(uploaded.error || "Не удалось загрузить изображение.");
      item.file = null; item.previewUrl = null; item.hasImage = true; item.imageUrl = uploaded.imageUrl;
    }
    renderAlternativeDrafts();
    showDashboardMessage(`Сохранено: ${result.criteria} критериев, ${result.leafCriteria} конечных критериев и ${result.alternatives.length} объектов.`);
  } catch (error) { showDashboardMessage(error.message, true); }
});

document.querySelector("#alternative-count").addEventListener("input", (event) => {
  const parsed = Number.parseInt(event.currentTarget.value, 10);
  if (!Number.isInteger(parsed) || parsed < 2 || parsed > 200) return;
  while (alternativeDrafts.length < parsed) alternativeDrafts.push({ id: null, title: `Объект ${alternativeDrafts.length + 1}`, hasImage: false, imageUrl: null, file: null });
  alternativeDrafts.length = parsed;
  renderAlternativeDrafts();
});

structureForm.elements.presentation.addEventListener("change", (event) => {
  activeResearchPresentation = event.currentTarget.value;
  renderAlternativeDrafts();
});

document.querySelector("#activate-research").addEventListener("click", async () => {
  if (!activeResearchId || !confirm("Запустить исследование? После запуска структуру нельзя будет редактировать.")) return;
  try {
    const result = await api(`/api/researches/${activeResearchId}/activate`, { method: "POST", body: "{}" });
    showDashboardMessage(result.research.status === "scheduled" ? "Исследование запланировано и начнётся в указанное время." : "Исследование запущено.");
    researchEditor.hidden = true;
    await loadAdminLists();
  } catch (error) { showDashboardMessage(error.message, true); }
});

document.querySelector("#close-editor").addEventListener("click", () => { researchEditor.hidden = true; activeResearchId = null; });

document.querySelector("#save-assessment").addEventListener("click", () => { saveAssessmentDraft().catch(() => {}); });
document.querySelector("#submit-assessment").addEventListener("click", async () => {
  const button = document.querySelector("#submit-assessment"); button.disabled = true;
  try {
    clearTimeout(saveTimer); saveTimer = null;
    // Saved first, so that the warning below describes exactly what is about to be submitted.
    await saveAssessmentDraft();
    const inconsistent = lastConsistency.filter((matrix) => matrix.consistencyWarning).map((matrix) => `• ${matrixLabel(matrix)}: ${formatCr(matrix)}`);
    const warning = inconsistent.length ? `Есть противоречия в сравнениях:\n${inconsistent.join("\n")}\nВы можете вернуться и проверить их.\n\n` : "";
    if (!confirm(`${warning}Отправить анкету? После отправки ответы нельзя будет изменить.`)) return;
    const result = await api(`/api/my/assignments/${activeAssignmentId}/submit`, { method: "POST", body: JSON.stringify({ baseRevision: sessionRevision }) });
    const status = document.querySelector("#assessment-status"); status.classList.remove("error"); status.textContent = `Анкета отправлена. Сохранено ответов: ${result.responseCount}.`;
    assessmentEditable = false;
    for (const control of document.querySelectorAll("#assessment-questions [data-response-key], #assessment-questions .equal-choice")) control.disabled = true;
    button.hidden = true; document.querySelector("#save-assessment").hidden = true;
    await loadExpertAssignments();
    await openAssessment(activeAssignmentId);
  } catch (error) {
    await showAssessmentError(error);
  } finally { button.disabled = false; }
});

document.querySelector("#close-assessment").addEventListener("click", async () => {
  clearTimeout(saveTimer); saveTimer = null;
  if (assessmentEditable && activeAssignmentId) { try { await saveAssessmentDraft(); } catch { return; } }
  document.querySelector("#assessment-panel").hidden = true; activeAssignmentId = null;
});

