/* eslint-disable @typescript-eslint/no-require-imports -- Compile server modules with the installed TypeScript compiler. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const { EventEmitter } = require("node:events");
const ts = require("typescript");
const Module = require("node:module");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) request = path.join(__dirname, "..", `${request.slice(2)}.ts`);
  return resolve.call(this, request, ...rest);
};

const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "thunk-opencode-"));
const dir = (name) => path.join(root, name);

// --- module mocks -------------------------------------------------------------------------------
const recorded = [];
const registry = {
  emit: (live, body) => { live.events.push(body); recorded.push(body); },
  setState: (live, state) => { live.meta.status = state; live.events.push({ type: "status", state }); },
};
/** Per-origin tool sets standing in for lib/agent/session-tools.ts. */
const called = [];
const fakeTool = (name) => ({ name, description: `${name} tool`, schema: {}, handler: async (input) => { called.push({ name, input }); return { content: [{ type: "text", text: `${name} ran` }] }; } });
const sessionToolsMock = { sessionTools: (live) => live.meta.origin?.kind === "chief" ? [fakeTool("delegate"), fakeTool("notify")] : [fakeTool("notify")] };
let fakeServer;
class FakeApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
const mocks = {
  "server-only": {},
  "@/lib/board/tools": { canvasPrompt: "", hasCanvasTools: () => false },
  "@/lib/context/record": { recordContextItems: async () => {}, recordToolUse: () => {}, watchContextReads: () => {} },
  "@/lib/db/repo/context-items": { removedContextKeys: async () => new Set() },
  "@/lib/integrations/config": { integrationsFile: () => dir("config/integrations.json") },
  "@/lib/notes/prompt": { loadSessionNotes: async () => ({ projectDir: dir("notes"), workspaceDir: dir("ws-notes"), repos: [] }) },
  "@/lib/projects/memory": { readMemory: async () => "" },
  "@/lib/projects/paths": {
    projectConfigDir: () => dir("project-config"), projectInstructionsFile: () => dir("project-config/INSTRUCTIONS.md"),
    projectMemoryDir: () => dir("memory"), projectMemoryFile: () => dir("memory/MEMORY.md"),
    sharedConfigDir: () => dir("config"), workspaceMemoryDir: () => dir("ws-memory"), workspaceMemoryFile: () => dir("ws-memory/MEMORY.md"),
  },
  "@/lib/projects/repos-prompt": { otherRepoDirectories: () => [] },
  "@/lib/routines/prompt": { routineSystemPrompt: () => "" },
  "@/lib/tasks/service": { tasksForWorkspace: async () => ({ workspace: [], project: [] }) },
  "@/lib/vault/dir": { vaultDirOf: () => ({ dir: dir("vault") }) },
  "@/lib/vault/store": { listItems: async () => [] },
  "@/lib/home/prompt": { TOP_CHIEF_PROMPT: "" },
  "@/lib/setup/limits": { readLimits: () => ({}) },
};
const load = Module._load;
Module._load = function (request, parent, ...rest) {
  if (mocks[request]) return mocks[request];
  const from = parent?.filename ?? "";
  if (["./session-registry", "../session-registry"].includes(request)) return registry;
  if (request === "../session-tools") return sessionToolsMock;
  if (request === "../options") return { DOCUMENT_PROMPT: "DOC", hierarchyPrompt: () => ({ text: "HIER", items: [] }), sessionContextDirs: () => ({ notes: [dir("notes")], memory: [{ dir: dir("memory") }], vault: dir("vault") }), sessionTasks: () => [] };
  if (request === "./server" && from.endsWith("/opencode/driver.ts")) return {
    opencodeServer: async () => fakeServer,
    opencodeDir: () => dir("opencode"),
    OpencodeApiError: FakeApiError,
  };
  if (request === "./mcp" && from.endsWith("/opencode/driver.ts")) return { MCP_SERVER_NAME: "thunk", registerMcpSession: () => () => {}, sessionToolNames: (live) => sessionToolsMock.sessionTools(live).map((t) => t.name) };
  return load.call(this, request, parent, ...rest);
};

