// The results page (administrator), the expert's own results and the public page behind a shared link.
import { h, api, post, toast, dialog, confirmDialog, menu, pill, back, empty } from "./ui.js";
import { appFrame, brand, footer } from "./layout.js";
import { GROUP_NOTE, rankRows, scrollTable, matrixLabel, reportUi, decimal, dayMonth, dateTime, plural, fileName, downloadBlob } from "./format.js";
import { downloadCsv, resultCsvRows, fullResearchCsvRows } from "./csv.js";
import { printGroupReport, printOwnReport, renderSensitivity, workbookParts } from "../reports.js";

const CLOSE_GAP = 0.05;
const ASSIGNMENT = { invited: ["ещё не начал", "draft"], active: ["отвечает", "warn"], submitted: ["отправил", "done"], expired_incomplete: ["не успел", "wait"], closed_incomplete: ["закрыта", "wait"] };

function tabs(items, initial) {
  const panel = h("div", { class: "stack", role: "tabpanel" });
  const bar = h("div", { class: "tabs", role: "tablist" });
  const show = async (key) => {
    const item = items.find((entry) => entry.key === key) ?? items[0];
    for (const button of bar.children) button.setAttribute("aria-selected", String(button.dataset.key === item.key));
    panel.replaceChildren(h("p", { class: "empty" }, "Загрузка…"));
    try { const content = [await item.content()].flat(); panel.replaceChildren(...content.filter(Boolean)); }
    catch (error) { panel.replaceChildren(empty(error.message)); }
  };
  bar.append(...items.map((item) => h("button", { type: "button", role: "tab", "data-key": item.key, onclick: () => show(item.key) }, item.label)));
  show(initial);
  return [bar, panel];
}

/* ---------- Blocks shared by all three pages ---------- */

/** Small picture of an object; a click opens it larger. */
const thumbUrl = (url) => `${url}${url.includes("?") ? "&" : "?"}size=thumb`;
function picture(item, { large = false } = {}) {
  if (!item.imageUrl) return null;
  return h("button", { type: "button", class: `result-pic${large ? " result-pic-large" : ""}`, "aria-label": `Увеличить: ${item.title}`,
    onclick: () => dialog({ title: item.title, cancelLabel: "Закрыть", content: h("img", { class: "pic-full", src: item.imageUrl, alt: item.title }) }) },
    h("img", { src: thumbUrl(item.imageUrl), alt: item.title, loading: "lazy" }));
}

function hero(alternatives, sensitivity) {
  const ranked = rankRows(alternatives);
  const [first, second] = ranked;
  const leaders = ranked.filter((item) => item.place === first.place);
  if (leaders.length > 1) {
    return h("section", { class: "hero" }, h("div", { class: "hero-text" }, h("span", { class: "hero-label" }, "Равный результат"),
      h("strong", {}, leaders.map((item) => item.title).join(" и ")), h("p", {}, "Эти объекты получили одинаковый балл и делят первое место.")),
      leaders.some((item) => item.imageUrl) ? h("div", { class: "hero-pics" }, leaders.slice(0, 3).map((item) => picture(item, { large: true }))) : null);
  }
  const gap = second ? first.score - second.score : 0;
  const close = second && gap < CLOSE_GAP * first.score;
  const fragile = sensitivity?.available && sensitivity.factors.some((factor) => factor.leaderChanges.length);
  const text = !second ? "" : close
    ? `Отрыв от «${second.title}» — всего ${decimal(gap)} балла: результаты близки.${fragile ? " Лидер может смениться при других весах критериев." : ""}`
    : `Отрыв от «${second.title}» — ${decimal(gap)} балла.${fragile ? " При других весах критериев лидер может быть иным." : sensitivity?.available ? " Изменение веса любого одного критерия лидера не меняет." : ""}`;
  return h("section", { class: "hero" }, h("div", { class: "hero-text" }, h("span", { class: "hero-label" }, "Лидирует"), h("strong", {}, first.title), text ? h("p", {}, text) : null),
    first.imageUrl ? h("div", { class: "hero-pics" }, picture(first, { large: true })) : null);
}

