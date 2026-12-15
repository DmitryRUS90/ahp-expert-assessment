import { evaluateHierarchy, type CalculationNode } from "../ahp";
import { analyzeSensitivity } from "../sensitivity";
import { type Env } from "../env";
import { json } from "../http";
import { currentUser } from "../security";
import { workspaceRole } from "../db";

export async function resultRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const sensitivityRoute = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})\/sensitivity$/i);
  if (sensitivityRoute && request.method === "GET") return sensitivity(request, env, sensitivityRoute[1]);

  const resultsRoute = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})\/results$/i);
  if (resultsRoute && request.method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const researchId = resultsRoute[1];
    const research = await env.DB.prepare("SELECT workspace_id FROM researches WHERE id = ?").bind(researchId).first<{ workspace_id: string }>();
    if (!research) return json({ error: "Исследование не найдено." }, 404);
    const role = await workspaceRole(env, String(user.id), research.workspace_id);
    const assigned = Boolean(await env.DB.prepare(`SELECT 1 AS ok FROM expert_assignments a JOIN workspace_memberships wm ON wm.workspace_id = ? AND wm.user_id = a.expert_id AND wm.is_active = 1
      WHERE a.research_id = ? AND a.expert_id = ?`).bind(research.workspace_id, researchId, user.id).first());
    if (role !== "admin" && !assigned) return json({ error: "Исследование не найдено." }, 404);
    const state = await env.DB.prepare(`SELECT ps.state, ps.published_at, ps.calculation_run_id, gr.result_json FROM publication_states ps LEFT JOIN group_results gr ON gr.calculation_run_id = ps.calculation_run_id WHERE ps.research_id = ?`).bind(researchId).first<{ state: string; published_at: string | null; calculation_run_id: string | null; result_json: string | null }>();
    if (role !== "admin" && state?.state !== "published") return json({ state: state?.state ?? "waiting", available: false });
    const individualRows = role === "admin" && state?.calculation_run_id ? await env.DB.prepare(`SELECT u.login, u.display_name, ir.result_json FROM individual_results ir
      JOIN expert_assignments a ON a.id = ir.assignment_id JOIN user_accounts u ON u.id = a.expert_id
      WHERE ir.calculation_run_id = ? ORDER BY u.display_name COLLATE NOCASE`).bind(state.calculation_run_id).all<{ login: string; display_name: string; result_json: string }>() : { results: [] };
    return json({ state: state?.state ?? "waiting", available: Boolean(state?.result_json), publishedAt: state?.published_at, result: state?.result_json ? JSON.parse(state.result_json) : null,
      individuals: (individualRows.results ?? []).map((row) => ({ login: row.login, displayName: row.display_name, result: JSON.parse(row.result_json) })) });
  }

  return null;
}

/** Computed on demand from the stored inputs of the current calculation run; administrators only. */
async function sensitivity(request: Request, env: Env, researchId: string): Promise<Response> {
  const user = await currentUser(request, env);
  if (!user) return json({ error: "Требуется вход." }, 401);
  const research = await env.DB.prepare("SELECT workspace_id FROM researches WHERE id = ?").bind(researchId).first<{ workspace_id: string }>();
  if (!research || await workspaceRole(env, String(user.id), research.workspace_id) !== "admin") return json({ error: "Исследование не найдено." }, 404);
  const run = await env.DB.prepare(`SELECT cr.id, cr.research_version_id, cr.input_snapshot_json, v.alternative_method FROM publication_states ps
    JOIN calculation_runs cr ON cr.id = ps.calculation_run_id JOIN research_versions v ON v.id = cr.research_version_id WHERE ps.research_id = ?`)
    .bind(researchId).first<{ id: string; research_version_id: string; input_snapshot_json: string; alternative_method: "pairwise" | "rating_1_7" }>();
  if (!run) return json({ available: false });
  const stored = await env.DB.prepare("SELECT responses_json FROM calculation_inputs WHERE calculation_run_id = ? ORDER BY assignment_id").bind(run.id).all<{ responses_json: string }>();
  let inputs = (stored.results ?? []).map((row) => JSON.parse(row.responses_json) as Record<string, number>);
  // Runs made before calculation_inputs existed keep the answers inside the snapshot.
  if (!inputs.length) inputs = (JSON.parse(run.input_snapshot_json).included ?? []).map((item: { responses?: Record<string, number> }) => item.responses).filter(Boolean);
  if (!inputs.length) return json({ available: false });
  const nodes = await env.DB.prepare("SELECT id, parent_id, node_type, position, title, alternative_id FROM hierarchy_nodes WHERE research_version_id = ? ORDER BY position")
    .bind(run.research_version_id).all<CalculationNode>();
  const profiles = inputs.map((responses) => evaluateHierarchy(nodes.results ?? [], run.alternative_method, responses));
  return json({ available: true, expertCount: profiles.length, ...analyzeSensitivity(profiles) });
}