const { providerOf, permissionModesFor } = require("../lib/agent/types.ts");
const { sessionRules, decide } = require("../lib/agent/opencode/permissions.ts");
const { splitOpenModel } = require("../lib/agent/opencode/providers.ts");

// --- routing ------------------------------------------------------------------------------------
test("model ids route to Claude, Codex or OpenCode", () => {
  assert.equal(providerOf("claude-sonnet-5-5"), "claude");
  assert.equal(providerOf("opus"), "claude");
  assert.equal(providerOf(undefined), "claude");
  assert.equal(providerOf("gpt-5.5-codex"), "codex");
  assert.equal(providerOf("deepseek/deepseek-flash"), "opencode");
  // A Claude model served through an OpenCode provider is still an OpenCode session.
  assert.equal(providerOf("openrouter/anthropic/claude-sonnet-5.5"), "opencode");
  assert.deepEqual(splitOpenModel("openrouter/anthropic/claude-sonnet-5.5"), { providerID: "openrouter", id: "anthropic/claude-sonnet-5.5" });
  assert.ok(!permissionModesFor("opencode").includes("plan"));
  assert.ok(permissionModesFor("claude").includes("plan"));
});

// --- permission rules ---------------------------------------------------------------------------
const policy = { mode: "default", readOnly: false, cwd: "/repo/wt", writableDirs: ["/data/memory"], readableDirs: ["/data/notes", "/data/vault"], protectedDirs: ["/data/vault", "/data/config"], hiddenDirs: ["/data/opencode"] };

test("session rules are an allowlist with only this session's Thunk tools", () => {
  const rules = sessionRules({ mode: "default", readOnly: false, noShell: false, thunkTools: ["notify"], denyRead: ["*integrations.json"] });
  assert.deepEqual(rules[0], { action: "*", resource: "*", effect: "deny" });
  assert.ok(rules.some((r) => r.action === "thunk_notify" && r.effect === "allow"));
  assert.ok(!rules.some((r) => r.action === "thunk_delegate"));
  assert.equal(rules.find((r) => r.action === "edit").effect, "ask");
  assert.equal(rules.find((r) => r.action === "shell").effect, "ask");
  assert.deepEqual(rules.at(-1), { action: "read", resource: "*integrations.json", effect: "deny" });
  assert.equal(sessionRules({ mode: "bypassPermissions", readOnly: false, noShell: false, thunkTools: [], denyRead: [] }).find((r) => r.action === "shell").effect, "allow");
  const ro = sessionRules({ mode: "bypassPermissions", readOnly: true, noShell: false, thunkTools: [], denyRead: [] });
  assert.ok(!ro.some((r) => r.action === "edit"), "read-only sessions have no edit tool at all");
  assert.equal(ro.find((r) => r.action === "shell").effect, "ask");
  assert.ok(!sessionRules({ mode: "default", readOnly: true, noShell: true, thunkTools: [], denyRead: [] }).some((r) => r.action === "shell"));
});

test("edits: Thunk's directories are off limits, data dirs are free, acceptEdits stays in the worktree", () => {
  assert.equal(decide({ ...policy, action: "edit", resources: ["src/a.ts"] }).kind, "ask");
  assert.equal(decide({ ...policy, mode: "acceptEdits", action: "edit", resources: ["src/a.ts"] }).kind, "allow");
  assert.equal(decide({ ...policy, mode: "acceptEdits", action: "edit", resources: ["/elsewhere/wt"] }).kind, "ask", "OpenCode's worktree_remove asks for edit on another directory");
  assert.equal(decide({ ...policy, action: "edit", resources: ["/data/memory/MEMORY.md"] }).kind, "allow");
  assert.equal(decide({ ...policy, mode: "bypassPermissions", action: "edit", resources: ["/data/vault/x.md"] }).kind, "reject");
  assert.equal(decide({ ...policy, mode: "bypassPermissions", action: "edit", resources: ["/data/opencode/config/opencode.json"] }).kind, "reject");
  assert.equal(decide({ ...policy, readOnly: true, action: "edit", resources: ["src/a.ts"] }).kind, "reject");
});

