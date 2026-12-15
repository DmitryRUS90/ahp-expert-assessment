import { type D1Statement, type Env } from "./env";

export function newId(): string { return crypto.randomUUID(); }

export async function workspaceRole(env: Env, userId: string, workspaceId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT role FROM workspace_memberships WHERE user_id = ? AND workspace_id = ? AND is_active = 1")
    .bind(userId, workspaceId).first<{ role: string }>();
  return row?.role ?? null;
}

export function auditStatement(env: Env, workspaceId: string, actorId: string, action: string, objectType: string, objectId: string, details: unknown, now: string): D1Statement {
  return env.DB.prepare(`INSERT INTO audit_events (id, workspace_id, actor_id, action, object_type, object_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId(), workspaceId, actorId, action, objectType, objectId, JSON.stringify(details), now);
}

// Put first in a batch: the whole transaction is rolled back unless the SELECT returns a row.
export function writeGuard(env: Env, condition: string, ...values: unknown[]): D1Statement {
  return env.DB.prepare(`INSERT INTO write_guards (ok) SELECT 0 WHERE NOT EXISTS (${condition})`).bind(...values);
}

export function isGuardFailure(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes("write_guard");
}
