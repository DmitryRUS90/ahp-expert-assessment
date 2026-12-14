import { type D1Statement, type Env } from "../env";
import { json, readJson } from "../http";
import { currentUser } from "../security";
import { newId, workspaceRole, auditStatement, writeGuard, isGuardFailure } from "../db";
import { type HierarchyNode, evaluationQuestions } from "../questionnaire";
import { saveStructure } from "../structure";

export async function researchRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const deleteResearchRoute = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})$/i);
  if (deleteResearchRoute && request.method === "DELETE") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const researchId = deleteResearchRoute[1];
    const research = await env.DB.prepare("SELECT id, workspace_id, status FROM researches WHERE id = ?").bind(researchId).first<{ id: string; workspace_id: string; status: string }>();
    if (!research) return json({ error: "Исследование не найдено." }, 404);
    if (await workspaceRole(env, String(user.id), research.workspace_id) !== "admin") return json({ error: "Исследование не найдено." }, 404);
    const versionIds = await env.DB.prepare("SELECT id FROM research_versions WHERE research_id = ?").bind(researchId).all<{ id: string }>();
    const versions = (versionIds.results ?? []).map((row) => row.id);
    const imageRows = versions.length ? await env.DB.prepare(`SELECT image_object_key FROM research_alternatives WHERE research_version_id IN (${versions.map(() => "?").join(",")}) AND image_object_key IS NOT NULL`).bind(...versions).all<{ image_object_key: string }>() : { results: [] };
    const exportRows = await env.DB.prepare(`SELECT object_key FROM export_jobs WHERE calculation_run_id IN
      (SELECT cr.id FROM calculation_runs cr JOIN research_versions rv ON rv.id = cr.research_version_id WHERE rv.research_id = ?) AND object_key IS NOT NULL`).bind(researchId).all<{ object_key: string }>();
    const now = new Date().toISOString();
    const statements: D1Statement[] = [
      // While experts are still answering, their work cannot be destroyed.
      writeGuard(env, `SELECT 1 FROM researches r WHERE r.id = ? AND (r.status NOT IN ('active','scheduled') OR NOT EXISTS
        (SELECT 1 FROM judgments j JOIN evaluation_sessions s ON s.id = j.evaluation_session_id
         JOIN expert_assignments a ON a.id = s.assignment_id WHERE a.research_id = r.id))`, researchId),
      env.DB.prepare(`DELETE FROM export_jobs WHERE calculation_run_id IN (SELECT cr.id FROM calculation_runs cr JOIN research_versions rv ON rv.id = cr.research_version_id WHERE rv.research_id = ?)`).bind(researchId),
      env.DB.prepare(`DELETE FROM calculation_inclusions WHERE calculation_run_id IN (SELECT cr.id FROM calculation_runs cr JOIN research_versions rv ON rv.id = cr.research_version_id WHERE rv.research_id = ?)`).bind(researchId),
      env.DB.prepare(`DELETE FROM calculation_inputs WHERE calculation_run_id IN (SELECT cr.id FROM calculation_runs cr JOIN research_versions rv ON rv.id = cr.research_version_id WHERE rv.research_id = ?)`).bind(researchId),
      env.DB.prepare(`DELETE FROM individual_results WHERE calculation_run_id IN (SELECT cr.id FROM calculation_runs cr JOIN research_versions rv ON rv.id = cr.research_version_id WHERE rv.research_id = ?)`).bind(researchId),
      env.DB.prepare(`DELETE FROM group_results WHERE calculation_run_id IN (SELECT cr.id FROM calculation_runs cr JOIN research_versions rv ON rv.id = cr.research_version_id WHERE rv.research_id = ?)`).bind(researchId),
      env.DB.prepare("DELETE FROM publication_states WHERE research_id = ?").bind(researchId),
      env.DB.prepare("DELETE FROM share_links WHERE research_id = ?").bind(researchId),
      env.DB.prepare("DELETE FROM calculation_runs WHERE research_version_id IN (SELECT id FROM research_versions WHERE research_id = ?)").bind(researchId),
      env.DB.prepare(`DELETE FROM judgment_revisions WHERE judgment_id IN (SELECT j.id FROM judgments j JOIN evaluation_sessions s ON s.id = j.evaluation_session_id
        JOIN expert_assignments a ON a.id = s.assignment_id WHERE a.research_id = ?)`).bind(researchId),
      env.DB.prepare(`DELETE FROM judgments WHERE evaluation_session_id IN (SELECT s.id FROM evaluation_sessions s JOIN expert_assignments a ON a.id = s.assignment_id WHERE a.research_id = ?)`).bind(researchId),
      env.DB.prepare("DELETE FROM evaluation_sessions WHERE assignment_id IN (SELECT id FROM expert_assignments WHERE research_id = ?)").bind(researchId),
      env.DB.prepare("DELETE FROM expert_assignments WHERE research_id = ?").bind(researchId),
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id IN (SELECT id FROM research_versions WHERE research_id = ?) AND node_type = 'alternative'").bind(researchId),
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id IN (SELECT id FROM research_versions WHERE research_id = ?) AND node_type = 'subcriterion'").bind(researchId),
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id IN (SELECT id FROM research_versions WHERE research_id = ?) AND node_type = 'criterion'").bind(researchId),
      env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id IN (SELECT id FROM research_versions WHERE research_id = ?) AND node_type = 'goal'").bind(researchId),
      env.DB.prepare("DELETE FROM research_alternatives WHERE research_version_id IN (SELECT id FROM research_versions WHERE research_id = ?)").bind(researchId),
      env.DB.prepare("UPDATE audit_events SET research_id = NULL WHERE research_id = ?").bind(researchId),
      env.DB.prepare("DELETE FROM outbox_events WHERE aggregate_id = ?").bind(researchId),
      env.DB.prepare("DELETE FROM research_versions WHERE research_id = ?").bind(researchId),
      env.DB.prepare("DELETE FROM researches WHERE id = ?").bind(researchId),
      auditStatement(env, research.workspace_id, String(user.id), "research.deleted", "research", researchId, { status: research.status }, now),
    ];
    try { await env.DB.batch(statements); }
    catch (error) {
      if (isGuardFailure(error)) return json({ error: "Идёт оценивание и уже есть ответы экспертов. Удалить исследование можно после его завершения." }, 409);
      throw error;
    }
    if (env.IMAGES) await Promise.all([...(imageRows.results ?? []).map((row) => env.IMAGES.delete(row.image_object_key).catch((error) => console.error("Research image cleanup failed", error))), ...(exportRows.results ?? []).map((row) => env.IMAGES.delete(row.object_key).catch((error) => console.error("Research export cleanup failed", error)))]);
    return json({ status: "deleted" });
  }

  const researchRoute = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})(?:\/(activate|archive))?$/i);
  if (researchRoute && ["GET", "PUT", "POST", "PATCH"].includes(request.method)) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const [, researchId, action] = researchRoute;
    const research = await env.DB.prepare(`SELECT r.*, v.id AS version_id, v.version_number, v.alternative_method, v.alternative_presentation, v.definition_json
      FROM researches r JOIN research_versions v ON v.research_id = r.id
      WHERE r.id = ? ORDER BY v.version_number DESC LIMIT 1`).bind(researchId).first<Record<string, unknown>>();
    if (!research) return json({ error: "Исследование не найдено." }, 404);
    const role = await workspaceRole(env, String(user.id), String(research.workspace_id));
    if (role !== "admin") return json({ error: role ? "Недостаточно прав." : "Исследование не найдено." }, role ? 403 : 404);
    const versionId = String(research.version_id);
    if (request.method === "GET") {
      const [nodes, assignments, alternatives] = await Promise.all([
        env.DB.prepare(`SELECT id, parent_id, node_type, position, title, description, alternative_id FROM hierarchy_nodes
          WHERE research_version_id = ? ORDER BY node_type, parent_id, position`).bind(versionId).all(),
        env.DB.prepare(`SELECT a.id, a.expert_id, a.status, a.deadline_at, u.login, u.display_name FROM expert_assignments a
          JOIN user_accounts u ON u.id = a.expert_id WHERE a.research_id = ? ORDER BY u.display_name COLLATE NOCASE`).bind(researchId).all(),
        env.DB.prepare(`SELECT id, position, title, image_object_key IS NOT NULL AS has_image, image_content_type, image_size
          FROM research_alternatives WHERE research_version_id = ? ORDER BY position`).bind(versionId).all(),
      ]);
      return json({ research, nodes: nodes.results ?? [], assignments: assignments.results ?? [], alternatives: (alternatives.results ?? []).map((item) => ({ ...item, imageUrl: item.has_image ? `/api/researches/${researchId}/alternatives/${item.id}/image` : null })) });
    }
    if (action === "archive" && request.method === "POST") {
      const now = new Date().toISOString();
      try {
        await env.DB.batch([
          // A finished study can be archived once its result is published (or there is nothing to calculate).
          writeGuard(env, `SELECT 1 FROM researches r WHERE r.id = ? AND r.status = 'closed' AND (
            EXISTS (SELECT 1 FROM publication_states ps WHERE ps.research_id = r.id AND ps.state = 'published')
            OR NOT EXISTS (SELECT 1 FROM expert_assignments a WHERE a.research_id = r.id AND a.status = 'submitted'))`, researchId),
          env.DB.prepare("UPDATE researches SET status = 'archived', updated_at = ? WHERE id = ?").bind(now, researchId),
          auditStatement(env, String(research.workspace_id), String(user.id), "research.archived", "research", researchId, {}, now),
        ]);
      } catch (error) {
        if (isGuardFailure(error)) return json({ error: "В архив можно перенести только завершённое исследование с готовым результатом." }, 409);
        throw error;
      }
      return json({ status: "archived" });
    }

    if (request.method === "PATCH" && !action) {
      let body: Record<string, unknown>;
      try { body = await readJson(request) as Record<string, unknown>; }
      catch (error) { return json({ error: error instanceof Error ? error.message : "Некорректный запрос." }, 422); }
      if (research.status !== "draft") return json({ error: "Изменить сроки и экспертов можно только в черновике." }, 409);
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const objective = typeof body.objective === "string" ? body.objective.trim() : "";
      const expertIds = body.expertIds;
      const opensAt = body.opensAt == null || body.opensAt === "" ? null : Date.parse(String(body.opensAt));
      const closesAt = body.closesAt == null || body.closesAt === "" ? null : Date.parse(String(body.closesAt));
      if (!title || title.length > 200 || !objective || objective.length > 4000 || !Array.isArray(expertIds) || expertIds.length > 500 || expertIds.some((id) => typeof id !== "string") || new Set(expertIds).size !== expertIds.length || (opensAt !== null && !Number.isFinite(opensAt)) || (closesAt !== null && !Number.isFinite(closesAt)) || (opensAt !== null && closesAt !== null && closesAt <= opensAt)) {
        return json({ error: "Проверьте название, цель, список экспертов и сроки: окончание должно быть позже начала." }, 422);
      }
      for (const expertId of expertIds as string[]) {
        if (await workspaceRole(env, expertId, String(research.workspace_id)) !== "expert") return json({ error: "В списке есть пользователь, который не является экспертом этого пространства." }, 422);
      }
      const now = new Date().toISOString();
      const openIso = opensAt === null ? null : new Date(opensAt).toISOString();
      const closeIso = closesAt === null ? null : new Date(closesAt).toISOString();
      try {
        await env.DB.batch([
          writeGuard(env, "SELECT 1 FROM researches WHERE id = ? AND status = 'draft'", researchId),
          env.DB.prepare("UPDATE researches SET title = ?, objective = ?, opens_at = ?, closes_at = ?, updated_at = ? WHERE id = ?")
            .bind(title, objective, openIso, closeIso, now, researchId),
          // Nobody can answer a draft, so assignments carry no data and are simply rebuilt.
          env.DB.prepare("DELETE FROM expert_assignments WHERE research_id = ?").bind(researchId),
          ...(expertIds as string[]).map((expertId) => env.DB.prepare(`INSERT INTO expert_assignments (id, research_id, research_version_id, expert_id, status, assigned_at, deadline_at)
            VALUES (?, ?, ?, ?, 'invited', ?, ?)`).bind(newId(), researchId, versionId, expertId, now, closeIso)),
          auditStatement(env, String(research.workspace_id), String(user.id), "research.updated", "research", researchId, { experts: expertIds.length, opensAt: openIso, closesAt: closeIso }, now),
        ]);
      } catch (error) {
        if (isGuardFailure(error)) return json({ error: "Изменить сроки и экспертов можно только в черновике." }, 409);
        throw error;
      }
      return json({ status: "saved" });
    }

    if (action === "activate" && request.method === "POST") {
      const closesAt = research.closes_at ? Date.parse(String(research.closes_at)) : NaN;
      if (research.status !== "draft") return json({ error: "Запустить можно только черновик." }, 409);
      if (!Number.isFinite(closesAt) || closesAt <= Date.now()) return json({ error: "Укажите будущий срок окончания оценивания." }, 422);
      const root = await env.DB.prepare(`SELECT id FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'goal' AND parent_id IS NULL`).bind(versionId).first<{ id: string }>();
      if (!root) return json({ error: "Сначала сохраните цель и структуру исследования." }, 422);
      const leaves = await env.DB.prepare(`SELECT c.id FROM hierarchy_nodes c
        WHERE c.research_version_id = ? AND c.node_type IN ('criterion','subcriterion')
        AND NOT EXISTS (SELECT 1 FROM hierarchy_nodes child WHERE child.parent_id = c.id AND child.node_type = 'subcriterion')`)
        .bind(versionId).all<{ id: string }>();
      if (!leaves.results?.length) return json({ error: "Добавьте хотя бы один критерий." }, 422);
      for (const leaf of leaves.results) {
        const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM hierarchy_nodes WHERE research_version_id = ? AND parent_id = ? AND node_type = 'alternative'")
          .bind(versionId, leaf.id).first<{ count: number }>();
        if (Number(count?.count ?? 0) < 2) return json({ error: "Для каждого критерия или подкритерия добавьте минимум две альтернативы." }, 422);
      }
      if (research.alternative_presentation === "image") {
        const images = await env.DB.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN image_object_key IS NOT NULL THEN 1 ELSE 0 END) AS uploaded
          FROM research_alternatives WHERE research_version_id = ?`).bind(versionId).first<{ total: number; uploaded: number }>();
        if (!Number(images?.total ?? 0) || Number(images?.uploaded ?? 0) !== Number(images?.total ?? 0)) return json({ error: "Для каждого сравниваемого объекта загрузите изображение до запуска исследования." }, 422);
      }
      const modelNodes = await env.DB.prepare("SELECT id, parent_id, node_type, position, title, alternative_id FROM hierarchy_nodes WHERE research_version_id = ? ORDER BY position")
        .bind(versionId).all<HierarchyNode>();
      const questionCount = evaluationQuestions(modelNodes.results ?? [], String(research.alternative_method)).length;
      if (questionCount > 2500) return json({ error: "В этой версии слишком много вопросов на одного эксперта (более 2500). Сократите число критериев или альтернатив." }, 422);
      const assigned = await env.DB.prepare(`SELECT COUNT(*) AS count FROM expert_assignments a
        JOIN workspace_memberships wm ON wm.user_id = a.expert_id AND wm.workspace_id = ? AND wm.is_active = 1
        JOIN user_accounts u ON u.id = a.expert_id AND u.is_active = 1
        WHERE a.research_id = ? AND a.status = 'invited'`).bind(research.workspace_id, researchId).first<{ count: number }>();
      if (Number(assigned?.count ?? 0) < 1) return json({ error: "Назначьте хотя бы одного эксперта." }, 422);
      const now = new Date().toISOString();
      const startsAt = research.opens_at ? Date.parse(String(research.opens_at)) : Date.now();
      const status = startsAt > Date.now() ? "scheduled" : "active";
      await env.DB.batch([
        env.DB.prepare("UPDATE researches SET status = ?, updated_at = ? WHERE id = ? AND status = 'draft'").bind(status, now, researchId),
        env.DB.prepare("UPDATE expert_assignments SET status = 'active' WHERE research_id = ? AND status = 'invited'").bind(researchId),
        // Experts removed while the study was a draft never took part and must not be counted as incomplete.
        env.DB.prepare("DELETE FROM expert_assignments WHERE research_id = ? AND status = 'closed_incomplete'").bind(researchId),
        auditStatement(env, String(research.workspace_id), String(user.id), "research.activated", "research", researchId, { status }, now),
      ]);
      return json({ research: { id: researchId, status } });
    }
    if (request.method === "PUT" && !action) return saveStructure(request, env, research, String(user.id));
  }

  return null;
}