test("shell: read-only sessions are answered without a card", () => {
  assert.equal(decide({ ...policy, action: "shell", resources: ["npm test"] }).kind, "ask");
  assert.equal(decide({ ...policy, readOnly: true, action: "shell", resources: ["git status", "ls -la"] }).kind, "allow");
  const no = decide({ ...policy, readOnly: true, action: "shell", resources: ["ls", "echo x > b.txt"] });
  assert.equal(no.kind, "reject");
  assert.match(no.message, /redirection/);
});

test("other directories: context dirs open, OpenCode's state hidden, the rest asks", () => {
  assert.equal(decide({ ...policy, action: "external_directory", resources: ["/data/notes/*"] }).kind, "allow");
  assert.equal(decide({ ...policy, readOnly: true, action: "external_directory", resources: ["/data/vault/*"] }).kind, "allow");
  assert.equal(decide({ ...policy, mode: "bypassPermissions", action: "external_directory", resources: ["/data/opencode/*"] }).kind, "reject");
  assert.equal(decide({ ...policy, action: "external_directory", resources: ["/tmp/*"] }).kind, "ask");
  assert.equal(decide({ ...policy, readOnly: true, action: "external_directory", resources: ["/tmp/*"] }).kind, "reject");
  assert.equal(decide({ ...policy, mode: "bypassPermissions", action: "external_directory", resources: ["/tmp/*"] }).kind, "allow");
});

// --- MCP endpoint -------------------------------------------------------------------------------
test("MCP endpoint: bearer token, catalog, and calls scoped to the calling session", async () => {
  const { mcpEndpoint, registerMcpSession } = require("../lib/agent/opencode/mcp.ts");
  const ep = await mcpEndpoint();
  const post = (body, token = ep.token) => fetch(ep.url, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, null)).status, 401);
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "x".repeat(64))).status, 401);
  assert.equal((await fetch(ep.url, { headers: { authorization: `Bearer ${ep.token}` } })).status, 405);
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const init = await (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } })).json();
  assert.equal(init.result.protocolVersion, "2025-11-25");
  const list = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ["delegate", "notify"], "the catalog is the union of every session kind");
  assert.equal(list.result.tools[0].inputSchema.type, "object");

  const call = (sessionID, name) => post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: { a: 1 }, _meta: { "ai.opencode/sessionID": sessionID } } }).then((r) => r.json());
  assert.equal((await call("ses_unknown", "notify")).result.isError, true);
  const worker = { id: "w", meta: { origin: { kind: "worker" } } };
  const unregister = registerMcpSession("ses_worker", worker);
  const denied = await call("ses_worker", "delegate");
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /not available/);
  const ok = await call("ses_worker", "notify");
  assert.equal(ok.result.isError, false);
  assert.equal(ok.result.content[0].text, "notify ran");
  assert.deepEqual(called.at(-1), { name: "notify", input: { a: 1 } });
  unregister();
  assert.equal((await call("ses_worker", "notify")).result.isError, true);
  ep.server.close();
});