function ranking(alternatives, { title = "Рейтинг", note, images } = {}) {
  const ranked = rankRows(alternatives).map((item) => ({ ...item, imageUrl: item.imageUrl ?? images?.get(item.id) }));
  const top = Math.max(ranked[0]?.score ?? 0, 1e-9);
  return h("section", { class: "card stack" }, h("h2", {}, title),
    h("ol", { class: "bars" }, ranked.map((item) => h("li", { class: `${item.place === ranked[0].place ? "leader" : ""}${item.imageUrl ? " with-pic" : ""}` },
      picture(item),
      h("div", { class: "bar-body" },
        h("div", { class: "bar-head" }, h("span", {}, h("b", {}, item.place), " ", item.title), h("span", { class: "score" }, decimal(item.score))),
        h("div", { class: "bar" }, h("div", { style: `width:${(item.score / top * 100).toFixed(1)}%` })),
        item.min !== undefined && item.max !== undefined ? h("small", {}, `у экспертов от ${decimal(item.min)} до ${decimal(item.max)}`) : null)))),
    note ? h("p", { class: "hint" }, note) : null);
}

/** Percentages of the criteria: a top-level criterion with subcriteria is the sum of them. */
function weights(criteria, criterionWeights) {
  const byId = new Map(criterionWeights.map((item) => [item.id, item.weight]));
  const children = (id) => criteria.filter((item) => item.parentId === id).sort((a, b) => a.position - b.position);
  const total = (item) => byId.get(item.id) ?? children(item.id).reduce((sum, child) => sum + (byId.get(child.id) ?? 0), 0);
  const line = (title, value, sub) => h("li", { class: sub ? "sub" : "" }, h("span", {}, title), h("b", {}, `${Math.round(value * 100)} %`));
  const top = criteria.filter((item) => item.type === "criterion").sort((a, b) => total(b) - total(a));
  return h("section", { class: "card stack" }, h("h2", {}, "Веса критериев"),
    h("ul", { class: "weights" }, top.length ? top.flatMap((item) => [line(item.title, total(item)), ...children(item.id).map((child) => line(child.title, total(child), true))])
      : criterionWeights.map((item) => line(item.title, item.weight))));
}

function agreement(result, consistency) {
  const w = result.kendallW;
  const several = result.expertCount > 1 && w != null;
  const level = !several ? null : w >= 0.7 ? "high" : w >= 0.4 ? "medium" : "low";
  const titles = { high: "Эксперты согласны", medium: "Согласие умеренное", low: "Эксперты расходятся" };
  const withWarnings = consistency?.expertsWithWarnings ?? 0;
  const lines = [
    several ? `Согласие рангов W = ${decimal(w, 2)} (1 — полное совпадение).` : "Согласие экспертов не оценивается: нужна вторая анкета.",
    consistency?.matrices ? (withWarnings ? `Противоречия в сравнениях есть в анкетах: ${withWarnings} из ${result.expertCount}.` : "Заметных противоречий в сравнениях нет.") : null,
    level === "low" ? "Стоит обсудить результат с группой." : null,
  ];
  return h("section", { class: `card note ${level === "low" || withWarnings ? "note-warn" : ""}` },
    h("h2", {}, level ? titles[level] : "Одна анкета"), lines.filter(Boolean).map((line) => h("p", {}, line)));
}

const total = (report, sensitivity) => [
  hero(report.result.alternatives, sensitivity),
  h("div", { class: "split" },
    ranking(report.result.alternatives),
    h("div", { class: "stack" }, weights(report.criteria, report.result.criterionWeights), agreement(report.result, report.consistency))),
];

const answered = (count) => `${count} ${plural(count, "анкета", "анкеты", "анкет")}`;

/* ---------- Administrator ---------- */

