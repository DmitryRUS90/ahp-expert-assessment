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
let alternativeDrafts = [];

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, credentials: "same-origin", headers: { accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}), ...options.headers } });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Не удалось выполнить запрос.");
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

async function loadAdminLists() {
  const [experts, research] = await Promise.all([
    api(`/api/workspaces/${activeWorkspaceId}/experts`),
    api(`/api/workspaces/${activeWorkspaceId}/researches`),
  ]);
  renderList(document.querySelector("#expert-list"), experts.experts, (item) => `${item.display_name} · ${item.login}${item.is_active ? "" : " · отключён"}`);
  const expertSelect = document.querySelector("#research-experts");
  expertSelect.replaceChildren();
  for (const expert of experts.experts.filter((item) => item.is_active)) {
    const option = document.createElement("option"); option.value = expert.id; option.textContent = `${expert.display_name} · ${expert.login}`; expertSelect.append(option);
  }
  const list = document.querySelector("#research-list");
  list.replaceChildren();
  if (!research.researches.length) {
    const empty = document.createElement("p"); empty.className = "list-empty"; empty.textContent = "Исследований пока нет."; list.append(empty);
  }
  for (const item of research.researches) {
    const row = document.createElement("article"); row.className = "research-row";
    const name = document.createElement("strong"); name.textContent = item.title;
    const meta = document.createElement("span"); meta.textContent = `${item.alternative_method === "pairwise" ? "Попарные сравнения" : "Шкала 1–7"} · ${item.alternative_presentation === "image" ? "изображения" : "подписи"} · черновик · экспертов: ${item.expert_count}`;
    const objective = document.createElement("p"); objective.textContent = item.objective || "Цель не указана";
    row.append(name, meta, objective);
    if (item.status === "draft") {
      const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Настроить структуру"; edit.dataset.researchId = item.id;
      edit.addEventListener("click", () => openResearchEditor(item.id, item.title));
      row.append(edit);
    }
    list.append(row);
  }
}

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

async function openAssessment(assignmentId) {
  try {
    if (activeAssignmentId && activeAssignmentId !== assignmentId && saveTimer) {
      clearTimeout(saveTimer); saveTimer = null;
      await saveAssessmentDraft();
    }
    const data = await api(`/api/my/assignments/${assignmentId}`);
    activeAssignmentId = assignmentId;
    assessmentEditable = data.editable;
    document.querySelector("#assessment-title").textContent = data.assignment.title;
    const status = document.querySelector("#assessment-status");
    status.classList.remove("error");
    status.textContent = data.submitted ? "Анкета отправлена. Ответы доступны только для просмотра." : data.status === "closed" ? "Срок завершён. Можно просмотреть сохранённые ответы." : data.status === "scheduled" ? "Оценивание ещё не началось." : `Ответов: ${Object.keys(data.responses).length} из ${data.questions.length}. Изменения сохраняются в черновик.`;
    const container = document.querySelector("#assessment-questions"); container.replaceChildren();
    const saatyOptions = [[1/9,"Вторая значительно важнее — 1/9"],[1/8,"Промежуточное значение — 1/8"],[1/7,"Вторая очень важнее — 1/7"],[1/6,"Промежуточное значение — 1/6"],[1/5,"Вторая сильно важнее — 1/5"],[1/4,"Промежуточное значение — 1/4"],[1/3,"Вторая умеренно важнее — 1/3"],[1/2,"Промежуточное значение — 1/2"],[1,"Одинаковая важность — 1"],[2,"Первая умеренно важнее — 2"],[3,"Первая умеренно важнее — 3"],[4,"Промежуточное значение — 4"],[5,"Первая сильно важнее — 5"],[6,"Промежуточное значение — 6"],[7,"Первая очень важнее — 7"],[8,"Промежуточное значение — 8"],[9,"Первая значительно важнее — 9"]];
    for (const [index, question] of data.questions.entries()) {
      const card = document.createElement("article"); card.className = "question-card";
      const context = document.createElement("p"); context.className = "question-context"; context.textContent = question.groupTitle;
      const heading = document.createElement("h4"); heading.textContent = question.type === "rating" ? question.itemTitle : `${question.firstTitle}  ↔  ${question.secondTitle}`;
      card.append(context, heading);
      if (question.type === "rating") {
        if (question.itemImageUrl) { const image = document.createElement("img"); image.className = "question-image"; image.src = question.itemImageUrl; image.alt = question.itemTitle; image.loading = "lazy"; card.append(image); }
        const wrapper = document.createElement("div"); wrapper.className = "rating-control";
        const low = document.createElement("span"); low.textContent = "1 · не соответствует";
        const slider = document.createElement("input"); slider.type = "range"; slider.min = "1"; slider.max = "7"; slider.step = "1"; slider.value = String(data.responses[question.key] ?? 1); slider.dataset.responseKey = question.key; slider.dataset.kind = "rating"; slider.dataset.answered = question.key in data.responses ? "1" : "0"; slider.disabled = !assessmentEditable;
        const value = document.createElement("output"); value.className = "rating-value"; value.textContent = question.key in data.responses ? String(data.responses[question.key]) : "—";
        slider.addEventListener("input", () => { slider.dataset.answered = "1"; value.textContent = slider.value; scheduleDraftSave(); });
        const high = document.createElement("span"); high.textContent = "7 · полностью соответствует";
        wrapper.append(low, slider, high, value); card.append(wrapper);
      } else {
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
        for (const [value, label] of saatyOptions) { const option = document.createElement("option"); option.value = String(value); option.textContent = label; select.append(option); }
        if (question.key in data.responses) select.value = String(data.responses[question.key]);
        select.addEventListener("change", scheduleDraftSave); card.append(select);
      }
      container.append(card);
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
    responses[control.dataset.responseKey] = control.dataset.kind === "rating" ? Number(control.value) : Number(control.value);
  }
  return responses;
}

async function saveAssessmentDraft() {
  if (!assessmentEditable || !activeAssignmentId) return;
  const button = document.querySelector("#save-assessment");
  if (button) button.disabled = true;
  try {
    const result = await api(`/api/my/assignments/${activeAssignmentId}/save`, { method: "POST", body: JSON.stringify({ responses: collectAssessmentResponses() }) });
    const status = document.querySelector("#assessment-status");
    status.classList.remove("error"); status.textContent = `Черновик сохранён · ${Object.keys(collectAssessmentResponses()).length} ответов.`;
    return result;
  } catch (error) {
    const status = document.querySelector("#assessment-status"); status.classList.add("error"); status.textContent = error.message;
    throw error;
  } finally { if (button) button.disabled = false; }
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
  try {
    await api(`/api/workspaces/${activeWorkspaceId}/experts`, { method: "POST", body: JSON.stringify({ login: form.get("login"), displayName: form.get("displayName"), ...(form.get("password") ? { password: form.get("password") } : {}) }) });
    expertForm.reset();
    showDashboardMessage("Эксперт добавлен.");
    await loadAdminLists();
  } catch (error) { showDashboardMessage(error.message, true); }
});

researchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(researchForm);
  const iso = (value) => value ? new Date(value).toISOString() : null;
  try {
    await api(`/api/workspaces/${activeWorkspaceId}/researches`, { method: "POST", body: JSON.stringify({ title: form.get("title"), objective: form.get("objective"), method: form.get("method"), presentation: form.get("presentation"), timezone: form.get("timezone"), opensAt: iso(form.get("opensAt")), closesAt: iso(form.get("closesAt")), expertIds: form.getAll("expertIds") }) });
    researchForm.reset();
    document.querySelector("input[name=timezone]").value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    showDashboardMessage("Черновик исследования создан.");
    await loadAdminLists();
  } catch (error) { showDashboardMessage(error.message, true); }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST", body: "{}" }); } finally { location.reload(); }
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
  if (!confirm("Отправить анкету? После отправки ответы нельзя будет изменить.")) return;
  const button = document.querySelector("#submit-assessment"); button.disabled = true;
  try {
    clearTimeout(saveTimer); saveTimer = null;
    await saveAssessmentDraft();
    const result = await api(`/api/my/assignments/${activeAssignmentId}/submit`, { method: "POST", body: "{}" });
    const status = document.querySelector("#assessment-status"); status.classList.remove("error"); status.textContent = `Анкета отправлена. Сохранено ответов: ${result.responseCount}.`;
    assessmentEditable = false;
    for (const control of document.querySelectorAll("#assessment-questions [data-response-key]")) control.disabled = true;
    button.hidden = true; document.querySelector("#save-assessment").hidden = true;
    await loadExpertAssignments();
  } catch (error) {
    const status = document.querySelector("#assessment-status"); status.classList.add("error"); status.textContent = error.message;
  } finally { button.disabled = false; }
});

document.querySelector("#close-assessment").addEventListener("click", async () => {
  clearTimeout(saveTimer); saveTimer = null;
  if (assessmentEditable && activeAssignmentId) { try { await saveAssessmentDraft(); } catch { return; } }
  document.querySelector("#assessment-panel").hidden = true; activeAssignmentId = null;
});