// --- event stream -------------------------------------------------------------------------------
test("server event stream: auth, per-session dispatch, reconnect notice", async () => {
  const { OpencodeServer } = require("../lib/agent/opencode/server.ts");
  const streams = [];
  const srv = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, "Basic secret");
    if (req.url === "/api/info") return res.end(JSON.stringify({ version: "test" }));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`);
    streams.push(res);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const proc = Object.assign(new EventEmitter(), { kill() { this.emit("exit", null, "SIGTERM"); } });
  const server = new OpencodeServer(`http://127.0.0.1:${srv.address().port}`, "Basic secret", proc, "hash", []);
  assert.deepEqual(await server.api("GET", "/api/info"), { version: "test" });
  const seen = { a: [], b: [], reconnects: 0, exit: null };
  server.subscribe("a", { onEvent: (e) => seen.a.push(e.type), onReconnect: () => seen.reconnects++, onExit: (e) => { seen.exit = e; } });
  server.subscribe("b", { onEvent: (e) => seen.b.push(e.type), onReconnect: () => {}, onExit: () => {} });
  void server.pump();
  const until = async (pred) => { for (let i = 0; i < 100 && !pred(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(pred()); };
  await until(() => streams.length === 1);
  streams[0].write(`data: ${JSON.stringify({ type: "session.text.delta", data: { sessionID: "a" } })}\n\n: heartbeat\n\n`);
  streams[0].write(`data: ${JSON.stringify({ type: "session.idle", data: { sessionID: "b" } })}\n\n`);
  await until(() => seen.a.length === 1 && seen.b.length === 1);
  streams[0].destroy();
  await until(() => streams.length === 2 && seen.reconnects === 1);
  proc.kill();
  await until(() => seen.exit);
  assert.match(seen.exit.message, /exited/);
  srv.close();
  for (const s of streams) s.destroy();
});

// --- driver -------------------------------------------------------------------------------------
function makeFakeServer(messages = []) {
  const calls = [];
  const listeners = new Map();
  return {
    calls, listeners, messages, info: { time: { busy: 1, idle: 0 } },
    async api(method, route, body) {
      calls.push({ method, route, body });
      if (method === "POST" && route === "/api/session") return { data: { id: "ses_1" } };
      if (method === "GET" && route === "/api/session/ses_1/message") return { data: this.messages };
      if (method === "GET" && route === "/api/session/ses_1") return { data: this.info };
      return {};
    },
    subscribe(id, l) { listeners.set(id, l); return () => listeners.delete(id); },
  };
}
const liveSession = (origin = null, mode = "default") => ({
  id: "thunk-1", ctx: { project: { id: "p", dataKey: "p", repos: [] }, workspace: { id: "w", slug: "w", repos: [] } },
  meta: { model: "deepseek/deepseek-flash", permissionMode: mode, cwd: "/repo/wt", origin, status: "idle" },
  events: [], pending: new Map(), turn: null, pendingRevision: null, stderrTail: [],
});
const ev = (type, data) => ({ type, data: { sessionID: "ses_1", ...data } });
const tick = () => new Promise((r) => setTimeout(r, 10));

test("driver: session setup, a scripted turn, and cost", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const live = liveSession();
  const driver = await createOpencodeDriver(live, {});
  const create = fakeServer.calls.find((c) => c.route === "/api/session");
  assert.deepEqual(create.body.model, { providerID: "deepseek", id: "deepseek-flash" });
  assert.equal(create.body.location.directory, "/repo/wt");
  assert.ok(create.body.permissions.some((r) => r.action === "thunk_notify"));
  assert.ok(!create.body.permissions.some((r) => r.action === "thunk_delegate"));
  assert.match(fakeServer.calls.find((c) => c.route.endsWith("/instructions/entries/thunk")).body.value, /DOC[\s\S]*HIER/);
  assert.equal(live.meta.sdkSessionId, "ses_1");
  assert.equal(live.events.find((e) => e.type === "init").sdkSessionId, "ses_1");

  driver.send("fix it", [{ type: "file", mediaType: "image/png", url: "data:image/png;base64,AA==", filename: "a.png" }]);
  await tick();
  assert.deepEqual(fakeServer.calls.find((c) => c.route === "/api/session/ses_1/prompt").body, { text: "fix it", files: [{ uri: "data:image/png;base64,AA==", name: "a.png" }] });

  const l = fakeServer.listeners.get("ses_1");
  l.onEvent(ev("session.execution.started", {}));
  l.onEvent(ev("session.text.started", { assistantMessageID: "m1", ordinal: 0 }));
  l.onEvent(ev("session.text.delta", { assistantMessageID: "m1", ordinal: 0, delta: "Looking" }));
  l.onEvent(ev("session.text.ended", { assistantMessageID: "m1", ordinal: 0, text: "Looking." }));
  l.onEvent(ev("session.reasoning.delta", { delta: "hmm" }));
  l.onEvent(ev("session.tool.input.started", { id: "t1", name: "read" }));
  l.onEvent(ev("session.tool.called", { id: "t1", input: { path: "a.ts" } }));
  l.onEvent(ev("session.tool.success", { id: "t1", content: [{ type: "text", text: "contents" }] }));
  l.onEvent(ev("session.tool.input.started", { id: "t2", name: "thunk_notify" }));
  l.onEvent(ev("session.tool.called", { id: "t2", input: { title: "hi" } }));
  l.onEvent(ev("session.step.ended", { cost: 0.001, tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 100, write: 0 } } }));
  l.onEvent(ev("session.text.started", { assistantMessageID: "m2", ordinal: 0 }));
  l.onEvent(ev("session.text.delta", { assistantMessageID: "m2", ordinal: 0, delta: "Done." }));
  l.onEvent(ev("session.step.ended", { cost: 0.002, tokens: { input: 20, output: 5, reasoning: 0, cache: { read: 50, write: 0 } } }));
  l.onEvent(ev("session.execution.succeeded", {}));

  const types = live.events.map((e) => e.type);
  assert.ok(types.includes("thinking_delta"));
  const uses = live.events.filter((e) => e.type === "tool_use");
  assert.deepEqual(uses.map((u) => u.name), ["Read", "mcp__thunk__notify"]);
  assert.equal(uses[0].input.file_path, "/repo/wt/a.ts");
  const results = live.events.filter((e) => e.type === "tool_result");
  assert.deepEqual(results.map((r) => [r.toolUseId, r.isError]), [["t1", false], ["t2", true]], "a tool still open at the end of the turn is closed out");
  assert.equal(live.events.filter((e) => e.type === "text_delta").map((e) => e.text).join(""), "Looking.Done.");
  const done = live.events.find((e) => e.type === "turn_complete");
  assert.equal(done.markdown, "Done.");
  const result = live.events.find((e) => e.type === "result");
  assert.equal(result.subtype, "success");
  assert.ok(Math.abs(result.costUsd - 0.003) < 1e-9);
  assert.deepEqual(result.usage, { inputTokens: 30, outputTokens: 11, cacheReadTokens: 150, cacheCreationTokens: 0 });
  assert.equal(live.meta.status, "idle");

  await driver.interrupt();
  assert.ok(fakeServer.calls.some((c) => c.route === "/api/session/ses_1/interrupt"));
  driver.close();
  await driver.run();
  assert.ok(driver.isClosed);
});

