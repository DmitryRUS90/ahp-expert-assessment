// Starts a disposable local Worker (fresh D1 and R2) and a small API client for the scenario tests.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const wrangler = join(root, "node_modules", ".bin", "wrangler");
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) delete env[name];

const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

export const PASSWORD = "test-password-123";

// Minimal valid files: only the signature is checked by the service.
const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

export async function startServer() {
  const state = mkdtempSync(join(tmpdir(), "ahp-test-"));
  execFileSync(wrangler, ["d1", "migrations", "apply", "DB", "--local", "--persist-to", state], { cwd: root, env, stdio: "pipe" });
  const port = await freePort();
  const child = spawn(wrangler, ["dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", state, "--test-scheduled", "--inspector-port", String(await freePort())],
    { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stdout.on("data", (data) => { log += data; });
  child.stderr.on("data", (data) => { log += data; });
  const base = `http://localhost:${port}`;
  const stop = async () => {
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
    rmSync(state, { recursive: true, force: true });
  };
  for (let attempt = 0; ; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not listening yet */ }
    if (attempt > 120 || child.exitCode !== null) { await stop(); throw new Error(`Local Worker did not start:\n${log}`); }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  async function request(method, path, { body, cookie, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), ...headers },
    });
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, data, headers: response.headers };
  }

  async function login(name, password = PASSWORD) {
    const response = await request("POST", "/api/auth/login", { body: { login: name, password } });
    if (response.status !== 200) throw new Error(`login ${name}: ${response.status} ${JSON.stringify(response.data)}`);
    return response.headers.get("set-cookie").split(";")[0];
  }

  const bootstrap = await request("POST", "/api/setup/bootstrap", { body: { login: "admin", password: PASSWORD, displayName: "Admin", workspaceName: "Test" } });
  if (bootstrap.status !== 201) { await stop(); throw new Error(`bootstrap: ${bootstrap.status} ${JSON.stringify(bootstrap.data)}`); }
  const admin = await login("admin");
  const workspaceId = (await request("GET", "/api/auth/me", { cookie: admin })).data.workspaces[0].id;

  let counter = 0;
  async function expert() {
    const name = `expert${++counter}`;
    const created = await request("POST", `/api/workspaces/${workspaceId}/experts`, { cookie: admin, body: { login: name, displayName: name, password: PASSWORD } });
    if (created.status !== 201) throw new Error(`expert: ${created.status} ${JSON.stringify(created.data)}`);
    return { id: created.data.expert.id, login: name, cookie: await login(name) };
  }

  /** Creates a research with its structure; activates it unless `activate` is false. */
  async function research({ experts, method = "rating_1_7", criteria = ["K"], alternatives = ["A", "B"], closesInMs = 3600_000, activate = true, images = false }) {
    const created = await request("POST", `/api/workspaces/${workspaceId}/researches`, { cookie: admin, body: {
      title: `Study ${++counter}`, objective: "o", timezone: "UTC", method, presentation: images ? "image" : "text",
      closesAt: new Date(Date.now() + closesInMs).toISOString(), expertIds: experts.map((item) => item.id) } });
    if (created.status !== 201) throw new Error(`research: ${created.status} ${JSON.stringify(created.data)}`);
    const id = created.data.research.id;
    const saved = await request("PUT", `/api/researches/${id}`, { cookie: admin, body: { goal: "g", presentation: images ? "image" : "text",
      criteria: criteria.map((title) => ({ title, subcriteria: [] })), alternatives: alternatives.map((title) => ({ title })) } });
    if (saved.status !== 200) throw new Error(`structure: ${saved.status} ${JSON.stringify(saved.data)}`);
    if (images) for (const [index, item] of saved.data.alternatives.entries()) {
      const form = new FormData();
      form.append("image", new File([PNG], "a.png", { type: "image/png" }), "a.png");
      if (index === 0) form.append("thumb", new File([JPEG], "t.jpg", { type: "image/jpeg" }), "t.jpg");
      const sent = await fetch(`${base}/api/researches/${id}/alternatives/${item.id}/image`, { method: "POST", body: form, headers: { cookie: admin } });
      if (sent.status !== 200) throw new Error(`image: ${sent.status} ${await sent.text()}`);
    }
    if (activate) {
      const started = await request("POST", `/api/researches/${id}/activate`, { cookie: admin, body: {} });
      if (started.status !== 200) throw new Error(`activate: ${started.status} ${JSON.stringify(started.data)}`);
    }
    return id;
  }

  /** One expert's view of their own questionnaire in a research. */
  async function questionnaire(person, researchId) {
    const list = await request("GET", "/api/my/assignments", { cookie: person.cookie });
    const assignmentId = list.data.assignments.find((item) => item.research_id === researchId).assignment_id;
    const path = `/api/my/assignments/${assignmentId}`;
    const view = async () => (await request("GET", path, { cookie: person.cookie })).data;
    const save = async (responses, baseRevision) => request("POST", `${path}/save`, { cookie: person.cookie, body: { baseRevision: baseRevision ?? (await view()).revision, responses } });
    const submit = async (baseRevision) => request("POST", `${path}/submit`, { cookie: person.cookie, body: { baseRevision: baseRevision ?? (await view()).revision } });
    const keys = (await view()).questions.map((question) => question.key);
    /** Same value for every question, or a value per question index. */
    const answers = (value) => Object.fromEntries(keys.map((key, index) => [key, typeof value === "function" ? value(index, key) : value]));
    return { assignmentId, path, view, save, submit, keys, answers };
  }

  const results = async (researchId, cookie = admin) => (await request("GET", `/api/researches/${researchId}/results`, { cookie })).data;
  const cron = async () => { await request("GET", "/cdn-cgi/handler/scheduled"); };

  return { base, stop, request, login, admin, workspaceId, expert, research, questionnaire, results, cron, log: () => log };
}
