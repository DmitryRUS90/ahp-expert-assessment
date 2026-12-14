// The administrator's list of researches and the dialogs that create and schedule them.
import { h, api, post, toast, dialog, confirmDialog, menu, field, input, pill, progress, empty } from "./ui.js";
import { appFrame } from "./layout.js";
import { METHOD_NAME, shortDate, plural } from "./format.js";
import { expertPicker } from "./experts.js";

export const STATUS = { draft: ["Черновик", "draft"], scheduled: ["Запланировано", "wait"], active: ["Идёт", "warn"], closed: ["Готово", "done"], archived: ["В архиве", "draft"] };
const FILTERS = [["all", "Все", () => true], ["running", "Идут", (item) => item.status === "active" || item.status === "scheduled"],
  ["draft", "Черновики", (item) => item.status === "draft"], ["done", "Завершены", (item) => item.status === "closed" || item.status === "archived"]];
let filter = "all";

export async function researchesView(ctx) {
  const { researches } = await api(`/api/workspaces/${ctx.workspace.id}/researches`);
  const body = h("tbody");
  const holder = h("div", { class: "research-holder" });
  const filters = h("div", { class: "filters", role: "group", "aria-label": "Показать" });

  const draw = () => {
    filters.replaceChildren(...FILTERS.map(([key, label, match]) => h("button", { type: "button", class: "chip", "aria-pressed": String(filter === key),
      onclick: () => { filter = key; draw(); } }, `${label} ${researches.filter(match).length}`)));
    const rows = researches.filter(FILTERS.find(([key]) => key === filter)[2]);
    body.replaceChildren(...rows.map((item) => row(ctx, item)));
    holder.replaceChildren(rows.length
      ? h("table", { class: "table research-table" }, h("thead", {}, h("tr", {}, ["Название", "Статус", "Анкеты", "Срок", ""].map((text) => h("th", { scope: "col" }, text)))), body)
      : h("div", { class: "card" }, empty(researches.length ? "В этом разделе пусто." : "Исследований пока нет. Добавьте экспертов и создайте первое.")));
  };
  draw();

  return { title: "Исследования", nodes: appFrame(ctx, "researches",
    h("div", { class: "page-head" }, h("h1", {}, "Исследования"), h("button", { type: "button", class: "btn btn-primary", onclick: () => newResearch(ctx).catch((error) => toast(error.message, true)) }, "+ Новое исследование")),
    filters, holder) };
}

function row(ctx, item) {
  const [statusName, statusKind] = STATUS[item.status] ?? [item.status, "draft"];
  const running = item.status === "active" || item.status === "scheduled";
  const main = item.status === "draft"
    ? h("a", { class: "btn btn-soft", href: `#/research/${item.id}/edit` }, "Настроить")
    : h("a", { class: running ? "btn" : "btn btn-soft", href: `#/research/${item.id}` }, running ? "Ход" : "Результаты");
  const protectedNow = running && item.has_answers;
  const more = menu("⋯", [
    item.status === "draft" && { label: "Сроки и эксперты", action: () => editSchedule(ctx, item.id) },
    item.status === "closed" && { label: "Перенести в архив", action: async () => { await post(`/api/researches/${item.id}/archive`); toast("Исследование перенесено в архив."); await ctx.refresh(); } },
    { label: "Удалить", danger: true, disabled: Boolean(protectedNow), note: protectedNow ? "Идёт оценивание, уже есть ответы" : "", action: () => remove(ctx, item) },
  ], { className: "btn btn-icon", ariaLabel: `Ещё действия: ${item.title}` });
  const answers = item.status === "draft"
    ? h("span", { class: "muted" }, `${item.expert_count} ${plural(item.expert_count, "эксперт назначен", "эксперта назначены", "экспертов назначено")}`)
    : [h("div", { class: "count" }, `${item.submitted_count} из ${item.expert_count}`, item.incomplete_count ? h("span", { class: "muted" }, ` · не завершили ${item.incomplete_count}`) : null), progress(item.submitted_count, item.expert_count)];
  return h("tr", {},
    h("th", { scope: "row" }, h("div", { class: "name" }, item.title), h("div", { class: "muted small" }, METHOD_NAME[item.alternative_method], item.alternative_presentation === "image" ? " · изображения" : "")),
    h("td", {}, pill(statusName, statusKind)),
    h("td", { class: "answers" }, answers),
    h("td", { class: "deadline" }, item.closes_at ? shortDate(item.closes_at) : h("span", { class: "muted" }, "без срока")),
    h("td", {}, h("div", { class: "row-actions" }, main, more)));
}

