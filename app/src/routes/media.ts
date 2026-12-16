import { type Env } from "../env";
import { json } from "../http";
import { currentUser, safeImageExtension, sha256Base64 } from "../security";
import { workspaceRole, auditStatement } from "../db";

// One D1 row may hold 2 MB; the browser shrinks larger pictures before uploading.
const MAX_IMAGE = 1_800_000;
const MAX_THUMB = 200_000;

/** The picture itself, or its small copy when one was stored (older pictures have none). */
export async function imageResponse(env: Env, alternativeId: string, contentType: string, thumb: boolean, cache: string): Promise<Response> {
  const stored = await env.DB.prepare("SELECT bytes, thumb FROM alternative_images WHERE alternative_id = ?").bind(alternativeId).first<{ bytes: ArrayBuffer | number[]; thumb: ArrayBuffer | number[] | null }>();
  if (!stored) return json({ error: "Файл изображения не найден." }, 404);
  const useThumb = thumb && stored.thumb;
  const raw = useThumb ? stored.thumb! : stored.bytes;
  const bytes = raw instanceof ArrayBuffer ? raw : new Uint8Array(raw);
  return new Response(bytes, { headers: { "cache-control": cache, "x-content-type-options": "nosniff", "content-disposition": "inline", "content-type": useThumb ? "image/jpeg" : contentType } });
}

export async function mediaRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const imageRoute = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})\/alternatives\/([0-9a-f-]{32,36})\/image$/i);
  if (imageRoute && ["GET", "POST"].includes(request.method)) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    const [, researchId, alternativeId] = imageRoute;
    const media = await env.DB.prepare(`SELECT r.workspace_id, r.status AS research_status, v.id AS version_id,
        a.title, a.image_object_key, a.image_content_type, a.image_size
      FROM researches r JOIN research_versions v ON v.research_id = r.id
        AND v.version_number = (SELECT MAX(v2.version_number) FROM research_versions v2 WHERE v2.research_id = r.id)
      JOIN research_alternatives a ON a.research_version_id = v.id
      WHERE r.id = ? AND a.id = ?`).bind(researchId, alternativeId).first<Record<string, unknown>>();
    if (!media) return json({ error: "Изображение не найдено." }, 404);
    const role = await workspaceRole(env, String(user.id), String(media.workspace_id));
    if (request.method === "POST") {
      if (role !== "admin") return json({ error: "Недостаточно прав." }, role ? 403 : 404);
      if (media.research_status !== "draft") return json({ error: "Изображение можно менять только в черновике." }, 409);
      const contentLength = Number(request.headers.get("content-length") ?? 0);
      if (contentLength > MAX_IMAGE + 128 * 1024) return json({ error: "Размер файла превышает 1,8 МБ." }, 413);
      try {
        const form = await request.formData();
        const file = form.get("image");
        if (!(file instanceof File) || file.size < 1 || file.size > MAX_IMAGE) return json({ error: "Загрузите изображение размером не более 1,8 МБ." }, 422);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const extension = safeImageExtension(file.type, bytes);
        if (!extension) return json({ error: "Поддерживаются только корректные изображения JPEG, PNG и WebP." }, 422);
        let thumbBytes: Uint8Array | null = null;
        const thumbFile = form.get("thumb");
        if (thumbFile instanceof File && thumbFile.size > 0) {
          const candidate = new Uint8Array(await thumbFile.arrayBuffer());
          if (candidate.byteLength <= MAX_THUMB && safeImageExtension("image/jpeg", candidate)) thumbBytes = candidate;
        }
        const key = "d1";
        const now = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare("INSERT INTO alternative_images (alternative_id, bytes, thumb) VALUES (?, ?, ?) ON CONFLICT(alternative_id) DO UPDATE SET bytes = excluded.bytes, thumb = excluded.thumb").bind(alternativeId, bytes, thumbBytes),
          env.DB.prepare(`UPDATE research_alternatives SET image_object_key = ?, image_content_type = ?, image_size = ?, image_sha256 = ?, updated_at = ? WHERE id = ? AND research_version_id = ?`)
            .bind(key, file.type, bytes.byteLength, await sha256Base64(bytes), now, alternativeId, media.version_id),
          auditStatement(env, String(media.workspace_id), String(user.id), "alternative.image_uploaded", "alternative", alternativeId, { contentType: file.type, size: bytes.byteLength }, now),
        ]);
        return json({ status: "uploaded", imageUrl: url.pathname, contentType: file.type, size: bytes.byteLength });
      } catch { return json({ error: "Не удалось загрузить изображение." }, 500); }
    }
    const isAssignedExpert = await env.DB.prepare(`SELECT 1 AS allowed FROM expert_assignments a JOIN researches r ON r.id = a.research_id
      JOIN workspace_memberships wm ON wm.workspace_id = r.workspace_id AND wm.user_id = a.expert_id AND wm.is_active = 1
      WHERE a.research_id = ? AND a.research_version_id = ? AND a.expert_id = ? LIMIT 1`)
      .bind(researchId, media.version_id, user.id).first();
    if (role !== "admin" && (!isAssignedExpert || ["draft", "archived"].includes(String(media.research_status)))) return json({ error: "Изображение не найдено." }, 404);
    if (!media.image_object_key) return json({ error: "Для этого объекта изображение ещё не загружено." }, 404);
    try { return await imageResponse(env, alternativeId, String(media.image_content_type ?? "application/octet-stream"), url.searchParams.get("size") === "thumb", "private, max-age=3600"); }
    catch { return json({ error: "Не удалось получить изображение." }, 500); }
  }

  return null;
}
