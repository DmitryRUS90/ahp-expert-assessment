// Sensitivity view, XLSX workbook and the printable (PDF) reports.
import { head, xlsxParts } from "./xlsx.js";

// Numbers in text use the Russian decimal comma; spreadsheet cells keep real numbers.
const number = (value, digits = 4) => (value === null || value === undefined ? "н/д" : Number(value).toFixed(digits).replace(".", ","));
const weightText = (value) => number(value, 3);
const names = (list) => list.map((title) => `«${title}»`).join(" и ");
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("ru-RU") : "—");
const METHOD = { pairwise: "Попарные сравнения по шкале Саати", rating_1_7: "Рейтинговая шкала 1–7 (нормированное значение (r − 1) / 6), веса критериев — попарные сравнения" };
const ASSIGNMENT_STATUS = { invited: "приглашён", active: "в работе", submitted: "отправлено", expired_incomplete: "не завершено в срок", closed_incomplete: "закрыто без завершения" };

const factorName = (factor) => (factor.parentTitle ? `подкритерия «${factor.title}» (внутри «${factor.parentTitle}»)` : `критерия «${factor.title}»`);

/** One plain sentence per varied weight: does the leader hold, and if not, from which weight it changes. */
export function sensitivitySentence(factor) {
  const current = weightText(factor.baseWeight);
  if (!factor.leaderChanges.length) return `Вес ${factorName(factor)} (сейчас ${current}): лидер не меняется при любом значении от 0 до 1.`;
  const points = factor.leaderChanges.map((change) => `при весе ${weightText(change.weight)} лидер меняется: ниже — ${names(change.from)}, выше — ${names(change.to)}`);
  return `Вес ${factorName(factor)} (сейчас ${current}): ${points.join("; ")}.`;
}

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export function renderSensitivity(container, report, { makeTable, rankRows }) {
  // Shared places are written the same way as in the other tables, e.g. "1–2".
  const places = (scores) => new Map(rankRows(scores.map((score, index) => ({ score, index }))).map((row) => [row.index, row.place]));
  container.replaceChildren(element("h4", "Анализ чувствительности"));
  if (!report.available) { container.append(element("p", "Нет данных для анализа: результат ещё не рассчитан.", "chart-note")); return; }
  container.append(element("p", "Что будет с рейтингом, если изменить вес одного критерия от 0 до 1, пропорционально пересчитав остальные. Меняются только веса; оценки объектов экспертами остаются прежними. Это расчёт сценариев, а не вероятность победы.", "chart-note"));
  if (!report.factors.length) { container.append(element("p", "В исследовании один критерий: изменять веса не с чем.", "chart-note")); return; }
  if (report.closePairs.length) {
    container.append(element("p", `Близкие результаты (разница меньше ${report.closeGapThreshold * 100} %): ${report.closePairs.map((pair) => `«${pair.first}» и «${pair.second}» — ${number(pair.gap)}`).join("; ")}.`, "chart-note"));
  }
  for (const factor of report.factors) {
    const details = element("details", undefined, "sensitivity-factor");
    details.append(element("summary", sensitivitySentence(factor)));
    const scroll = element("div", undefined, "table-scroll");
    const scenarioPlaces = factor.scenarios.map((scenario) => places(scenario.scores));
    scroll.append(makeTable(["Объект", ...factor.scenarios.map((scenario) => `вес ${weightText(scenario.weight)}${scenario.isBase ? " (сейчас)" : ""}`)],
      report.alternatives.map((alternative, i) => [alternative.title, ...factor.scenarios.map((scenario, s) => `${scenarioPlaces[s].get(i)} место · ${number(scenario.scores[i], 3)}`)])));
    details.append(scroll);
    details.append(element("p", `Изменений порядка мест на всём диапазоне: ${factor.orderChangeCount}${report.orderScope ? ` (среди ${report.orderScope} лучших объектов)` : ""}.`, "chart-note"));
    container.append(details);
  }
}

