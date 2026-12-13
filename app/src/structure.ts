import { type D1Statement, type Env } from "./env";
import { json, readJson } from "./http";
import { newId, auditStatement } from "./db";
import { AHPValidationError } from "./ahp";

export async function saveStructure(request: Request, env: Env, research: Record<string, unknown>, userId: string): Promise<Response> {
  const researchId = String(research.id), versionId = String(research.version_id);
  if (research.status !== "draft") return json({ error: "Редактировать структуру можно только в черновике." }, 409);
  try {
    const body = await readJson(request, 128 * 1024) as Record<string, unknown>;
    const goal = typeof body.goal === "string" ? body.goal.trim() : "";
    const criteria = body.criteria;
    const alternativeInput = body.alternatives;
    const presentation = body.presentation === undefined ? String(research.alternative_presentation) : body.presentation;
    const isTitle = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0 && x.trim().length <= 180;
    if (!isTitle(goal) || !["text", "image"].includes(String(presentation)) || !Array.isArray(criteria) || criteria.length < 1 || criteria.length > 50 || !Array.isArray(alternativeInput) || alternativeInput.length < 2 || alternativeInput.length > 200 || criteria.some((c) => !c || typeof c !== "object" || !isTitle((c as Record<string, unknown>).title) || !Array.isArray((c as Record<string, unknown>).subcriteria) || ((c as Record<string, unknown>).subcriteria as unknown[]).length > 50 || ((c as Record<string, unknown>).subcriteria as unknown[]).some((s) => !isTitle(s))) || alternativeInput.some((a) => !a || typeof a !== "object" || !isTitle((a as Record<string, unknown>).title) || ((a as Record<string, unknown>).id !== undefined && (typeof (a as Record<string, unknown>).id !== "string" || !/^[0-9a-f-]{32,36}$/i.test((a as Record<string, unknown>).id as string))))) {
      return json({ error: "Укажите цель, от 1 до 50 критериев, до 50 подкритериев на критерий и от 2 до 200 альтернатив." }, 422);
    }
    const norm = (v: string) => v.trim().toLocaleLowerCase("ru-RU");
    const alternativeRows = (alternativeInput as Array<{ id?: string; title: string }>).map((item) => ({ id: item.id, title: item.title.trim() }));
    if (new Set((criteria as Array<{ title: string }>).map((c) => norm(c.title))).size !== criteria.length || new Set(alternativeRows.map((item) => norm(item.title))).size !== alternativeRows.length || new Set(alternativeRows.map((item) => item.id).filter(Boolean)).size !== alternativeRows.filter((item) => item.id).length) return json({ error: "Названия критериев и альтернатив должны быть уникальны в своих списках." }, 422);
    const oldAlternativesResult = await env.DB.prepare(`SELECT id, title, image_object_key, image_content_type, image_size FROM research_alternatives WHERE research_version_id = ?`)
      .bind(versionId).all<{ id: string; title: string; image_object_key: string | null; image_content_type: string | null; image_size: number | null }>();
    const oldAlternatives = new Map((oldAlternativesResult.results ?? []).map((item) => [item.id, item]));
    for (const item of alternativeRows) if (item.id && !oldAlternatives.has(item.id)) return json({ error: "Альтернатива относится к другой версии исследования." }, 422);
    for (const item of alternativeRows) if (!item.id) item.id = newId();
    const leaves = (criteria as Array<{ subcriteria: string[] }>).reduce((total, c) => total + Math.max(1, c.subcriteria.length), 0);
    if (leaves * alternativeRows.length > 4000) return json({ error: "Слишком большая структура: сократите число листовых критериев или альтернатив." }, 422);
    const now = new Date().toISOString();
    const goalId = newId();
    const statements: D1Statement[] = [
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'alternative'").bind(versionId),
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'subcriterion'").bind(versionId),
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'criterion'").bind(versionId),
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'goal'").bind(versionId),
    ];
    const keepIds = alternativeRows.map((item) => item.id!);
    const removedAlternatives = [...oldAlternatives.values()].filter((item) => !keepIds.includes(item.id));
    for (const removed of removedAlternatives) statements.push(env.DB.prepare("DELETE FROM research_alternatives WHERE id = ? AND research_version_id = ?").bind(removed.id, versionId));
    for (const item of alternativeRows) if (oldAlternatives.has(item.id!)) statements.push(env.DB.prepare("UPDATE research_alternatives SET title = ? WHERE id = ? AND research_version_id = ?")
      .bind(`__editing_${item.id}`, item.id, versionId));
    for (let position = 0; position < alternativeRows.length; position++) {
      const item = alternativeRows[position];
      if (oldAlternatives.has(item.id!)) statements.push(env.DB.prepare("UPDATE research_alternatives SET position = ?, title = ?, updated_at = ? WHERE id = ? AND research_version_id = ?")
        .bind(position, item.title, now, item.id, versionId));
      else statements.push(env.DB.prepare(`INSERT INTO research_alternatives (id, research_version_id, position, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(item.id, versionId, position, item.title, now, now));
    }
    statements.push(
      env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at) VALUES (?, ?, NULL, 'goal', 0, ?, ?)").bind(goalId, versionId, goal, now),
    );
    let leafCount = 0;
    (criteria as Array<{ title: string; subcriteria: string[] }>).forEach((criterion, ci) => {
      const criterionId = newId();
      statements.push(env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at) VALUES (?, ?, ?, 'criterion', ?, ?, ?)")
        .bind(criterionId, versionId, goalId, ci, criterion.title.trim(), now));
      const subcriteria = criterion.subcriteria.map((s) => s.trim());
      const criterionLeaves = subcriteria.length ? subcriteria.map((title, si) => {
        const id = newId();
        statements.push(env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at) VALUES (?, ?, ?, 'subcriterion', ?, ?, ?)")
          .bind(id, versionId, criterionId, si, title, now));
        return id;
      }) : [criterionId];
      for (const parentId of criterionLeaves) {
        leafCount++;
        alternativeRows.forEach((alternative, ai) => {
          statements.push(env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at, alternative_id) VALUES (?, ?, ?, 'alternative', ?, ?, ?, ?)")
            .bind(newId(), versionId, parentId, ai, alternative.title, now, alternative.id));
        });
      }
    });
    statements.push(env.DB.prepare("UPDATE research_versions SET definition_json = ?, alternative_presentation = ? WHERE id = ?")
      .bind(JSON.stringify({ goal: goal.trim(), criteria, alternatives: alternativeRows, leafCount }), presentation, versionId));
    statements.push(env.DB.prepare("UPDATE researches SET updated_at = ? WHERE id = ?").bind(now, researchId));
    statements.push(auditStatement(env, String(research.workspace_id), userId, "research.structure_saved", "research_version", versionId, { criteria: criteria.length, leafCriteria: leafCount, alternatives: alternativeRows.length }, now));
    await env.DB.batch(statements);
    if (env.IMAGES) await Promise.all(removedAlternatives.filter((item) => item.image_object_key).map((item) => env.IMAGES.delete(String(item.image_object_key)).catch(() => undefined)));
    return json({ status: "saved", goal: goal.trim(), criteria: criteria.length, leafCriteria: leafCount, alternatives: alternativeRows.map((item, position) => ({ ...item, position, hasImage: oldAlternatives.get(item.id!)?.image_object_key != null, imageUrl: oldAlternatives.get(item.id!)?.image_object_key ? `/api/researches/${researchId}/alternatives/${item.id}/image` : null })) });
  } catch (error) {
    if (error instanceof AHPValidationError) return json({ error: error.message }, 422);
    return json({ error: "Не удалось сохранить структуру." }, 500);
  }
}
