/* eslint-disable @typescript-eslint/no-require-imports -- Load the TypeScript sources with the installed compiler. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
for (const ext of [".ts", ".tsx"])
  require.extensions[ext] = (m, f) =>
    m._compile(
      ts.transpileModule(fs.readFileSync(f, "utf8"), {
        fileName: f,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      }).outputText,
      f,
    );
const resolve = Module._resolveFilename;
Module._resolveFilename = function (r, ...args) {
  if (r.startsWith("@/")) {
    const base = path.join(__dirname, "..", r.slice(2));
    r = [base + ".ts", base + ".tsx"].find(fs.existsSync) || base;
  }
  return resolve.call(this, r, ...args);
};
const { testDb } = require("./helpers/test-db.cjs");
const { changeEffort, listEfforts, mutation } = require("@/lib/efforts/store");
const { linked, safeLink } = require("@/lib/efforts/types");
const { askChief } = require("@/lib/efforts/chief");
const { saveCapture, listCaptures } = require("@/lib/db/repo/captures");
const { actOnCapture, createCapture } = require("@/lib/capture/service");
const { readWork } = require("@/lib/efforts/read");
const create = (title) => changeEffort({ action: "create", title });
test("only Thunk pages and web links can be pinned", () => {
  for (const link of [
    "javascript:alert(1)",
    "//host/path",
    "/\\host",
    "data:text/html,body",
    "/notes/../api/private",
  ])
    assert.equal(safeLink(link), false);
  assert.ok(safeLink("/notes?note=1"));
  assert.ok(safeLink("https://example.com"));
  assert.equal(
    mutation.safeParse({ action: "answer", id: crypto.randomUUID() }).success,
    false,
  );
});
for (const mode of ["memory", "embedded"])
  test(
    mode + " Efforts keep order, own their checklist and isolate reports",
    async (t) => {
      const db = mode === "embedded" ? await testDb() : null;
      globalThis.__thunkDb = db ? { mode: "ready", db } : { mode: "memory" };
      t.after(async () => {
        delete globalThis.__thunkDb;
        await db?.close();
      });
      const a = await create("Improve routing"),
        b = await create("Social paid promotion");
      assert.equal((await listCaptures(true)).length, 0);
      await changeEffort({ id: b.id, action: "move", direction: "up" });
      assert.deepEqual(
        (await listEfforts()).map((e) => e.id),
        [b.id, a.id],
      );
      const edit = {
        id: a.id,
        action: "edit",
        title: a.title,
        notes: "Ask sales",
        revision: 0,
        checklist: [{ id: crypto.randomUUID(), text: "Review", done: false }],
      };
      await changeEffort(edit);
      await assert.rejects(changeEffort(edit), /changed elsewhere/);
      const make = (effort_id, summary) =>
        saveCapture(
          {
            id: crypto.randomUUID(),
            text: "Find leads",
            summary,
            status: "kept",
            effort_id,
            outputs: [{ label: "Leads", href: "/notes" }],
            created_at: new Date().toISOString(),
          },
          true,
        );
      const first = await make(a.id, "Result one");
      const second = await make(null, "Result two");
      await make(b.id, "Unrelated campaign");
      await changeEffort({ action: "link", id: a.id, relay: second.id });
      await changeEffort({ action: "pin", id: a.id, output: first.outputs[0] });
      const turn = crypto.randomUUID();
      let calls = 0;
      const runner = async (prompt) => {
        calls++;
        assert.match(prompt, /Result one/);
        assert.match(prompt, /Result two/);
        assert.match(prompt, /Ask sales/);
        assert.doesNotMatch(prompt, /Unrelated campaign/);
        return "Two results.\nRELAY: Draft a proposal\nRELAY: Review lead ownership";
      };
      await Promise.all([
        askChief(a.id, turn, "Brief me", runner),
        askChief(a.id, turn, "Brief me", runner),
      ]);
      assert.equal(calls, 1);
      const updated = (await listEfforts())[1];
      assert.equal(updated.conversation.length, 1);
      assert.deepEqual(updated.conversation[0].proposals, [
        "Draft a proposal",
        "Review lead ownership",
      ]);
      assert.equal(updated.checklist[0].done, false);
      assert.equal((await readWork([first]))[0].workers.length, 0);
      await changeEffort({
        action: "link",
        id: a.id,
        relay: second.id,
        remove: true,
      });
      await changeEffort({ action: "state", id: a.id, state: "archived" });
      await assert.rejects(createCapture("Test", a.id), /active Effort/);
      await changeEffort({ action: "state", id: a.id, state: "active" });
      const restored = (await listEfforts())[1];
      const rows = await listCaptures(true);
      assert.equal(rows.length, 3);
      assert.deepEqual(
        linked(restored, rows).map((r) => r.id),
        [first.id],
      );
      assert.equal(restored.pins[0].label, "Leads");
      await actOnCapture(first.id, "reopen");
      assert.equal((await listCaptures())[0].outputs[0].href, "/notes");
      await actOnCapture(first.id, "close");
      assert.equal((await listCaptures()).length, 0);
    },
  );

test("a shared chief returns only the requested worker's artifacts and note dispatches keep their own status", async (t) => {
  const db = await testDb();
  globalThis.__thunkDb = { mode: "ready", db };
  t.after(async () => {
    delete globalThis.__thunkDb;
    await db.close();
  });
  const { insertProject } = require("@/lib/db/repo/projects");
  const { insertWorkspace } = require("@/lib/db/repo/workspaces");
  const { insertTask } = require("@/lib/db/repo/tasks");
  const { upsertSession } = require("@/lib/db/repo/sessions");
  const { insertDocument } = require("@/lib/db/repo/documents");
  const { rememberRelayTask } = require("@/lib/db/repo/worker-state");
  const { insertPlan } = require("@/lib/db/repo/delegation-plans");
  const { history } = require("@/lib/efforts/history");
  const project = await insertProject({
    name: "Routing",
    slug: "routing",
    dataKey: "routing",
  });
  const projectId = project.id;
  const ws = await insertWorkspace({
    name: "Routing",
    projectId,
    slug: "routing",
    cwd: __dirname,
    branch: "audit",
  });
  const workspaceId = ws.id;
  const now = new Date().toISOString();
  const chiefSessionId = crypto.randomUUID();
  async function session(id, origin) {
    await upsertSession({
      id,
      workspaceId,
      title: "Test",
      cwd: __dirname,
      model: "claude-sonnet-5-5",
      permissionMode: "default",
      status: "idle",
      createdAt: now,
      origin,
    });
  }
  await session(chiefSessionId, { kind: "chief" });
  const relays = [];
  for (const text of ["Audit routing", "Other request"]) {
    const id = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const row = await saveCapture(
      {
        id,
        text,
        project_id: projectId,
        session_id: chiefSessionId,
        status: "kept",
        created_at: now,
      },
      true,
    );
    const task = await insertTask({ projectId, workspaceId, title: text });
    await rememberRelayTask(projectId, id, task.id, text);
    await session(sessionId, {
      kind: "worker",
      taskId: task.id,
      relayId: id,
      chiefSessionId,
    });
    await insertDocument({
      id: crypto.randomUUID(),
      sessionId,
      version: 1,
      kind: "response",
      markdown: "# " + text,
    });
    relays.push(row);
  }
  const [first] = await readWork(relays);
  assert.deepEqual(
    first.documents.map((d) => d.label),
    ["Audit routing"],
  );
  assert.equal(first.workers.length, 1);
  assert.equal(first.workers[0].name, "Routing");
  assert.equal(first.tasks[0].title, "Audit routing");
  const planId = crypto.randomUUID();
  await insertPlan(projectId, {
    id: planId,
    noteId: "audit",
    summary: "Plan from a note",
    status: "pending",
    tasks: [],
    taskIds: {},
    createdAt: now,
    decidedAt: null,
    note: null,
    chiefSessionId,
  });
  const rows = await history();
  assert.equal(
    rows.find((r) => r.id === "plan-" + planId).noteDispatch,
    "Delegation plan · pending",
  );
  assert.equal((await listCaptures()).length, 0);
});

test("the overview distinguishes running requests, filed steps and decisions", () => {
  const { overview, suggestions } = require("@/lib/efforts/types");
  const result = overview([
    { id: "r", status: "working" },
    { id: "d", status: "ready", next_step: "Check with Sales" },
    {
      id: "k",
      status: "kept",
      next_step: "Do not approve",
      summary: "Audit available",
    },
  ]);
  assert.equal(result.running, 1);
  assert.deepEqual(result.decisions, [{ id: "d", reason: "Check with Sales" }]);
  assert.equal(result.update.text, "Audit available");
  const effort = { title: "Improve routing", relays: [], hidden: ["ignored"] };
  assert.deepEqual(
    suggestions(effort, [
      { id: "match", text: "improve sales routing" },
      { id: "other", text: "social campaign" },
      { id: "ignored", text: "improve routing" },
    ]).map((r) => r.id),
    ["match"],
  );
});
