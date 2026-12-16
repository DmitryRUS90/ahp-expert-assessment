// Scenario tests: permissions, concurrent writes, deadlines, lifecycle (specification 12.2–12.3).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { startServer, PASSWORD } from "./server.mjs";

let api;
before(async () => { api = await startServer(); }, { timeout: 60_000 });
after(async () => { await api?.stop(); });

describe("permissions and isolation", () => {
  test("anonymous requests are refused and experts cannot use administrator routes", async () => {
    const person = await api.expert();
    const id = await api.research({ experts: [person] });
    for (const [method, path] of [["GET", `/api/researches/${id}`], ["GET", `/api/researches/${id}/results`], ["DELETE", `/api/researches/${id}`], ["PATCH", `/api/researches/${id}`], ["GET", "/api/my/assignments"]]) {
      assert.equal((await api.request(method, path, { body: method === "GET" ? undefined : {} })).status, 401, `${method} ${path}`);
    }
    for (const [method, path] of [["GET", `/api/researches/${id}`], ["PATCH", `/api/researches/${id}`], ["DELETE", `/api/researches/${id}`], ["POST", `/api/researches/${id}/archive`], ["GET", `/api/workspaces/${api.workspaceId}/experts`]]) {
      const { status } = await api.request(method, path, { cookie: person.cookie, body: method === "GET" ? undefined : {} });
      assert.ok(status === 403 || status === 404, `${method} ${path} -> ${status}`);
    }
  });

  test("an expert cannot read or change another expert's questionnaire", async () => {
    const [first, second] = [await api.expert(), await api.expert()];
    const id = await api.research({ experts: [first, second] });
    const own = await api.questionnaire(first, id);
    assert.equal((await api.request("GET", own.path, { cookie: second.cookie })).status, 404);
    assert.equal((await api.request("POST", `${own.path}/save`, { cookie: second.cookie, body: { baseRevision: 0, responses: own.answers(7) } })).status, 404);
  });

  test("group results open to experts only after everyone has finished, without individual data", async () => {
    const [first, second] = [await api.expert(), await api.expert()];
    const id = await api.research({ experts: [first, second] });
    const a = await api.questionnaire(first, id), b = await api.questionnaire(second, id);
    await a.save(a.answers((i) => i ? 1 : 7)); await a.submit();
    assert.equal((await a.view()).groupResult, null);
    assert.equal((await api.results(id, first.cookie)).available, false);
    assert.ok((await a.view()).ownResult);
    await b.save(b.answers(4)); await b.submit();
    const seen = await api.results(id, first.cookie);
    assert.equal(seen.state, "published");
    assert.deepEqual(seen.individuals, []);
    const group = (await api.results(id)).individuals.map((item) => item.result.alternatives[0].score);
    assert.ok(Math.abs(seen.result.alternatives[0].score - (group[0] + group[1]) / 2) < 1e-12);
  });

  test("a stranger to the research cannot see its results", async () => {
    const person = await api.expert(), stranger = await api.expert();
    const id = await api.research({ experts: [person] });
    assert.equal((await api.request("GET", `/api/researches/${id}/results`, { cookie: stranger.cookie })).status, 404);
  });
});

describe("concurrent writes", () => {
  test("a stale tab cannot overwrite newer answers or submit them", async () => {
    const person = await api.expert();
    const q = await api.questionnaire(person, await api.research({ experts: [person] }));
    const revision = (await q.view()).revision;
    assert.equal((await q.save(q.answers(7), revision)).status, 200);
    assert.equal((await q.save(q.answers(1), revision)).status, 409);
    assert.equal((await q.submit(revision)).status, 409);
    assert.deepEqual(Object.values((await q.view()).responses), [7, 7]);
  });

  test("of several saves based on one revision exactly one wins, with no server errors", async () => {
    const person = await api.expert();
    const q = await api.questionnaire(person, await api.research({ experts: [person], alternatives: Array.from({ length: 20 }, (_, i) => `O${i}`) }));
    for (let round = 0; round < 4; round += 1) {
      const revision = (await q.view()).revision;
      const statuses = (await Promise.all([2, 3, 4, 5].map((value) => q.save(q.answers(value), revision)))).map((item) => item.status).sort();
      assert.deepEqual(statuses, [200, 409, 409, 409]);
    }
  });

  test("a save racing with a submission never changes a submitted questionnaire", async () => {
    const person = await api.expert();
    for (let round = 0; round < 8; round += 1) {
      const id = await api.research({ experts: [person], alternatives: Array.from({ length: 20 }, (_, i) => `O${i}`) });
      const q = await api.questionnaire(person, id);
      await q.save(q.answers(1));
      const revision = (await q.view()).revision;
      const [save, submit] = await Promise.all([q.save(q.answers(7), revision), sleep(round * 3).then(() => q.submit(revision))]);
      assert.ok([save.status, submit.status].sort().join() === "200,409", `${save.status}/${submit.status}`);
      if (submit.status !== 200) continue;
      const stored = new Set(Object.values((await q.view()).responses));
      const score = (await api.results(id)).individuals[0].result.alternatives[0].score;
      assert.equal(stored.size, 1);
      assert.ok(Math.abs(score - ([...stored][0] - 1) / 6) < 1e-12);
      assert.equal((await q.save(q.answers(4))).status, 409);
    }
  });

  test("experts submitting at the same moment are both included", async () => {
    const [first, second] = [await api.expert(), await api.expert()];
    for (let round = 0; round < 6; round += 1) {
      const id = await api.research({ experts: [first, second] });
      const a = await api.questionnaire(first, id), b = await api.questionnaire(second, id);
      await a.save(a.answers(2)); await b.save(b.answers(6));
      await Promise.all([a.submit(), b.submit()]);
      await api.cron();
      const published = await api.results(id);
      assert.equal(published.state, "published");
      assert.equal(published.result.expertCount, 2);
    }
  });
});

