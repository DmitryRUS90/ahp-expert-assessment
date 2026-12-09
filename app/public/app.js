const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");
const loginForm = document.querySelector("#login-form");
const authMessage = document.querySelector("#auth-message");
const dashboard = document.querySelector("#dashboard");
const dashboardMessage = document.querySelector("#dashboard-message");
const expertForm = document.querySelector("#expert-form");
const researchForm = document.querySelector("#research-form");
const adminGrid = document.querySelector(".admin-grid");
const researchListCard = document.querySelector(".research-list-card");
let activeWorkspaceId = null;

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
    const meta = document.createElement("span"); meta.textContent = `${item.alternative_method === "pairwise" ? "Попарные сравнения" : "Шкала 1–7"} · черновик · экспертов: ${item.expert_count}`;
    const objective = document.createElement("p"); objective.textContent = item.objective || "Цель не указана";
    row.append(name, meta, objective); list.append(row);
  }
}

async function loadAccount() {
  try {
    const result = await api("/api/auth/me");
    loginForm.closest(".auth-panel").hidden = true;
    dashboard.hidden = false;
    document.querySelector("#signed-in-as").textContent = `Вы вошли как ${result.user.displayName} (${result.user.login}).`;
    const adminWorkspace = result.workspaces.find((space) => space.role === "admin");
    adminGrid.hidden = !adminWorkspace;
    researchListCard.hidden = !adminWorkspace;
    if (!adminWorkspace) {
      document.querySelector("#dashboard-title").textContent = "Кабинет эксперта";
      showDashboardMessage("Вход выполнен. Экран экспертного оценивания будет добавлен следующим этапом.");
      return;
    }
    activeWorkspaceId = adminWorkspace.id;
    document.querySelector("#dashboard-title").textContent = `Управление: ${adminWorkspace.name}`;
    document.querySelector("input[name=timezone]").value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    showDashboardMessage("");
    await loadAdminLists();
  } catch {
    // Not signed in; leave the public landing page and login form visible.
  }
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
    await api(`/api/workspaces/${activeWorkspaceId}/researches`, { method: "POST", body: JSON.stringify({ title: form.get("title"), objective: form.get("objective"), method: form.get("method"), timezone: form.get("timezone"), opensAt: iso(form.get("opensAt")), closesAt: iso(form.get("closesAt")), expertIds: form.getAll("expertIds") }) });
    researchForm.reset();
    document.querySelector("input[name=timezone]").value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    showDashboardMessage("Черновик исследования создан.");
    await loadAdminLists();
  } catch (error) { showDashboardMessage(error.message, true); }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST", body: "{}" }); } finally { location.reload(); }
});

await loadAccount();