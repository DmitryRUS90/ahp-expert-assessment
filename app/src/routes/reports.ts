import { type Env } from "../env";
import { json } from "../http";
import { currentUser } from "../security";
import { workspaceRole, auditStatement } from "../db";
import { evaluationQuestions, type HierarchyNode } from "../questionnaire";
import { type IndividualHierarchyResult } from "../ahp";

/*
 * Data for the files built in the browser (spec 8.3):
 *   /report — the group report (PDF): no names and nothing about a single expert; experts only after publication;
 *   /export — the full working data (XLSX): administrators only.
 */
export async function reportRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const route = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})\/(report|export)$/i);
  if (!route || request.method !== "GET") return null;
  const [, researchId, kind] = route;
  const user = await currentUser(request, env);
  if (!user) return json({ error: "Требуется вход." }, 401);
  const research = await env.DB.prepare("SELECT id, workspace_id, title, objective, timezone, opens_at, closes_at, status FROM researches WHERE id = ?")
    .bind(researchId).first<Record<string, unknown>>();
  if (!research) return json({ error: "Исследование не найдено." }, 404);
  const workspaceId = String(research.workspace_id);
  const isAdmin = await workspaceRole(env, String(user.id), workspaceId) === "admin";
  if (!isAdmin) {
    const assigned = await env.DB.prepare(`SELECT 1 AS ok FROM expert_assignments a JOIN workspace_memberships wm ON wm.workspace_id = ? AND wm.user_id = a.expert_id AND wm.is_active = 1
      WHERE a.research_id = ? AND a.expert_id = ?`).bind(workspaceId, researchId, user.id).first();
    if (!assigned) return json({ error: "Исследование не найдено." }, 404);
    if (kind === "export") return json({ error: "Недостаточно прав." }, 403);
  }
  const built = await buildGroupReport(env, research, !isAdmin);
  if (!built) return json({ error: "Отчёт появится после расчёта группового результата." }, 409);
  const { report, run, nodes, assignments, individuals } = built;
  if (kind === "report") return json(report);

  const stored = (await env.DB.prepare("SELECT assignment_id, responses_json FROM calculation_inputs WHERE calculation_run_id = ?").bind(run.id)
    .all<{ assignment_id: string; responses_json: string }>()).results ?? [];
  let answers = stored.map((row) => ({ assignmentId: row.assignment_id, responses: JSON.parse(row.responses_json) as Record<string, number> }));
  // Runs made before calculation_inputs existed keep the answers inside the snapshot.
  if (!answers.length) answers = (JSON.parse(String(run.input_snapshot_json)).included ?? []).filter((item: { responses?: unknown }) => item.responses)
    .map((item: { assignmentId: string; responses: Record<string, number> }) => ({ assignmentId: item.assignmentId, responses: item.responses }));
  await env.DB.batch([auditStatement(env, workspaceId, String(user.id), "research.exported", "research", researchId, { runId: run.id }, new Date().toISOString())]);
  return json({ ...report, nodes, assignments, individuals, answers,
    questions: evaluationQuestions(nodes, String(run.alternative_method)).map(({ key, groupTitle, itemTitle, firstTitle, secondTitle }) => ({ key, groupTitle, itemTitle, firstTitle, secondTitle })) });
}

/** The report about the current calculation run, together with the rows it was built from. */
export async function buildGroupReport(env: Env, research: Record<string, unknown>, publishedOnly: boolean) {
  const run = await env.DB.prepare(`SELECT ps.state, ps.published_at, cr.id, cr.research_version_id, cr.input_hash, cr.input_snapshot_json, cr.completed_at,
      v.version_number, v.alternative_method, v.algorithm_version, v.ri_table_version, gr.result_json
    FROM publication_states ps JOIN calculation_runs cr ON cr.id = ps.calculation_run_id
    JOIN research_versions v ON v.id = cr.research_version_id JOIN group_results gr ON gr.calculation_run_id = cr.id
    WHERE ps.research_id = ?`).bind(research.id).first<Record<string, unknown>>();
  if (!run || (publishedOnly && run.state !== "published")) return null;

  const nodes = (await env.DB.prepare("SELECT id, parent_id, node_type, position, title, alternative_id FROM hierarchy_nodes WHERE research_version_id = ? ORDER BY position")
    .bind(run.research_version_id).all<HierarchyNode>()).results ?? [];
  const assignments = (await env.DB.prepare(`SELECT a.id, a.expert_id, a.status, a.submitted_at, u.login, u.display_name,
      EXISTS (SELECT 1 FROM calculation_inclusions ci JOIN evaluation_sessions s ON s.id = ci.evaluation_session_id WHERE ci.calculation_run_id = ? AND s.assignment_id = a.id) AS included
    FROM expert_assignments a JOIN user_accounts u ON u.id = a.expert_id WHERE a.research_id = ? ORDER BY u.display_name COLLATE NOCASE`)
    .bind(run.id, research.id).all<{ id: string; expert_id: string; status: string; submitted_at: string | null; login: string; display_name: string; included: number }>()).results ?? [];
  const individuals = ((await env.DB.prepare("SELECT assignment_id, result_json FROM individual_results WHERE calculation_run_id = ? ORDER BY assignment_id")
    .bind(run.id).all<{ assignment_id: string; result_json: string }>()).results ?? [])
    .map((row) => ({ assignmentId: row.assignment_id, result: JSON.parse(row.result_json) as IndividualHierarchyResult }));

  const matrices = individuals.flatMap((item) => item.result.comparisonMatrices.filter((matrix) => matrix.cr !== null));
  const report = {
    research: { id: research.id, title: research.title, objective: research.objective, timezone: research.timezone, opensAt: research.opens_at, closesAt: research.closes_at, status: research.status },
    run: { id: run.id, state: run.state, publishedAt: run.published_at, calculatedAt: run.completed_at, inputHash: run.input_hash, version: run.version_number,
      method: run.alternative_method, algorithmVersion: run.algorithm_version, riTableVersion: run.ri_table_version, aggregation: "AIP" },
    composition: {
      assigned: assignments.length,
      included: assignments.filter((item) => item.included).length,
      expiredIncomplete: assignments.filter((item) => item.status === "expired_incomplete").length,
      closedIncomplete: assignments.filter((item) => item.status === "closed_incomplete").length,
      pending: assignments.filter((item) => item.status === "invited" || item.status === "active").length,
    },
    consistency: {
      matrices: matrices.length,
      warnings: matrices.filter((matrix) => matrix.consistencyWarning).length,
      expertsWithWarnings: individuals.filter((item) => item.result.comparisonMatrices.some((matrix) => matrix.consistencyWarning)).length,
      maxCr: matrices.length ? Math.max(...matrices.map((matrix) => matrix.cr!)) : null,
    },
    criteria: nodes.filter((node) => node.node_type === "criterion" || node.node_type === "subcriterion").map(({ id, parent_id, node_type, position, title }) => ({ id, parentId: parent_id, type: node_type, position, title })),
    result: JSON.parse(String(run.result_json)),
  };
  // Objects that have a picture: the pages show a small one next to the name.
  const pictured = new Set(((await env.DB.prepare("SELECT id FROM research_alternatives WHERE research_version_id = ? AND image_object_key IS NOT NULL")
    .bind(run.research_version_id).all<{ id: string }>()).results ?? []).map((row) => row.id));
  for (const item of report.result.alternatives as Array<{ id: string; imageUrl?: string }>) {
    if (pictured.has(item.id)) item.imageUrl = `/api/researches/${research.id}/alternatives/${item.id}/image`;
  }
  return { report, run, nodes, assignments, individuals };
}
