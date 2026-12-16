import { type Env } from "../env";
import { json } from "../http";
import { currentUser, randomToken } from "../security";
import { workspaceRole, auditStatement } from "../db";
import { buildGroupReport } from "./reports";
import { imageResponse } from "./media";

/** Below this many experts the spread of scores is the individual answers themselves, so it is not published. */
const SPREAD_MIN_EXPERTS = 3;

/*
 * /api/researches/:id/share   — the administrator creates, reads and revokes the public link;
 * /api/public/results/:token  — anyone with the link reads the published group result, without signing in.
 */
export async function shareRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const publicRoute = url.pathname.match(/^\/api\/public\/results\/([A-Za-z0-9_-]{20,64})$/);
  if (publicRoute && request.method === "GET") return publicResult(env, publicRoute[1]);
  const publicImage = url.pathname.match(/^\/api\/public\/results\/([A-Za-z0-9_-]{20,64})\/image\/([0-9a-f-]{32,36})$/i);
  if (publicImage && request.method === "GET") return publicPicture(env, publicImage[1], publicImage[2], url.searchParams.get("size") === "thumb");

  const route = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})\/share$/i);
  if (!route || !["GET", "POST", "DELETE"].includes(request.method)) return null;
  const researchId = route[1];
  const user = await currentUser(request, env);
  if (!user) return json({ error: "Требуется вход." }, 401);
  const research = await env.DB.prepare(`SELECT r.workspace_id, ps.state FROM researches r LEFT JOIN publication_states ps ON ps.research_id = r.id WHERE r.id = ?`)
    .bind(researchId).first<{ workspace_id: string; state: string | null }>();
  if (!research) return json({ error: "Исследование не найдено." }, 404);
  const role = await workspaceRole(env, String(user.id), research.workspace_id);
  if (role !== "admin") return json({ error: role ? "Недостаточно прав." : "Исследование не найдено." }, role ? 403 : 404);
  const read = () => env.DB.prepare("SELECT token, created_at AS createdAt FROM share_links WHERE research_id = ?").bind(researchId).first<{ token: string; createdAt: string }>();
  const now = new Date().toISOString();

  if (request.method === "GET") return json({ available: research.state === "published", link: await read() });
  if (request.method === "DELETE") {
    if (await read()) await env.DB.batch([
      env.DB.prepare("DELETE FROM share_links WHERE research_id = ?").bind(researchId),
      auditStatement(env, research.workspace_id, String(user.id), "research.share_revoked", "research", researchId, {}, now),
    ]);
    return json({ available: research.state === "published", link: null });
  }
  if (research.state !== "published") return json({ error: "Поделиться можно только опубликованным результатом." }, 409);
  if (!await read()) await env.DB.batch([
    env.DB.prepare("INSERT INTO share_links (research_id, token, created_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(research_id) DO NOTHING")
      .bind(researchId, randomToken(24), user.id, now),
    auditStatement(env, research.workspace_id, String(user.id), "research.shared", "research", researchId, {}, now),
  ]);
  return json({ available: true, link: await read() });
}

/** Only group figures: no names, logins, answers or identifiers of experts, assignments or calculation runs. */
async function publicResult(env: Env, token: string): Promise<Response> {
  const research = await env.DB.prepare(`SELECT r.id, r.title, r.objective, r.timezone, r.opens_at, r.closes_at, r.status
    FROM share_links l JOIN researches r ON r.id = l.research_id WHERE l.token = ?`).bind(token).first<Record<string, unknown>>();
  const built = research && await buildGroupReport(env, research, true);
  if (!built) return json({ error: "Ссылка недействительна или доступ к результату закрыт." }, 404);
  const { report } = built;
  const result = report.result as { expertCount: number; alternatives: Array<Record<string, unknown>> };
  const spread = result.expertCount >= SPREAD_MIN_EXPERTS;
  return json({
    research: { title: report.research.title, objective: report.research.objective, timezone: report.research.timezone, closesAt: report.research.closesAt },
    run: { publishedAt: report.run.publishedAt, method: report.run.method },
    composition: { assigned: report.composition.assigned, included: report.composition.included },
    consistency: { matrices: report.consistency.matrices, warnings: report.consistency.warnings, expertsWithWarnings: report.consistency.expertsWithWarnings },
    criteria: report.criteria,
    result: {
      ...report.result,
      alternatives: result.alternatives.map(({ id, title, score, rank, min, max, imageUrl }) => ({ id, title, score, rank, ...(spread ? { min, max } : {}),
        ...(imageUrl ? { imageUrl: `/api/public/results/${token}/image/${id}` } : {}) })),
    },
  });
}

/** A picture of an object of the published research behind the link; nothing else can be asked for. */
async function publicPicture(env: Env, token: string, alternativeId: string, thumb: boolean): Promise<Response> {
  const row = await env.DB.prepare(`SELECT a.image_content_type FROM share_links l
    JOIN publication_states ps ON ps.research_id = l.research_id AND ps.state = 'published'
    JOIN calculation_runs cr ON cr.id = ps.calculation_run_id
    JOIN research_alternatives a ON a.research_version_id = cr.research_version_id
    WHERE l.token = ? AND a.id = ? AND a.image_object_key IS NOT NULL`).bind(token, alternativeId).first<{ image_content_type: string | null }>();
  if (!row) return json({ error: "Изображение не найдено." }, 404);
  return imageResponse(env, alternativeId, row.image_content_type ?? "application/octet-stream", thumb, "public, max-age=3600");
}
