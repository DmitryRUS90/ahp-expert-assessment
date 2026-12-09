import { AHPValidationError, analyzePairwiseMatrix } from "./ahp";

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetsBinding;
  DB: unknown;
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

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

    if (url.pathname.startsWith("/api/")) return json({ error: "Маршрут API не найден." }, 404);
    return env.ASSETS.fetch(request);
  },
};

