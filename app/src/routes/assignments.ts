import { type Env } from "../env";
import { json, readJson } from "../http";
import { currentUser } from "../security";
import { newId, auditStatement, isGuardFailure } from "../db";
import { type HierarchyNode, evaluationQuestions, evaluationWindow, questionnaireGuard, MAX_ANSWERS_BYTES, REVISION_CONFLICT } from "../questionnaire";
import { calculateResearch } from "../calculation";
import { consistencyReport } from "../ahp";

export async function assignmentRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname === "/api/my/assignments" && request.method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const rows = await env.DB.prepare(`SELECT a.id AS assignment_id, a.status AS assignment_status, a.deadline_at,
        r.id AS research_id, r.title, r.objective, r.status AS research_status, r.opens_at, r.closes_at,
        v.alternative_method, s.status AS session_status, s.last_saved_at
      FROM expert_assignments a JOIN researches r ON r.id = a.research_id
      JOIN research_versions v ON v.id = a.research_version_id
      LEFT JOIN evaluation_sessions s ON s.assignment_id = a.id
      WHERE a.expert_id = ? AND EXISTS (SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id = r.workspace_id AND wm.user_id = a.expert_id AND wm.is_active = 1)
      ORDER BY COALESCE(a.deadline_at, r.closes_at, '9999')`).bind(user.id).all();
    return json({ assignments: rows.results ?? [] });
  }

  const myAssignmentRoute = url.pathname.match(/^\/api\/my\/assignments\/([0-9a-f-]{36})(?:\/(save|submit))?$/i);
  if (myAssignmentRoute && ["GET", "POST"].includes(request.method)) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const [, assignmentId, action] = myAssignmentRoute;
    const assignment = await env.DB.prepare(`SELECT a.id, a.expert_id, a.status AS assignment_status, a.deadline_at,
        r.id AS research_id, r.title, r.objective, r.status AS research_status, r.opens_at, r.closes_at,
        r.timezone, r.workspace_id, v.id AS version_id, v.alternative_method, v.alternative_presentation
      FROM expert_assignments a JOIN researches r ON r.id = a.research_id
      JOIN research_versions v ON v.id = a.research_version_id
      WHERE a.id = ? AND a.expert_id = ? AND EXISTS (SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id = r.workspace_id AND wm.user_id = a.expert_id AND wm.is_active = 1)`)
      .bind(assignmentId, user.id).first<Record<string, unknown>>();
    if (!assignment) return json({ error: "Назначенное исследование не найдено." }, 404);
    const window = evaluationWindow(assignment);
    const nodesResult = await env.DB.prepare(`SELECT id, parent_id, node_type, position, title, alternative_id FROM hierarchy_nodes
      WHERE research_version_id = ? ORDER BY position`).bind(assignment.version_id).all<HierarchyNode>();
    const nodes = nodesResult.results ?? [];
    const questions = evaluationQuestions(nodes, String(assignment.alternative_method), String(assignment.research_id), String(assignment.alternative_presentation));
    const existingSession = await env.DB.prepare(`SELECT id, status, last_saved_at, submitted_at, revision FROM evaluation_sessions
      WHERE assignment_id = ? ORDER BY attempt_number DESC LIMIT 1`).bind(assignmentId).first<{ id: string; status: string; last_saved_at: string | null; submitted_at: string | null; revision: number }>();

    if (request.method === "GET" && !action) {
      const saved = existingSession ? await env.DB.prepare("SELECT response_key, payload_json, revision_number FROM judgments WHERE evaluation_session_id = ?")
        .bind(existingSession.id).all<{ response_key: string; payload_json: string; revision_number: number }>() : { results: [] };
      const responses: Record<string, number> = {};
      for (const item of saved.results ?? []) {
        try { responses[item.response_key] = JSON.parse(item.payload_json).value; } catch { /* malformed historical record is not echoed */ }
      }
      const writableAssignment = ["invited", "active"].includes(String(assignment.assignment_status));
      const ownResult = existingSession?.status === "submitted" ? await env.DB.prepare(`SELECT ir.result_json FROM individual_results ir JOIN calculation_runs cr ON cr.id = ir.calculation_run_id
        WHERE ir.assignment_id = ? AND cr.research_version_id = ? AND cr.status = 'completed' ORDER BY cr.completed_at DESC LIMIT 1`).bind(assignmentId, assignment.version_id).first<{ result_json: string }>() : null;
      const groupResult = await env.DB.prepare(`SELECT ps.state, gr.result_json FROM publication_states ps LEFT JOIN group_results gr ON gr.calculation_run_id = ps.calculation_run_id WHERE ps.research_id = ?`).bind(assignment.research_id).first<{ state: string; result_json: string | null }>();
      return json({ assignment, status: window.status, deadline: window.deadline, editable: window.status === "open" && writableAssignment, submitted: assignment.assignment_status === "submitted" || existingSession?.status === "submitted", session: existingSession, revision: existingSession?.revision ?? 0, questions, responses, consistency: consistencyReport(nodes, String(assignment.alternative_method) as "pairwise" | "rating_1_7", responses),
        ownResult: ownResult ? JSON.parse(ownResult.result_json) : null, groupResult: groupResult?.state === "published" && groupResult.result_json ? JSON.parse(groupResult.result_json) : null,
        groupResultPending: groupResult?.state !== "published" });
    }

    if (request.method === "POST" && (action === "save" || action === "submit")) {
      if (window.status !== "open") return json({ error: window.status === "scheduled" ? "Оценивание ещё не началось." : "Срок оценивания завершён; доступен только просмотр." }, 423);
      if (assignment.assignment_status === "submitted" || existingSession?.status === "submitted") return json({ error: "Анкета уже отправлена и закрыта для изменений." }, 409);
      if (!["invited", "active"].includes(String(assignment.assignment_status))) return json({ error: "Назначение закрыто для изменений." }, 423);
      if (!questions.length) return json({ error: "В исследовании ещё нет вопросов для оценивания." }, 409);
      let body: Record<string, unknown>;
      try { body = await readJson(request, MAX_ANSWERS_BYTES) as Record<string, unknown>; }
      catch (error) { return json({ error: error instanceof Error ? error.message : "Некорректный запрос." }, 422); }
      const baseRevision = body?.baseRevision;
      if (typeof baseRevision !== "number" || !Number.isInteger(baseRevision) || baseRevision < 0) {
        return json({ error: "Страница устарела. Обновите её и откройте анкету заново." }, 409);
      }
      if (action === "save") {
        if (!body.responses || typeof body.responses !== "object" || Array.isArray(body.responses)) return json({ error: "Ожидается объект responses." }, 422);
        const known = new Map(questions.map((question) => [question.key, question]));
        const responseEntries = Object.entries(body.responses as Record<string, unknown>);
        if (responseEntries.length > 5000) return json({ error: "Слишком много ответов в одном запросе." }, 413);
        for (const [key, value] of responseEntries) {
          const question = known.get(key);
          if (!question) return json({ error: "Ответ содержит неизвестный вопрос." }, 422);
          if (question.type === "rating") {
            if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 7) return json({ error: "Оценка должна быть целым числом от 1 до 7." }, 422);
          } else {
            const allowed = [1/9,1/8,1/7,1/6,1/5,1/4,1/3,1/2,1,2,3,4,5,6,7,8,9];
            if (typeof value !== "number" || !allowed.includes(value)) return json({ error: "Попарное сравнение должно использовать значения шкалы Саати от 1/9 до 9." }, 422);
          }
        }
        if (!existingSession) {
          const now = new Date().toISOString();
          await env.DB.prepare(`INSERT INTO evaluation_sessions (id, assignment_id, attempt_number, status, started_at, created_at)
            VALUES (?, ?, 1, 'draft', ?, ?) ON CONFLICT(assignment_id, attempt_number) DO NOTHING`).bind(newId(), assignmentId, now, now).run();
        }
        const session = existingSession ?? await env.DB.prepare(`SELECT id FROM evaluation_sessions WHERE assignment_id = ? ORDER BY attempt_number DESC LIMIT 1`)
          .bind(assignmentId).first<{ id: string }>();
        if (!session) return json({ error: "Не удалось открыть сессию оценивания." }, 500);
        const now = new Date().toISOString();
        // Payload strings are built here so SQLite never re-formats the floating-point values.
        const changes = JSON.stringify(Object.entries(body.responses as Record<string, unknown>).map(([key, value]) => [key, JSON.stringify({ value })]));
        try {
          await env.DB.batch([
            questionnaireGuard(env, session.id, baseRevision, now),
            env.DB.prepare(`INSERT INTO judgments (id, evaluation_session_id, response_key, payload_json, revision_number, updated_at)
              SELECT lower(hex(randomblob(16))), ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), 1, ? FROM json_each(?) WHERE true
              ON CONFLICT(evaluation_session_id, response_key) DO UPDATE SET payload_json = excluded.payload_json,
                revision_number = judgments.revision_number + 1, updated_at = excluded.updated_at
              WHERE judgments.payload_json <> excluded.payload_json`).bind(session.id, now, changes),
            env.DB.prepare(`INSERT INTO judgment_revisions (id, judgment_id, revision_number, payload_json, changed_by, change_reason, created_at)
              SELECT lower(hex(randomblob(16))), j.id, j.revision_number, j.payload_json, ?, 'expert_autosave', ? FROM judgments j
              WHERE j.evaluation_session_id = ? AND j.response_key IN (SELECT json_extract(value, '$[0]') FROM json_each(?))
                AND NOT EXISTS (SELECT 1 FROM judgment_revisions v WHERE v.judgment_id = j.id AND v.revision_number = j.revision_number)`)
              .bind(user.id, now, session.id, changes),
            env.DB.prepare("UPDATE evaluation_sessions SET status = 'draft', last_saved_at = ?, revision = revision + 1 WHERE id = ?").bind(now, session.id),
            env.DB.prepare("UPDATE expert_assignments SET status = 'active' WHERE id = ?").bind(assignmentId),
          ]);
        } catch (error) {
          if (isGuardFailure(error)) return json({ error: REVISION_CONFLICT }, 409);
          throw error;
        }
        const stored = await env.DB.prepare("SELECT response_key, payload_json FROM judgments WHERE evaluation_session_id = ?")
          .bind(session.id).all<{ response_key: string; payload_json: string }>();
        const answers = Object.fromEntries((stored.results ?? []).map((row) => [row.response_key, Number(JSON.parse(row.payload_json).value)]));
        return json({ status: "saved", savedAt: now, sessionId: session.id, revision: baseRevision + 1,
          consistency: consistencyReport(nodes, String(assignment.alternative_method) as "pairwise" | "rating_1_7", answers) });
      }

      if (action === "submit") {
        const session = existingSession;
        if (!session) return json({ error: "Сначала сохраните ответы." }, 422);
        const saved = await env.DB.prepare("SELECT response_key FROM judgments WHERE evaluation_session_id = ?").bind(session.id).all<{ response_key: string }>();
        const answerKeys = new Set((saved.results ?? []).map((row) => row.response_key));
        const missing = questions.filter((question) => !answerKeys.has(question.key));
        if (missing.length) return json({ error: `Анкета заполнена не полностью: осталось ответить на ${missing.length} вопросов.`, missing: missing.map((question) => question.key) }, 422);
        const now = new Date().toISOString();
        try {
          await env.DB.batch([
            questionnaireGuard(env, session.id, baseRevision, now),
            env.DB.prepare("UPDATE evaluation_sessions SET status = 'submitted', submitted_at = ?, last_saved_at = ? WHERE id = ?").bind(now, now, session.id),
            env.DB.prepare("UPDATE expert_assignments SET status = 'submitted', submitted_at = ?, closed_at = ? WHERE id = ?").bind(now, now, assignmentId),
            auditStatement(env, String(assignment.workspace_id), String(user.id), "evaluation.submitted", "assignment", assignmentId, { responseCount: questions.length }, now),
          ]);
        } catch (error) {
          if (isGuardFailure(error)) return json({ error: REVISION_CONFLICT }, 409);
          throw error;
        }
        try { await calculateResearch(env, String(assignment.research_id)); } catch (error) { console.error("AHP calculation after submission failed", error); }
        return json({ status: "submitted", submittedAt: now, responseCount: questions.length });
      }
    }
  }

  return null;
}
