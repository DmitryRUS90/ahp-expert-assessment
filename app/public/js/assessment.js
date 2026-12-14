// The expert's list of researches and the questionnaire: one question in focus, saved automatically.
import { h, add, api, post, toast, dialog, pill, progress, back, empty } from "./ui.js";
import { appFrame, brand } from "./layout.js";
import { METHOD_NAME, dateTime, matrixLabel, formatCr, plural } from "./format.js";

export async function myResearchesView(ctx) {
  const { assignments } = await api("/api/my/assignments");
  const cards = assignments.map((item) => {
    const deadlines = [item.deadline_at, item.closes_at].filter(Boolean).map((value) => Date.parse(value));
    const submitted = item.assignment_status === "submitted";
    const closed = !submitted && (item.research_status === "closed" || item.research_status === "archived" || (deadlines.length && Math.min(...deadlines) <= Date.now()));
    const notStarted = item.research_status === "draft" || (item.research_status === "scheduled" && item.opens_at && Date.parse(item.opens_at) > Date.now());
    const [label, kind] = submitted ? ["Отправлено", "done"] : closed ? ["Срок прошёл", "draft"] : notStarted ? ["Скоро", "wait"] : ["Ждёт ответа", "warn"];
    const deadline = deadlines.length ? dateTime(new Date(Math.min(...deadlines)).toISOString()) : null;
    const open = !notStarted && h("a", { class: submitted || closed ? "btn" : "btn btn-primary", href: `#/assessment/${item.assignment_id}` },
      submitted || closed ? "Мои ответы" : item.session_status === "draft" ? "Продолжить" : "Начать");
    const results = (submitted || closed) && h("a", { class: "btn btn-soft", href: `#/my/${item.assignment_id}/results` }, "Результаты");
    return h("li", { class: "card assignment" },
      h("div", {}, h("h2", {}, item.title), item.objective ? h("p", {}, item.objective) : null,
        h("p", { class: "muted small" }, METHOD_NAME[item.alternative_method], deadline ? ` · до ${deadline}` : "")),
      h("div", { class: "assignment-side" }, pill(label, kind), h("div", { class: "button-row" }, results, open)));
  });
  return { title: "Мои исследования", nodes: appFrame(ctx, "researches",
    h("div", { class: "page-head" }, h("h1", {}, "Мои исследования")),
    cards.length ? h("ul", { class: "assignments" }, cards) : h("div", { class: "card" }, empty("Вам пока не назначено исследований."))) };
}

const strengthWord = (n) => (n <= 3 ? "чуть-чуть" : n <= 5 ? "заметно" : n <= 7 ? "намного" : "абсолютно");
const sectionOf = (question) => (question.comparisonKind === "criteria" ? "criteria" : question.type === "rating" ? `object:${question.itemId}` : question.key.split(":")[1]);
const quoted = (title) => title.match(/«(.*)»/)?.[1] ?? title;

/**
 * Groups the flat question list: criteria comparisons first. Then, on the scale 1–7, one section per object with all
 * final criteria under its picture; with pairwise comparisons, one section per final criterion.
 */
function makeSections(questions) {
  const sections = new Map();
  for (const question of questions) {
    const id = sectionOf(question);
    if (!sections.has(id)) {
      const object = question.type === "rating";
      const name = id === "criteria" ? "Важность критериев" : object ? question.itemTitle : quoted(question.groupTitle);
      const heading = id === "criteria" ? "Что важнее при выборе?" : object ? name : `Что лучше по критерию «${name}»?`;
      sections.set(id, { id, name, heading, object, image: object ? question.itemImageUrl : undefined, questions: [] });
    }
    sections.get(id).questions.push(question);
  }
  return [...sections.values()];
}