describe("deadlines", () => {
  test("writes are refused after the deadline and incomplete questionnaires are excluded", async () => {
    const [full, partial] = [await api.expert(), await api.expert()];
    const id = await api.research({ experts: [full, partial], closesInMs: 6000 });
    const a = await api.questionnaire(full, id), b = await api.questionnaire(partial, id);
    await a.save(a.answers(5)); assert.equal((await a.submit()).status, 200);
    await b.save({ [b.keys[0]]: 1 });
    await sleep(6500);
    assert.equal((await b.save(b.answers(7))).status, 423);
    assert.equal((await b.submit()).status, 423);
    await api.cron();
    const published = await api.results(id);
    assert.equal(published.state, "published");
    assert.equal(published.result.expertCount, 1);
    assert.equal((await b.view()).assignment.assignment_status, "expired_incomplete");
    assert.equal((await b.view()).editable, false);
  });

  test("an incomplete questionnaire cannot be submitted", async () => {
    const person = await api.expert();
    const q = await api.questionnaire(person, await api.research({ experts: [person] }));
    await q.save({ [q.keys[0]]: 3 });
    assert.equal((await q.submit()).status, 422);
  });
});

describe("lifecycle", () => {
  test("a running study with answers cannot be deleted or archived; a published one can", async () => {
    const [first, second] = [await api.expert(), await api.expert()];
    const id = await api.research({ experts: [first, second] });
    const a = await api.questionnaire(first, id), b = await api.questionnaire(second, id);
    await a.save(a.answers(3));
    assert.equal((await api.request("DELETE", `/api/researches/${id}`, { cookie: api.admin })).status, 409);
    assert.equal((await api.request("POST", `/api/researches/${id}/archive`, { cookie: api.admin, body: {} })).status, 409);
    await a.submit(); await b.save(b.answers(5)); await b.submit();
    assert.equal((await api.request("POST", `/api/researches/${id}/archive`, { cookie: api.admin, body: {} })).status, 200);
    assert.equal((await api.request("DELETE", `/api/researches/${id}`, { cookie: api.admin })).status, 200);
  });

  test("the cron does not recalculate a published result", async () => {
    const person = await api.expert();
    const id = await api.research({ experts: [person] });
    const q = await api.questionnaire(person, id);
    await q.save(q.answers(6)); await q.submit();
    const before = (await api.results(id)).publishedAt;
    await sleep(50); await api.cron(); await api.cron();
    assert.equal((await api.results(id)).publishedAt, before);
  });

  test("only a draft can be edited, and a draft without an active expert cannot start", async () => {
    const person = await api.expert(), leaver = await api.expert();
    const id = await api.research({ experts: [leaver], activate: false });
    await api.request("DELETE", `/api/workspaces/${api.workspaceId}/experts/${leaver.id}`, { cookie: api.admin });
    const activate = () => api.request("POST", `/api/researches/${id}/activate`, { cookie: api.admin, body: {} });
    assert.equal((await activate()).status, 422);
    const patch = () => api.request("PATCH", `/api/researches/${id}`, { cookie: api.admin, body: { title: "t", objective: "o", closesAt: new Date(Date.now() + 3600_000).toISOString(), expertIds: [person.id] } });
    assert.equal((await patch()).status, 200);
    assert.equal((await activate()).status, 200);
    assert.equal((await patch()).status, 409);
  });
});

test("wrong credentials are refused", async () => {
  assert.equal((await api.request("POST", "/api/auth/login", { body: { login: "admin", password: `${PASSWORD}x` } })).status, 401);
});