export async function resultsView(ctx, researchId) {
  const base = `/api/researches/${researchId}`;
  const data = await api(base);
  const { research } = data;
  if (research.status === "draft") { location.replace(`#/research/${researchId}/edit`); return { nodes: [] }; }
  const results = await api(`${base}/results`);
  const report = results.result ? await api(`${base}/report`) : null;
  const submitted = data.assignments.filter((item) => item.status === "submitted").length;
  const finished = research.status === "closed" || research.status === "archived";

  const summary = finished
    ? `${research.status === "archived" ? "В архиве" : "Завершено"}${results.publishedAt ? ` ${dayMonth(results.publishedAt)}` : ""} · получено ${answered(submitted)} из ${data.assignments.length}`
    : `${research.status === "scheduled" ? "Запланировано" : "Идёт"} · получено ${answered(submitted)} из ${data.assignments.length}${research.closes_at ? ` · срок ${dateTime(research.closes_at)}` : ""}`;

  const head = (actions) => [
    back("#/", "Исследования"),
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, research.title), h("p", { class: "muted" }, summary)), actions),
  ];

  const people = (individuals = []) => {
    const byLogin = new Map(individuals.map((item) => [item.login, item]));
    return h("ul", { class: "card people experts-results" }, data.assignments.map((assignment) => {
      const [label, kind] = ASSIGNMENT[assignment.status] ?? [assignment.status, "draft"];
      const own = byLogin.get(assignment.login);
      const info = h("div", { class: "person" }, h("span", { class: "name" }, assignment.display_name), h("span", { class: "muted small" }, assignment.login), pill(label, kind));
      if (!own) return h("li", {}, info);
      const best = rankRows(own.result.alternatives);
      const matrices = own.result.comparisonMatrices ?? [];
      return h("li", {}, h("details", {},
        h("summary", {}, info, h("span", { class: "muted small" }, `первое место: ${best.filter((item) => item.place === best[0].place).map((item) => item.title).join(", ")}`)),
        h("div", { class: "stack" },
          scrollTable(["Место", "Объект", "Балл"], best.map((item) => [item.place, item.title, decimal(item.score, 4)])),
          scrollTable(["Критерий", "Вес"], own.result.criterionWeights.map((item) => [item.title, decimal(item.weight, 4)])),
          matrices.length ? scrollTable(["Матрица сравнений", "CR"], matrices.map((matrix) => [matrixLabel(matrix), matrix.cr == null ? "н/д" : `${decimal(matrix.cr)}${matrix.consistencyWarning ? " — выше 0,10" : ""}`])) : null,
          h("button", { type: "button", class: "btn", onclick: () => downloadCsv(`${fileName(research.title)}-${own.login}.csv`, resultCsvRows(own.result)) }, "Скачать CSV эксперта"))));
    }));
  };

  if (!report) {
    const reason = finished ? "Результата нет: ни одна анкета не была отправлена." : "Результат появится, когда будет отправлена первая анкета.";
    return { title: research.title, nodes: appFrame(ctx, "researches", head(null), h("div", { class: "card" }, empty(reason)), h("h2", {}, "Эксперты"), people()) };
  }

  // Requested once and shared by the summary, the stability tab and the downloads.
  let sensitivityRequest = null;
  const sensitivity = () => sensitivityRequest ??= api(`${base}/sensitivity`).catch((error) => { sensitivityRequest = null; throw error; });

  const downloads = menu("Скачать ▾", [
    { label: "Отчёт PDF", note: "без фамилий экспертов", action: async () => { printGroupReport(report, await sensitivity(), reportUi); toast("В окне печати выберите «Сохранить как PDF»."); } },
    { label: "Все данные XLSX", note: "с ответами экспертов", action: async () => {
      const [full, scenarios] = await Promise.all([api(`${base}/export`), sensitivity()]);
      downloadBlob(`${fileName(full.research.title)}.xlsx`, workbookParts(full, scenarios, reportUi), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } },
    { label: "Групповой итог CSV", action: () => downloadCsv(`${fileName(research.title)}-group.csv`, resultCsvRows(results.result)) },
    { label: "Группа и эксперты CSV", action: () => downloadCsv(`${fileName(research.title)}-full-report.csv`, fullResearchCsvRows(results)) },
  ]);
  const actions = h("div", { class: "head-actions" },
    h("button", { type: "button", class: "btn btn-primary", onclick: () => shareDialog(researchId, report.composition.included).catch((error) => toast(error.message, true)) }, "Поделиться"),
    downloads);

  const interim = report.run.state === "published" ? null
    : h("p", { class: "banner" }, "Промежуточный результат: оценивание ещё идёт, цифры могут измениться.");

  const content = tabs([
    { key: "total", label: "Итог", content: async () => [...total(report, await sensitivity()), h("p", { class: "hint" }, GROUP_NOTE)] },
    { key: "experts", label: "Эксперты", content: () => people(results.individuals) },
    { key: "stability", label: "Устойчивость", content: async () => {
      const box = h("section", { class: "card stack sensitivity" });
      renderSensitivity(box, await sensitivity(), reportUi);
      for (const table of box.querySelectorAll("table")) table.className = "table";
      return box;
    } },
    { key: "consistency", label: "Согласованность", content: () => consistencyTab(report, results) },
  ], "total");

  return { title: research.title, nodes: appFrame(ctx, "researches", head(actions), interim, content) };
}

