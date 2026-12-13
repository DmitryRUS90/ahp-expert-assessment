import { type Env } from "./env";
import { json } from "./http";
import { runScheduled } from "./scheduled";
import { systemRoutes } from "./routes/system";
import { authRoutes } from "./routes/auth";
import { workspaceRoutes } from "./routes/workspaces";
import { assignmentRoutes } from "./routes/assignments";
import { resultRoutes } from "./routes/results";
import { mediaRoutes } from "./routes/media";
import { researchRoutes } from "./routes/researches";

export default {
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    await runScheduled(env);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    for (const handle of [systemRoutes, authRoutes, workspaceRoutes, assignmentRoutes, resultRoutes, researchRoutes, mediaRoutes]) {
      const response = await handle(request, env, url);
      if (response) return response;
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "Маршрут API не найден." }, 404);
    return env.ASSETS.fetch(request);
  },
};