describe("passwords", () => {
  const attempt = (login, password, ip) => api.request("POST", "/api/auth/login", { body: { login, password }, headers: ip ? { "cf-connecting-ip": ip } : {} });

  test("repeated wrong passwords are throttled per login and address, including parallel ones", async () => {
    const person = await api.expert();
    const parallel = await Promise.all(Array.from({ length: 12 }, () => attempt(person.login, "wrong-password-1", "203.0.113.1")));
    assert.equal(parallel.filter((response) => response.status === 401).length, 5);
    assert.equal(parallel.filter((response) => response.status === 429).length, 7);
    const blocked = await attempt(person.login.toUpperCase(), PASSWORD, "203.0.113.1");
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "900");
    assert.equal((await attempt(person.login, PASSWORD, "203.0.113.2")).status, 200);
  });

  test("a successful sign-in resets the counter", async () => {
    const person = await api.expert();
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 4; i += 1) assert.equal((await attempt(person.login, "wrong-password-1", "203.0.113.3")).status, 401);
      assert.equal((await attempt(person.login, PASSWORD, "203.0.113.3")).status, 200);
    }
  });

  test("changing the password needs the current one and signs out other devices", async () => {
    const person = await api.expert();
    const other = await api.login(person.login);
    const change = (body) => api.request("POST", "/api/auth/password", { cookie: person.cookie, body });
    assert.equal((await change({ currentPassword: "wrong-password-1", newPassword: "another-password-1" })).status, 403);
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: "short" })).status, 422);
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: "another-password-1" })).status, 200);
    assert.equal((await api.request("GET", "/api/auth/me", { cookie: person.cookie })).status, 200);
    assert.equal((await api.request("GET", "/api/auth/me", { cookie: other })).status, 401);
    assert.equal((await attempt(person.login, PASSWORD)).status, 401);
    assert.equal((await attempt(person.login, "another-password-1")).status, 200);
  });

  test("a temporary password set by the administrator must be replaced before anything else", async () => {
    const person = await api.expert();
    const stranger = await api.expert();
    const path = `/api/workspaces/${api.workspaceId}/experts/${person.id}/password`;
    assert.equal((await api.request("POST", path, { cookie: stranger.cookie, body: { password: "temporary-password-1" } })).status, 404);
    assert.equal((await api.request("POST", path, { cookie: api.admin, body: { password: "temporary-password-1" } })).status, 200);
    assert.equal((await api.request("GET", "/api/auth/me", { cookie: person.cookie })).status, 401);
    const cookie = await api.login(person.login, "temporary-password-1");
    const locked = await api.request("GET", "/api/my/assignments", { cookie });
    assert.equal(locked.status, 403);
    assert.equal(locked.data.code, "password_change_required");
    assert.equal((await api.request("POST", "/api/auth/password", { cookie, body: { currentPassword: "temporary-password-1", newPassword: "own-password-123" } })).status, 200);
    assert.equal((await api.request("GET", "/api/my/assignments", { cookie })).status, 200);
  });

  test("the scheduled job keeps recent attempts", async () => {
    const person = await api.expert();
    for (let i = 0; i < 5; i += 1) await attempt(person.login, "wrong-password-1", "203.0.113.4");
    await api.cron();
    assert.equal((await attempt(person.login, PASSWORD, "203.0.113.4")).status, 429);
  });
});

describe("reports and sensitivity", () => {
  test("only the administrator gets sensitivity and the export; experts get the group report after publication", async () => {
    const [first, second, stranger] = [await api.expert(), await api.expert(), await api.expert()];
    const id = await api.research({ experts: [first, second], criteria: ["K1", "K2"] });
    const get = (kind, cookie) => api.request("GET", `/api/researches/${id}/${kind}`, { cookie });
    assert.equal((await get("sensitivity", api.admin)).data.available, false);
    assert.equal((await get("report", api.admin)).status, 409);
    const answer = async (person) => {
      const form = await api.questionnaire(person, id);
      await form.save(form.answers((index, key) => (key.startsWith("pairwise") ? 3 : 1 + (index % 7))));
      assert.equal((await form.submit()).status, 200);
    };
    await answer(first);
    assert.equal((await get("report", first.cookie)).status, 409);
    assert.equal((await get("report", api.admin)).data.run.state, "waiting");
    await answer(second);

    const sensitivity = await get("sensitivity", api.admin);
    assert.equal(sensitivity.status, 200);
    assert.equal(sensitivity.data.expertCount, 2);
    assert.equal(sensitivity.data.factors.length, 2);
    assert.equal((await get("sensitivity", first.cookie)).status, 404);

    const report = await get("report", first.cookie);
    assert.equal(report.status, 200);
    assert.equal(report.data.composition.included, 2);
    const text = JSON.stringify(report.data);
    for (const secret of [first.login, second.login, second.id, "individuals", "answers"]) assert.ok(!text.includes(`"${secret}"`), secret);
    assert.equal((await get("report", stranger.cookie)).status, 404);
    assert.equal((await get("export", first.cookie)).status, 403);
    assert.equal((await get("export", stranger.cookie)).status, 404);

    const exported = await get("export", api.admin);
    assert.equal(exported.status, 200);
    assert.equal(exported.data.answers.length, 2);
    assert.equal(Object.keys(exported.data.answers[0].responses).length, exported.data.questions.length);
    assert.equal(exported.data.individuals.length, 2);
  });
});

