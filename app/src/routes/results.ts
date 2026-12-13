import { type Env } from "../env";
import { json } from "../http";
import { currentUser } from "../security";
import { workspaceRole } from "../db";

export async function resultRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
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
