/* eslint-disable @typescript-eslint/no-require-imports -- Exercise server TypeScript through Node's CommonJS loader. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync, realpathSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const Module = require("node:module");

require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(require("node:fs").readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    const target = path.join(__dirname, "..", request.slice(2));
    request = require("node:fs").existsSync(`${target}.ts`) ? `${target}.ts` : path.join(target, "index.ts");
  }
  return resolve.call(this, request, ...rest);
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "server-only") return {};
  if (request === "../server") return { db: () => null }; // Memory mode: never connect to a configured database.
  return load.call(this, request, parent, isMain);
};

const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "thunk-project-config-")));
process.env.THUNK_DATA_DIR = path.join(base, "data");
const projects = require("../lib/projects/index.ts");
const paths = require("../lib/projects/paths.ts");

test.after(() => fs.rm(base, { recursive: true, force: true }));
const { Connectors, readConnectors, saveConnectors, maskConnectors, codexConnectors } = require("../lib/projects/connectors.ts");
const { buildOptions, hierarchyPrompt, autoMemoryTail, sessionTasks } = require("../lib/agent/options.ts");

test("folder approval releases matching project Reads and can be revoked for live sessions", async (t) => {
  const { buildCanUseTool } = require("../lib/agent/permissions.ts");
  const { registerSession, evictSession } = require("../lib/agent/session-registry.ts");
  const { insertProject } = require("../lib/db/repo/projects.ts");
  const { POST: decide } = require("../app/api/sessions/[id]/permission/route.ts");
  const { DELETE: revoke } = require("../app/api/projects/[id]/read-folders/route.ts");
  const project = await insertProject({ name: "Read approvals", dataKey: "read-approvals", slug: "read-approvals" });
  const folder = path.join(base, "screens");
  const file = path.join(folder, "picture.png");
  const child = path.join(folder, "nested", "detail.png");
  await fs.mkdir(path.dirname(child), { recursive: true });
  await fs.writeFile(file, "data");
  await fs.writeFile(child, "data");
  const outside = `${folder}-private.png`;
  await fs.writeFile(outside, "private");
  const link = path.join(folder, "link.png");
  await fs.symlink(outside, link);

  function session(projectId) {
    const id = crypto.randomUUID();
    const live = { id, meta: { projectId, status: "running" }, events: [], seq: 0, subscribers: new Set(), pending: new Map() };
    registerSession(live);
    t.after(() => evictSession(live));
    return live;
  }
  function ask(live, file_path, tool = "Read", options = {}) {
    const controller = new AbortController();
    t.after(() => controller.abort());
    return buildCanUseTool(live)(tool, { file_path }, { signal: controller.signal, toolUseID: crypto.randomUUID(), ...options });
  }
  async function parked(live, file, tool, options) {
    const ready = new Promise((resolve) => {
      const subscriber = (event) => {
        if (event.type !== "permission_request") return;
        live.subscribers.delete(subscriber);
        resolve(event);
      };
      live.subscribers.add(subscriber);
    });
    const result = ask(live, file, tool, options);
    return { event: await ready, result };
  }
  const request = (method, body) => new Request("http://127.0.0.1", { method, body: JSON.stringify(body) });
  const context = (id) => ({ params: Promise.resolve({ id }) });
  const live = session(project.id), colleague = session(project.id), other = session("other");
  const one = await parked(live, file);
  const two = await parked(colleague, child);
  const foreign = await parked(other, file);
  const escaped = await parked(colleague, link);
  assert.equal(one.event.readFolder, folder);
  assert.equal(escaped.event.readFolder, undefined);
  const decision = { requestId: one.event.requestId, decision: "allow_read_folder" };
  assert.equal((await decide(request("POST", { ...decision, readFolder: base }), context(live.id))).status, 400);
  assert.equal((await decide(request("POST", { ...decision, readFolder: folder }), context(live.id))).status, 200);
  assert.equal((await one.result).behavior, "allow");
  assert.equal((await two.result).behavior, "allow");
  assert.ok(other.pending.has(foreign.event.requestId));
  assert.ok(colleague.pending.has(escaped.event.requestId));
  assert.equal((await ask(session(project.id), child)).behavior, "allow");
  assert.equal((await parked(live, file, "Write")).event.readFolder, undefined);
  for (const options of [{ decisionReasonType: "rule" }, { matchedAskRule: { toolName: "Read" } }, { suppressAlwaysAllowRule: true }]) {
    assert.equal((await parked(live, file, "Read", options)).event.readFolder, undefined);
  }

  const removed = await revoke(request("DELETE", { folder }), context(project.id));
  assert.deepEqual(await removed.json(), { folders: [] });
  const again = await parked(live, file);
  assert.equal(again.event.readFolder, folder);
});

test("connector validation, masking and conflict-safe round trips", async () => {
  const key = "connectors";
  const config = { mcpServers: {
    local: { command: "node", args: ["server.js"], env: { TOKEN: "secret" } },
    remote: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer secret" } },
    legacy: { type: "sse", url: "https://example.com/sse" },
  } };
  const empty = await readConnectors(key);
  await saveConnectors(key, config, empty.revision);
  const saved = await readConnectors(key);
  const masked = maskConnectors(saved.config);
  assert.ok(!JSON.stringify(masked).includes("secret"));
  masked.mcpServers.local.args.push("--verbose");
  await saveConnectors(key, masked, saved.revision);
  const after = await readConnectors(key);
  assert.equal(after.config.mcpServers.local.env.TOKEN, "secret");
  assert.equal(after.config.mcpServers.remote.headers.Authorization, "Bearer secret");
  await assert.rejects(saveConnectors(key, config, saved.revision), (err) => err.status === 409);
  assert.equal((await fs.stat(paths.projectConnectorsFile(key))).mode & 0o777, 0o600);
  assert.equal(Connectors.safeParse({ mcpServers: { thunk: { command: "node" } } }).success, false);
  assert.equal(Connectors.safeParse({ mcpServers: { bad: { type: "http", url: "file:///tmp/x" } } }).success, false);
  assert.equal(Connectors.safeParse({ mcpServers: { bad: { command: "" } } }).success, false);
  assert.equal(Connectors.safeParse({ mcpServers: { bad: { type: "http", url: "invalid" } } }).success, false);
  const codex = codexConnectors(after.config);
  assert.equal(codex.local.env.TOKEN, "secret");
  assert.equal(codex.remote.http_headers.Authorization, "Bearer secret");
  assert.equal(codex.legacy, undefined);
});

test("invalid connectors are skipped and can be repaired without leaking their contents", async () => {
  const key = "broken";
  await fs.mkdir(paths.projectConfigDir(key), { recursive: true });
  await fs.writeFile(paths.projectConnectorsFile(key), '{"secret-token":');
  const broken = await readConnectors(key);
  assert.deepEqual(broken.config.mcpServers, {});
  assert.ok(broken.error);
  assert.ok(!broken.error.includes("secret-token"));
  await saveConnectors(key, { mcpServers: {} }, broken.revision);
  assert.equal((await readConnectors(key)).error, null);
});

test("both providers get capped project instructions, and Claude protects project config", async () => {
  for (const withFolder of [false, true]) {
    const folder = path.join(base, "folder");
    await fs.mkdir(folder, { recursive: true });
    const { project } = await projects.createProject({ name: `Instructions ${withFolder}`, repos: withFolder ? [{ source: "existing", path: folder }] : [] });
    const workspace = await projects.createWorkspace({ projectId: project.id, visibility: "project" });
    await fs.mkdir(paths.projectConfigDir(project.dataKey), { recursive: true });
    await fs.writeFile(paths.projectInstructionsFile(project.dataKey), "Use plain language");
    const live = { id: "test", ctx: { project, workspace }, meta: { cwd: workspace.cwd, model: "test", permissionMode: "default" }, stderrTail: [] };
    const initial = await readConnectors(project.dataKey);
    await saveConnectors(project.dataKey, { mcpServers: { example: { command: "node" } } }, initial.revision);
    // Shared connectors reach every project; a project's own entry wins on a name clash.
    await fs.mkdir(paths.sharedConfigDir(), { recursive: true });
    await fs.writeFile(paths.sharedConnectorsFile(), JSON.stringify({ mcpServers: { browser: { command: "npx" }, example: { command: "shared" } } }));
    const options = await buildOptions(live, {});
    assert.equal(options.mcpServers.example.command, "node");
    assert.equal(options.mcpServers.browser.command, "npx");
    assert.ok(options.sandbox.filesystem.denyWrite.includes(paths.sharedConfigDir()));
    await fs.writeFile(paths.sharedConnectorsFile(), "{broken");
    assert.equal((await buildOptions(live, {})).mcpServers.browser, undefined);
    assert.ok(options.mcpServers.thunk);
    assert.match(options.systemPrompt.append, /Project instructions\nUse plain language/);
    assert.ok(options.sandbox.filesystem.denyWrite.includes(paths.projectConfigDir(project.dataKey)));
    assert.ok(options.settings.permissions.deny.some((rule) => rule.includes("/config/**")));
    for (const provider of ["claude", "codex"]) {
      const prompt = hierarchyPrompt(live, "memory fact", provider, undefined, [], undefined, "x".repeat(24_001)).text;
      assert.match(prompt, /instructions truncated/);
      assert.ok(!prompt.includes("x".repeat(24_001)));
      if (provider === "codex") assert.ok(prompt.indexOf("Project instructions") < prompt.indexOf("Project memory (current contents)"));
    }
    // Claude's auto-memory loads the head of a long memory file; only the rest is injected, so nothing appears twice.
    const long = Array.from({ length: 250 }, (_, i) => `- fact ${i}`).join("\n");
    const claude = hierarchyPrompt(live, long, "claude").text;
    assert.match(claude, /continued past what auto-memory loads/);
    assert.ok(claude.includes("- fact 200") && claude.includes("- fact 249"));
    assert.ok(!claude.includes("- fact 199\n"));
    assert.doesNotMatch(hierarchyPrompt(live, "short", "claude").text, /auto-memory loads\)/);
    assert.match(hierarchyPrompt(live, long, "codex").text, /- fact 0\n/);
    assert.ok(autoMemoryTail(`${"x".repeat(30_000)}\nend`).startsWith("x"));
    // Workers see their own task, not the project backlog.
    const ws = { id: "w", workspaceId: "ws" }, mine = { id: "mine", workspaceId: null }, other = { id: "other", workspaceId: null };
    assert.deepEqual(sessionTasks({ kind: "worker", taskId: "mine", chiefSessionId: null }, { workspace: [ws], project: [mine, other] }).map((t) => t.id), ["w", "mine"]);
    assert.equal(sessionTasks(undefined, { workspace: [ws], project: [mine, other] }).length, 3);
  }
});
