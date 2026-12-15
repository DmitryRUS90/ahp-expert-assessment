import { type Env } from "../env";
import { json, readJson } from "../http";
import { AHPValidationError, analyzePairwiseMatrix } from "../ahp";

export async function systemRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname === "/api/health" && request.method === "GET") {
    return json({ status: "ok", service: "ahp-expert-assessment", apiVersion: 1 });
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

  return null;
}