async function remove(ctx, item) {
  if (!await confirmDialog({ title: "Удалить исследование?", text: [`«${item.title}»: ответы экспертов, расчёты, изображения и публичная ссылка будут удалены безвозвратно.`], confirmLabel: "Удалить", danger: true })) return;
  await api(`/api/researches/${item.id}`, { method: "DELETE" });
  toast("Исследование удалено.");
  await ctx.refresh();
}

// datetime-local inputs work in the browser's own time zone.
const toLocalInput = (iso) => iso ? new Date(Date.parse(iso) - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
const toIso = (value) => value ? new Date(value).toISOString() : null;
const textarea = (name, value = "") => h("textarea", { name, class: "input", rows: "2", maxlength: "4000", required: true, value });
const select = (name, options) => h("select", { name, class: "input" }, options.map(([value, label]) => h("option", { value }, label)));
const dates = (opensAt, closesAt) => h("div", { class: "columns" },
  field("Открыть оценивание", input("opensAt", { type: "datetime-local", value: toLocalInput(opensAt) })),
  field("Закрыть оценивание", input("closesAt", { type: "datetime-local", value: toLocalInput(closesAt) })));

async function newResearch(ctx) {
  const { experts } = await api(`/api/workspaces/${ctx.workspace.id}/experts`);
  const picker = expertPicker(experts, []);
  dialog({
    title: "Новое исследование", submitLabel: "Создать черновик",
    content: [
      field("Название", input("title", { required: true, maxlength: "200" })),
      field("Цель", textarea("objective")),
      h("div", { class: "columns" },
        field("Как оценивать объекты", select("method", [["rating_1_7", "Шкала 1–7"], ["pairwise", "Попарные сравнения"]])),
        field("Как показывать объекты", select("presentation", [["text", "Только названия"], ["image", "С изображениями"]]))),
      // A research cannot start without a future deadline, so one is proposed: a week from now.
      dates(null, new Date(Date.now() + 7 * 86400_000).toISOString()),
      picker.node,
    ],
    submit: async (data) => {
      const result = await post(`/api/workspaces/${ctx.workspace.id}/researches`, { title: data.get("title"), objective: data.get("objective"), method: data.get("method"), presentation: data.get("presentation"),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", opensAt: toIso(data.get("opensAt")), closesAt: toIso(data.get("closesAt")), expertIds: picker.selected() });
      toast("Черновик создан. Задайте критерии и объекты.");
      ctx.go(`#/research/${result.research.id}/edit`);
    },
  });
}

export async function editSchedule(ctx, researchId) {
  const [data, directory] = await Promise.all([api(`/api/researches/${researchId}`), api(`/api/workspaces/${ctx.workspace.id}/experts`)]);
  const picker = expertPicker(directory.experts, data.assignments.filter((item) => item.status === "invited").map((item) => item.expert_id));
  dialog({
    title: "Сроки и эксперты", submitLabel: "Сохранить",
    content: [
      field("Название", input("title", { required: true, maxlength: "200", value: data.research.title })),
      field("Цель", textarea("objective", data.research.objective)),
      dates(data.research.opens_at, data.research.closes_at),
      picker.node,
    ],
    submit: async (form) => {
      await post(`/api/researches/${researchId}`, { title: form.get("title"), objective: form.get("objective"), opensAt: toIso(form.get("opensAt")), closesAt: toIso(form.get("closesAt")), expertIds: picker.selected() }, "PATCH");
      toast("Сроки и эксперты сохранены.");
      await ctx.refresh();
    },
  });
}