/** The working export for the administrator: everything on separate sheets, with identifiers. */
export function researchWorkbook(data, sensitivity, { matrixLabel }) {
  const { research, run, composition, consistency, result } = data;
  const experts = new Map(data.assignments.map((item) => [item.id, item]));
  const who = (assignmentId) => [experts.get(assignmentId)?.display_name ?? "", experts.get(assignmentId)?.login ?? "", assignmentId];
  const questions = new Map(data.questions.map((question) => [question.key, question]));
  const sheets = [
    { name: "Метаданные", rows: [head("Параметр", "Значение"),
      ["Название", research.title], ["Цель", research.objective], ["Идентификатор исследования", research.id],
      ["Метод", METHOD[run.method] ?? run.method], ["Агрегирование", "Среднее итоговых баллов экспертов (AIP), равные веса"],
      ["Версия исследования", run.version], ["Версия алгоритма", run.algorithmVersion], ["Таблица RI", run.riTableVersion],
      ["Идентификатор расчёта", run.id], ["Отпечаток входных данных (SHA-256)", run.inputHash], ["Расчёт выполнен (UTC)", run.calculatedAt],
      ["Состояние", run.state === "published" ? "опубликован" : "не опубликован"], ["Опубликован (UTC)", run.publishedAt ?? ""],
      ["Часовой пояс", research.timezone], ["Открытие (UTC)", research.opensAt ?? ""], ["Закрытие (UTC)", research.closesAt ?? ""],
      ["Назначено экспертов", composition.assigned], ["Включено анкет", composition.included], ["Не завершено в срок", composition.expiredIncomplete],
      ["Закрыто без завершения", composition.closedIncomplete], ["Ещё не отправили", composition.pending]] },
    { name: "Эксперты", rows: [head("Эксперт", "Логин", "Идентификатор назначения", "Идентификатор эксперта", "Статус", "Отправлено (UTC)", "Включён в расчёт"),
      ...data.assignments.map((item) => [item.display_name, item.login, item.id, item.expert_id, ASSIGNMENT_STATUS[item.status] ?? item.status, item.submitted_at ?? "", item.included ? "да" : "нет"])] },
    { name: "Иерархия", rows: [head("Тип", "Название", "Идентификатор", "Идентификатор родителя", "Позиция", "Идентификатор объекта"),
      ...data.nodes.map((node) => [{ goal: "цель", criterion: "критерий", subcriterion: "подкритерий", alternative: "объект" }[node.node_type] ?? node.node_type, node.title, node.id, node.parent_id ?? "", node.position + 1, node.alternative_id ?? ""])] },
    { name: "Групповой результат", rows: [head("Место", "Объект", "Идентификатор", "Средний балл", "Медиана", "Минимум", "Максимум", "Стандартное отклонение", "Первое место у экспертов"),
      ...[...result.alternatives].sort((a, b) => b.score - a.score).map((item) => [item.rank, item.title, item.id, item.score, item.median, item.min, item.max, item.standardDeviation, item.firstPlaceCount]),
      [], head("Критерий / подкритерий", "Идентификатор", "Средний вес экспертов"), ...result.criterionWeights.map((item) => [item.title, item.id, item.weight]),
      [], ["Согласованность рангов (Kendall W)", result.kendallW ?? "н/д"]] },
    { name: "Диагностика", rows: [["Матриц с проверкой CR", consistency.matrices], ["С CR выше 0,10", consistency.warnings], ["Наибольший CR", consistency.maxCr ?? "н/д"], [],
      head("Эксперт", "Логин", "Идентификатор назначения", "Матрица", "Идентификатор узла", "Размер", "λmax", "CI", "CR", "Предупреждение"),
      ...data.individuals.flatMap((item) => item.result.comparisonMatrices.map((matrix) => [...who(item.assignmentId), matrixLabel(matrix), matrix.parentId, matrix.elementIds.length, matrix.lambdaMax, matrix.ci ?? "н/д", matrix.cr ?? "н/д", matrix.consistencyWarning ? "CR выше 0,10" : ""]))] },
    { name: "Ответы экспертов", rows: [head("Эксперт", "Логин", "Идентификатор назначения", "Раздел", "Объект или первый элемент", "Второй элемент", "Значение", "Идентификатор вопроса"),
      ...data.answers.flatMap((item) => data.questions.map((question) => [...who(item.assignmentId), question.groupTitle, questions.get(question.key).firstTitle ?? question.itemTitle, question.secondTitle ?? "", item.responses[question.key], question.key]))] },
    { name: "Результаты экспертов", rows: [head("Эксперт", "Логин", "Идентификатор назначения", "Показатель", "Критерий / объект", "Идентификатор", "Значение", "Место"),
      ...data.individuals.flatMap((item) => [
        ...item.result.criterionWeights.map((criterion) => [...who(item.assignmentId), "вес критерия", criterion.title, criterion.id, criterion.weight]),
        ...item.result.alternatives.map((alternative) => [...who(item.assignmentId), "балл объекта", alternative.title, alternative.id, alternative.score, alternative.rank])])] },
  ];
  if (sensitivity?.available && sensitivity.factors.length) {
    sheets.push({ name: "Чувствительность", rows: [["Изменяются только веса критериев; оценки объектов не меняются."], [],
      head("Критерий", "Идентификатор", "Текущий вес", "Вес в точке смены лидера", "Лидер ниже", "Лидер выше"),
      ...sensitivity.factors.flatMap((factor) => (factor.leaderChanges.length ? factor.leaderChanges : [null]).map((change) =>
        [factor.title, factor.id, factor.baseWeight, change ? change.weight : "лидер не меняется", change ? change.from.join(", ") : "", change ? change.to.join(", ") : ""])),
      [], head("Критерий", "Вес", "Объект", "Балл", "Место"),
      ...sensitivity.factors.flatMap((factor) => factor.scenarios.flatMap((scenario) => sensitivity.alternatives.map((alternative, i) => [factor.title, scenario.weight, alternative.title, scenario.scores[i], scenario.ranks[i]])))] });
  }
  return sheets;
}

