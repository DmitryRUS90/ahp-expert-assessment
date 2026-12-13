import { AHPValidationError } from "./ahp";

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function readJson(request: Request, maxBytes = 64 * 1024): Promise<unknown> {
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