test("driver: permission cards, automatic answers, and cards OpenCode cancels", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const live = liveSession(null, "acceptEdits");
  await createOpencodeDriver(live, {});
  const l = fakeServer.listeners.get("ses_1");
  const replies = () => fakeServer.calls.filter((c) => c.route.includes("/permission/")).map((c) => [c.route.split("/").pop() === "reply" ? c.route.split("/").at(-2) : c.route, c.body.decision]);
  l.onEvent(ev("session.execution.started", {}));
  l.onEvent(ev("session.tool.input.started", { id: "t1", name: "shell" }));
  l.onEvent(ev("session.tool.called", { id: "t1", input: { command: "npm test | tail -5" } }));
  // OpenCode splits pipelines into resources; the card shows the command the model wrote.
  l.onEvent({ type: "permission.asked", data: { id: "per_1", sessionID: "ses_1", action: "shell", resources: ["npm test", "tail -5"], source: { id: "t1" } } });
  l.onEvent({ type: "permission.asked", data: { id: "per_2", sessionID: "ses_1", action: "edit", resources: ["src/a.ts"], source: { id: "t2" } } });
  l.onEvent({ type: "permission.asked", data: { id: "per_3", sessionID: "ses_1", action: "edit", resources: [dir("vault") + "/x.md"], source: { id: "t3" } } });
  l.onEvent({ type: "permission.asked", data: { id: "per_4", sessionID: "ses_1", action: "edit", resources: ["/elsewhere/file"], source: { id: "t4" } } });
  await tick();
  const cards = live.events.filter((e) => e.type === "permission_request");
  assert.deepEqual(cards.map((c) => c.toolName), ["Bash", "Edit"]);
  assert.equal(cards[0].input.command, "npm test | tail -5");
  assert.equal(live.meta.status, "awaiting");
  assert.deepEqual(replies(), [["per_2", "once"], ["per_3", "reject"]]);

  // The person allows the shell command for the session.
  const [shellReq, editReq] = [...live.pending.entries()];
  shellReq[1].resolve({ behavior: "allow", updatedPermissions: [{ type: "session" }] });
  await tick();
  assert.deepEqual(replies().at(-1), ["per_1", "always"]);
  // OpenCode resolves the other one itself (a sibling was rejected): the card goes away.
  live.pending.delete(shellReq[0]);
  l.onEvent({ type: "permission.replied", data: { sessionID: "ses_1", requestID: "per_4", reply: "reject" } });
  assert.equal(live.events.at(-2).type, "permission_resolved");
  assert.equal(live.events.at(-2).decision, "cancelled");
  assert.ok(!live.pending.has(editReq[0]));
});