export const workbookParts = (data, sensitivity, ui) => xlsxParts(researchWorkbook(data, sensitivity, ui));

/** Puts a report on the page and opens the browser's print window, where it can be saved as PDF. */
function printDocument(title, build) {
  document.querySelector("#print-report")?.remove();
  const report = element("div"); report.id = "print-report";
  build(report);
  document.body.append(report);
  const previousTitle = document.title;
  // Browsers suggest the page title as the file name.
  document.title = title;
  const cleanup = () => { document.title = previousTitle; report.remove(); document.body.classList.remove("printing"); window.removeEventListener("afterprint", cleanup); };
  window.addEventListener("afterprint", cleanup);
  document.body.classList.add("printing");
  window.print();
}

export function printGroupReport(data, sensitivity, { makeTable, rankRows }) {
  const { research, run, composition, consistency, result } = data;
  printDocument(`${research.title} — групповой отчёт`, (page) => {
    const section = (title) => page.append(element("h2", title));
    const line = (text) => page.append(element("p", text));
    page.append(element("h1", research.title));
    line(`Цель: ${research.objective}`);
    if (run.state !== "published") line("ПРОМЕЖУТОЧНЫЙ РЕЗУЛЬТАТ: оценивание ещё не завершено, цифры могут измениться.");
    section("Методика");
    line(`${METHOD[run.method] ?? run.method}. Групповой балл — среднее итоговых баллов экспертов, веса экспертов равны.`);
    line(`Версия алгоритма ${run.algorithmVersion}, таблица RI ${run.riTableVersion}, расчёт от ${dateTime(run.calculatedAt)}.`);
    section("Состав анкет");
    line(`Назначено экспертов: ${composition.assigned}. Включено в расчёт: ${composition.included}. Не завершено в срок: ${composition.expiredIncomplete}. Закрыто без завершения: ${composition.closedIncomplete}. Ещё не отправили: ${composition.pending}.`);
    section("Итоговый рейтинг");
    const ranked = rankRows(result.alternatives);
    page.append(makeTable(["Место", "Объект", "Средний балл", "Медиана", "Минимум – максимум", "Ст. отклонение", "Первое место у экспертов"],
      ranked.map((item) => [item.place, item.title, number(item.score), number(item.median), `${number(item.min)} – ${number(item.max)}`, number(item.standardDeviation), String(item.firstPlaceCount)])));
    section("Веса критериев (среднее по экспертам)");
    page.append(makeTable(["Критерий / подкритерий", "Вес"], result.criterionWeights.map((item) => [item.title, number(item.weight)])));
    line("Средние веса приводятся для описания: их произведение на средние оценки может не совпадать с групповым баллом.");
    section("Согласие и согласованность");
    line(`Согласованность рангов экспертов (Kendall W): ${number(result.kendallW, 3)}.`);
    line(consistency.matrices
      ? `Матриц сравнений с проверкой CR: ${consistency.matrices}; с CR выше 0,10: ${consistency.warnings} (анкет: ${consistency.expertsWithWarnings}); наибольший CR: ${number(consistency.maxCr, 3)}.`
      : "Матриц размером 3×3 и больше нет: CR не рассчитывается.");
    if (sensitivity?.available && sensitivity.factors.length) {
      section("Устойчивость к изменению весов критериев");
      for (const factor of sensitivity.factors) line(sensitivitySentence(factor));
    }
    section("Оговорки");
    line("Результат отражает суждения участвовавших экспертов и выбранную структуру критериев. Места при малой разнице баллов следует считать близкими. CR характеризует только непротиворечивость ответов, а не их правильность.");
  });
}

