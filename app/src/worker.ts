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

interface Env {
  ASSETS: AssetsBinding;
  DB: D1Database;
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ status: "ok", service: "ahp-expert-assessment", apiVersion: 1 });
    }

    if (url.pathname === "/api/setup/bootstrap" && request.method === "POST") {
      if (!env.BOOTSTRAP_TOKEN) return json({ error: "Первичная настройка недоступна." }, 404);
      if (request.headers.get("authorization") !== `Bearer ${env.BOOTSTRAP_TOKEN}`) return json({ error: "Доступ запрещён." }, 403);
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