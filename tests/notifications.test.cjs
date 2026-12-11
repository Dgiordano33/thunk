/* eslint-disable @typescript-eslint/no-require-imports -- Exercise server TypeScript through the installed compiler. */
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const ts = require("typescript");
const Module = require("node:module");
process.env.SUPABASE_URL = "";
process.env.SUPABASE_SERVICE_ROLE_KEY = "";
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) request = path.join(__dirname, "..", `${request.slice(2)}.ts`);
  return resolve.call(this, request, ...rest);
};
const repo = require("../lib/db/repo/notifications.ts");
const service = require("../lib/notifications/service.ts");
const { subscribeNotifications } = require("../lib/notifications/events.ts");
const { sessionNotification } = require("../lib/notifications/session.ts");
const { sessionIsStuck } = require("../lib/notifications/stuck.ts");
const { deliveryNotifications } = require("../lib/notifications/delivery.ts");
const { notificationTools } = require("../lib/notifications/tools.ts");
const base = { projectId: "project", kind: "permission", urgency: "action", subjectKey: "session:a:req:1", title: "Allow?", href: "/w/w/s/a", sessionId: "a" };
beforeEach(() => { globalThis.__thunkMemNotifications.clear(); globalThis.__thunkPendingChecks.clear(); });

test("concurrent upserts share a row and emit opened only once", async () => {
  const events = []; const off = subscribeNotifications((e) => events.push(e));
  const rows = await Promise.all(Array.from({ length: 10 }, () => service.notify(base)));
  off();
  assert.equal(new Set(rows.map((n) => n.id)).size, 1);
  assert.equal(events.filter((e) => e.kind === "opened").length, 1);
  assert.equal((await repo.countOpen()).action, 1);
  await service.resolveBySubject(base.subjectKey);
  assert.equal((await repo.countOpen()).total, 0);
  assert.equal((await repo.listNotifications({ status: "all" }))[0].status, "resolved");
});
test("reading info resolves it without resolving an action of the same kind", async () => {
  const a = await service.notify({ ...base, kind: "agent_request" });
  const b = await service.notify({ ...base, kind: "agent_request", urgency: "info", subjectKey: "info" });
  await service.markRead([a.id, b.id]);
  const rows = await repo.listNotifications({ status: "all" });
  assert.equal(rows.find((n) => n.id === a.id).status, "open");
  assert.equal(rows.find((n) => n.id === b.id).status, "resolved");
  assert.ok(rows.every((n) => n.readAt));
  await service.dismiss(a.id);
  assert.equal((await repo.countOpen()).total, 0);
});
test("project counts, scoped dismissal, history and bounded memory fallback", async () => {
  await service.notify(base);
  await service.notify({ ...base, projectId: "other", subjectKey: "other" });
  assert.deepEqual((await repo.countOpen()).byProject, { project: 1, other: 1 });
  await service.dismissAll("project");
  assert.equal((await repo.listNotifications())[0].projectId, "other");
  for (let i = 0; i < 510; i++) await repo.openNotification({ ...base, subjectKey: `row:${i}` });
  assert.equal((await repo.listNotifications({ status: "all", limit: 500 })).length, 500);
  assert.equal(globalThis.__thunkMemNotifications.size, 500);
});
test("session requests have usable actions, resolve on answer, and close clears pending requests", async () => {
  const live = { id: "a", meta: { projectId: "project", workspaceId: "w", status: "running", createdAt: new Date(0).toISOString() }, events: [] };
  await sessionNotification(live, { type: "permission_request", requestId: "1", toolName: "Bash", input: { command: "pwd" } });
  const row = (await repo.listNotifications())[0];
  assert.equal(row.actions[0].path, "/api/sessions/a/permission");
  assert.deepEqual(row.actions[0].body, { requestId: "1", decision: "allow" });
  assert.deepEqual(row.actions.map((x) => x.label), ["Allow", "Deny"], "no suggestions, so nothing to allow for the session");
  await sessionNotification(live, { type: "permission_request", requestId: "1b", toolName: "Bash", input: { command: "npm test" }, suggestions: [{ type: "addRules" }] });
  const scoped = (await repo.listNotifications()).find((n) => n.subjectKey === "session:a:req:1b");
  assert.deepEqual(scoped.actions.map((x) => [x.label, x.body.decision]), [["Allow", "allow"], ["Allow for this session", "allow_always"], ["Deny", "deny"]]);
  await sessionNotification(live, { type: "permission_request", requestId: "1c", toolName: "Read", input: { file_path: "/tmp/before/image.png" }, readFolder: "/tmp/before" });
  const read = (await repo.listNotifications()).find((n) => n.subjectKey === "session:a:req:1c");
  assert.deepEqual(read.actions.at(-1), {
    label: "Always allow folder reads…",
    method: "POST",
    path: "/api/sessions/a/permission",
    body: { requestId: "1c", decision: "allow_read_folder", readFolder: "/tmp/before" },
    confirmReadFolder: "/tmp/before",
  });
  await sessionNotification(live, { type: "permission_resolved", requestId: "1c" });
  await sessionNotification(live, { type: "permission_resolved", requestId: "1b" });
  await sessionNotification(live, { type: "permission_resolved", requestId: "1" });
  assert.equal((await repo.countOpen()).action, 0);
  await sessionNotification(live, { type: "ask_question", requestId: "2", questions: [{ question: "Which?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] }] });
  assert.equal((await repo.listNotifications())[0].actions.length, 2);
  await sessionNotification(live, { type: "status", state: "closed" });
  assert.equal((await repo.countOpen()).action, 0);
  live.meta.origin = { kind: "routine" };
  await sessionNotification(live, { type: "result", seq: 4, isError: false });
  assert.equal((await repo.countOpen()).total, 0);
  assert.equal(sessionIsStuck(live, 600001), true);
  live.events.push({ ts: 600000 });
  assert.equal(sessionIsStuck(live, 600001), false);
  live.meta.status = "awaiting";
  assert.equal(sessionIsStuck(live, 9999999), false);
});
test("delivery is project scoped, detects stuck CI once, and clears requests on merge", async () => {
  const snapshot = { id: "pr", state: "OPEN", pr: { number: 1, title: "Fix", url: "https://github.com/a/b/pull/1", head: "a" }, checks: [{ state: "pending" }], requests: [] };
  const previous = { seq: 0, events: [] };
  await deliveryNotifications("p", previous, previous, [snapshot], 0);
  await deliveryNotifications("p", previous, previous, [snapshot], 1800001);
  let rows = await repo.listNotifications(); assert.equal(rows[0].kind, "ci_stuck");
  await service.dismiss(rows[0].id);
  await deliveryNotifications("p", previous, previous, [snapshot], 1900000);
  assert.equal((await repo.countOpen()).total, 0);
  const failed = { seq: 1, events: [{ seq: 1, id: "f", type: "ci_failed", pr: snapshot.pr }] };
  await deliveryNotifications("p", previous, failed, [{ ...snapshot, checks: [{ state: "fail" }] }]);
  await deliveryNotifications("q", previous, failed, [{ ...snapshot, checks: [{ state: "fail" }] }]);
  assert.equal((await repo.countOpen()).action, 2);
  const merged = { seq: 2, events: [{ seq: 2, id: "m", type: "pr_merged", pr: snapshot.pr }] };
  await deliveryNotifications("p", failed, merged, [{ ...snapshot, state: "MERGED" }]);
  rows = await repo.listNotifications();
  assert.equal(rows.filter((n) => n.kind === "ci_failed").length, 1);
  assert.equal(rows.find((n) => n.kind === "pr_merged").urgency, "info");
});
test("a merged pull request resolves the review card for the work on its branch only", async () => {
  require("../lib/db/repo/workspaces.ts");
  const ws = globalThis.__thunkMemWorkspacesV2;
  const now = new Date().toISOString();
  const workspace = (name) => ({ id: `w-${name}`, projectId: "p", name, slug: name, cwd: `/${name}`, branch: name, repos: [], status: "active", visibility: "project", createdAt: now, updatedAt: now });
  ws.set("w-topic", workspace("topic")); ws.set("w-other", workspace("other"));
  const card = (workspaceId) => service.notify({ ...base, projectId: "p", kind: "review_ready", workspaceId, sessionId: `s-${workspaceId}`, subjectKey: `worker:s-${workspaceId}:report:1`, title: "Worker · Fix · Work completed" });
  const topic = await card("w-topic"), other = await card("w-other");
  const pr = { number: 9, title: "Topic", url: "https://github.com/a/b/pull/9", head: "x" };
  await deliveryNotifications("p", { seq: 0, events: [] }, { seq: 1, events: [{ seq: 1, id: "m", type: "pr_merged", branch: "topic", pr }] }, []);
  const rows = await repo.listNotifications({ status: "all" });
  assert.equal(rows.find((n) => n.id === topic.id).status, "resolved");
  assert.equal(rows.find((n) => n.id === other.id).status, "open");
  ws.delete("w-topic"); ws.delete("w-other");
});
test("notify tool validates untrusted input and binds scope to the calling session", async () => {
  const tool = notificationTools({ projectId: "p", workspaceId: "w", sessionId: "s" })[0];
  assert.equal((await tool.handler({ title: "" })).isError, true);
  assert.equal((await tool.handler({ title: "Hi", projectId: "other" })).isError, true);
  assert.equal((await tool.handler({ title: "Need help" })).isError, false);
  const row = (await repo.listNotifications())[0];
  assert.equal(row.projectId, "p"); assert.equal(row.urgency, "action");
});
test("pagination does not lose rows with identical timestamps", async () => {
  for (let i = 0; i < 7; i++) {
    const { row } = await repo.openNotification({ ...base, subjectKey: `page:${i}` });
    globalThis.__thunkMemNotifications.set(row.id, { ...row, createdAt: "2026-11-08T00:00:00.000Z" });
  }
  const seen = [];
  let before, beforeId;
  for (;;) {
    const page = await repo.listNotifications({ limit: 2, before, beforeId });
    if (!page.length) break;
    seen.push(...page.map((n) => n.id));
    before = page.at(-1).createdAt; beforeId = page.at(-1).id;
  }
  assert.equal(new Set(seen).size, 7);
  assert.equal(seen.length, 7);
});
test("installed producers detect silence, clear on new activity, and observe setup failures once", async () => {
  const live = { id: "live", meta: { projectId: "p", workspaceId: "w", status: "running", createdAt: new Date(0).toISOString() }, events: [{ ts: 0 }] };
  let subscriber, tick;
  const originalLoad = Module._load;
  const originalInterval = globalThis.setInterval;
  const registry = { listLiveSessions: () => [live], onSessionCreated: () => {}, subscribe: (_live, fn) => { subscriber = fn; } };
  Module._load = function (request, ...rest) { return request === "@/lib/agent" ? registry : originalLoad.call(this, request, ...rest); };
  globalThis.setInterval = (fn) => { tick = fn; return { unref() {} }; };
  try {
    const { ensureNotificationProducers } = require("../lib/notifications/producers.ts");
    ensureNotificationProducers(); ensureNotificationProducers();
  } finally { Module._load = originalLoad; globalThis.setInterval = originalInterval; }
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();
  tick(); await flush();
  assert.equal((await repo.listNotifications())[0].kind, "session_stuck");
  subscriber({ type: "text_delta", ts: Date.now() }); await flush();
  assert.equal((await repo.countOpen()).total, 0);
  const { projectEvents } = require("../lib/projects/events.ts");
  projectEvents().emit("setup_failed", { projectId: "p", workspaceId: "w", exitCode: 1, tail: "Setup failed" });
  await flush();
  const rows = await repo.listNotifications();
  assert.equal(rows.length, 1); assert.equal(rows[0].kind, "script_failed");
  assert.match(rows[0].title, /Setup/);
});

test("delivery batches reconciliation, preserves project scope, and emits every resolved row", async (t) => {
  const history = { seq: 0, events: [] };
  const snapshots = Array.from({ length: 50 }, (_, number) => ({
    id: `pr-${number}`, state: "CLOSED", pr: { number, title: "Done", url: "/", head: "a" }, checks: [], requests: [],
  }));
  for (const s of snapshots) for (const suffix of ["ci", "stuck", "review"])
    await service.notify({ ...base, projectId: "p", subjectKey: `project:p:pr:${s.pr.number}:${suffix}` });
  await service.notify({ ...base, projectId: "q", subjectKey: "project:q:pr:0:ci" });
  const calls = [];
  const original = service.resolveWhere;
  t.mock.method(service, "resolveWhere", (match) => { calls.push(match); return original(match); });
  const events = [];
  const off = subscribeNotifications((event) => events.push(event));
  t.after(off);
  await deliveryNotifications("p", history, history, snapshots);
  assert.deepEqual(calls.map((call) => call.subjectKeys.length), [100, 50]);
  assert.ok(calls.every((call) => call.projectId === "p"));
  assert.equal(events.length, 150);
  assert.ok(events.every((event) => event.kind === "updated" && event.notification.status === "resolved"));
  assert.deepEqual((await repo.listNotifications()).map((n) => n.projectId), ["q"]);
  assert.deepEqual(await service.resolveWhere({ projectId: "p", subjectKeys: ["project:q:pr:0:ci"] }), []);
  assert.deepEqual(await service.resolveWhere({ projectId: "q", subjectKeys: [] }), []);

  calls.length = 0;
  events.length = 0;
  // Reconcile again so a stale notification from another process is still cleared.
  await service.notify({ ...base, projectId: "p", subjectKey: "project:p:pr:0:ci" });
  events.length = 0;
  await deliveryNotifications("p", history, history, snapshots);
  assert.equal(calls.length, 2);
  assert.equal(events.length, 1);
  calls.length = 0;
  await deliveryNotifications("p", history, history, []);
  assert.equal(calls.length, 0);
});

test("delivery batch errors propagate and reconciliation can be retried", async (t) => {
  const history = { seq: 0, events: [] };
  const snapshot = { id: "pr", state: "CLOSED", pr: { number: 1, head: "a" }, checks: [], requests: [] };
  await service.notify({ ...base, projectId: "p", subjectKey: "project:p:pr:1:ci" });
  const original = service.resolveWhere;
  const mocked = t.mock.method(service, "resolveWhere", async () => { throw new Error("offline"); });
  await assert.rejects(deliveryNotifications("p", history, history, [snapshot]), /offline/);
  mocked.mock.restore();
  assert.equal((await repo.countOpen()).total, 1);
  await deliveryNotifications("p", history, history, [snapshot]);
  assert.equal((await repo.countOpen()).total, 0);
  assert.equal(service.resolveWhere, original);
});

test("bulk dismissal by id can be undone unless a newer row claims the subject", async () => {
  const a = await service.notify(base);
  const b = await service.notify({ ...base, subjectKey: "session:a:req:2" });
  const c = await service.notify({ ...base, subjectKey: "session:a:req:3" });
  assert.equal((await service.dismissMany([a.id, b.id])).length, 2);
  assert.equal((await repo.countOpen()).total, 1);
  await service.notify(base); // A newer request reopens a's subject before the undo.
  const restored = await service.restore([a.id, b.id, c.id]);
  assert.deepEqual(restored.map((n) => n.id), [b.id]);
  assert.equal((await repo.countOpen()).total, 3);
});

test("database reconciliation resolves exactly the scoped subjects in one statement and surfaces failures", async (t) => {
  const { testDb } = require("./helpers/test-db.cjs");
  const db = await testDb();
  t.after(() => db.close());
  const [p] = await db.query("insert into projects (name, data_key, slug) values ('P', 'p', 'p') returning id");
  const [q] = await db.query("insert into projects (name, data_key, slug) values ('Q', 'q', 'q') returning id");
  const statements = [];
  const client = { kind: "pglite", query: (sql, params) => { statements.push(sql); return db.query(sql, params); } };
  t.mock.method(require("../lib/db/server.ts"), "db", () => client);
  for (const key of ["pr:1:ci", "pr:2:ci", "pr:3:ci"]) await repo.openNotification({ ...base, projectId: p.id, subjectKey: key, sessionId: undefined, actions: [{ label: "Open", href: "/x" }] });
  await repo.openNotification({ ...base, projectId: q.id, subjectKey: "q:pr:1:ci", sessionId: undefined });
  statements.length = 0;
  const resolved = await repo.resolveWhere({ projectId: p.id, subjectKeys: ["pr:1:ci", "pr:2:ci"] });
  assert.equal(statements.length, 1);
  assert.match(statements[0], /^update "notifications"/);
  assert.deepEqual(resolved.map((n) => n.subjectKey).sort(), ["pr:1:ci", "pr:2:ci"]);
  assert.ok(resolved.every((n) => n.status === "resolved" && n.resolvedAt));
  assert.deepEqual(resolved[0].actions, [{ label: "Open", href: "/x" }]);
  const open = await repo.listNotifications();
  assert.deepEqual(open.map((n) => n.subjectKey).sort(), ["pr:3:ci", "q:pr:1:ci"]);
  assert.deepEqual(await repo.resolveWhere({ projectId: p.id, subjectKeys: ["pr:1:ci"] }), []);
  t.mock.method(require("../lib/db/server.ts"), "db", () => ({ kind: "pglite", query: async () => { throw new Error("offline"); } }));
  await assert.rejects(repo.resolveWhere({ projectId: p.id, subjectKeys: ["pr:1:ci"] }), { message: "offline" });
});

test("database undo reopens dismissed rows without colliding with a newer open row", async (t) => {
  const { testDb } = require("./helpers/test-db.cjs");
  const db = await testDb();
  const server = require("../lib/db/server.ts");
  const mocked = t.mock.method(server, "db", () => ({ kind: "pglite", query: (sql, params) => db.query(sql, params) }));
  t.after(() => { mocked.mock.restore(); return db.close(); });
  const [p] = await db.query("insert into projects (name, data_key, slug) values ('R', 'r', 'r') returning id");
  const row = (key) => repo.openNotification({ ...base, projectId: p.id, subjectKey: key, sessionId: undefined }).then((r) => r.row);
  const a = await row("r:1"); const b = await row("r:2");
  assert.equal((await repo.dismissMany([a.id, b.id])).length, 2);
  await row("r:1");
  const restored = await repo.restore([a.id, b.id]);
  assert.deepEqual(restored.map((n) => n.id), [b.id]);
  assert.equal(restored[0].status, "open"); assert.equal(restored[0].resolvedAt, null);
  assert.deepEqual((await repo.listNotifications()).map((n) => n.subjectKey).sort(), ["r:1", "r:2"]);
});


test("a persisted request group keeps distinct approvals and reading an answer does not close it", async (t) => {
  const { testDb } = require("./helpers/test-db.cjs");
  const db = await testDb();
  const mocked=t.mock.method(require("../lib/db/server.ts"),"db",()=>db);
  t.after(()=>{mocked.mock.restore();return db.close();});
  const [p]=await db.query("insert into projects (name,data_key,slug) values ('Request','request','request') returning id");
  const group={...base,projectId:p.id,sessionId:undefined,requestKey:'capture:one'};
  const a=(await repo.openNotification({...group,subjectKey:'permission:push',kind:'permission'})).row;
  const b=(await repo.openNotification({...group,subjectKey:'permission:merge',kind:'permission'})).row;
  assert.notEqual(a.id,b.id);assert.equal(a.requestKey,b.requestKey);
  await repo.resolveBySubject(a.subjectKey);
  assert.equal((await repo.getNotification(b.id)).status,'open');
  const answer=(await repo.openNotification({...group,subjectKey:'capture:one',kind:'capture_ready',urgency:'info'})).row;
  await repo.markRead([answer.id]);
  assert.equal((await repo.getNotification(answer.id)).status,'open');
  assert.ok((await repo.getNotification(answer.id)).readAt);
});

test("the database saves and revokes read approvals per project", async (t) => {
  const { testDb } = require("./helpers/test-db.cjs");
  const { approveReadFolder, listApprovedReadFolders, revokeReadFolder } = require("../lib/db/repo/projects.ts");
  const db = await testDb();
  const mocked = t.mock.method(require("../lib/db/server.ts"), "db", () => db);
  t.after(() => { mocked.mock.restore(); return db.close(); });
  const [first, other] = await db.query("insert into projects (name, data_key, slug) values ('First', 'first', 'first'), ('Other', 'other', 'other') returning id");
  const folder = "/tmp/before";
  await Promise.all([approveReadFolder(first.id, folder), approveReadFolder(first.id, folder), approveReadFolder(first.id, "/tmp/after")]);
  assert.deepEqual((await listApprovedReadFolders(first.id)).sort(), ["/tmp/after", folder]);
  assert.deepEqual(await listApprovedReadFolders(other.id), []);
  assert.deepEqual(await revokeReadFolder(first.id, folder), ["/tmp/after"]);
  assert.deepEqual(await listApprovedReadFolders(first.id), ["/tmp/after"]);
});
