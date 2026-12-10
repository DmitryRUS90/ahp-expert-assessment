import { AHPValidationError, analyzePairwiseMatrix } from "./ahp";

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface D1Result { success: boolean; results?: Array<Record<string, unknown>>; meta?: { changes?: number } }
interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<D1Result>;
}
interface D1Database {
  prepare(query: string): D1Statement;
  batch<T = D1Result>(statements: D1Statement[]): Promise<T[]>;
}

interface R2ObjectBody {
  body: ReadableStream;
  httpMetadata?: { contentType?: string };
  writeHttpMetadata(headers: Headers): void;
}
interface R2Bucket {
  put(key: string, value: ArrayBuffer | ArrayBufferView | ReadableStream | Blob, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
}

interface Env {
  ASSETS: AssetsBinding;
  DB: D1Database;
  IMAGES: R2Bucket;
  BOOTSTRAP_TOKEN?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function readJson(request: Request, maxBytes = 64 * 1024): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > maxBytes) throw new AHPValidationError("Размер запроса превышает допустимый предел.");

  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new AHPValidationError("Размер запроса превышает допустимый предел.");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AHPValidationError("Тело запроса должно содержать корректный JSON.");
  }
}

const encoder = new TextEncoder();
const SESSION_SECONDS = 8 * 60 * 60;
const PBKDF2_ITERATIONS = 210_000;

function randomToken(bytes = 32): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...data)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function digest(value: string): Promise<string> {
  const data = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(data)));
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${toB64(salt)}$${toB64(new Uint8Array(bits))}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, rounds, saltText, expectedText] = stored.split("$");
  if (algorithm !== "pbkdf2-sha256" || Number(rounds) < 100_000 || !saltText || !expectedText) return false;
  try {
    const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const salt = fromB64(saltText);
    const expected = fromB64(expectedText);
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: Number(rounds) }, key, expected.length * 8));
    let difference = bits.length ^ expected.length;
    for (let i = 0; i < Math.min(bits.length, expected.length); i++) difference |= bits[i] ^ expected[i];
    return difference === 0;
  } catch { return false; }
}

function sessionCookie(token: string, maxAge = SESSION_SECONDS): string {
  return `ahp_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearSessionCookie(): string { return sessionCookie("", 0); }

function validLogin(value: unknown): value is string {
  return typeof value === "string" && value.length >= 3 && value.length <= 120 && /^[\p{L}\p{N}._@+-]+$/u.test(value);
}

function validPassword(value: unknown): value is string {
  return typeof value === "string" && value.length >= 12 && value.length <= 256;
}

async function currentUser(request: Request, env: Env): Promise<Record<string, unknown> | null> {
  const raw = request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith("ahp_session="))?.slice("ahp_session=".length);
  if (!raw) return null;
  const tokenHash = await digest(raw);
  const now = new Date().toISOString();
  return env.DB.prepare(`SELECT u.id, u.login, u.display_name, u.must_change_password,
      s.expires_at FROM auth_sessions s JOIN user_accounts u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.is_active = 1`)
    .bind(tokenHash, now).first();
}

function newId(): string { return crypto.randomUUID(); }
function isLoopbackHost(hostname: string): boolean { return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname.toLowerCase()); }

function safeImageExtension(type: string, bytes: Uint8Array): "jpg" | "png" | "webp" | null {
  if (type === "image/jpeg" && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (type === "image/png" && bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v, i) => bytes[i] === v)) return "png";
  if (type === "image/webp" && bytes.length >= 12 && String.fromCharCode(...bytes.slice(0,4)) === "RIFF" && String.fromCharCode(...bytes.slice(8,12)) === "WEBP") return "webp";
  return null;
}

async function sha256Base64(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return btoa(String.fromCharCode(...hash));
}

async function workspaceRole(env: Env, userId: string, workspaceId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT role FROM workspace_memberships WHERE user_id = ? AND workspace_id = ?")
    .bind(userId, workspaceId).first<{ role: string }>();
  return row?.role ?? null;
}

function auditStatement(env: Env, workspaceId: string, actorId: string, action: string, objectType: string, objectId: string, details: unknown, now: string): D1Statement {
  return env.DB.prepare(`INSERT INTO audit_events (id, workspace_id, actor_id, action, object_type, object_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId(), workspaceId, actorId, action, objectType, objectId, JSON.stringify(details), now);
}

interface HierarchyNode { id: string; parent_id: string | null; node_type: string; position: number; title: string; alternative_id?: string | null }
interface EvaluationQuestion { key: string; type: "rating" | "pairwise"; groupTitle: string; itemTitle?: string; itemImageUrl?: string; firstTitle?: string; secondTitle?: string; firstImageUrl?: string; secondImageUrl?: string }