test("driver: read-only sessions answer shell requests themselves", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const live = liveSession({ kind: "chief" });
  await createOpencodeDriver(live, {});
  const create = fakeServer.calls.find((c) => c.route === "/api/session");
  assert.ok(create.body.permissions.some((r) => r.action === "thunk_delegate"));
  assert.ok(!create.body.permissions.some((r) => r.action === "edit"));
  const l = fakeServer.listeners.get("ses_1");
  const shell = (id, command) => {
    l.onEvent(ev("session.tool.input.started", { id, name: "shell" }));
    l.onEvent(ev("session.tool.called", { id, input: { command } }));
  };
  shell("t1", "git log --oneline");
  shell("t2", "touch notes.txt");
  // OpenCode's resources drop the redirection; the original command keeps it.
  shell("t3", "git log > out.txt");
  l.onEvent({ type: "permission.asked", data: { id: "per_1", sessionID: "ses_1", action: "shell", resources: ["git log --oneline"], source: { id: "t1" } } });
  l.onEvent({ type: "permission.asked", data: { id: "per_2", sessionID: "ses_1", action: "shell", resources: ["touch notes.txt"], source: { id: "t2" } } });
  l.onEvent({ type: "permission.asked", data: { id: "per_3", sessionID: "ses_1", action: "shell", resources: ["git log"], source: { id: "t3" } } });
  // No original command to check: fail closed.
  l.onEvent({ type: "permission.asked", data: { id: "per_4", sessionID: "ses_1", action: "shell", resources: ["git status"] } });
  await tick();
  assert.equal(live.events.filter((e) => e.type === "permission_request").length, 0);
  const replies = fakeServer.calls.filter((c) => c.route.endsWith("/reply"));
  assert.deepEqual(replies.map((r) => r.body.decision), ["once", "reject", "reject", "reject"]);
  assert.match(replies[1].body.message, /Read-only session: .*delegate this to a worker/);
});

test("driver: after a dropped stream, missed output is filled in and a finished turn ends", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const live = liveSession();
  await createOpencodeDriver(live, {});
  const l = fakeServer.listeners.get("ses_1");
  l.onEvent(ev("session.execution.started", {}));
  l.onEvent(ev("session.text.started", { assistantMessageID: "m1", ordinal: 0 }));
  l.onEvent(ev("session.text.delta", { assistantMessageID: "m1", ordinal: 0, delta: "Run" }));
  // Stream drops; meanwhile the model finished its text, ran a tool and wrote a summary.
  fakeServer.messages = [
    { id: "m2", type: "assistant", content: [{ type: "text", text: "All tests pass." }] },
    { id: "m1", type: "assistant", content: [{ type: "text", text: "Running tests." }, { type: "tool", id: "t1", name: "shell", state: { status: "completed", input: { command: "npm test" }, content: [{ type: "text", text: "ok" }] } }] },
    { id: "u1", type: "user", text: "go" },
  ];
  fakeServer.info = { time: { busy: 1, idle: 2 }, outcome: "succeeded" };
  l.onReconnect();
  await tick();
  assert.equal(live.events.filter((e) => e.type === "text_delta").map((e) => e.text).join(""), "Running tests.All tests pass.");
  assert.deepEqual(live.events.filter((e) => e.type === "tool_use").map((e) => [e.name, e.input.command]), [["Bash", "npm test"]]);
  assert.equal(live.events.find((e) => e.type === "tool_result").content, "ok");
  assert.equal(live.events.find((e) => e.type === "turn_complete").markdown, "All tests pass.");
  assert.equal(live.events.find((e) => e.type === "result").subtype, "success");
});

