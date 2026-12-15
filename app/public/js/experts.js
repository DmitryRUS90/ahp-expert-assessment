// The expert directory and the checklist used to assign experts to a research.
import { h, api, post, toast, dialog, confirmDialog, menu, field, input, empty } from "./ui.js";
import { appFrame } from "./layout.js";

const matches = (expert, query) => `${expert.display_name} ${expert.login}`.toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru"));

export function expertPicker(experts, selectedIds) {
  const active = experts.filter((expert) => expert.is_active && expert.workspace_active);
  const selected = new Set(selectedIds.filter((id) => active.some((expert) => expert.id === id)));
  const count = h("span", { class: "muted" });
  const update = () => { count.textContent = `выбрано ${selected.size}`; };
  const rows = active.map((expert) => {
    const box = h("input", { type: "checkbox", checked: selected.has(expert.id), onchange: () => { if (box.checked) selected.add(expert.id); else selected.delete(expert.id); update(); } });
    return { expert, node: h("label", { class: "check" }, box, h("span", {}, expert.display_name, h("small", {}, expert.login))) };
  });
  const search = h("input", { type: "search", class: "input", placeholder: "Поиск по имени или логину", "aria-label": "Поиск экспертов",
    oninput: () => { for (const row of rows) row.node.hidden = !matches(row.expert, search.value); },
    onkeydown: (event) => { if (event.key === "Enter") event.preventDefault(); } });
  update();
  const node = h("fieldset", { class: "picker" }, h("legend", {}, "Эксперты · ", count),
    active.length > 6 ? search : null,
    h("div", { class: "picker-list" }, rows.length ? rows.map((row) => row.node) : empty("Сначала добавьте экспертов в разделе «Эксперты».")));
  return { node, selected: () => [...selected] };
}

export async function expertsView(ctx) {
  const { experts } = await api(`/api/workspaces/${ctx.workspace.id}/experts`);
  const list = h("ul", { class: "card people" });
  const rows = experts.map((expert) => ({ expert, node: row(ctx, expert) }));
  list.append(...rows.map((item) => item.node), rows.length ? "" : h("li", {}, empty("Экспертов пока нет.")));
  const search = h("input", { type: "search", class: "input search", placeholder: "Поиск по имени или логину", "aria-label": "Поиск эксперта",
    oninput: () => { for (const item of rows) item.node.hidden = !matches(item.expert, search.value); } });
  return { title: "Эксперты", nodes: appFrame(ctx, "experts",
    h("div", { class: "page-head" }, h("h1", {}, "Эксперты"), h("button", { type: "button", class: "btn btn-primary", onclick: () => addExpert(ctx) }, "+ Добавить эксперта")),
    experts.length > 6 ? search : null, list) };
}

function row(ctx, expert) {
  const base = `/api/workspaces/${ctx.workspace.id}/experts/${expert.id}`;
  const note = !expert.workspace_active ? " · исключён" : !expert.is_active ? " · учётная запись отключена" : "";
  return h("li", { class: expert.workspace_active ? "" : "inactive" },
    h("div", {}, h("div", { class: "name" }, expert.display_name), h("div", { class: "muted small" }, expert.login, note)),
    expert.workspace_active ? menu("⋯", [
      { label: "Изменить", action: () => editExpert(ctx, expert) },
      { label: "Задать временный пароль", action: () => resetPassword(ctx, expert) },
      { label: "Исключить", danger: true, action: async () => {
        if (!await confirmDialog({ title: "Исключить эксперта?", text: [`«${expert.display_name}» потеряет доступ к рабочему пространству. Прошлые результаты сохранятся, незавершённые анкеты будут закрыты.`], confirmLabel: "Исключить", danger: true })) return;
        await api(base, { method: "DELETE" });
        toast("Эксперт исключён; история оценок сохранена.");
        await ctx.refresh();
      } },
    ], { className: "btn btn-icon", ariaLabel: `Действия: ${expert.display_name}` }) : null);
}

function addExpert(ctx) {
  dialog({
    title: "Добавить эксперта", submitLabel: "Добавить",
    content: [
      field("Имя эксперта", input("displayName", { required: true, maxlength: "120" })),
      field("Логин", input("login", { required: true, minlength: "3", maxlength: "120", autocomplete: "off" })),
      field("Пароль, не короче 12 символов", input("password", { type: "password", minlength: "12", maxlength: "256", autocomplete: "new-password" }), "Чтобы добавить уже существующую учётную запись, оставьте пароль пустым."),
    ],
    submit: async (data) => {
      await post(`/api/workspaces/${ctx.workspace.id}/experts`, { login: data.get("login"), displayName: data.get("displayName"), ...(data.get("password") ? { password: data.get("password") } : {}) });
      toast("Эксперт добавлен.");
      await ctx.refresh();
    },
  });
}

function editExpert(ctx, expert) {
  dialog({
    title: "Изменить эксперта", submitLabel: "Сохранить",
    content: [
      h("p", { class: "dialog-text" }, "Имя и логин принадлежат учётной записи и изменятся во всех рабочих пространствах этого человека."),
      field("Имя эксперта", input("displayName", { required: true, maxlength: "120", value: expert.display_name })),
      field("Логин", input("login", { required: true, minlength: "3", maxlength: "120", value: expert.login })),
    ],
    submit: async (data) => {
      await post(`/api/workspaces/${ctx.workspace.id}/experts/${expert.id}`, { login: data.get("login"), displayName: data.get("displayName") }, "PATCH");
      toast("Данные эксперта обновлены.");
      await ctx.refresh();
    },
  });
}

function resetPassword(ctx, expert) {
  dialog({
    title: "Временный пароль", submitLabel: "Задать пароль",
    content: [
      h("p", { class: "dialog-text" }, `«${expert.display_name}» (${expert.login}) будет выведен из системы и при следующем входе задаст свой пароль. Передайте временный пароль безопасным способом.`),
      field("Временный пароль, не короче 12 символов", input("password", { required: true, minlength: "12", maxlength: "256", autocomplete: "off" })),
    ],
    submit: async (data) => {
      await post(`/api/workspaces/${ctx.workspace.id}/experts/${expert.id}/password`, { password: data.get("password") });
      toast("Временный пароль задан.");
    },
  });
}
