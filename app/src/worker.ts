import { currentUser } from "./security";
import { type Env } from "./env";
import { json } from "./http";
import { runScheduled } from "./scheduled";
import { systemRoutes } from "./routes/system";
import { authRoutes } from "./routes/auth";
import { workspaceRoutes } from "./routes/workspaces";
import { assignmentRoutes } from "./routes/assignments";
import { resultRoutes } from "./routes/results";
import { reportRoutes } from "./routes/reports";
import { shareRoutes } from "./routes/share";
import { mediaRoutes } from "./routes/media";
import { researchRoutes } from "./routes/researches";

export default {
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    await runScheduled(env);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // With a temporary password nothing but signing in, signing out and changing it is allowed.
    if (url.pathname.startsWith("/api/") && !/^\/api\/(auth|setup)\/|^\/api\/public\/|^\/api\/health$/.test(url.pathname) && (await currentUser(request, env))?.must_change_password) {
      return json({ error: "Сначала смените временный пароль.", code: "password_change_required" }, 403);
    }
    for (const handle of [systemRoutes, authRoutes, workspaceRoutes, assignmentRoutes, resultRoutes, reportRoutes, shareRoutes, researchRoutes, mediaRoutes]) {
      const response = await handle(request, env, url);
      if (response) return response;
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "Маршрут API не найден." }, 404);
    return env.ASSETS.fetch(request);
  },
};