function evaluationQuestions(nodes: HierarchyNode[], method: string, researchId = "", presentation = "text"): EvaluationQuestion[] {
  const imageUrl = (node: HierarchyNode) => presentation === "image" && node.alternative_id ? `/api/researches/${researchId}/alternatives/${node.alternative_id}/image` : undefined;
  const childrenOf = (parentId: string) => nodes.filter((node) => node.parent_id === parentId).sort((a, b) => a.position - b.position);
  const goal = nodes.find((node) => node.node_type === "goal" && node.parent_id === null);
  if (!goal) return [];
  const topCriteria = childrenOf(goal.id).filter((node) => node.node_type === "criterion");
  const questions: EvaluationQuestion[] = [];
  const compareGroup = (parent: HierarchyNode, items: HierarchyNode[]) => {
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      questions.push({ key: `pairwise:${parent.id}:${items[i].id}:${items[j].id}`, type: "pairwise", groupTitle: parent.title, firstTitle: items[i].title, secondTitle: items[j].title, firstImageUrl: imageUrl(items[i]), secondImageUrl: imageUrl(items[j]) });
    }
  };
  compareGroup(goal, topCriteria);
  for (const criterion of topCriteria) {
    const subcriteria = childrenOf(criterion.id).filter((node) => node.node_type === "subcriterion");
    const leaves = subcriteria.length ? subcriteria : [criterion];
    if (subcriteria.length) compareGroup(criterion, subcriteria);
    for (const leaf of leaves) {
      const alternatives = childrenOf(leaf.id).filter((node) => node.node_type === "alternative");
      if (method === "rating_1_7") {
        for (const alternative of alternatives) questions.push({ key: `rating:${leaf.id}:${alternative.id}`, type: "rating", groupTitle: leaf.title, itemTitle: alternative.title, itemImageUrl: imageUrl(alternative) });
      } else compareGroup(leaf, alternatives);
    }
  }
  return questions;
}

function evaluationWindow(assignment: Record<string, unknown>, now = Date.now()): { status: "scheduled" | "open" | "closed"; deadline: string | null } {
  const openValue = assignment.opens_at ? Date.parse(String(assignment.opens_at)) : null;
  const deadlines = [assignment.deadline_at, assignment.closes_at].filter(Boolean).map((value) => Date.parse(String(value)));
  const deadlineMs = deadlines.length ? Math.min(...deadlines) : null;
  const status = assignment.research_status === "archived" || assignment.research_status === "closed" || (deadlineMs !== null && now >= deadlineMs)
    ? "closed"
    : (openValue !== null && now < openValue) || assignment.research_status === "draft" ? "scheduled" : "open";
  return { status, deadline: deadlineMs === null ? null : new Date(deadlineMs).toISOString() };
}

