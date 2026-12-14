import { h, api, post, dialog, field, input } from "./ui.js";
import { footer } from "./layout.js";

const centered = (...content) => [
  h("main", { class: "auth" },
    h("div", { class: "brand brand-large" }, h("img", { src: "/logo.svg", alt: "", width: "40", height: "40" }), h("span", {}, "Экспертная оценка")),
    content),
  footer(),
];

/** The sign-in card, or the one-time administrator form on a fresh local installation. */
export async function loginView(ctx) {
  let setup = false;
  let unavailable = false;
  try { setup = (await api("/api/setup/status", { quiet: true })).localSetupAvailable; } catch { /* migrations not applied yet */ }
  try { await api("/api/health", { quiet: true }); } catch { unavailable = true; }

  const message = h("p", { class: "form-error", role: "alert" }, unavailable ? "Сервис временно недоступен." : "");
  const password = input("password", { type: "password", required: true, maxlength: "256", autocomplete: setup ? "new-password" : "current-password", ...(setup ? { minlength: "12" } : {}) });
  const button = h("button", { type: "submit", class: "btn btn-primary btn-large" }, setup ? "Создать и войти" : "Войти");
  const form = h("form", { class: "card stack auth-card" },
    h("h1", {}, setup ? "Первый запуск" : "Вход"),
    setup ? h("p", { class: "muted" }, "Создайте администратора. Форма доступна один раз и только при локальном запуске.") : null,
    field("Логин", input("login", { required: true, minlength: "3", maxlength: "120", autocomplete: "username", ...(setup ? { value: "dmitryrus" } : {}) })),
    field(setup ? "Пароль, не короче 12 символов" : "Пароль", password),
    message, button,
    setup ? null : h("p", { class: "hint" }, "Забыли пароль? Обратитесь к администратору исследования."));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const credentials = { login: String(data.get("login")).trim(), password: data.get("password") };
    button.disabled = true;
    message.textContent = "";
    try {
      if (setup) await api("/api/setup/bootstrap", { method: "POST", quiet: true, body: JSON.stringify({ ...credentials, displayName: credentials.login, workspaceName: "Моё рабочее пространство" }) });
      await api("/api/auth/login", { method: "POST", quiet: true, body: JSON.stringify(credentials) });
      await ctx.signedIn();
    } catch (error) { message.textContent = error.message; }
    finally { button.disabled = false; }
  });
  return { title: "Вход", nodes: centered(form, h("p", { class: "tagline" }, "Сравнение альтернатив методом анализа иерархий. Ваши ответы видите только вы и администратор.")) };
}

/** `required` is the forced change of a temporary password: the only way out is signing out. */
export function passwordDialog(ctx, required = false) {
  if (document.querySelector("dialog.password")) return;
  const content = [];
  content.push(h("p", { class: "dialog-text" }, required ? "Вам выдан временный пароль. Задайте свой, чтобы продолжить работу." : "После смены пароля вход на других устройствах будет завершён."),
    field("Текущий пароль", input("currentPassword", { type: "password", required: true, maxlength: "256", autocomplete: "current-password" })),
    field("Новый пароль, не короче 12 символов", input("newPassword", { type: "password", required: true, minlength: "12", maxlength: "256", autocomplete: "new-password" })),
    field("Новый пароль ещё раз", input("repeatPassword", { type: "password", required: true, minlength: "12", maxlength: "256", autocomplete: "new-password" })));
  const view = dialog({
    title: "Смена пароля", content, submitLabel: "Сменить пароль", locked: required,
    ...(required ? { cancelLabel: "Выйти", cancel: () => ctx.signOut() } : {}),
    submit: async (data) => {
      if (data.get("newPassword") !== data.get("repeatPassword")) throw new Error("Новый пароль и повтор не совпадают.");
      await post("/api/auth/password", { currentPassword: data.get("currentPassword"), newPassword: data.get("newPassword") });
      await ctx.passwordChanged(required);
    },
  });
  view.box.classList.add("password");
}
