// The draft editor: goal, criteria tree, compared objects and their images.
import { h, api, post, toast, actionButton, confirmDialog, field, input, back } from "./ui.js";
import { appFrame } from "./layout.js";
import { editSchedule } from "./researches.js";
import { dateTime } from "./format.js";

function parseCriteriaTree(text) {
  const rows = text.split(/\r?\n/).filter((line) => line.trim());
  const criteria = [];
  let current = null;
  for (const row of rows) {
    const indented = /^\s/.test(row);
    const title = row.trim();
    if (!indented) { current = { title, subcriteria: [] }; criteria.push(current); }
    else {
      if (!current || /^\s{1,1}\S/.test(row) || /^\s{3,}/.test(row)) throw new Error("Подкритерии должны начинаться ровно с двух пробелов и идти после критерия.");
      current.subcriteria.push(title);
    }
  }
  return criteria;
}

// A picture is stored in the database, so it is shrunk in the browser to at most 1600 px and about 1.5 MB.
const LIMIT = 1_500_000;
async function shrink(file) {
  if (file.size <= LIMIT) return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(`Не удалось прочитать «${file.name}».`);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.85, 0.7, 0.55, 0.4]) {
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    if (blob.size <= LIMIT) return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  }
  throw new Error(`«${file.name}» слишком большое даже после сжатия.`);
}

/** A small copy (up to 360 px) shown on the results pages instead of the full picture. */
async function makeThumb(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const scale = Math.min(1, 360 / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.8, 0.6, 0.4]) {
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    if (blob.size <= 150_000) return blob;
  }
  return null;
}

