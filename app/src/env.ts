export interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface D1Result { success: boolean; results?: Array<Record<string, unknown>>; meta?: { changes?: number } }
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<D1Result>;
}
export interface D1Database {
  prepare(query: string): D1Statement;
  batch<T = D1Result>(statements: D1Statement[]): Promise<T[]>;
}

export interface R2ObjectBody {
  body: ReadableStream;
  httpMetadata?: { contentType?: string };
  writeHttpMetadata(headers: Headers): void;
}
export interface R2Bucket {
  put(key: string, value: ArrayBuffer | ArrayBufferView | ReadableStream | Blob, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
}

export interface Env {
  ASSETS: AssetsBinding;
  DB: D1Database;
  PBKDF2_ITERATIONS?: string;
  BOOTSTRAP_TOKEN?: string;
}