describe("public link to results", () => {
  const answerAll = async (person, id) => {
    const form = await api.questionnaire(person, id);
    await form.save(form.answers((index, key) => (key.startsWith("pairwise") ? 3 : 1 + (index % 7))));
    assert.equal((await form.submit()).status, 200);
  };

  test("only the administrator shares a published result; the link shows no experts and can be revoked", async () => {
    const experts = [await api.expert(), await api.expert(), await api.expert()];
    const id = await api.research({ experts, criteria: ["K1", "K2"] });
    const share = (method, cookie) => api.request(method, `/api/researches/${id}/share`, { cookie });
    assert.equal((await share("POST", api.admin)).status, 409);
    for (const person of experts) await answerAll(person, id);
    assert.equal((await share("POST", experts[0].cookie)).status, 403);
    assert.equal((await share("GET", undefined)).status, 401);

    const created = await share("POST", api.admin);
    assert.equal(created.status, 200);
    const { token } = created.data.link;
    assert.equal((await share("POST", api.admin)).data.link.token, token);

    const open = await api.request("GET", `/api/public/results/${token}`);
    assert.equal(open.status, 200);
    assert.equal(open.data.composition.included, 3);
    assert.ok("min" in open.data.result.alternatives[0]);
    const text = JSON.stringify(open.data);
    for (const secret of [...experts.flatMap((item) => [item.login, item.id]), id]) assert.ok(!text.includes(secret), secret);

    assert.equal((await share("DELETE", api.admin)).data.link, null);
    assert.equal((await api.request("GET", `/api/public/results/${token}`)).status, 404);
  });

  test("pictures of the objects reach the results and the public page, small copies when stored", async () => {
    const person = await api.expert();
    const id = await api.research({ experts: [person], images: true });
    await answerAll(person, id);
    const report = (await api.request("GET", `/api/researches/${id}/report`, { cookie: api.admin })).data;
    const [first, second] = report.result.alternatives;
    assert.ok(first.imageUrl && second.imageUrl);
    assert.equal((await api.request("GET", `${first.imageUrl}?size=thumb`, { cookie: api.admin })).headers.get("content-type"), "image/jpeg");
    assert.equal((await api.request("GET", `${second.imageUrl}?size=thumb`, { cookie: api.admin })).headers.get("content-type"), "image/png");
    assert.equal((await api.request("GET", first.imageUrl)).status, 401);

    const { token } = (await api.request("POST", `/api/researches/${id}/share`, { cookie: api.admin })).data.link;
    const open = (await api.request("GET", `/api/public/results/${token}`)).data;
    for (const item of open.result.alternatives) {
      assert.ok(item.imageUrl.startsWith(`/api/public/results/${token}/image/`));
      assert.equal((await api.request("GET", item.imageUrl)).status, 200);
    }
    const other = await api.research({ experts: [person], images: true });
    const foreign = (await api.request("GET", `/api/researches/${other}`, { cookie: api.admin })).data.alternatives[0].id;
    assert.equal((await api.request("GET", `/api/public/results/${token}/image/${foreign}`)).status, 404);
    assert.equal((await api.request("DELETE", `/api/researches/${id}/share`, { cookie: api.admin })).status, 200);
    assert.equal((await api.request("GET", open.result.alternatives[0].imageUrl)).status, 404);
  });

  test("with fewer than three experts the spread is not published; deleting the research drops the link", async () => {
    const person = await api.expert();
    const id = await api.research({ experts: [person] });
    await answerAll(person, id);
    const { token } = (await api.request("POST", `/api/researches/${id}/share`, { cookie: api.admin })).data.link;
    const open = await api.request("GET", `/api/public/results/${token}`);
    assert.equal(open.status, 200);
    assert.ok(!("min" in open.data.result.alternatives[0]));
    assert.equal((await api.request("DELETE", `/api/researches/${id}`, { cookie: api.admin })).status, 200);
    assert.equal((await api.request("GET", `/api/public/results/${token}`)).status, 404);
  });
});
