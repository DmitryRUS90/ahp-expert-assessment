import { type D1Result, type Env } from "../env";
import { json, readJson } from "../http";
import { SESSION_SECONDS, randomToken, digest, hashPassword, verifyPassword, sessionCookie, clearSessionCookie, validLogin, validPassword, currentUser, isLoopbackHost, sessionToken, DUMMY_PASSWORD_HASH } from "../security";
import { newId, auditStatement } from "../db";
import { reserveAttempt, clearAttempts, tooManyAttempts } from "../throttle";
import { AHPValidationError } from "../ahp";

export async function authRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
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
      const passwordHash = await hashPassword(body.password, env);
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
      const attempt = await reserveAttempt(env, request, body.login);
      if (!attempt) return tooManyAttempts();
      const account = await env.DB.prepare("SELECT id, login, password_hash FROM user_accounts WHERE login = ? COLLATE NOCASE AND is_active = 1")
        .bind(body.login.trim()).first<{ id: string; login: string; password_hash: string }>();
      const matches = await verifyPassword(body.password, account?.password_hash ?? DUMMY_PASSWORD_HASH);
      if (!account || !matches) return json({ error: "Неверный логин или пароль." }, 401);
      await clearAttempts(env, attempt);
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
    const raw = sessionToken(request);
    if (raw) await env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL").bind(new Date().toISOString(), await digest(raw)).run();
    const response = json({ status: "signed_out" });
    response.headers.append("set-cookie", clearSessionCookie());
    return response;
  }

  if (url.pathname === "/api/auth/password" && request.method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Требуется вход." }, 401);
    let body: Record<string, unknown>;
    try { body = await readJson(request, 8 * 1024) as Record<string, unknown>; }
    catch (error) { return json({ error: error instanceof Error ? error.message : "Некорректный запрос." }, 422); }
    const current = body?.currentPassword, next = body?.newPassword;
    if (typeof current !== "string" || current.length > 256 || !validPassword(next)) return json({ error: "Укажите текущий пароль и новый пароль длиной не менее 12 символов." }, 422);
    if (current === next) return json({ error: "Новый пароль должен отличаться от текущего." }, 422);
    const attempt = await reserveAttempt(env, request, String(user.login));
    if (!attempt) return tooManyAttempts();
    const account = await env.DB.prepare("SELECT password_hash FROM user_accounts WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
    if (!account || !(await verifyPassword(current, account.password_hash))) return json({ error: "Текущий пароль указан неверно." }, 403);
    await clearAttempts(env, attempt);
    const now = new Date().toISOString();
    const workspaces = await env.DB.prepare("SELECT workspace_id FROM workspace_memberships WHERE user_id = ?").bind(user.id).all<{ workspace_id: string }>();
    await env.DB.batch([
      env.DB.prepare("UPDATE user_accounts SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?").bind(await hashPassword(next, env), now, user.id),
      // Every other device is signed out; this one stays.
      env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL").bind(now, user.id, await digest(sessionToken(request)!)),
      ...(workspaces.results ?? []).map((row) => auditStatement(env, row.workspace_id, String(user.id), "user.password_changed", "user", String(user.id), {}, now)),
    ]);
    return json({ status: "changed" });
  }

  return null;
}
