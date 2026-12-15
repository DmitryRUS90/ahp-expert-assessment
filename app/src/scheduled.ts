import { type Env } from "./env";
import { calculateResearch } from "./calculation";
import { THROTTLE_WINDOW_MS } from "./throttle";

export async function runScheduled(env: Env): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM login_attempts WHERE created_at <= ?").bind(new Date(Date.parse(now) - THROTTLE_WINDOW_MS).toISOString()),
    env.DB.prepare("UPDATE researches SET status = 'active', updated_at = ? WHERE status = 'scheduled' AND opens_at IS NOT NULL AND opens_at <= ? AND (closes_at IS NULL OR closes_at > ?)").bind(now, now, now),
    env.DB.prepare("UPDATE researches SET status = 'closed', updated_at = ? WHERE status IN ('active','scheduled') AND closes_at IS NOT NULL AND closes_at <= ?").bind(now, now),
    env.DB.prepare(`UPDATE expert_assignments SET status = 'expired_incomplete', closed_at = ? WHERE status IN ('invited','active')
      AND ((deadline_at IS NOT NULL AND deadline_at <= ?) OR EXISTS (SELECT 1 FROM researches r WHERE r.id = expert_assignments.research_id AND r.closes_at IS NOT NULL AND r.closes_at <= ?))`).bind(now, now, now),
    env.DB.prepare(`UPDATE evaluation_sessions SET status = 'closed' WHERE status IN ('not_started','draft','reopened') AND assignment_id IN
      (SELECT id FROM expert_assignments WHERE status IN ('expired_incomplete','closed_incomplete'))`).bind(),
    env.DB.prepare(`UPDATE researches SET status = 'closed', updated_at = ? WHERE status IN ('active','scheduled')
      AND EXISTS (SELECT 1 FROM expert_assignments a WHERE a.research_id = researches.id)
      AND NOT EXISTS (SELECT 1 FROM expert_assignments a WHERE a.research_id = researches.id AND a.status IN ('invited','active'))`).bind(now),
  ]);
  // Only researches whose final result is missing or does not include every submitted questionnaire.
  const ready = await env.DB.prepare(`SELECT r.id FROM researches r LEFT JOIN publication_states ps ON ps.research_id = r.id
    WHERE r.status IN ('closed','active')
    AND EXISTS (SELECT 1 FROM expert_assignments a WHERE a.research_id = r.id AND a.status = 'submitted')
    AND NOT EXISTS (SELECT 1 FROM expert_assignments a WHERE a.research_id = r.id AND a.status NOT IN ('submitted','expired_incomplete','closed_incomplete'))
    AND (IFNULL(ps.state, '') <> 'published'
      OR (SELECT COUNT(*) FROM calculation_inclusions ci WHERE ci.calculation_run_id = ps.calculation_run_id)
       < (SELECT COUNT(*) FROM expert_assignments a WHERE a.research_id = r.id AND a.status = 'submitted'))`).all<{ id: string }>();
  for (const item of ready.results ?? []) {
    try { await calculateResearch(env, item.id); } catch (error) { console.error("Scheduled AHP calculation failed", item.id, error); }
  }
}