export async function editorView(ctx, researchId) {
  const data = await api(`/api/researches/${researchId}`);
  if (data.research.status !== "draft") { location.replace(`#/research/${researchId}`); return { nodes: [] }; }
  const sorted = (type, parentId) => data.nodes.filter((node) => node.node_type === type && (!parentId || node.parent_id === parentId)).sort((a, b) => a.position - b.position);
  let presentation = data.research.alternative_presentation ?? "text";
  let changed = false;

  let drafts = (data.alternatives ?? []).map((item) => ({ id: item.id, title: item.title, hasImage: Boolean(item.has_image), imageUrl: item.imageUrl, file: null }));
  while (drafts.length < 2) drafts.push({ id: null, title: `Объект ${drafts.length + 1}`, hasImage: false, imageUrl: null, file: null });

  const goal = input("goal", { required: true, maxlength: "180", value: sorted("goal")[0]?.title ?? data.research.title });
  const criteria = h("textarea", { name: "criteria", class: "input criteria", rows: "8", required: true, spellcheck: "true",
    placeholder: "Стоимость\n  Аренда\n  Ремонт\nРасположение", value: sorted("criterion").map((criterion) => [criterion.title, ...sorted("subcriterion", criterion.id).map((sub) => `  ${sub.title}`)].join("\n")).join("\n") });
  // Tab indents a subcriterion instead of leaving the field.
  criteria.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.shiftKey) return;
    const start = criteria.value.lastIndexOf("\n", criteria.selectionStart - 1) + 1;
    if (criteria.value.slice(start, start + 2) === "  " || !criteria.value.slice(start).trim()) return;
    event.preventDefault();
    criteria.setRangeText("  ", start, start, "preserve");
    changed = true;
  });
  const images = h("select", { class: "input", onchange: () => { presentation = images.value; changed = true; drawObjects(); } },
    h("option", { value: "text" }, "Только названия"), h("option", { value: "image" }, "С изображениями"));
  images.value = presentation;
  const count = h("input", { type: "number", class: "input count-input", min: "2", max: "200", step: "1", value: String(drafts.length), "aria-label": "Количество объектов",
    oninput: () => {
      const parsed = Number.parseInt(count.value, 10);
      if (!Number.isInteger(parsed) || parsed < 2 || parsed > 200) return;
      while (drafts.length < parsed) drafts.push({ id: null, title: `Объект ${drafts.length + 1}`, hasImage: false, imageUrl: null, file: null });
      drafts.length = parsed;
      changed = true;
      drawObjects();
    } });
  const objects = h("ol", { class: "objects" });
  const imageNote = h("p", { class: "hint" });
  // Files are placed in the order of their names (2 before 10), one per object.
  const bulk = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", multiple: true, onchange: async () => {
    let files = [...bulk.files].sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
    bulk.value = "";
    if (files.length > 200) { toast("Не больше 200 объектов.", true); return; }
    toast("Подготавливаю изображения…");
    try { files = await Promise.all(files.map(shrink)); } catch (error) { toast(error.message, true); return; }
    files.forEach((chosen, index) => {
      const item = drafts[index] ??= { id: null, title: `Объект ${index + 1}`, hasImage: false, imageUrl: null };
      // A name typed by the administrator stays; a default one is replaced by the file name.
      if (/^Объект \d+$/.test(item.title)) item.title = chosen.name.replace(/\.[^.]+$/, "").slice(0, 180) || item.title;
      item.file = chosen;
      item.previewUrl = URL.createObjectURL(chosen);
    });
    count.value = String(drafts.length);
    changed = true;
    drawObjects();
  } });
  const bulkButton = h("label", { class: "btn file-button" }, "Выбрать все фото сразу", bulk);

  function drawObjects() {
    bulkButton.hidden = presentation !== "image";
    const withImage = drafts.filter((item) => item.file || item.hasImage).length;
    imageNote.textContent = presentation === "image" ? `Изображения: ${withImage} из ${drafts.length}. JPEG, PNG или WebP; крупные сжимаются сами. Для запуска нужны все.` : "";
    objects.replaceChildren(...drafts.map((item, index) => {
      const title = h("input", { type: "text", class: "input", required: true, maxlength: "180", value: item.title ?? `Объект ${index + 1}`, "aria-label": `Название объекта ${index + 1}`,
        oninput: () => { item.title = title.value; changed = true; } });
      if (presentation !== "image") return h("li", {}, title);
      const file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", onchange: async () => {
        const chosen = file.files?.[0];
        if (!chosen) return;
        try { item.file = await shrink(chosen); } catch (error) { toast(error.message, true); return; }
        item.previewUrl = URL.createObjectURL(item.file); changed = true; drawObjects();
      } });
      const source = item.previewUrl || (item.hasImage && item.imageUrl);
      return h("li", { class: "with-image" },
        source ? h("img", { class: "thumb", src: source, alt: item.title }) : h("div", { class: "thumb thumb-empty" }, "нет фото"),
        h("div", { class: "stack-small" }, title, h("label", { class: "btn file-button" }, source ? "Заменить фото" : "Выбрать фото", file)));
    }));
  }
  drawObjects();

  async function save() {
    const tree = parseCriteriaTree(criteria.value);
    const alternatives = drafts.map((item) => ({ ...(item.id ? { id: item.id } : {}), title: String(item.title ?? "").trim() }));
    const result = await post(`/api/researches/${researchId}`, { goal: goal.value, presentation, criteria: tree, alternatives }, "PUT");
    drafts = result.alternatives.map((saved, index) => ({ ...drafts[index], id: saved.id, title: saved.title, hasImage: saved.hasImage, imageUrl: saved.imageUrl }));
    drawObjects();
    const uploads = presentation === "image" ? drafts.filter((item) => item.file) : [];
    for (const [index, item] of uploads.entries()) {
      toast(`Загружаю изображения: ${index + 1} из ${uploads.length}…`);
      const body = new FormData();
      body.append("image", item.file, item.file.name);
      const thumb = await makeThumb(item.file).catch(() => null);
      if (thumb) body.append("thumb", thumb, "thumb.jpg");
      const uploaded = await api(`/api/researches/${researchId}/alternatives/${item.id}/image`, { method: "POST", body });
      item.file = null; item.previewUrl = null; item.hasImage = true; item.imageUrl = uploaded.imageUrl;
    }
    drawObjects();
    changed = false;
    return result;
  }

  const form = h("form", { class: "stack" },
    h("section", { class: "card stack" }, field("Цель исследования", goal)),
    h("section", { class: "card stack" }, h("h2", {}, "Критерии"),
      h("p", { class: "hint" }, "Каждая строка — критерий. Строка с двумя пробелами в начале (или Tab) — его подкритерий."), criteria),
    h("section", { class: "card stack" },
      h("div", { class: "card-head" }, h("h2", {}, "Сравниваемые объекты"), h("label", { class: "inline-field" }, "Количество ", count)),
      field("Как показывать объекты", images), bulkButton, objects, imageNote),
    h("div", { class: "action-bar" },
      actionButton("Сохранить черновик", async () => {
        const result = await save();
        toast(`Сохранено: критериев ${result.criteria}, объектов ${result.alternatives.length}.`);
      }),
      actionButton("Запустить оценивание", async () => {
        if (!form.reportValidity()) return;
        if (!await confirmDialog({ title: "Запустить оценивание?", text: ["После запуска критерии, объекты и список экспертов изменить нельзя."], confirmLabel: "Запустить" })) return;
        await save();
        const result = await post(`/api/researches/${researchId}/activate`);
        toast(result.research.status === "scheduled" ? "Исследование запланировано и начнётся в указанное время." : "Исследование запущено.");
        ctx.go("#/");
      }, "btn btn-primary")));
  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("input", () => { changed = true; });

  const experts = data.assignments.length;
  return {
    title: data.research.title,
    dirty: () => changed,
    leave: async () => !changed || confirmDialog({ title: "Уйти без сохранения?", text: ["Изменения черновика не сохранены."], confirmLabel: "Уйти" }),
    nodes: appFrame(ctx, "researches",
      back("#/", "Исследования"),
      h("div", { class: "page-head" },
        h("div", {}, h("h1", {}, data.research.title), h("p", { class: "muted" }, `Черновик · экспертов: ${experts} · ${data.research.closes_at ? `приём ответов до ${dateTime(data.research.closes_at)}` : "срок не задан"}`)),
        actionButton("Сроки и эксперты", () => editSchedule(ctx, researchId))),
      form),
  };
}
