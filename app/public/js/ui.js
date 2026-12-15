// Small DOM helpers shared by all screens. Text is always set as text, never as HTML.

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2).toLowerCase(), value);
    else if (name === "class") node.className = value;
    else if (name === "text") node.textContent = value;
    else if (name === "value") node.value = value;
    else if (name === "checked" || name === "disabled" || name === "hidden" || name === "selected" || name === "required") node[name] = true;
    else node.setAttribute(name, value === true ? "" : value);
  }
  add(node, children);
  return node;
}

export function add(node, children) {
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

export async function api(path, { quiet = false, ...options } = {}) {
  const json = options.body !== undefined && !(options.body instanceof FormData);
  let response, payload;
  try {
    response = await fetch(path, { ...options, credentials: "same-origin", headers: { accept: "application/json", ...(json ? { "content-type": "application/json" } : {}) } });
    payload = await response.json();
  } catch {
    throw Object.assign(new Error("Нет связи с сервисом. Проверьте интернет и повторите."), { status: response?.status ?? 0 });
  }
  if (!response.ok) {
    if (!quiet && response.status === 401) window.dispatchEvent(new Event("session-expired"));
    if (!quiet && payload.code === "password_change_required") window.dispatchEvent(new Event("password-required"));
    throw Object.assign(new Error(payload.error || "Не удалось выполнить запрос."), { status: response.status });
  }
  return payload;
}

export const post = (path, body = {}, method = "POST") => api(path, { method, body: JSON.stringify(body) });

let toastTimer = null;
export function toast(message, isError = false) {
  const box = document.querySelector("#toast");
  // A modal dialog covers the page, so the message has to live inside it to be seen.
  const host = document.querySelector("dialog[open]") ?? document.body;
  if (box.parentElement !== host) host.append(box);
  box.textContent = message;
  box.classList.toggle("error", isError);
  box.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("visible"), isError ? 7000 : 4000);
}

/** A button that stays disabled while its action runs and reports errors. */
export function actionButton(label, action, className = "btn", props = {}) {
  const button = h("button", { type: "button", class: className, ...props }, label);
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { await action(button); } catch (error) { toast(error.message, true); }
    finally { button.disabled = false; }
  });
  return button;
}

/**
 * A modal form. `submit(data)` may throw: the message is shown inside the dialog, which stays open.
 * With `locked`, the dialog cannot be dismissed; `cancel` then runs instead of closing it.
 */
export function dialog({ title, content, submitLabel, submit, cancelLabel = "Отмена", cancel, locked = false, extra }) {
  const message = h("p", { class: "form-error", role: "alert" });
  const submitButton = submit && h("button", { type: "submit", class: "btn btn-primary" }, submitLabel);
  let done = false;
  const close = () => { done = true; box.close(); };
  const form = h("form", { class: "stack" }, h("h2", {}, title), content, message,
    h("div", { class: "dialog-actions" }, extra,
      h("button", { type: "button", class: "btn", onclick: () => { if (cancel) cancel(); else close(); } }, cancelLabel), submitButton));
  const box = h("dialog", { class: "dialog" }, form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!submit) return;
    submitButton.disabled = true;
    message.textContent = "";
    try { if (await submit(new FormData(form)) !== false) close(); }
    catch (error) { message.textContent = error.message; }
    finally { submitButton.disabled = false; }
  });
  box.addEventListener("cancel", (event) => { if (locked) event.preventDefault(); });
  box.addEventListener("close", () => {
    // Chrome closes a dialog on a repeated Escape even when "cancel" is prevented.
    if (locked && !done && box.isConnected) { box.showModal(); return; }
    const notice = box.querySelector("#toast");
    if (notice) document.body.append(notice);
    box.remove();
  });
  document.body.append(box);
  box.showModal();
  return { close, box, form };
}

export function confirmDialog({ title, text, confirmLabel, danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const lines = [text].flat().map((line) => h("p", { class: "dialog-text" }, line));
    const view = dialog({ title, content: lines, submitLabel: confirmLabel, submit: () => { answer = true; } });
    if (danger) view.box.querySelector("[type=submit]").classList.add("btn-danger");
    view.box.addEventListener("close", () => resolve(answer));
  });
}

/** A drop-down button. Items: { label, action, danger, disabled, note }; falsy items are skipped. */
export function menu(label, items, { className = "btn", ariaLabel } = {}) {
  const list = h("div", { class: "menu-list", role: "menu", hidden: true });
  const toggle = h("button", { type: "button", class: className, "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": ariaLabel }, label);
  const root = h("div", { class: "menu" }, toggle, list);
  const close = () => { list.hidden = true; toggle.setAttribute("aria-expanded", "false"); document.removeEventListener("click", outside, true); document.removeEventListener("keydown", escape); };
  const outside = (event) => { if (!root.contains(event.target)) close(); };
  const escape = (event) => { if (event.key === "Escape") { close(); toggle.focus(); } };
  for (const item of items.filter(Boolean)) {
    list.append(h("button", { type: "button", role: "menuitem", class: item.danger ? "danger" : "", disabled: item.disabled,
      onclick: async () => { close(); try { await item.action(); } catch (error) { toast(error.message, true); } } },
      item.label, item.note ? h("small", {}, item.note) : null));
  }
  toggle.addEventListener("click", () => {
    if (!list.hidden) return close();
    list.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", escape);
    // Keep the list inside the window on narrow screens.
    list.classList.remove("to-right");
    if (list.getBoundingClientRect().left < 8) list.classList.add("to-right");
  });
  return root;
}

export const field = (label, control, hint) => h("label", { class: "field" }, h("span", {}, label), control, hint ? h("small", {}, hint) : null);
export const input = (name, props = {}) => h("input", { name, class: "input", ...props });
export const pill = (text, kind) => h("span", { class: `pill pill-${kind}` }, text);
export const progress = (part, total) => h("div", { class: "progress", role: "presentation" }, h("div", { style: `width:${total ? Math.round(part / total * 100) : 0}%` }));
export const back = (href, label) => h("a", { class: "back", href }, `← ${label}`);
export const empty = (text) => h("p", { class: "empty" }, text);
