import { GROUP_NOTE, matrixLabel, rankRows, downloadBlob } from "./format.js";

export function downloadCsv(filename, rows) {
  // A leading apostrophe keeps spreadsheet programs from running a title or a name as a formula.
  const safe = (value) => (typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value ?? ""));
  const quote = (value) => `"${safe(value).replaceAll('"', '""')}"`;
  downloadBlob(filename, ["﻿" + rows.map((row) => row.map(quote).join(";")).join("\r\n")], "text/csv;charset=utf-8");
}

const consistencyCsvRow = (matrix) => [matrixLabel(matrix), matrix.cr ?? "н/д", matrix.consistencyWarning ? "CR выше 0,10" : ""];

export function resultCsvRows(result) {
  return [["Раздел", "Критерий/объект", "Оценка", "Место", "Медиана", "Минимум", "Максимум", "Стандартное отклонение", "Первое место"],
    ["Критерии", "Критерий/подкритерий", "Средний вес экспертов"], ...result.criterionWeights.map((c) => ["Критерии", c.title, c.weight]),
    ["Объекты", "Объект", "Средняя оценка AIP", "Место", "Медиана", "Минимум", "Максимум", "Стандартное отклонение", "Первое место у экспертов"],
    ...rankRows(result.alternatives).map((a) => ["Объекты", a.title, a.score, a.rank, a.median, a.min, a.max, a.standardDeviation, a.firstPlaceCount]),
    ...(!result.comparisonMatrices ? [["Примечание", GROUP_NOTE]] : [["Согласованность", "Матрица", "CR", "Предупреждение"], ...result.comparisonMatrices.map((matrix) => ["Согласованность", ...consistencyCsvRow(matrix)])])];
}

export function fullResearchCsvRows(payload) {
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