function consistencyTab(report, results) {
  const { consistency, result } = report;
  const rows = (results.individuals ?? []).flatMap((expert) => (expert.result.comparisonMatrices ?? []).map((matrix) =>
    [expert.displayName, matrixLabel(matrix), matrix.cr == null ? "н/д" : decimal(matrix.cr), matrix.consistencyWarning ? "есть противоречия" : "—"]));
  return [
    h("section", { class: "card stack" },
      h("h2", {}, "Согласие между экспертами"),
      h("p", {}, result.kendallW == null ? "Коэффициент Кендалла W не рассчитывается: нужно не меньше двух экспертов и двух различимых рейтингов." : `Коэффициент Кендалла W = ${decimal(result.kendallW)}: 1 — рейтинги совпадают полностью, 0 — согласия нет.`),
      h("h2", {}, "Противоречия внутри анкет"),
      h("p", {}, "CR показывает, насколько попарные сравнения одного эксперта не противоречат друг другу. Ориентир — не выше 0,10. Это не оценка правильности ответов."),
      consistency.matrices
        ? h("p", {}, `Матриц с проверкой: ${consistency.matrices}; выше 0,10: ${consistency.warnings}; наибольший CR: ${decimal(consistency.maxCr)}.`)
        : h("p", {}, "Матриц 3×3 и больше нет, поэтому CR не рассчитывается."),
      rows.length ? scrollTable(["Эксперт", "Матрица", "CR", "Предупреждение"], rows) : null),
  ];
}

async function shareDialog(researchId, expertCount) {
  const path = `/api/researches/${researchId}/share`;
  let state = await api(path);
  const content = h("div", { class: "stack" });
  const view = dialog({ title: "Поделиться результатом", content, cancelLabel: "Закрыть" });

  const draw = () => {
    if (!state.available) {
      content.replaceChildren(h("p", { class: "dialog-text" }, "Поделиться можно после публикации: когда все эксперты отправят анкеты или закончится срок оценивания."));
      return;
    }
    const about = h("p", { class: "dialog-text" }, "Любой, у кого есть ссылка, увидит без входа название, цель, рейтинг, веса критериев и общее согласие. Фамилии и ответы отдельных экспертов не показываются.");
    const few = expertCount < 3 ? h("p", { class: "banner" }, `В расчёте ${answered(expertCount)}: общий итог почти повторяет личные ответы. Убедитесь, что эксперты не возражают.`) : null;
    if (!state.link) {
      content.replaceChildren(...[about, few, h("button", { type: "button", class: "btn btn-primary", onclick: async () => {
        try { state = await post(path); draw(); } catch (error) { toast(error.message, true); }
      } }, "Создать ссылку")].filter(Boolean));
      return;
    }
    const url = `${location.origin}/#/s/${state.link.token}`;
    const box = h("input", { class: "input", readonly: true, value: url, "aria-label": "Публичная ссылка", onfocus: () => box.select() });
    content.replaceChildren(...[about, few, box,
      h("div", { class: "button-row" },
        h("button", { type: "button", class: "btn btn-primary", onclick: async () => {
          try { await navigator.clipboard.writeText(url); toast("Ссылка скопирована."); }
          catch { box.focus(); box.select(); toast("Скопируйте выделенную ссылку вручную."); }
        } }, "Копировать"),
        navigator.share ? h("button", { type: "button", class: "btn", onclick: () => navigator.share({ url }).catch(() => {}) }, "Отправить…") : null,
        h("a", { class: "btn", href: url, target: "_blank", rel: "noopener" }, "Открыть"),
        h("button", { type: "button", class: "btn btn-danger-text", onclick: async () => {
          if (!await confirmDialog({ title: "Закрыть доступ?", text: ["Ссылка перестанет открываться у всех. Потом можно создать новую."], confirmLabel: "Закрыть доступ", danger: true })) return;
          try { state = await api(path, { method: "DELETE" }); draw(); toast("Доступ по ссылке закрыт."); } catch (error) { toast(error.message, true); }
        } }, "Закрыть доступ"))].filter(Boolean));
  };
  draw();
  return view;
}

