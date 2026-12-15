import { type Env } from "./env";

export const encoder = new TextEncoder();
export const SESSION_SECONDS = 8 * 60 * 60;
// Production Workers reject PBKDF2 above 100 000 iterations; local wrangler does not enforce this.
export const PBKDF2_ITERATIONS = 100_000;
// The free Workers plan allows 10 ms of CPU per request, so the cost can be lowered with the PBKDF2_ITERATIONS variable.
const MIN_ITERATIONS = 10_000;
export function iterationsFor(env: Env): number {
  const value = Number(env.PBKDF2_ITERATIONS);
  return Number.isInteger(value) && value >= MIN_ITERATIONS && value <= PBKDF2_ITERATIONS ? value : PBKDF2_ITERATIONS;
}

export function randomToken(bytes = 32): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...data)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function digest(value: string): Promise<string> {
  const data = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(data)));
}

export async function hashPassword(password: string, env: Env): Promise<string> {
  const iterations = iterationsFor(env);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  return `pbkdf2-sha256$${iterations}$${toB64(salt)}$${toB64(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, rounds, saltText, expectedText] = stored.split("$");
  if (algorithm !== "pbkdf2-sha256" || Number(rounds) < MIN_ITERATIONS || Number(rounds) > PBKDF2_ITERATIONS || !saltText || !expectedText) return false;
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

export function sessionCookie(token: string, maxAge = SESSION_SECONDS): string {
  return `ahp_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookie(): string { return sessionCookie("", 0); }

export function validLogin(value: unknown): value is string {
  return typeof value === "string" && value.length >= 3 && value.length <= 120 && /^[\p{L}\p{N}._@+-]+$/u.test(value);
}

export function validPassword(value: unknown): value is string {
  return typeof value === "string" && value.length >= 12 && value.length <= 256;
}

// Checked against unknown logins too, so that response time does not reveal which accounts exist.
export const DUMMY_PASSWORD_HASH = `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${"A".repeat(22)}==$${"A".repeat(43)}=`;

export function sessionToken(request: Request): string | undefined {
  return request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith("ahp_session="))?.slice("ahp_session=".length);
}

// One lookup per request: the router and the handler both need the user.
const users = new WeakMap<Request, Promise<Record<string, unknown> | null>>();
export function currentUser(request: Request, env: Env): Promise<Record<string, unknown> | null> {
  let user = users.get(request);
  if (!user) users.set(request, user = loadUser(request, env));
  return user;
}

async function loadUser(request: Request, env: Env): Promise<Record<string, unknown> | null> {
  const raw = sessionToken(request);
  if (!raw) return null;
  const tokenHash = await digest(raw);
  const now = new Date().toISOString();
  return env.DB.prepare(`SELECT u.id, u.login, u.display_name, u.must_change_password,
      s.expires_at FROM auth_sessions s JOIN user_accounts u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.is_active = 1`)
    .bind(tokenHash, now).first();
}

export function isLoopbackHost(hostname: string): boolean { return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname.toLowerCase()); }

export function safeImageExtension(type: string, bytes: Uint8Array): "jpg" | "png" | "webp" | null {
  if (type === "image/jpeg" && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (type === "image/png" && bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v, i) => bytes[i] === v)) return "png";
  if (type === "image/webp" && bytes.length >= 12 && String.fromCharCode(...bytes.slice(0,4)) === "RIFF" && String.fromCharCode(...bytes.slice(8,12)) === "WEBP") return "webp";
  return null;
}

export async function sha256Base64(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return btoa(String.fromCharCode(...hash));
}
