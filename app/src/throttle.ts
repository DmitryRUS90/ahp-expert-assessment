import { type D1Result, type Env } from "./env";
import { json } from "./http";
import { newId } from "./db";

export const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
// Failures allowed within the window: one login from one address, one address overall, one login overall.
const LIMIT_PAIR = 5, LIMIT_IP = 50, LIMIT_LOGIN = 50;

// Cloudflare sets this header itself; it is absent only in local runs.
export function clientIp(request: Request): string { return request.headers.get("cf-connecting-ip") ?? "local"; }

export interface Attempt { id: string; loginKey: string; ip: string }

/**
 * Registers an attempt BEFORE the password is checked, so that parallel requests cannot slip past the limit.
 * Returns null when a limit is already reached. A successful check must call clearAttempts().
 */
export async function reserveAttempt(env: Env, request: Request, login: string): Promise<Attempt | null> {
  const attempt = { id: newId(), loginKey: login.trim().toLocaleLowerCase("ru-RU"), ip: clientIp(request) };
  const now = Date.now();
  const since = new Date(now - THROTTLE_WINDOW_MS).toISOString();
  const result = await env.DB.prepare(`INSERT INTO login_attempts (id, login_key, ip, created_at) SELECT ?, ?, ?, ?
    WHERE (SELECT COUNT(*) FROM login_attempts WHERE login_key = ? AND ip = ? AND created_at > ?) < ?
      AND (SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND created_at > ?) < ?
      AND (SELECT COUNT(*) FROM login_attempts WHERE login_key = ? AND created_at > ?) < ?`)
    .bind(attempt.id, attempt.loginKey, attempt.ip, new Date(now).toISOString(),
      attempt.loginKey, attempt.ip, since, LIMIT_PAIR, attempt.ip, since, LIMIT_IP, attempt.loginKey, since, LIMIT_LOGIN)
    .run() as D1Result;
  return result.meta?.changes === 1 ? attempt : null;
}

export async function clearAttempts(env: Env, attempt: Attempt): Promise<void> {
  await env.DB.prepare("DELETE FROM login_attempts WHERE login_key = ? AND ip = ?").bind(attempt.loginKey, attempt.ip).run();
}

export function tooManyAttempts(): Response {
  const response = json({ error: "Слишком много неудачных попыток. Повторите через 15 минут." }, 429);
  response.headers.set("retry-after", String(THROTTLE_WINDOW_MS / 1000));
  return response;
}