test("driver: resume reuses the OpenCode session; a server exit ends the session in error", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const getSession = fakeServer.api.bind(fakeServer);
  fakeServer.api = async (method, route, body) => {
    if (method === "GET" && route === "/api/session/ses_old") { fakeServer.calls.push({ method, route }); return { data: { id: "ses_old" } }; }
    return getSession(method, route, body);
  };
  const live = liveSession();
  live.meta.sdkSessionId = "ses_old";
  const driver = await createOpencodeDriver(live, { resume: "ses_old" });
  assert.ok(!fakeServer.calls.some((c) => c.route === "/api/session" && c.method === "POST"));
  assert.ok(fakeServer.calls.some((c) => c.method === "PATCH" && c.route === "/api/session/ses_old" && c.body.permissions.length));
  fakeServer.listeners.get("ses_old").onExit(new Error("opencode serve exited (code 1)"));
  await assert.rejects(driver.run(), /exited/);
  assert.ok(driver.isClosed);
});

test("driver: a mode change sends the new mode's rules", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const live = liveSession(null, "bypassPermissions");
  const driver = await createOpencodeDriver(live, {});
  await driver.setPermissionMode("default");
  const patch = fakeServer.calls.filter((c) => c.method === "PATCH").at(-1);
  assert.equal(patch.body.permissions.find((r) => r.action === "shell").effect, "ask");
});

test("driver: a failed approval is retried; a stale one is dropped quietly", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const base = fakeServer.api.bind(fakeServer);
  let failures = { per_1: 1, per_2: 0 };
  fakeServer.api = async (method, route, body) => {
    if (route.endsWith("/per_1/reply") && failures.per_1-- > 0) { fakeServer.calls.push({ method, route, body }); throw new Error("ECONNRESET"); }
    if (route.endsWith("/per_2/reply")) { fakeServer.calls.push({ method, route, body }); throw new FakeApiError(404, "gone"); }
    return base(method, route, body);
  };
  const live = liveSession(null, "acceptEdits");
  await createOpencodeDriver(live, {});
  const l = fakeServer.listeners.get("ses_1");
  l.onEvent({ type: "permission.asked", data: { id: "per_1", sessionID: "ses_1", action: "edit", resources: ["src/a.ts"] } });
  l.onEvent({ type: "permission.asked", data: { id: "per_2", sessionID: "ses_1", action: "edit", resources: ["src/b.ts"] } });
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(fakeServer.calls.filter((c) => c.route.endsWith("/per_1/reply")).length, 2);
  assert.equal(fakeServer.calls.filter((c) => c.route.endsWith("/per_2/reply")).length, 1);
  assert.ok(!live.events.some((e) => e.type === "error"));
});

test("driver: reconnect after a resume recovers only the current turn, a missed start, and waiting approvals", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const base = fakeServer.api.bind(fakeServer);
  let asked = [];
  fakeServer.api = async (method, route, body) => {
    if (method === "GET" && route === "/api/session/ses_1/permission") return { data: asked };
    return base(method, route, body);
  };
  const live = liveSession();
  const driver = await createOpencodeDriver(live, {});
  driver.send("next", []);
  await tick();
  // The stream drops before session.execution.started; the whole turn runs during the outage.
  fakeServer.messages = [
    { id: "m9", type: "assistant", content: [{ type: "text", text: "New answer." }] },
    { id: "u2", type: "user", text: "next" },
    { id: "m1", type: "assistant", content: [{ type: "text", text: "Old answer." }, { type: "tool", id: "old", name: "shell", state: { status: "completed", input: { command: "ls" }, content: "x" } }] },
    { id: "u1", type: "user", text: "first" },
  ];
  fakeServer.info = { time: { busy: Date.now() + 5, idle: Date.now() + 10 }, outcome: "succeeded" };
  asked = [{ id: "per_9", sessionID: "ses_1", action: "edit", resources: ["/elsewhere/x"] }];
  fakeServer.listeners.get("ses_1").onReconnect();
  await tick();
  assert.equal(live.events.filter((e) => e.type === "text_delta").map((e) => e.text).join(""), "New answer.");
  assert.ok(!live.events.some((e) => e.type === "tool_use"));
  assert.equal(live.events.filter((e) => e.type === "permission_request").length, 1, "the missed approval gets its card");
  assert.equal(live.events.find((e) => e.type === "result").subtype, "success");
  // A second reconnect doesn't duplicate the card.
  fakeServer.listeners.get("ses_1").onReconnect();
  await tick();
  assert.equal(live.events.filter((e) => e.type === "permission_request").length, 1);
});