async function saveResponseBatch(env: Env, statements: D1Statement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += 200) await env.DB.batch(statements.slice(i, i + 200));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ status: "ok", service: "ahp-expert-assessment", apiVersion: 1 });
    }

    if (url.pathname === "/api/setup/status" && request.method === "GET") {
      const state = await env.DB.prepare("SELECT consumed_at FROM bootstrap_state WHERE id = 1").first<{ consumed_at: string | null }>();
      return json({ localSetupAvailable: isLoopbackHost(url.hostname) && !state?.consumed_at });
    }

    if (url.pathname === "/api/setup/bootstrap" && request.method === "POST") {
      const localSetup = isLoopbackHost(url.hostname);
      if (!localSetup && !env.BOOTSTRAP_TOKEN) return json({ error: "Первичная настройка недоступна." }, 404);
      if (!localSetup && request.headers.get("authorization") !== `Bearer ${env.BOOTSTRAP_TOKEN}`) return json({ error: "Доступ запрещён." }, 403);
      try {
        const body = await readJson(request, 8 * 1024) as Record<string, unknown>;
        if (!validLogin(body.login) || !validPassword(body.password) || typeof body.displayName !== "string" || body.displayName.trim().length < 1 || body.displayName.length > 120 || typeof body.workspaceName !== "string" || body.workspaceName.trim().length < 1 || body.workspaceName.length > 120) {
          return json({ error: "Укажите логин, пароль длиной от 12 символов, имя и название рабочего пространства." }, 422);
        }
        const now = new Date().toISOString();
        const claim = randomToken();
        const userId = newId(), workspaceId = newId();
        const passwordHash = await hashPassword(body.password);
        const statements = [
          env.DB.prepare("INSERT INTO bootstrap_state (id) VALUES (1) ON CONFLICT(id) DO NOTHING"),
          env.DB.prepare("UPDATE bootstrap_state SET consumed_at = ? WHERE id = 1 AND consumed_at IS NULL").bind(claim),
          env.DB.prepare(`INSERT INTO user_accounts (id, login, display_name, password_hash, is_active, must_change_password, created_at, updated_at)
            SELECT ?, ?, ?, ?, 1, 0, ?, ? WHERE (SELECT consumed_at FROM bootstrap_state WHERE id = 1) = ?`)
            .bind(userId, body.login.trim(), body.displayName.trim(), passwordHash, now, now, claim),
          env.DB.prepare(`INSERT INTO workspaces (id, name, created_by, created_at)
            SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM user_accounts WHERE id = ?)`)
            .bind(workspaceId, body.workspaceName.trim(), userId, now, userId),
          env.DB.prepare(`INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at)
            SELECT ?, ?, 'admin', ? WHERE EXISTS (SELECT 1 FROM user_accounts WHERE id = ?)`)
            .bind(workspaceId, userId, now, userId),
        ];
        const results = await env.DB.batch(statements);
        if ((results[2] as D1Result)?.meta?.changes !== 1) return json({ error: "Первичная настройка уже выполнена." }, 409);
        return json({ status: "created", login: body.login.trim() }, 201);
      } catch (error) {
        if (error instanceof AHPValidationError) return json({ error: error.message }, 422);
        return json({ error: "Не удалось выполнить первоначальную настройку." }, 500);
      }
    }

    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      try {
        const body = await readJson(request, 8 * 1024) as Record<string, unknown>;
        if (!validLogin(body.login) || typeof body.password !== "string" || body.password.length > 256) return json({ error: "Проверьте логин и пароль." }, 422);
        const account = await env.DB.prepare("SELECT id, login, password_hash FROM user_accounts WHERE login = ? COLLATE NOCASE AND is_active = 1")
          .bind(body.login.trim()).first<{ id: string; login: string; password_hash: string }>();
        if (!account || !(await verifyPassword(body.password, account.password_hash))) return json({ error: "Неверный логин или пароль." }, 401);
        const token = randomToken();
        const now = new Date();
        const expires = new Date(now.getTime() + SESSION_SECONDS * 1000).toISOString();
        await env.DB.batch([
          env.DB.prepare("INSERT INTO auth_sessions (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").bind(newId(), account.id, await digest(token), now.toISOString(), expires),
          env.DB.prepare("UPDATE user_accounts SET last_login_at = ?, updated_at = ? WHERE id = ?").bind(now.toISOString(), now.toISOString(), account.id),
        ]);
        const response = json({ user: { id: account.id, login: account.login } });
        response.headers.append("set-cookie", sessionCookie(token));
        return response;
      } catch (error) {
        if (error instanceof AHPValidationError) return json({ error: error.message }, 422);
        return json({ error: "Не удалось выполнить вход." }, 500);
      }
    }

    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      const user = await currentUser(request, env);
      if (!user) return json({ error: "Требуется вход." }, 401);
      const workspaces = await env.DB.prepare(`SELECT w.id, w.name, m.role FROM workspace_memberships m
        JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.name`).bind(user.id).all();
      return json({ user: { id: user.id, login: user.login, displayName: user.display_name, mustChangePassword: user.must_change_password }, workspaces: workspaces.results ?? [] });
    }

    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      const raw = request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith("ahp_session="))?.slice("ahp_session=".length);
      if (raw) await env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL").bind(new Date().toISOString(), await digest(raw)).run();
      const response = json({ status: "signed_out" });
      response.headers.append("set-cookie", clearSessionCookie());
      return response;
    }

    const workspaceRoute = url.pathname.match(/^\/api\/workspaces\/([0-9a-f-]{36})\/(experts|researches)$/i);
    if (workspaceRoute && ["GET", "POST"].includes(request.method)) {
      const user = await currentUser(request, env);
      if (!user) return json({ error: "Требуется вход." }, 401);
      const [, workspaceId, resource] = workspaceRoute;
      const role = await workspaceRole(env, String(user.id), workspaceId);
      if (!role) return json({ error: "Рабочее пространство не найдено." }, 404);
      if (request.method === "POST" && role !== "admin") return json({ error: "Недостаточно прав." }, 403);
      try {
        if (resource === "experts" && request.method === "GET") {
          const experts = await env.DB.prepare(`SELECT u.id, u.login, u.display_name, u.is_active, wm.created_at AS added_at
            FROM workspace_memberships wm JOIN user_accounts u ON u.id = wm.user_id
            WHERE wm.workspace_id = ? AND wm.role = 'expert' ORDER BY u.display_name COLLATE NOCASE`)
            .bind(workspaceId).all();
          return json({ experts: experts.results ?? [] });
        }
        if (resource === "experts" && request.method === "POST") {
          const body = await readJson(request, 8 * 1024) as Record<string, unknown>;
          if (!validLogin(body.login) || typeof body.displayName !== "string" || body.displayName.trim().length < 1 || body.displayName.length > 120 || (body.password !== undefined && !validPassword(body.password))) {
            return json({ error: "Укажите логин, имя и при создании нового аккаунта пароль длиной не менее 12 символов." }, 422);
          }
          const now = new Date().toISOString();
          let account = await env.DB.prepare("SELECT id, display_name FROM user_accounts WHERE login = ? COLLATE NOCASE")
            .bind(body.login.trim()).first<{ id: string; display_name: string }>();
          const isNew = !account;
          if (isNew && !validPassword(body.password)) return json({ error: "Для нового эксперта задайте пароль длиной не менее 12 символов." }, 422);
          if (account) {
            const existing = await env.DB.prepare("SELECT role FROM workspace_memberships WHERE workspace_id = ? AND user_id = ?")
              .bind(workspaceId, account.id).first<{ role: string }>();
            if (existing) return json({ error: existing.role === "expert" ? "Этот эксперт уже добавлен." : "Пользователь уже имеет права администратора в этом пространстве." }, 409);
          } else {
            account = { id: newId(), display_name: body.displayName.trim() };
          }
          const statements: D1Statement[] = [];
          if (isNew) statements.push(env.DB.prepare(`INSERT INTO user_accounts (id, login, display_name, password_hash, is_active, must_change_password, created_at, updated_at)
            VALUES (?, ?, ?, ?, 1, 0, ?, ?)`)
            .bind(account.id, body.login.trim(), body.displayName.trim(), await hashPassword(String(body.password)), now, now));
          statements.push(env.DB.prepare("INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'expert', ?)")
            .bind(workspaceId, account.id, now));
          statements.push(auditStatement(env, workspaceId, String(user.id), "expert.added", "user", account.id, { created: isNew }, now));
          await env.DB.batch(statements);
          return json({ expert: { id: account.id, login: body.login.trim(), displayName: body.displayName.trim(), created: isNew } }, 201);
        }
        if (resource === "researches" && request.method === "GET") {
          const researches = await env.DB.prepare(`SELECT r.id, r.title, r.objective, r.timezone, r.opens_at, r.closes_at, r.status, r.updated_at,
              v.id AS version_id, v.version_number, v.alternative_method, v.alternative_presentation,
              (SELECT COUNT(*) FROM expert_assignments a WHERE a.research_id = r.id) AS expert_count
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
          for (const expertId of expertIds as string[]) {
            if (await workspaceRole(env, expertId, workspaceId) !== "expert") return json({ error: "В списке есть пользователь, который не является экспертом этого пространства." }, 422);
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

    if (url.pathname === "/api/my/assignments" && request.method === "GET") {
      const user = await currentUser(request, env);
      if (!user) return json({ error: "Требуется вход." }, 401);
      const rows = await env.DB.prepare(`SELECT a.id AS assignment_id, a.status AS assignment_status, a.deadline_at,
          r.id AS research_id, r.title, r.objective, r.status AS research_status, r.opens_at, r.closes_at,
          v.alternative_method, s.status AS session_status, s.last_saved_at
        FROM expert_assignments a JOIN researches r ON r.id = a.research_id
        JOIN research_versions v ON v.id = a.research_version_id
        LEFT JOIN evaluation_sessions s ON s.assignment_id = a.id
        WHERE a.expert_id = ? ORDER BY COALESCE(a.deadline_at, r.closes_at, '9999')`).bind(user.id).all();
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
        WHERE a.id = ? AND a.expert_id = ?`).bind(assignmentId, user.id).first<Record<string, unknown>>();
      if (!assignment) return json({ error: "Назначенное исследование не найдено." }, 404);
      const window = evaluationWindow(assignment);
      const nodesResult = await env.DB.prepare(`SELECT id, parent_id, node_type, position, title, alternative_id FROM hierarchy_nodes
        WHERE research_version_id = ? ORDER BY position`).bind(assignment.version_id).all<HierarchyNode>();
      const nodes = nodesResult.results ?? [];
      const questions = evaluationQuestions(nodes, String(assignment.alternative_method), String(assignment.research_id), String(assignment.alternative_presentation));
      const existingSession = await env.DB.prepare(`SELECT id, status, last_saved_at, submitted_at FROM evaluation_sessions
        WHERE assignment_id = ? ORDER BY attempt_number DESC LIMIT 1`).bind(assignmentId).first<{ id: string; status: string; last_saved_at: string | null; submitted_at: string | null }>();

      if (request.method === "GET" && !action) {
        const saved = existingSession ? await env.DB.prepare("SELECT response_key, payload_json, revision_number FROM judgments WHERE evaluation_session_id = ?")
          .bind(existingSession.id).all<{ response_key: string; payload_json: string; revision_number: number }>() : { results: [] };
        const responses: Record<string, number> = {};
        for (const item of saved.results ?? []) {
          try { responses[item.response_key] = JSON.parse(item.payload_json).value; } catch { /* malformed historical record is not echoed */ }
        }
        const writableAssignment = ["invited", "active"].includes(String(assignment.assignment_status));
        return json({ assignment, status: window.status, deadline: window.deadline, editable: window.status === "open" && writableAssignment, submitted: assignment.assignment_status === "submitted" || existingSession?.status === "submitted", session: existingSession, questions, responses });
      }

      if (request.method === "POST" && (action === "save" || action === "submit")) {
        if (window.status !== "open") return json({ error: window.status === "scheduled" ? "Оценивание ещё не началось." : "Срок оценивания завершён; доступен только просмотр." }, 423);
        if (assignment.assignment_status === "submitted" || existingSession?.status === "submitted") return json({ error: "Анкета уже отправлена и закрыта для изменений." }, 409);
        if (!["invited", "active"].includes(String(assignment.assignment_status))) return json({ error: "Назначение закрыто для изменений." }, 423);
        if (!questions.length) return json({ error: "В исследовании ещё нет вопросов для оценивания." }, 409);
        let body: Record<string, unknown> = {};
        if (action === "save") {
          try { body = await readJson(request, 256 * 1024) as Record<string, unknown>; }
          catch (error) { return json({ error: error instanceof Error ? error.message : "Некорректный запрос." }, 422); }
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
          const session = existingSession ?? await env.DB.prepare(`SELECT id, status FROM evaluation_sessions WHERE assignment_id = ? ORDER BY attempt_number DESC LIMIT 1`)
            .bind(assignmentId).first<{ id: string; status: string }>();
          if (!session) return json({ error: "Не удалось открыть сессию оценивания." }, 500);
          const oldRows = await env.DB.prepare("SELECT id, response_key, payload_json, revision_number FROM judgments WHERE evaluation_session_id = ?")
            .bind(session.id).all<{ id: string; response_key: string; payload_json: string; revision_number: number }>();
          const old = new Map((oldRows.results ?? []).map((row) => [row.response_key, row]));
          const now = new Date().toISOString();
          const statements: D1Statement[] = [];
          for (const [key, value] of Object.entries(body.responses as Record<string, unknown>)) {
            const payload = JSON.stringify({ value });
            const previous = old.get(key);
            if (previous?.payload_json === payload) continue;
            const judgmentId = previous?.id ?? newId();
            const revision = (previous?.revision_number ?? 0) + 1;
            if (previous) {
              statements.push(env.DB.prepare(`INSERT INTO judgment_revisions (id, judgment_id, revision_number, payload_json, changed_by, change_reason, created_at)
                VALUES (?, ?, ?, ?, ?, 'expert_autosave', ?)`).bind(newId(), judgmentId, revision, payload, user.id, now));
              statements.push(env.DB.prepare("UPDATE judgments SET payload_json = ?, revision_number = ?, updated_at = ? WHERE id = ?")
                .bind(payload, revision, now, judgmentId));
            } else {
              statements.push(env.DB.prepare(`INSERT INTO judgments (id, evaluation_session_id, response_key, payload_json, revision_number, updated_at)
                VALUES (?, ?, ?, ?, 1, ?)`).bind(judgmentId, session.id, key, payload, now));
              statements.push(env.DB.prepare(`INSERT INTO judgment_revisions (id, judgment_id, revision_number, payload_json, changed_by, change_reason, created_at)
                VALUES (?, ?, 1, ?, ?, 'expert_autosave', ?)`).bind(newId(), judgmentId, payload, user.id, now));
            }
          }
          if (statements.length) await saveResponseBatch(env, statements);
          await env.DB.batch([
            env.DB.prepare("UPDATE evaluation_sessions SET status = 'draft', last_saved_at = ? WHERE id = ? AND status != 'submitted'").bind(now, session.id),
            env.DB.prepare("UPDATE expert_assignments SET status = 'active' WHERE id = ? AND status IN ('invited','active')").bind(assignmentId),
          ]);
        }

        if (action === "submit") {
          const session = existingSession;
          if (!session) return json({ error: "Сначала сохраните ответы." }, 422);
          const saved = await env.DB.prepare("SELECT response_key FROM judgments WHERE evaluation_session_id = ?").bind(session.id).all<{ response_key: string }>();
          const answerKeys = new Set((saved.results ?? []).map((row) => row.response_key));
          const missing = questions.filter((question) => !answerKeys.has(question.key));
          if (missing.length) return json({ error: `Анкета заполнена не полностью: осталось ответить на ${missing.length} вопросов.`, missing: missing.map((question) => question.key) }, 422);
          const now = new Date().toISOString();
          await env.DB.batch([
            env.DB.prepare("UPDATE evaluation_sessions SET status = 'submitted', submitted_at = ?, last_saved_at = ? WHERE id = ? AND status != 'submitted'").bind(now, now, session.id),
            env.DB.prepare("UPDATE expert_assignments SET status = 'submitted', submitted_at = ?, closed_at = ? WHERE id = ? AND status != 'submitted'").bind(now, now, assignmentId),
            auditStatement(env, String(assignment.workspace_id), String(user.id), "evaluation.submitted", "assignment", assignmentId, { responseCount: questions.length }, now),
          ]);
          return json({ status: "submitted", submittedAt: now, responseCount: questions.length });
        }
        const session = existingSession ?? await env.DB.prepare("SELECT id, last_saved_at FROM evaluation_sessions WHERE assignment_id = ? ORDER BY attempt_number DESC LIMIT 1").bind(assignmentId).first<{ id: string; last_saved_at: string | null }>();
        return json({ status: "saved", savedAt: new Date().toISOString(), sessionId: session?.id });
      }
    }

    const imageRoute = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})\/alternatives\/([0-9a-f-]{32,36})\/image$/i);
    if (imageRoute && ["GET", "POST"].includes(request.method)) {
      const user = await currentUser(request, env);
      if (!user) return json({ error: "Требуется вход." }, 401);
      if (!env.IMAGES) return json({ error: "Хранилище изображений не настроено." }, 503);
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
        if (contentLength > 5 * 1024 * 1024 + 128 * 1024) return json({ error: "Размер файла превышает 5 МБ." }, 413);
        try {
          const form = await request.formData();
          const file = form.get("image");
          if (!(file instanceof File) || file.size < 1 || file.size > 5 * 1024 * 1024) return json({ error: "Загрузите изображение размером не более 5 МБ." }, 422);
          const bytes = new Uint8Array(await file.arrayBuffer());
          const extension = safeImageExtension(file.type, bytes);
          if (!extension) return json({ error: "Поддерживаются только корректные изображения JPEG, PNG и WebP." }, 422);
          const key = `research/${researchId}/alternatives/${alternativeId}/image`;
          await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: file.type }, customMetadata: { researchId, alternativeId } });
          const now = new Date().toISOString();
          await env.DB.batch([
            env.DB.prepare(`UPDATE research_alternatives SET image_object_key = ?, image_content_type = ?, image_size = ?, image_sha256 = ?, updated_at = ? WHERE id = ? AND research_version_id = ?`)
              .bind(key, file.type, bytes.byteLength, await sha256Base64(bytes), now, alternativeId, media.version_id),
            auditStatement(env, String(media.workspace_id), String(user.id), "alternative.image_uploaded", "alternative", alternativeId, { contentType: file.type, size: bytes.byteLength }, now),
          ]);
          return json({ status: "uploaded", imageUrl: url.pathname, contentType: file.type, size: bytes.byteLength });
        } catch { return json({ error: "Не удалось загрузить изображение." }, 500); }
      }
      const isAssignedExpert = await env.DB.prepare("SELECT 1 AS allowed FROM expert_assignments WHERE research_id = ? AND research_version_id = ? AND expert_id = ? LIMIT 1")
        .bind(researchId, media.version_id, user.id).first();
      if (role !== "admin" && (!isAssignedExpert || ["draft", "archived"].includes(String(media.research_status)))) return json({ error: "Изображение не найдено." }, 404);
      if (!media.image_object_key) return json({ error: "Для этого объекта изображение ещё не загружено." }, 404);
      try {
        const object = await env.IMAGES.get(String(media.image_object_key));
        if (!object) return json({ error: "Файл изображения не найден." }, 404);
        const headers = new Headers({ "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-disposition": "inline" });
        object.writeHttpMetadata(headers);
        headers.set("content-type", String(media.image_content_type ?? object.httpMetadata?.contentType ?? "application/octet-stream"));
        return new Response(object.body, { headers });
      } catch { return json({ error: "Не удалось получить изображение." }, 500); }
    }

    const researchRoute = url.pathname.match(/^\/api\/researches\/([0-9a-f-]{36})(?:\/(activate))?$/i);
    if (researchRoute && ["GET", "PUT", "POST"].includes(request.method)) {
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
          env.DB.prepare(`SELECT a.id, a.status, a.deadline_at, u.login, u.display_name FROM expert_assignments a
            JOIN user_accounts u ON u.id = a.expert_id WHERE a.research_id = ? ORDER BY u.display_name COLLATE NOCASE`).bind(researchId).all(),
          env.DB.prepare(`SELECT id, position, title, image_object_key IS NOT NULL AS has_image, image_content_type, image_size
            FROM research_alternatives WHERE research_version_id = ? ORDER BY position`).bind(versionId).all(),
        ]);
        return json({ research, nodes: nodes.results ?? [], assignments: assignments.results ?? [], alternatives: (alternatives.results ?? []).map((item) => ({ ...item, imageUrl: item.has_image ? `/api/researches/${researchId}/alternatives/${item.id}/image` : null })) });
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
        const assigned = await env.DB.prepare("SELECT COUNT(*) AS count FROM expert_assignments WHERE research_id = ?").bind(researchId).first<{ count: number }>();
        if (Number(assigned?.count ?? 0) < 1) return json({ error: "Назначьте хотя бы одного эксперта." }, 422);
        const now = new Date().toISOString();
        const startsAt = research.opens_at ? Date.parse(String(research.opens_at)) : Date.now();
        const status = startsAt > Date.now() ? "scheduled" : "active";
        await env.DB.batch([
          env.DB.prepare("UPDATE researches SET status = ?, updated_at = ? WHERE id = ? AND status = 'draft'").bind(status, now, researchId),
          env.DB.prepare("UPDATE expert_assignments SET status = 'active' WHERE research_id = ? AND status = 'invited'").bind(researchId),
          auditStatement(env, String(research.workspace_id), String(user.id), "research.activated", "research", researchId, { status }, now),
        ]);
        return json({ research: { id: researchId, status } });
      }
      if (request.method === "PUT" && !action) {
        if (research.status !== "draft") return json({ error: "Редактировать структуру можно только в черновике." }, 409);
        try {
          const body = await readJson(request, 128 * 1024) as Record<string, unknown>;
          const goal = typeof body.goal === "string" ? body.goal.trim() : "";
          const criteria = body.criteria;
          const alternativeInput = body.alternatives;
          const presentation = body.presentation === undefined ? String(research.alternative_presentation) : body.presentation;
          const isTitle = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0 && x.trim().length <= 180;
          if (!isTitle(goal) || !["text", "image"].includes(String(presentation)) || !Array.isArray(criteria) || criteria.length < 1 || criteria.length > 50 || !Array.isArray(alternativeInput) || alternativeInput.length < 2 || alternativeInput.length > 200 || criteria.some((c) => !c || typeof c !== "object" || !isTitle((c as Record<string, unknown>).title) || !Array.isArray((c as Record<string, unknown>).subcriteria) || ((c as Record<string, unknown>).subcriteria as unknown[]).length > 50 || ((c as Record<string, unknown>).subcriteria as unknown[]).some((s) => !isTitle(s))) || alternativeInput.some((a) => !a || typeof a !== "object" || !isTitle((a as Record<string, unknown>).title) || ((a as Record<string, unknown>).id !== undefined && (typeof (a as Record<string, unknown>).id !== "string" || !/^[0-9a-f-]{32,36}$/i.test((a as Record<string, unknown>).id as string))))) {
            return json({ error: "Укажите цель, от 1 до 50 критериев, до 50 подкритериев на критерий и от 2 до 200 альтернатив." }, 422);
          }
          const norm = (v: string) => v.trim().toLocaleLowerCase("ru-RU");
          const alternativeRows = (alternativeInput as Array<{ id?: string; title: string }>).map((item) => ({ id: item.id, title: item.title.trim() }));
          if (new Set((criteria as Array<{ title: string }>).map((c) => norm(c.title))).size !== criteria.length || new Set(alternativeRows.map((item) => norm(item.title))).size !== alternativeRows.length || new Set(alternativeRows.map((item) => item.id).filter(Boolean)).size !== alternativeRows.filter((item) => item.id).length) return json({ error: "Названия критериев и альтернатив должны быть уникальны в своих списках." }, 422);
          const oldAlternativesResult = await env.DB.prepare(`SELECT id, title, image_object_key, image_content_type, image_size FROM research_alternatives WHERE research_version_id = ?`)
            .bind(versionId).all<{ id: string; title: string; image_object_key: string | null; image_content_type: string | null; image_size: number | null }>();
          const oldAlternatives = new Map((oldAlternativesResult.results ?? []).map((item) => [item.id, item]));
          for (const item of alternativeRows) if (item.id && !oldAlternatives.has(item.id)) return json({ error: "Альтернатива относится к другой версии исследования." }, 422);
          for (const item of alternativeRows) if (!item.id) item.id = newId();
          const leaves = (criteria as Array<{ subcriteria: string[] }>).reduce((total, c) => total + Math.max(1, c.subcriteria.length), 0);
          if (leaves * alternativeRows.length > 4000) return json({ error: "Слишком большая структура: сократите число листовых критериев или альтернатив." }, 422);
          const now = new Date().toISOString();
          const goalId = newId();
          const statements: D1Statement[] = [
            env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'alternative'").bind(versionId),
            env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'subcriterion'").bind(versionId),
            env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'criterion'").bind(versionId),
            env.DB.prepare("DELETE FROM hierarchy_nodes WHERE research_version_id = ? AND node_type = 'goal'").bind(versionId),
          ];
          const keepIds = alternativeRows.map((item) => item.id!);
          const removedAlternatives = [...oldAlternatives.values()].filter((item) => !keepIds.includes(item.id));
          for (const removed of removedAlternatives) statements.push(env.DB.prepare("DELETE FROM research_alternatives WHERE id = ? AND research_version_id = ?").bind(removed.id, versionId));
          for (const item of alternativeRows) if (oldAlternatives.has(item.id!)) statements.push(env.DB.prepare("UPDATE research_alternatives SET title = ? WHERE id = ? AND research_version_id = ?")
            .bind(`__editing_${item.id}`, item.id, versionId));
          for (let position = 0; position < alternativeRows.length; position++) {
            const item = alternativeRows[position];
            if (oldAlternatives.has(item.id!)) statements.push(env.DB.prepare("UPDATE research_alternatives SET position = ?, title = ?, updated_at = ? WHERE id = ? AND research_version_id = ?")
              .bind(position, item.title, now, item.id, versionId));
            else statements.push(env.DB.prepare(`INSERT INTO research_alternatives (id, research_version_id, position, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
              .bind(item.id, versionId, position, item.title, now, now));
          }
          statements.push(
            env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at) VALUES (?, ?, NULL, 'goal', 0, ?, ?)").bind(goalId, versionId, goal, now),
          );
          let leafCount = 0;
          (criteria as Array<{ title: string; subcriteria: string[] }>).forEach((criterion, ci) => {
            const criterionId = newId();
            statements.push(env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at) VALUES (?, ?, ?, 'criterion', ?, ?, ?)")
              .bind(criterionId, versionId, goalId, ci, criterion.title.trim(), now));
            const subcriteria = criterion.subcriteria.map((s) => s.trim());
            const criterionLeaves = subcriteria.length ? subcriteria.map((title, si) => {
              const id = newId();
              statements.push(env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at) VALUES (?, ?, ?, 'subcriterion', ?, ?, ?)")
                .bind(id, versionId, criterionId, si, title, now));
              return id;
            }) : [criterionId];
            for (const parentId of criterionLeaves) {
              leafCount++;
              alternativeRows.forEach((alternative, ai) => {
                statements.push(env.DB.prepare("INSERT INTO hierarchy_nodes (id, research_version_id, parent_id, node_type, position, title, created_at, alternative_id) VALUES (?, ?, ?, 'alternative', ?, ?, ?, ?)")
                  .bind(newId(), versionId, parentId, ai, alternative.title, now, alternative.id));
              });
            }
          });
          statements.push(env.DB.prepare("UPDATE research_versions SET definition_json = ?, alternative_presentation = ? WHERE id = ?")
            .bind(JSON.stringify({ goal: goal.trim(), criteria, alternatives: alternativeRows, leafCount }), presentation, versionId));
          statements.push(env.DB.prepare("UPDATE researches SET updated_at = ? WHERE id = ?").bind(now, researchId));
          statements.push(auditStatement(env, String(research.workspace_id), String(user.id), "research.structure_saved", "research_version", versionId, { criteria: criteria.length, leafCriteria: leafCount, alternatives: alternativeRows.length }, now));
          await env.DB.batch(statements);
          if (env.IMAGES) await Promise.all(removedAlternatives.filter((item) => item.image_object_key).map((item) => env.IMAGES.delete(String(item.image_object_key)).catch(() => undefined)));
          return json({ status: "saved", goal: goal.trim(), criteria: criteria.length, leafCriteria: leafCount, alternatives: alternativeRows.map((item, position) => ({ ...item, position, hasImage: oldAlternatives.get(item.id!)?.image_object_key != null, imageUrl: oldAlternatives.get(item.id!)?.image_object_key ? `/api/researches/${researchId}/alternatives/${item.id}/image` : null })) });
        } catch (error) {
          if (error instanceof AHPValidationError) return json({ error: error.message }, 422);
          return json({ error: "Не удалось сохранить структуру." }, 500);
        }
      }
    }

    if (url.pathname === "/api/ahp/pairwise/analyze" && request.method === "POST") {
      try {
        const body = await readJson(request) as { matrix?: unknown };
        if (!Array.isArray(body?.matrix) || body.matrix.some((row) => !Array.isArray(row))) {
          return json({ error: "Поле matrix должно быть двумерным числовым массивом." }, 422);
        }
        const result = analyzePairwiseMatrix(body.matrix as number[][]);
        return json({ ...result, method: "principal-eigenvector", riTable: "saaty-mvp-v1" });
      } catch (error) {
        if (error instanceof AHPValidationError) return json({ error: error.message }, 422);
        return json({ error: "Не удалось выполнить расчёт." }, 500);
      }
    }

    if (url.pathname.startsWith("/api/")) return json({ error: "Маршрут API не найден." }, 404);
    return env.ASSETS.fetch(request);
  },
};