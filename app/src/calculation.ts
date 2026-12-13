import { type D1Statement, type Env } from "./env";
import { digest } from "./security";
import { newId } from "./db";
import { calculateHierarchyPriority, summarizeIndividualResults, type CalculationNode } from "./ahp";

export async function calculateResearch(env: Env, researchId: string): Promise<void> {
  const research = await env.DB.prepare(`SELECT r.id, r.status, v.id AS version_id, v.alternative_method, v.algorithm_version, v.ri_table_version
    FROM researches r JOIN research_versions v ON v.research_id = r.id
    WHERE r.id = ? ORDER BY v.version_number DESC LIMIT 1`).bind(researchId).first<Record<string, unknown>>();
  if (!research) return;
  // Counted before the answers are read: a late submission can only delay publication, never publish without it.
  const counts = await env.DB.prepare(`SELECT
      IFNULL(SUM(status NOT IN ('submitted','expired_incomplete','closed_incomplete')), 0) AS pending,
      IFNULL(SUM(status = 'submitted'), 0) AS submitted
    FROM expert_assignments WHERE research_id = ?`).bind(researchId).first<{ pending: number; submitted: number }>();
  const submitted = Number(counts?.submitted ?? 0);
  if (!submitted) return;
  const publish = Number(counts?.pending ?? 0) === 0;
  const current = await env.DB.prepare(`SELECT ps.state, cr.input_hash,
      (SELECT COUNT(*) FROM calculation_inclusions ci WHERE ci.calculation_run_id = ps.calculation_run_id) AS included
    FROM publication_states ps JOIN calculation_runs cr ON cr.id = ps.calculation_run_id WHERE ps.research_id = ?`)
    .bind(researchId).first<{ state: string; input_hash: string; included: number }>();
  // Submitted answers never change, so a published result that already includes all of them is final.
  if (current?.state === "published" && Number(current.included) >= submitted) return;
  const sessions = await env.DB.prepare(`SELECT s.id AS session_id, a.id AS assignment_id, j.response_key, j.payload_json
    FROM expert_assignments a JOIN evaluation_sessions s ON s.assignment_id = a.id AND s.status = 'submitted'
    JOIN judgments j ON j.evaluation_session_id = s.id
    WHERE a.research_id = ? AND a.status = 'submitted' ORDER BY a.id, j.response_key`).bind(researchId).all<{ session_id: string; assignment_id: string; response_key: string; payload_json: string }>();
  const grouped = new Map<string, { sessionId: string; assignmentId: string; responses: Record<string, number> }>();
  for (const row of sessions.results ?? []) {
    let item = grouped.get(row.assignment_id);
    if (!item) { item = { sessionId: row.session_id, assignmentId: row.assignment_id, responses: {} }; grouped.set(row.assignment_id, item); }
    try { item.responses[row.response_key] = JSON.parse(row.payload_json).value; } catch { /* malformed records fail validation below */ }
  }
  if (!grouped.size) return;
  const nodeRows = await env.DB.prepare(`SELECT id, parent_id, node_type, position, title, alternative_id FROM hierarchy_nodes
    WHERE research_version_id = ? ORDER BY position`).bind(research.version_id).all<CalculationNode>();
  const individual = [...grouped.values()].map((item) => ({ ...item, result: calculateHierarchyPriority(nodeRows.results ?? [], String(research.alternative_method) as "pairwise" | "rating_1_7", item.responses) }));
  const inputs = individual.map(({ assignmentId, sessionId, responses }) => ({ assignmentId, sessionId, responses }));
  const hash = await digest(JSON.stringify({ versionId: research.version_id, method: research.alternative_method, algorithm: research.algorithm_version, riTable: research.ri_table_version, included: inputs }));
  const now = new Date().toISOString();
  const closeResearch = env.DB.prepare("UPDATE researches SET status = 'closed', updated_at = ? WHERE id = ? AND status IN ('active','scheduled')").bind(now, researchId);
  if (current && current.input_hash === hash) {
    // Same input as the stored run: at most the publication state has to change.
    if (publish) await env.DB.batch([
      env.DB.prepare("UPDATE publication_states SET state = 'published', published_at = ? WHERE research_id = ? AND state <> 'published'").bind(now, researchId),
      closeResearch,
    ]);
    return;
  }
  const summary = summarizeIndividualResults(individual.map((item) => item.result));
  const runId = newId();
  // The answers themselves are stored per expert in calculation_inputs.
  const snapshot = { versionId: research.version_id, method: research.alternative_method, aggregation: "AIP", storage: "calculation_inputs", included: inputs.map(({ assignmentId, sessionId }) => ({ assignmentId, sessionId })) };
  const warnings = individual.flatMap((item) => item.result.comparisonMatrices.filter((matrix) => matrix.consistencyWarning).map((matrix) => ({ assignmentId: item.assignmentId, parentId: matrix.parentId, cr: matrix.cr })));
  const statements: D1Statement[] = [
    env.DB.prepare(`INSERT INTO calculation_runs (id, research_version_id, status, algorithm_version, ri_table_version, input_hash, input_snapshot_json, warnings_json, created_at, completed_at)
      VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)`).bind(runId, research.version_id, research.algorithm_version, research.ri_table_version, hash, JSON.stringify(snapshot), JSON.stringify(warnings), now, now),
    ...individual.map((item) => env.DB.prepare("INSERT INTO calculation_inclusions (calculation_run_id, evaluation_session_id) VALUES (?, ?)").bind(runId, item.sessionId)),
    ...inputs.map((item) => env.DB.prepare("INSERT INTO calculation_inputs (calculation_run_id, assignment_id, evaluation_session_id, responses_json) VALUES (?, ?, ?, ?)").bind(runId, item.assignmentId, item.sessionId, JSON.stringify(item.responses))),
    ...individual.map((item) => env.DB.prepare("INSERT INTO individual_results (calculation_run_id, assignment_id, result_json) VALUES (?, ?, ?)").bind(runId, item.assignmentId, JSON.stringify(item.result))),
    env.DB.prepare("INSERT INTO group_results (calculation_run_id, result_json, created_at) VALUES (?, ?, ?)").bind(runId, JSON.stringify(summary), now),
    // A calculation that started earlier and saw fewer experts must not replace a newer one.
    env.DB.prepare(`INSERT INTO publication_states (research_id, calculation_run_id, published_at, state) VALUES (?, ?, ?, ?)
      ON CONFLICT(research_id) DO UPDATE SET calculation_run_id = excluded.calculation_run_id, published_at = excluded.published_at, state = excluded.state
      WHERE publication_states.calculation_run_id IS NULL
        OR (SELECT COUNT(*) FROM calculation_inclusions WHERE calculation_run_id = excluded.calculation_run_id)
           > (SELECT COUNT(*) FROM calculation_inclusions WHERE calculation_run_id = publication_states.calculation_run_id)
        OR (publication_states.state <> 'published' AND (SELECT COUNT(*) FROM calculation_inclusions WHERE calculation_run_id = excluded.calculation_run_id)
           = (SELECT COUNT(*) FROM calculation_inclusions WHERE calculation_run_id = publication_states.calculation_run_id))`)
      .bind(researchId, runId, publish ? now : null, publish ? "published" : "waiting"),
  ];
  if (publish) statements.push(closeResearch);
  // One batch is one transaction: a run is stored completely or not at all.
  await env.DB.batch(statements);
}
