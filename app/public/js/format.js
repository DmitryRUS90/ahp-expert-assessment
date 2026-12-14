// Formatting shared by the screens, the reports and the downloads.
import { h } from "./ui.js";

export const GROUP_NOTE = "Групповой балл — среднее итоговых баллов экспертов. Средние веса критериев приводятся для описания: их произведение на средние оценки может не совпадать с групповым баллом.";

// Best first; objects with equal scores share a range of places, e.g. "1–2".
export function rankRows(rows) {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const same = (a, b) => Math.abs(a.score - b.score) <= 1e-12;
  return sorted.map((item) => {
    const first = sorted.findIndex((other) => same(other, item));
    const last = sorted.findLastIndex((other) => same(other, item));
    return { ...item, place: first === last ? String(first + 1) : `${first + 1}–${last + 1}` };
  });
}

export function makeTable(headers, rows) {
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const value of headers) head.append(h("th", { scope: "col" }, value));
  const body = table.createTBody();
  for (const values of rows) { const tr = body.insertRow(); for (const value of values) tr.insertCell().textContent = value; }
  return table;
}

export const scrollTable = (headers, rows) => {
  const table = makeTable(headers, rows);
  table.className = "table";
  return h("div", { class: "table-scroll" }, table);
};

export const matrixLabel = (matrix) => matrix.kind === "criteria" ? "Критерии верхнего уровня"
  : matrix.kind === "subcriteria" ? `Подкритерии критерия «${matrix.parentTitle}»`
  : matrix.kind === "alternatives" ? `Объекты по критерию «${matrix.parentTitle}»` : `Сравнения для «${matrix.parentTitle}»`;
export const formatCr = (matrix) => matrix.cr == null ? "CR не рассчитывается (слишком большая матрица)" : `CR = ${matrix.cr.toFixed(3).replace(".", ",")}`;

export const reportUi = { makeTable, rankRows, matrixLabel };

export const decimal = (value, digits = 3) => Number(value).toFixed(digits).replace(".", ",");
export const dayMonth = (iso) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
export const shortDate = (iso) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "");
export const dateTime = (iso) => new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/** Russian plural: plural(5, "анкета", "анкеты", "анкет"). */
export function plural(count, one, few, many) {
  const tens = count % 100, units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  return units === 1 ? one : units >= 2 && units <= 4 ? few : many;
}

export const METHOD_NAME = { pairwise: "Попарные сравнения", rating_1_7: "Шкала 1–7" };

export const fileName = (title) => title.replace(/[^\p{L}\p{N}-]+/gu, "_");

export function downloadBlob(filename, parts, type) {
  const link = h("a", { href: URL.createObjectURL(new Blob(parts, { type })), download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