export async function assessmentView(ctx, assignmentId) {
  const data = await api(`/api/my/assignments/${assignmentId}`);
  const editable = data.editable;
  const sections = makeSections(data.questions);
  const flat = sections.flatMap((section) => section.questions);
  const answers = { ...data.responses };
  let saved = { ...data.responses };
  let revision = data.revision;
  let consistency = data.consistency ?? [];
  let saveTimer = null;
  let saveChain = Promise.resolve();
  let advanceTimer = null;
  const sides = new Map(); // the side chosen for a comparison whose strength is not yet set
  const isAnswered = (question) => question.key in answers;
  let current = (editable && flat.find((question) => !isAnswered(question))) || flat[0];

  const status = h("span", { class: "save-status", role: "status" });
  const setStatus = (text, isError = false) => { status.textContent = text; status.classList.toggle("error", isError); };
  setStatus(data.submitted ? "Анкета отправлена" : data.status === "scheduled" ? "Оценивание ещё не началось" : !editable ? "Оценивание завершено"
    : data.deadline ? `до ${dateTime(data.deadline)}` : "Без срока");

  /* ----- Saving: only answers changed here are sent, with the revision they were based on ----- */
  const changes = () => Object.fromEntries(Object.entries(answers).filter(([key, value]) => saved[key] !== value));
  async function performSave() {
    const changed = changes();
    if (!editable || !Object.keys(changed).length) return;
    setStatus("Сохраняется…");
    const result = await post(`/api/my/assignments/${assignmentId}/save`, { baseRevision: revision, responses: changed });
    revision = result.revision;
    Object.assign(saved, changed);
    consistency = result.consistency;
    setStatus(Object.keys(changes()).length ? "Сохраняется…" : "Сохранено");
    drawSide(); drawNotes();
  }
  function save() {
    clearTimeout(saveTimer); saveTimer = null;
    // Saves run one at a time, so each one is based on the revision returned by the previous one.
    const run = saveChain.then(performSave);
    saveChain = run.catch(() => {});
    return run.catch(async (error) => { await showError(error); throw error; });
  }
  async function showError(error) {
    if (error.status === 409) {
      // The server copy is newer than this tab: show it instead of overwriting it.
      saved = { ...answers };
      // Deferred: when the conflict surfaces while leaving, the router first restores this screen's address.
      setTimeout(() => ctx.refresh());
      toast(error.message, true);
    } else {
      setStatus("Не сохранено", true);
      toast(error.message, true);
    }
  }
  function answer(question, value) {
    answers[question.key] = value;
    sides.delete(question.key);
    setStatus("Сохраняется…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save().catch(() => {}), 900);
  }

  /* ----- Layout ----- */
  const side = h("aside", { class: "q-side" });
  const bar = h("div", { class: "q-progress" });
  const heading = h("h1");
  const list = h("div", { class: "q-list" });
  // Kept apart from the list, so the picture does not reload after every answer.
  const figure = h("div", { class: "q-figure", hidden: true });
  const scaleNote = h("p", { class: "hint", hidden: true }, "1 — не соответствует критерию, 7 — полностью соответствует.");
  let shownSection = null;
  const notes = h("div", { class: "stack" });
  const nav = h("div", { class: "q-nav" });

  const instructions = () => dialog({
    title: "Как отвечать", cancelLabel: "Понятно",
    content: [
      "Сначала сравните критерии между собой, затем оцените объекты по каждому критерию.",
      "В сравнении выберите то, что важнее или лучше, и укажите насколько: 2–3 чуть-чуть, 4–5 заметно, 6–7 намного, 8–9 абсолютно. Если разницы нет, нажмите «Равны».",
      data.assignment.alternative_method === "rating_1_7" ? "Оценка объектов — по шкале от 1 (не соответствует) до 7 (полностью соответствует)." : null,
      "Пропущенный вопрос не считается ответом. Ответы сохраняются сами; после отправки изменить их нельзя.",
    ].filter(Boolean).map((text) => h("p", { class: "dialog-text" }, text)),
  });

  const sectionIndex = () => sections.findIndex((section) => section.questions.includes(current));
  const warningsOf = (sectionId) => consistency.filter((matrix) => matrix.consistencyWarning && (matrix.kind === "alternatives" ? matrix.parentId : "criteria") === sectionId);

  function goTo(question, focus = false) {
    clearTimeout(advanceTimer);
    const moved = sectionOf(question) !== sectionOf(current);
    current = question;
    draw();
    const card = list.querySelector(".q.current");
    if (moved) window.scrollTo(0, 0);
    else card?.scrollIntoView({ block: "nearest" });
    if (focus) card?.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
  }

  // After an answer, move on to the next open question of the same section.
  function advance(question) {
    clearTimeout(advanceTimer);
    const section = sections.find((item) => item.questions.includes(question));
    const after = section.questions.slice(section.questions.indexOf(question) + 1).find((item) => !isAnswered(item))
      ?? section.questions.find((item) => !isAnswered(item));
    if (after) advanceTimer = setTimeout(() => { if (current === question) goTo(after); }, 350);
  }

  function drawSide() {
    const done = flat.filter(isAnswered).length;
    side.replaceChildren(
      h("div", {}, h("div", { class: "muted small" }, `Отвечено ${done} из ${flat.length}`), progress(done, flat.length)),
      h("nav", { class: "q-sections", "aria-label": "Разделы анкеты" }, sections.map((section, index) => {
        const answeredHere = section.questions.filter(isAnswered).length;
        return h("button", { type: "button", class: section.questions.includes(current) ? "current" : "",
          onclick: () => goTo(section.questions.find((item) => !isAnswered(item)) ?? section.questions[0]) },
          h("span", {}, `${index + 1}. ${section.name}`),
          h("span", { class: "muted" }, warningsOf(section.id).length ? h("span", { class: "warn-mark", title: "Есть противоречия" }, "! ") : null, answeredHere === section.questions.length ? "✓" : `${answeredHere}/${section.questions.length}`));
      })),
      h("button", { type: "button", class: "link", onclick: instructions }, "Как отвечать?"));
    bar.replaceChildren(
      h("div", { class: "q-progress-text" }, h("span", {}, sections[sectionIndex()]?.object
        ? `Объект ${sections.slice(0, sectionIndex() + 1).filter((item) => item.object).length} из ${sections.filter((item) => item.object).length}`
        : `${sections[sectionIndex()]?.name} · ${flat.indexOf(current) + 1} из ${flat.length}`), h("button", { type: "button", class: "link", onclick: instructions }, "Как отвечать?")),
      progress(done, flat.length));
  }

  const picture = (source, title) => (source ? h("img", { class: "q-image", src: source, alt: title }) : null);
  const summaryOf = (question) => {
    const value = answers[question.key];
    if (value === undefined) return null;
    if (question.type === "rating") return `✓ ${value} из 7`;
    if (value === 1) return "✓ Равны";
    const word = question.comparisonKind === "criteria" ? "важнее" : "лучше";
    return `✓ ${value > 1 ? question.firstTitle : question.secondTitle} — ${word}, ${Math.round(value > 1 ? value : 1 / value)}`;
  };
  const chip = (label, pressed, onclick, props = {}) => h("button", { type: "button", class: "choice", "aria-pressed": String(pressed), disabled: !editable, onclick, ...props }, label);

  function comparisonCard(question) {
    const value = answers[question.key];
    const chosen = sides.get(question.key) ?? (value === undefined ? null : value === 1 ? "equal" : value > 1 ? "first" : "second");
    const strength = value === undefined || value === 1 ? null : Math.round(value > 1 ? value : 1 / value);
    const word = question.comparisonKind === "criteria" ? "важнее" : "лучше";
    const pickSide = (side) => {
      if (side === "equal") { answer(question, 1); goTo(question); advance(question); return; }
      // Switching sides keeps the strength already chosen.
      if (strength) { answer(question, side === "first" ? strength : 1 / strength); goTo(question, true); return; }
      sides.set(question.key, side);
      goTo(question);
      list.querySelector(".q.current .strength button")?.focus({ preventScroll: true });
    };
    const option = (side, title, image) => h("button", { type: "button", class: `choice side${image ? " has-image" : ""}`, "aria-pressed": String(chosen === side), disabled: !editable, onclick: () => pickSide(side) },
      picture(image, title), h("span", {}, title));
    const leading = chosen === "first" ? question.firstTitle : chosen === "second" ? question.secondTitle : null;
    return [
      h("div", { class: "sides" }, option("first", question.firstTitle, question.firstImageUrl),
        chip("Равны", chosen === "equal", () => pickSide("equal"), { class: "choice equal" }),
        option("second", question.secondTitle, question.secondImageUrl)),
      leading ? h("div", { class: "strength" },
        h("span", { class: "muted small" }, `Насколько ${word} «${leading}»?`),
        h("div", { class: "scale scale-8" }, [2, 3, 4, 5, 6, 7, 8, 9].map((n) => chip(String(n), strength === n && (value > 1) === (chosen === "first"),
          () => { answer(question, chosen === "first" ? n : 1 / n); goTo(question); advance(question); }, { "aria-label": `${n}, ${strengthWord(n)}` }))),
        h("div", { class: "scale-words", "aria-hidden": "true" }, ["чуть-чуть", "заметно", "намного", "абсолютно"].map((text) => h("span", {}, text))),
        sides.has(question.key) && value !== undefined ? h("span", { class: "muted small" }, "Выберите число — пока сохранён прежний ответ.") : null) : null,
    ];
  }

  function ratingCard(question) {
    const value = answers[question.key];
    return [
      h("h2", { class: "q-criterion" }, question.groupTitle),
      h("div", { class: "scale scale-7", role: "group", "aria-label": `${question.groupTitle}: оценка от 1 до 7` }, [1, 2, 3, 4, 5, 6, 7].map((n) => chip(String(n), value === n,
        () => { answer(question, n); goTo(question); advance(question); }))),
    ];
  }

  function card(question, index, section) {
    const active = question === current;
    const sub = question.comparisonKind === "criteria" && section.questions.some((item) => item.groupTitle !== section.questions[0].groupTitle)
      && (index === 0 || section.questions[index - 1].groupTitle !== question.groupTitle) ? h("h2", { class: "q-group" }, question.groupTitle) : null;
    const label = `${question.firstTitle} и ${question.secondTitle}`;
    let node;
    if (question.type === "rating") node = h("article", { class: `q rating${active ? " current" : ""}`, "data-key": question.key }, ratingCard(question));
    else if (active) node = h("article", { class: "q current", "data-key": question.key }, h("h2", { class: "q-title" }, label), comparisonCard(question));
    else node = h("button", { type: "button", class: "q row", "data-key": question.key, onclick: () => goTo(question, true) },
      h("span", { class: isAnswered(question) ? "" : "muted" }, label), h("span", { class: "q-answer" }, summaryOf(question)));
    return [sub, node];
  }

  function drawNotes() {
    const section = sections[sectionIndex()];
    if (!section) return;
    notes.replaceChildren(...warningsOf(section.id).map((matrix) => h("div", { class: "card note note-warn" },
      h("p", {}, h("b", {}, "Ответы немного противоречат друг другу. "), `${matrixLabel(matrix)}: ${formatCr(matrix)}, ориентир — до 0,10. Это не ошибка: анкету можно отправить и так.`),
      matrix.worstPair ? h("p", {}, `Сильнее всего расходится «${matrix.worstPair.first} ↔ ${matrix.worstPair.second}». `,
        h("button", { type: "button", class: "link", onclick: () => { const target = flat.find((item) => item.key === matrix.worstPair.key); if (target) goTo(target, true); } }, "Показать")) : null)));
  }

  function drawNav() {
    const index = sectionIndex();
    const at = flat.indexOf(current);
    const next = sections[index + 1];
    const left = flat.filter((item) => !isAnswered(item)).length;
    const submit = editable && h("button", { type: "button", class: `btn ${next ? "" : "btn-primary"} submit`, onclick: submitForm }, "Отправить анкету");
    // An object is one screen with all its criteria, so "Назад" and "Далее" step over the whole of it.
    const stepTo = (direction) => {
      if (!sections[index].object) return flat[at + direction];
      return direction > 0 ? next?.questions[0] : sections[index - 1]?.questions[0];
    };
    const previous = stepTo(-1);
    const following = stepTo(1);
    nav.replaceChildren();
    add(nav, [
      h("span", { class: "muted small nav-note" }, !editable ? "" : left ? `Осталось ${left} ${plural(left, "вопрос", "вопроса", "вопросов")}. Ответы сохраняются сами.` : "Все вопросы отвечены."),
      h("div", { class: "button-row wide-only" }, next ? [submit && left === 0 ? submit : null, h("button", { type: "button", class: "btn btn-primary", onclick: () => goTo(next.questions.find((item) => !isAnswered(item)) ?? next.questions[0]) }, `Далее: ${next.name} →`)] : submit),
      // On a phone there is one question per screen.
      h("div", { class: "button-row narrow-only" },
        h("button", { type: "button", class: "btn", disabled: !previous, onclick: () => goTo(previous) }, "Назад"),
        following ? h("button", { type: "button", class: "btn btn-primary grow", onclick: () => goTo(following) }, "Далее")
          : editable ? h("button", { type: "button", class: "btn btn-primary grow", onclick: submitForm }, "Отправить") : null),
      editable && left === 0 && following ? h("button", { type: "button", class: "btn btn-soft narrow-only", onclick: submitForm }, "Отправить анкету") : null]);
  }

  function draw() {
    const section = sections[sectionIndex()];
    heading.textContent = section?.heading ?? "";
    if (section !== shownSection) {
      shownSection = section;
      figure.hidden = !section?.image;
      figure.replaceChildren(...(section?.image ? [picture(section.image, section.name)] : []));
    }
    list.classList.toggle("all", Boolean(section?.object));
    scaleNote.hidden = !section?.object;
    list.replaceChildren(...(section?.questions.flatMap((question, index) => card(question, index, section)).filter(Boolean) ?? []));
    drawSide(); drawNotes(); drawNav();
  }

  async function submitForm() {
    try {
      // Saved first, so that the warnings below describe exactly what is about to be submitted.
      await save();
    } catch { return; }
    const missing = flat.find((item) => !isAnswered(item));
    if (missing) { toast("Ответьте на все вопросы: открыт первый пропущенный.", true); goTo(missing, true); return; }
    const inconsistent = consistency.filter((matrix) => matrix.consistencyWarning);
    dialog({
      title: "Отправить анкету?", submitLabel: "Отправить",
      content: [
        inconsistent.length ? h("div", { class: "banner" }, h("p", {}, "Есть противоречия в сравнениях:"), h("ul", {}, inconsistent.map((matrix) => h("li", {}, `${matrixLabel(matrix)}: ${formatCr(matrix)}`)))) : null,
        h("p", { class: "dialog-text" }, "После отправки ответы нельзя будет изменить."),
      ],
      submit: async () => {
        try { await post(`/api/my/assignments/${assignmentId}/submit`, { baseRevision: revision }); }
        catch (error) {
          if (error.status !== 409) throw error;
          await showError(error);
          return;
        }
        toast("Анкета отправлена. Спасибо!");
        ctx.go(`#/my/${assignmentId}/results`);
      },
    });
  }

  if (flat.length) draw();

  return {
    title: data.assignment.title,
    dirty: () => editable && Object.keys(changes()).length > 0,
    leave: async () => {
      clearTimeout(advanceTimer);
      if (!editable) return true;
      try { await save(); return true; } catch { return false; }
    },
    nodes: [
      h("header", { class: "topbar q-top" }, brand(), back("#/", ctx.workspace ? "Исследования" : "Мои исследования"), h("span", { class: "q-name" }, data.assignment.title), status,
        !editable && (data.submitted || data.status === "closed") ? h("a", { class: "btn btn-soft", href: `#/my/${assignmentId}/results` }, "Результаты") : null),
      h("main", { class: "page q-layout" }, side, h("div", { class: "q-main" }, bar,
        flat.length ? [heading, figure, scaleNote, list, notes, nav] : empty("В анкете нет вопросов."))),
    ],
  };
}