test("driver: a refused prompt reports a failed result; a resume applies the model; an exit unregisters", async () => {
  const { createOpencodeDriver } = require("../lib/agent/opencode/driver.ts");
  fakeServer = makeFakeServer();
  const base = fakeServer.api.bind(fakeServer);
  fakeServer.api = async (method, route, body) => {
    if (route === "/api/session/ses_1/prompt") throw new FakeApiError(400, "bad model");
    if (method === "GET" && route === "/api/session/ses_1") { fakeServer.calls.push({ method, route }); return { data: { id: "ses_1" } }; }
    return base(method, route, body);
  };
  const live = liveSession();
  live.meta.model = "kimi/k2";
  let unregistered = 0;
  const mcpMock = { MCP_SERVER_NAME: "thunk", registerMcpSession: () => () => { unregistered++; }, sessionToolNames: () => [] };
  const prevLoad = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === "./mcp" && (parent?.filename ?? "").endsWith("/opencode/driver.ts")) return mcpMock;
    return prevLoad.call(this, request, parent, ...rest);
  };
  delete require.cache[require.resolve("../lib/agent/opencode/driver.ts")];
  const { createOpencodeDriver: create } = require("../lib/agent/opencode/driver.ts");
  Module._load = prevLoad;
  const driver = await create(live, { resume: "ses_1" });
  assert.deepEqual(fakeServer.calls.find((c) => c.route === "/api/session/ses_1/model").body.model, { providerID: "kimi", id: "k2" });
  live.meta.status = "running";
  driver.send("go", []);
  await tick();
  const result = live.events.find((e) => e.type === "result");
  assert.equal(result.isError, true);
  assert.equal(live.meta.status, "idle");
  fakeServer.listeners.get("ses_1").onExit(new Error("opencode serve exited (code 1)"));
  await assert.rejects(driver.run(), /exited/);
  assert.equal(unregistered, 1);
  void createOpencodeDriver;
});

test("server: a racing resume's loser closing leaves the winner subscribed", async () => {
  const { OpencodeServer } = require("../lib/agent/opencode/server.ts");
  const proc = Object.assign(new EventEmitter(), { kill() {} });
  const server = new OpencodeServer("http://127.0.0.1:1", "x", proc, "h", []);
  const noop = { onReconnect() {}, onExit() {} };
  const winner = { ...noop, onEvent() {} }, loser = { ...noop, onEvent() {} };
  server.subscribe("s", winner);
  const dropLoser = server.subscribe("s", loser);
  dropLoser();
  assert.equal(server.sessionCount, 1);
  const { registerMcpSession, handleRpc } = require("../lib/agent/opencode/mcp.ts");
  const call = () => handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "notify", arguments: {}, _meta: { "ai.opencode/sessionID": "s" } } });
  const a = registerMcpSession("s", { id: "a", meta: { origin: null } });
  const b = registerMcpSession("s", { id: "b", meta: { origin: null } });
  b();
  assert.equal((await call()).result.isError, false, "the surviving session still gets its tools");
  a();
  assert.equal((await call()).result.isError, true);
});

test("binary selection follows the CPU and libc", () => {
  const { binaryPackages } = require("../lib/agent/opencode/server.ts");
  const b = "@opencode/cli-linux-x64";
  assert.deepEqual(binaryPackages({ platform: "linux", arch: "x64", musl: false, avx2: true }).slice(0, 2), [b, `${b}-baseline`]);
  assert.deepEqual(binaryPackages({ platform: "linux", arch: "x64", musl: false, avx2: false })[0], `${b}-baseline`);
  assert.deepEqual(binaryPackages({ platform: "linux", arch: "x64", musl: true, avx2: false })[0], `${b}-baseline-musl`);
  assert.deepEqual(binaryPackages({ platform: "linux", arch: "arm64", musl: true, avx2: false }), ["@opencode/cli-linux-arm64-musl", "@opencode/cli-linux-arm64"]);
  assert.deepEqual(binaryPackages({ platform: "darwin", arch: "arm64", musl: false, avx2: false }), ["@opencode/cli-darwin-arm64"]);
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
