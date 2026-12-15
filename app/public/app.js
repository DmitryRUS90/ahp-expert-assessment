// Entry point: the session, the address-bar router and switching between screens.
import { h, api, post, toast } from "./js/ui.js";
import { loginView, passwordDialog } from "./js/auth.js";
import { appFrame } from "./js/layout.js";
import { researchesView } from "./js/researches.js";
import { expertsView } from "./js/experts.js";
import { editorView } from "./js/editor.js";
import { resultsView, ownResultsView, publicView } from "./js/results.js";
import { myResearchesView, assessmentView } from "./js/assessment.js";

const root = document.querySelector("#app");
const ID = "([0-9a-f-]{36})";
const routes = [
  { pattern: /^#\/s\/([A-Za-z0-9_-]{20,64})$/, view: publicView, open: true },
  { pattern: /^#\/experts$/, view: expertsView, admin: true },
  { pattern: new RegExp(`^#/research/${ID}/edit$`, "i"), view: editorView, admin: true },
  { pattern: new RegExp(`^#/research/${ID}$`, "i"), view: resultsView, admin: true },
  { pattern: new RegExp(`^#/assessment/${ID}$`, "i"), view: assessmentView },
  { pattern: new RegExp(`^#/my/${ID}/results$`, "i"), view: ownResultsView },
];

const ctx = {
  user: null,
  workspace: null,
  go(hash) { if (location.hash === hash) render(); else location.hash = hash; },
  refresh: () => render({ keepScroll: true }),
  changePassword: () => passwordDialog(ctx),
  async signedIn() { await loadSession(); await render(); },
  async passwordChanged(wasRequired) {
    if (wasRequired) { await loadSession(); await render(); }
    toast("Пароль изменён.");
  },
  async signOut() {
    if (screen.leave && !await screen.leave()) return;
    screen = {};
    try { await post("/api/auth/logout"); } finally { history.replaceState(null, "", "#/"); location.reload(); }
  },
};

let screen = {};
let shownHash = location.hash;
let sequence = 0;

async function loadSession() {
  try {
    const { user, workspaces } = await api("/api/auth/me", { quiet: true });
    ctx.user = user;
    ctx.workspace = workspaces.find((space) => space.role === "admin") ?? null;
  } catch (error) {
    if (error.status && error.status !== 401) toast(error.message, true);
    ctx.user = ctx.workspace = null;
  }
}

async function render({ keepScroll = false } = {}) {
  const current = ++sequence;
  const hash = location.hash;
  const scrollY = window.scrollY;
  let route = routes.find((item) => item.pattern.test(hash));
  const params = route ? route.pattern.exec(hash).slice(1) : [];
  let view;
  if (route?.open) view = route.view;
  else if (!ctx.user) view = loginView;
  else if (ctx.user.mustChangePassword) view = null;
  else {
    if (route?.admin && !ctx.workspace) route = undefined;
    view = route?.view ?? (ctx.workspace ? researchesView : myResearchesView);
  }
  let next;
  try {
    if (view) next = await view(ctx, ...params);
    else {
      next = { title: "Смена пароля", nodes: appFrame(ctx, "", h("p", { class: "empty" }, "Сначала смените временный пароль.")) };
      passwordDialog(ctx, true);
    }
  } catch (error) {
    if (current !== sequence || error.status === 401) return;
    next = { title: "Ошибка", nodes: [h("main", { class: "page" }, h("div", { class: "card stack" }, h("p", {}, error.message), h("a", { class: "btn", href: "#/", onclick: () => { if (location.hash === "#/") render(); } }, "На главную")))] };
  }
  if (current !== sequence) return;
  screen.destroy?.();
  screen = next;
  shownHash = hash;
  root.replaceChildren(...next.nodes);
  document.title = next.title ? `${next.title} — Экспертная оценка` : "Экспертная оценка";
  window.scrollTo(0, keepScroll ? scrollY : 0);
  next.mounted?.();
}

window.addEventListener("hashchange", async () => {
  if (location.hash === shownHash) return;
  // A screen with unsaved work finishes saving first; if that fails, the expert stays on it.
  if (screen.leave && !await screen.leave()) { history.replaceState(null, "", shownHash || "#/"); return; }
  for (const box of document.querySelectorAll("dialog.dialog:not(.password)")) box.close();
  await render();
});
window.addEventListener("beforeunload", (event) => { if (screen.dirty?.()) event.preventDefault(); });
window.addEventListener("session-expired", () => {
  if (!ctx.user) return;
  ctx.user = ctx.workspace = null;
  screen.leave = screen.dirty = null;
  for (const box of document.querySelectorAll("dialog.dialog")) box.remove();
  toast("Сеанс завершён. Войдите снова.", true);
  render();
});
window.addEventListener("password-required", () => { if (ctx.user && !ctx.user.mustChangePassword) { ctx.user.mustChangePassword = true; render(); } });

await loadSession();
await render();
