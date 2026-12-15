import { type D1Statement, type Env } from "../env";
import { json, readJson } from "../http";
import { hashPassword, validLogin, validPassword, currentUser } from "../security";
import { newId, workspaceRole, auditStatement } from "../db";
import { calculateResearch } from "../calculation";
import { AHPValidationError } from "../ahp";

export async function workspaceRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const expertManagementRoute = url.pathname.match(/^\/api\/workspaces\/([0-9a-f-]{36})\/experts\/([0-9a-f-]{36})$/i);
  if (expertManagementRoute && ["PATCH", "DELETE"].includes(request.method)) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const [, workspaceId, expertId] = expertManagementRoute;
    if (await workspaceRole(env, String(user.id), workspaceId) !== "admin") return json({ error: "Рабочее пространство не найдено." }, 404);
    const membership = await env.DB.prepare("SELECT role, is_active FROM workspace_memberships WHERE workspace_id = ? AND user_id = ?")
      .bind(workspaceId, expertId).first<{ role: string; is_active: number }>();
    if (!membership || membership.role !== "expert") return json({ error: "Эксперт не найден." }, 404);
    const now = new Date().toISOString();
    if (request.method === "PATCH") {
      let body: Record<string, unknown>;
      try { body = await readJson(request, 8 * 1024) as Record<string, unknown>; }
      catch (error) { return json({ error: error instanceof Error ? error.message : "Некорректный запрос." }, 422); }
      const login = typeof body.login === "string" ? body.login.trim() : "";
      const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
      if (!validLogin(login) || displayName.length < 1 || displayName.length > 120) return json({ error: "Укажите корректные логин и имя эксперта." }, 422);
      try {
        await env.DB.batch([
          env.DB.prepare("UPDATE user_accounts SET login = ?, display_name = ?, updated_at = ? WHERE id = ?").bind(login, displayName, now, expertId),
          auditStatement(env, workspaceId, String(user.id), "expert.updated", "user", expertId, { login, displayName }, now),
        ]);
        return json({ status: "updated", expert: { id: expertId, login, display_name: displayName, is_active: membership.is_active } });
      } catch { return json({ error: "Не удалось сохранить данные. Возможно, такой логин уже занят." }, 409); }
    }
    const impacted = await env.DB.prepare(`SELECT DISTINCT research_id FROM expert_assignments WHERE expert_id = ? AND status IN ('invited','active')
      AND research_id IN (SELECT id FROM researches WHERE workspace_id = ?)`).bind(expertId, workspaceId).all<{ research_id: string }>();
    await env.DB.batch([
      env.DB.prepare("UPDATE workspace_memberships SET is_active = 0 WHERE workspace_id = ? AND user_id = ?").bind(workspaceId, expertId),
      env.DB.prepare(`UPDATE expert_assignments SET status = 'closed_incomplete', closed_at = ? WHERE expert_id = ? AND status IN ('invited','active')
        AND research_id IN (SELECT id FROM researches WHERE workspace_id = ?)`).bind(now, expertId, workspaceId),
      env.DB.prepare(`UPDATE evaluation_sessions SET status = 'closed' WHERE status IN ('not_started','draft','reopened') AND assignment_id IN
        (SELECT id FROM expert_assignments WHERE expert_id = ? AND status = 'closed_incomplete' AND research_id IN (SELECT id FROM researches WHERE workspace_id = ?))`).bind(expertId, workspaceId),
      env.DB.prepare(`UPDATE researches SET status = 'closed', updated_at = ? WHERE workspace_id = ? AND status IN ('active','scheduled') AND NOT EXISTS
        (SELECT 1 FROM expert_assignments a WHERE a.research_id = researches.id AND a.status IN ('invited','active'))`).bind(now, workspaceId),
      auditStatement(env, workspaceId, String(user.id), "expert.removed", "user", expertId, { retainedHistory: true }, now),
    ]);
    for (const row of impacted.results ?? []) {
      try { await calculateResearch(env, row.research_id); } catch (error) { console.error("Result refresh after expert removal failed", error); }
    }
    return json({ status: "removed", historyRetained: true });
  }

  const passwordResetRoute = url.pathname.match(/^\/api\/workspaces\/([0-9a-f-]{36})\/experts\/([0-9a-f-]{36})\/password$/i);
  if (passwordResetRoute && request.method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const [, workspaceId, expertId] = passwordResetRoute;
    if (await workspaceRole(env, String(user.id), workspaceId) !== "admin") return json({ error: "Рабочее пространство не найдено." }, 404);
    const account = await env.DB.prepare(`SELECT u.login, (SELECT COUNT(*) FROM workspace_memberships other WHERE other.user_id = u.id AND other.workspace_id <> m.workspace_id) AS elsewhere
      FROM workspace_memberships m JOIN user_accounts u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ? AND m.role = 'expert' AND m.is_active = 1`)
      .bind(workspaceId, expertId).first<{ login: string; elsewhere: number }>();
    if (!account) return json({ error: "Эксперт не найден." }, 404);
    // A shared account belongs to several workspaces: one administrator must not take it over.
    if (Number(account.elsewhere)) return json({ error: "Учётная запись используется и в других рабочих пространствах: пароль может сменить только сам пользователь." }, 409);
    let body: Record<string, unknown>;
    try { body = await readJson(request, 8 * 1024) as Record<string, unknown>; }
    catch (error) { return json({ error: error instanceof Error ? error.message : "Некорректный запрос." }, 422); }
    if (!validPassword(body?.password)) return json({ error: "Временный пароль должен быть не короче 12 символов." }, 422);
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("UPDATE user_accounts SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?").bind(await hashPassword(body.password, env), now, expertId),
      env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, expertId),
      env.DB.prepare("DELETE FROM login_attempts WHERE login_key = ?").bind(account.login.toLocaleLowerCase("ru-RU")),
      auditStatement(env, workspaceId, String(user.id), "expert.password_reset", "user", expertId, {}, now),
    ]);
    return json({ status: "reset" });
  }

  const workspaceRoute = url.pathname.match(/^\/api\/workspaces\/([0-9a-f-]{36})\/(experts|researches)$/i);
  if (workspaceRoute && ["GET", "POST"].includes(request.method)) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const [, workspaceId, resource] = workspaceRoute;
    const role = await workspaceRole(env, String(user.id), workspaceId);
    if (!role) return json({ error: "Рабочее пространство не найдено." }, 404);
    if (resource === "experts" && role !== "admin") return json({ error: "Недостаточно прав." }, 403);
    if (request.method === "POST" && role !== "admin") return json({ error: "Недостаточно прав." }, 403);
    try {
      if (resource === "experts" && request.method === "GET") {
        const query = typeof url.searchParams.get("q") === "string" ? String(url.searchParams.get("q")).trim() : "";
        const experts = await env.DB.prepare(`SELECT u.id, u.login, u.display_name, u.is_active, wm.is_active AS workspace_active, wm.created_at AS added_at
          FROM workspace_memberships wm JOIN user_accounts u ON u.id = wm.user_id
          WHERE wm.workspace_id = ? AND wm.role = 'expert' AND (? = 1 OR wm.is_active = 1)
          ORDER BY wm.is_active DESC, u.display_name COLLATE NOCASE LIMIT ?`)
          .bind(workspaceId, query ? 1 : 0, query ? 10000 : 1000).all<Record<string, unknown>>();
        const normalizedQuery = query.toLocaleLowerCase("ru-RU");
        const filtered = (experts.results ?? []).filter((expert) => !normalizedQuery || `${expert.login} ${expert.display_name}`.toLocaleLowerCase("ru-RU").includes(normalizedQuery));
        return json({ experts: filtered });
      }
      if (resource === "experts" && request.method === "POST") {
        const body = await readJson(request, 8 * 1024) as Record<string, unknown>;
        const login = typeof body.login === "string" ? body.login.trim() : body.login;
        if (!validLogin(login) || typeof body.displayName !== "string" || body.displayName.trim().length < 1 || body.displayName.length > 120 || (body.password !== undefined && !validPassword(body.password))) {
          return json({ error: "Укажите логин, имя и при создании нового аккаунта пароль длиной не менее 12 символов." }, 422);
        }
        const now = new Date().toISOString();
        let account = await env.DB.prepare("SELECT id, display_name FROM user_accounts WHERE login = ? COLLATE NOCASE")
          .bind(login).first<{ id: string; display_name: string }>();
        const isNew = !account;
        if (isNew && !validPassword(body.password)) return json({ error: "Для нового эксперта задайте пароль длиной не менее 12 символов." }, 422);
        if (account) {
          const existing = await env.DB.prepare("SELECT role, is_active FROM workspace_memberships WHERE workspace_id = ? AND user_id = ?")
            .bind(workspaceId, account.id).first<{ role: string; is_active: number }>();
          if (existing?.is_active) return json({ error: existing.role === "expert" ? "Этот эксперт уже добавлен." : "Пользователь уже имеет права администратора в этом пространстве." }, 409);
          if (existing && existing.role !== "expert") return json({ error: "Пользователь уже имеет права администратора в этом пространстве." }, 409);
          if (existing) {
            await env.DB.batch([
              env.DB.prepare("UPDATE workspace_memberships SET is_active = 1 WHERE workspace_id = ? AND user_id = ?").bind(workspaceId, account.id),
              auditStatement(env, workspaceId, String(user.id), "expert.reactivated", "user", account.id, {}, now),
            ]);
            return json({ expert: { id: account.id, login: login.trim(), displayName: body.displayName.trim(), created: false, reactivated: true } }, 200);
          }
        } else {
          account = { id: newId(), display_name: body.displayName.trim() };
        }
        const statements: D1Statement[] = [];
        if (isNew) statements.push(env.DB.prepare(`INSERT INTO user_accounts (id, login, display_name, password_hash, is_active, must_change_password, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, 0, ?, ?)`)
          .bind(account.id, login, body.displayName.trim(), await hashPassword(String(body.password), env), now, now));
        statements.push(env.DB.prepare("INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'expert', ?)")
          .bind(workspaceId, account.id, now));
        statements.push(auditStatement(env, workspaceId, String(user.id), "expert.added", "user", account.id, { created: isNew }, now));
        await env.DB.batch(statements);
        return json({ expert: { id: account.id, login, displayName: body.displayName.trim(), created: isNew } }, 201);
      }
      if (resource === "researches" && request.method === "GET") {
        const researches = await env.DB.prepare(`SELECT r.id, r.title, r.objective, r.timezone, r.opens_at, r.closes_at, r.status, r.updated_at,
            v.id AS version_id, v.version_number, v.alternative_method, v.alternative_presentation,
            (SELECT COUNT(*) FROM expert_assignments a WHERE a.research_id = r.id) AS expert_count,
            (SELECT COUNT(*) FROM expert_assignments a WHERE a.research_id = r.id AND a.status = 'submitted') AS submitted_count,
            (SELECT COUNT(*) FROM expert_assignments a WHERE a.research_id = r.id AND a.status IN ('invited','active')) AS pending_count,
            (SELECT COUNT(*) FROM expert_assignments a WHERE a.research_id = r.id AND a.status IN ('expired_incomplete','closed_incomplete')) AS incomplete_count,
            EXISTS (SELECT 1 FROM judgments j JOIN evaluation_sessions s ON s.id = j.evaluation_session_id
              JOIN expert_assignments a ON a.id = s.assignment_id WHERE a.research_id = r.id) AS has_answers
          FROM researches r LEFT JOIN research_versions v ON v.research_id = r.id
            AND v.version_number = (SELECT MAX(v2.version_number) FROM research_versions v2 WHERE v2.research_id = r.id)
          WHERE r.workspace_id = ? ORDER BY r.updated_at DESC`).bind(workspaceId).all();
        return json({ researches: researches.results ?? [] });
      }
      if (resource === "researches" && request.method === "POST") {
        const body = await readJson(request, 12 * 1024) as Record<string, unknown>;
        const title = typeof body.title === "string" ? body.title.trim() : "";
        const objective = typeof body.objective === "string" ? body.objective.trim() : "";
        const timezone = typeof body.timezone === "string" ? body.timezone.trim() : "";
        const method = body.method;
        const presentation = body.presentation === undefined ? "text" : body.presentation;
        const expertIds = body.expertIds === undefined ? [] : body.expertIds;
        const opensAt = body.opensAt == null || body.opensAt === "" ? null : Date.parse(String(body.opensAt));
        const closesAt = body.closesAt == null || body.closesAt === "" ? null : Date.parse(String(body.closesAt));
        if (!title || title.length > 200 || !objective || objective.length > 4000 || !timezone || timezone.length > 80 || !["pairwise", "rating_1_7"].includes(String(method)) || !["text", "image"].includes(String(presentation)) || !Array.isArray(expertIds) || expertIds.length > 500 || expertIds.some((id) => typeof id !== "string") || new Set(expertIds).size !== expertIds.length || (opensAt !== null && !Number.isFinite(opensAt)) || (closesAt !== null && !Number.isFinite(closesAt)) || (opensAt !== null && closesAt !== null && closesAt <= opensAt)) {
          return json({ error: "Проверьте название, цель, часовой пояс, метод и сроки исследования." }, 422);
        }
        try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { return json({ error: "Указан неизвестный часовой пояс." }, 422); }
        if ((expertIds as string[]).length) {
          const ok = await env.DB.prepare(`SELECT COUNT(*) AS n FROM workspace_memberships WHERE workspace_id = ? AND role = 'expert' AND is_active = 1 AND user_id IN (SELECT value FROM json_each(?))`)
            .bind(workspaceId, JSON.stringify(expertIds)).first<{ n: number }>();
          if (Number(ok?.n ?? 0) !== (expertIds as string[]).length) return json({ error: "В списке есть пользователь, который не является экспертом этого пространства." }, 422);
        }
        const now = new Date().toISOString();
        const researchId = newId(), versionId = newId();
        const openIso = opensAt === null ? null : new Date(opensAt).toISOString();
        const closeIso = closesAt === null ? null : new Date(closesAt).toISOString();
        const statements: D1Statement[] = [
          env.DB.prepare(`INSERT INTO researches (id, workspace_id, created_by, title, objective, timezone, opens_at, closes_at, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`)
            .bind(researchId, workspaceId, user.id, title, objective, timezone, openIso, closeIso, now, now),
          env.DB.prepare(`INSERT INTO research_versions (id, research_id, version_number, alternative_method, algorithm_version, ri_table_version, definition_json, created_by, created_at, alternative_presentation)
            VALUES (?, ?, 1, ?, 'ahp-mvp-v1', 'saaty-mvp-v1', '{}', ?, ?, ?)`)
            .bind(versionId, researchId, method, user.id, now, presentation),
          env.DB.prepare("INSERT INTO publication_states (research_id, state) VALUES (?, 'waiting')").bind(researchId),
          auditStatement(env, workspaceId, String(user.id), "research.created", "research", researchId, { method }, now),
        ];
        for (const expertId of expertIds as string[]) {
          statements.push(env.DB.prepare(`INSERT INTO expert_assignments (id, research_id, research_version_id, expert_id, status, assigned_at, deadline_at)
            VALUES (?, ?, ?, ?, 'invited', ?, ?)`)
            .bind(newId(), researchId, versionId, expertId, now, closeIso));
        }
        await env.DB.batch(statements);
        return json({ research: { id: researchId, versionId, title, objective, timezone, opensAt: openIso, closesAt: closeIso, method, presentation, status: "draft", version: 1 } }, 201);
      }
    } catch (error) {
      if (error instanceof AHPValidationError) return json({ error: error.message }, 422);
      return json({ error: "Не удалось выполнить операцию." }, 500);
    }
  }

  return null;
}