/* ---------- Expert ---------- */

export async function ownResultsView(ctx, assignmentId) {
  const data = await api(`/api/my/assignments/${assignmentId}`);
  const report = data.groupResult ? await api(`/api/researches/${data.assignment.research_id}/report`) : null;
  const own = data.ownResult;
  const head = [
    back("#/", ctx.workspace ? "Исследования" : "Мои исследования"),
    h("div", { class: "page-head" },
      h("div", {}, h("h1", {}, data.assignment.title), h("p", { class: "muted" }, data.submitted ? "Ваша анкета отправлена" : "Оценивание завершено")),
      h("div", { class: "head-actions" },
        h("a", { class: "btn", href: `#/assessment/${assignmentId}` }, "Мои ответы"),
        own || report ? menu("Скачать ▾", [
          own && { label: "Мой результат PDF", action: () => printOwnReport(data, reportUi) },
          report && { label: "Общий итог PDF", action: () => printGroupReport(report, null, reportUi) },
        ]) : null)),
  ];
  const items = [
    (report || data.submitted) && { key: "total", label: "Общий итог", content: () => report ? total(report) : h("div", { class: "card" }, empty("Общий результат появится, когда все эксперты отправят анкеты или закончится срок оценивания.")) },
    own && { key: "own", label: "Мой результат", content: () => h("div", { class: "split" }, ranking(own.alternatives, { title: "Ваш рейтинг", images: new Map((report?.result.alternatives ?? []).filter((item) => item.imageUrl).map((item) => [item.id, item.imageUrl])) }),
      h("div", { class: "stack" }, weights(report?.criteria ?? [], own.criterionWeights))) },
  ].filter(Boolean);
  return { title: data.assignment.title, nodes: appFrame(ctx, "researches", head,
    items.length ? tabs(items, report || !own ? "total" : "own") : h("div", { class: "card" }, empty("Результатов для вас нет: анкета не была отправлена, а общий итог не опубликован."))) };
}

/* ---------- Public page ---------- */

export async function publicView(ctx, token) {
  const frame = (...content) => [h("header", { class: "topbar" }, brand()), h("main", { class: "page" }, content), footer()];
  let data;
  try { data = await api(`/api/public/results/${token}`, { quiet: true }); }
  catch (error) { return { title: "Результат недоступен", nodes: frame(h("div", { class: "card stack" }, h("h1", {}, "Результат недоступен"), h("p", {}, error.message))) }; }
  const { research, run, composition } = data;
  return { title: research.title, nodes: frame(
    h("div", { class: "page-head" }, h("div", {},
      h("h1", {}, research.title),
      h("p", {}, research.objective),
      h("p", { class: "muted" }, `Опубликовано ${dayMonth(run.publishedAt)} · учтено ${answered(composition.included)} из ${composition.assigned}`))),
    total(data),
    h("p", { class: "hint" }, `${GROUP_NOTE} Метод анализа иерархий (Саати).`)) };
}