export function printOwnReport(view, { makeTable, rankRows, matrixLabel }) {
  const { assignment, ownResult } = view;
  printDocument(`${assignment.title} — мой результат`, (page) => {
    page.append(element("h1", assignment.title), element("p", `Цель: ${assignment.objective}`), element("p", `Мой индивидуальный результат. Метод: ${METHOD[assignment.alternative_method] ?? assignment.alternative_method}.`));
    page.append(element("h2", "Рейтинг объектов"));
    page.append(makeTable(["Место", "Объект", "Балл"], rankRows(ownResult.alternatives).map((item) => [item.place, item.title, number(item.score)])));
    page.append(element("h2", "Веса критериев"));
    page.append(makeTable(["Критерий / подкритерий", "Вес"], ownResult.criterionWeights.map((item) => [item.title, number(item.weight)])));
    const matrices = ownResult.comparisonMatrices.filter((matrix) => matrix.cr !== null);
    if (matrices.length) {
      page.append(element("h2", "Согласованность ответов"));
      page.append(makeTable(["Матрица", "Размер", "CR", "Предупреждение"], matrices.map((matrix) => [matrixLabel(matrix), String(matrix.elementIds.length), number(matrix.cr, 3), matrix.consistencyWarning ? "выше 0,10" : "—"])));
    }
    page.append(element("h2", "Мои ответы"));
    page.append(makeTable(["Раздел", "Вопрос", "Ответ"], view.questions.map((question) => [question.groupTitle,
      question.type === "rating" ? question.itemTitle : `${question.firstTitle} / ${question.secondTitle}`,
      question.type === "rating" ? String(view.responses[question.key]) : ratioText(view.responses[question.key])])));
  });
}

// A stored pairwise value is "first relative to second": 3 or 1/3.
const ratioText = (value) => (value >= 1 ? String(Math.round(value)) : `1/${Math.round(1 / value)}`);
