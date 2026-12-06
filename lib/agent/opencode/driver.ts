import "server-only";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { boardPrompt, canvasPrompt, hasCanvasTools } from "@/lib/board/tools";
import { recordContextItems, recordToolUse, watchContextReads } from "@/lib/context/record";
import { removedContextKeys } from "@/lib/db/repo/context-items";
import { integrationsFile } from "@/lib/integrations/config";
import { loadSessionNotes } from "@/lib/notes/prompt";
import { readMemory } from "@/lib/projects/memory";
import { projectConfigDir, projectInstructionsFile, projectMemoryDir, projectMemoryFile, sharedConfigDir, workspaceMemoryDir, workspaceMemoryFile } from "@/lib/projects/paths";
import { otherRepoDirectories } from "@/lib/projects/repos-prompt";
import type { PromptImage } from "@/lib/prompts/schema";
import { routineSystemPrompt } from "@/lib/routines/prompt";
import { tasksForWorkspace } from "@/lib/tasks/service";
import { vaultDirOf } from "@/lib/vault/dir";
import { listItems } from "@/lib/vault/store";
import { readOnlyDenial, readOnlySession, teamPrompt } from "@/lib/workers/prompt";
import { appendText, ensureTurn, finishTurn, stringifyToolResult } from "../event-bridge";
import { DOCUMENT_PROMPT, hierarchyPrompt, sessionContextDirs, sessionTasks } from "../options";
import { emit, setState, type AgentDriver, type LiveSession, type PendingRequest } from "../session-registry";
import { registerMcpSession, sessionToolNames, MCP_SERVER_NAME } from "./mcp";
import { decide, sessionRules, type DecideInput } from "./permissions";
import { splitOpenModel } from "./providers";
import { OpencodeApiError, opencodeDir, opencodeServer, type OcEvent } from "./server";

type Fields = Record<string, never>;
type Usage = { input: number; output: number; reasoning: number; cache: { read: number; write: number } };
type ToolPart = { type: "tool"; id: string; name: string; state?: { status: string; input?: Record<string, unknown>; content?: unknown; error?: { message?: string } } };
type MessagePart = { type: string; text?: string; id?: string; name?: string; state?: ToolPart["state"] };
type Message = { id: string; type: string; content?: MessagePart[] };

/** OpenCode tool names → the harness names the UI knows. Thunk's MCP tools keep the Agent SDK's `mcp__thunk__` form. */
export function mapTool(name: string, input: Record<string, unknown>, cwd: string): { name: string; input: Record<string, unknown> } {
  const file = (p: unknown) => (typeof p === "string" ? path.resolve(cwd, p) : p);
  if (name.startsWith(`${MCP_SERVER_NAME}_`)) return { name: `mcp__${MCP_SERVER_NAME}__${name.slice(MCP_SERVER_NAME.length + 1)}`, input };
  switch (name) {
    case "read": return { name: "Read", input: { ...input, file_path: file(input.path) } };
    case "write": return { name: "Write", input: { ...input, file_path: file(input.path) } };
    case "edit": return { name: "Edit", input: { ...input, file_path: file(input.path) } };
    case "shell": return { name: "Bash", input };
    case "glob": return { name: "Glob", input };
    case "grep": return { name: "Grep", input };
    case "webfetch": return { name: "WebFetch", input };
    default: return { name, input };
  }
}

const contentText = (content: unknown) =>
  stringifyToolResult(Array.isArray(content)
    ? content.map((c: { type?: string; text?: string }) => (c?.type === "text" ? c.text : JSON.stringify(c))).join("\n")
    : content ?? "");

/**
 * OpenCode runtime: a session on the shared `opencode serve` (server.ts), driven over its HTTP API and
 * translated from its `/api/event` stream. Thunk's tools come over MCP (mcp.ts); permissions are an
 * allowlist set at create time, with path checks and read-only shell checks answered here.
 */
export async function createOpencodeDriver(live: LiveSession, { resume }: { resume?: string }): Promise<AgentDriver> {
  const { project, workspace } = live.ctx;
  const [projectMemory, workspaceMemory, notes, tasks, vaultItems, instructions, removed] = await Promise.all([
    readMemory(projectMemoryFile(project.dataKey)),
    readMemory(workspaceMemoryFile(project.dataKey, workspace.slug)),
    loadSessionNotes(project, workspace),
    tasksForWorkspace(workspace.id),
    listItems(vaultDirOf(project)).catch(() => []),
    readMemory(projectInstructionsFile(project.dataKey)),
    removedContextKeys(live.id).catch(() => new Set<string>()),
  ]);
  const vaultDir = vaultDirOf(project).dir;
  const dataDirs = [projectMemoryDir(project.dataKey), workspaceMemoryDir(project.dataKey, workspace.slug), notes.projectDir, notes.workspaceDir, ...notes.repos.filter((r) => r.extra).map((r) => r.dir)];
  await Promise.all(dataDirs.map((d) => mkdir(d, { recursive: true })));
  const writableDirs = [...dataDirs, ...otherRepoDirectories(workspace)];
  for (const checkout of workspace.repos) {
    const repo = project.repos.find((r) => r.id === checkout.repoId);
    if (checkout.worktreePath && repo) writableDirs.push(path.join(repo.path, ".git"));
  }
  const contextDirs = sessionContextDirs(live, notes, vaultDir);
  const readableDirs = [...contextDirs.notes, ...contextDirs.memory.map((m) => m.dir), vaultDir];

  const prompt = hierarchyPrompt(live, projectMemory, "opencode", notes, sessionTasks(live.meta.origin, tasks), { items: vaultItems, dir: vaultDir }, instructions, { exclude: removed });
  const withWorkspaceMemory = Boolean(workspaceMemory.trim()) && !removed.has("memory:workspace");
  void recordContextItems(live.id, "prompt", [
    ...prompt.items,
    ...(withWorkspaceMemory ? [{ kind: "memory" as const, refId: "workspace", title: "Workspace memory", path: workspaceMemoryFile(project.dataKey, workspace.slug), mode: "full" as const, chars: workspaceMemory.trim().length, source: workspaceMemory }] : []),
  ]);
  watchContextReads(live.id, contextDirs);
  const sessionInstructions = [
    live.meta.origin?.kind === "board" ? boardPrompt : DOCUMENT_PROMPT,
    prompt.text,
    ...(withWorkspaceMemory ? ["## Workspace memory (current contents)", workspaceMemory.trim()] : []),
    ...(hasCanvasTools(live) ? [canvasPrompt] : []),
    teamPrompt(live.meta.origin),
    ...(live.meta.origin?.kind === "routine" ? [routineSystemPrompt(live.meta.origin)] : []),
  ].join("\n\n");

  const readOnly = readOnlySession(live.meta.origin);
  const rules = (mode = live.meta.permissionMode) => sessionRules({
    mode,
    readOnly,
    noShell: live.meta.origin?.kind === "top_chief",
    thunkTools: sessionToolNames(live),
    denyRead: ["*integrations.json", `${opencodeDir()}/*`],
  });
  const policy = (): Omit<DecideInput, "action" | "resources"> => ({
    mode: live.meta.permissionMode,
    readOnly,
    cwd: live.meta.cwd,
    writableDirs,
    readableDirs,
    protectedDirs: [vaultDir, projectConfigDir(project.dataKey), sharedConfigDir()],
    hiddenDirs: [opencodeDir()],
  });
  void integrationsFile; // read access is denied by rule above

  const server = await opencodeServer();
  let ocSession: string | null = null;
  if (resume) {
    ocSession = await server.api<{ data: { id: string } }>("GET", `/api/session/${resume}`).then((r) => r.data.id, (err) => {
      if (err instanceof OpencodeApiError && err.status === 404) return null;
      throw err;
    });
    if (ocSession) {
      await server.api("PATCH", `/api/session/${ocSession}`, { permissions: rules() });
      // A canvas agent can resume its OpenCode session under a different open model.
      await server.api("POST", `/api/session/${ocSession}/model`, { model: splitOpenModel(live.meta.model) });
    }
  }
  if (!ocSession) {
    const created = await server.api<{ data: { id: string } }>("POST", "/api/session", {
      location: { directory: live.meta.cwd },
      model: splitOpenModel(live.meta.model),
      permissions: rules(),
    });
    ocSession = created.data.id;
  }
  const sid = ocSession;
  await server.api("PUT", `/api/experimental/session/${sid}/instructions/entries/thunk`, { value: sessionInstructions });

  let closed = false;
  let running = false;
  /** When a prompt was accepted but its `session.execution.started` hasn't arrived (it may be lost in an outage). */
  let submittedAt = 0;
  let failure: string | null = null;
  let turnCost = 0;
  let turnUsage: Usage | null = null;
  let turnStartedAt = 0;
  const toolNames = new Map<string, string>();
  /** Tool inputs by call id, shown again on permission cards (OpenCode's own resources split pipelines apart). */
  const toolInputs = new Map<string, Record<string, unknown>>();
  const openTools = new Set<string>();
  const doneTools = new Set<string>();
  /** Text streamed per `assistantMessageID:ordinal`, so `text.ended` and reconciliation add only what's missing. */
  const streamed = new Map<string, string>();
  /** OpenCode permission request id → harness request id, to close cards OpenCode resolves itself. */
  const ocToRequest = new Map<string, string>();
  /** OpenCode permission requests already being handled, so reconnect recovery doesn't answer one twice. */
  const seenPermissions = new Set<string>();

  function addText(key: string, full: string) {
    const have = streamed.get(key) ?? "";
    if (!full.startsWith(have) || full.length <= have.length) return;
    const turn = ensureTurn(live);
    if (!have && turn.segmentText && !turn.lastPartWasTool) appendText(live, turn, "\n\n");
    appendText(live, turn, full.slice(have.length));
    streamed.set(key, full);
  }

  function toolUse(id: string, name: string, input: Record<string, unknown>) {
    if (openTools.has(id) || doneTools.has(id)) return;
    const call = mapTool(name, input, live.meta.cwd);
    toolInputs.set(id, input);
    const turn = ensureTurn(live);
    turn.lastPartWasTool = true;
    openTools.add(id);
    recordToolUse(live.id, call.name, call.input);
    emit(live, { type: "tool_use", turnId: turn.id, toolUseId: id, name: call.name, input: call.input });
  }

  function toolResult(id: string, content: string, isError: boolean) {
    if (!openTools.delete(id)) return;
    doneTools.add(id);
    emit(live, { type: "tool_result", toolUseId: id, content, isError });
  }

  function endTurn(outcome: "succeeded" | "failed" | "interrupted", error?: string) {
    if (!running && !submittedAt && !live.turn) return;
    running = false;
    submittedAt = 0;
    for (const id of [...openTools]) toolResult(id, `Turn ${outcome}.`, true);
    if (outcome === "failed") emit(live, { type: "error", message: error ?? failure ?? "The turn failed." });
    if (live.turn) finishTurn(live, live.turn, true);
    emit(live, {
      type: "result",
      subtype: outcome === "succeeded" ? "success" : outcome,
      isError: outcome === "failed",
      costUsd: turnCost,
      numTurns: 1,
      durationMs: turnStartedAt ? Date.now() - turnStartedAt : 0,
      ...(turnUsage ? { usage: { inputTokens: turnUsage.input, outputTokens: turnUsage.output + turnUsage.reasoning, cacheReadTokens: turnUsage.cache.read, cacheCreationTokens: turnUsage.cache.write } } : {}),
    });
    failure = null;
    seenPermissions.clear();
    if (live.pending.size === 0) setState(live, "idle");
  }

  async function reply(ocId: string, decision: "once" | "always" | "reject", message?: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        await server.api("POST", `/api/session/${sid}/permission/${ocId}/reply`, { decision, ...(message ? { message } : {}) });
        return;
      } catch (err) {
        // Already resolved: a sibling's rejection settles the whole batch, or OpenCode answered it itself.
        if (err instanceof OpencodeApiError && (err.status === 404 || err.status === 409)) return;
        if (closed) return;
        if (attempt >= 2) {
          emit(live, { type: "error", message: `Couldn't send the approval to OpenCode: ${(err as Error).message}` });
          return;
        }
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
  }

  async function onPermission(p: { id: string; action: string; resources: string[]; metadata?: { files?: { file: string; patch: string }[] }; source?: { id?: string } }) {
    if (seenPermissions.has(p.id) || ocToRequest.has(p.id)) return;
    seenPermissions.add(p.id);
    const toolUseId = p.source?.id ?? p.id;
    const command = toolInputs.get(toolUseId)?.command;
    // OpenCode splits a shell command into resources at its operators; a read-only session checks the
    // command the model wrote, so redirections and the like aren't lost. Without it, fail closed.
    const resources = p.action === "shell" && readOnly ? (typeof command === "string" ? [command] : null) : p.resources;
    const d = resources
      ? decide({ ...policy(), action: p.action, resources })
      : { kind: "reject" as const, message: "the full shell command couldn't be checked; run it again" };
    if (d.kind === "allow") return reply(p.id, "once");
    if (d.kind === "reject") return reply(p.id, "reject", readOnly ? readOnlyDenial(live.meta.origin, d.message) : `Not allowed: ${d.message}.`);
    const shown = p.action === "shell"
      ? { name: "Bash", input: { command: typeof command === "string" ? command : p.resources.join("\n"), cwd: live.meta.cwd } }
      : p.action === "edit"
        ? { name: "Edit", input: { file_path: path.resolve(live.meta.cwd, p.resources[0] ?? ""), files: p.resources, diff: p.metadata?.files?.map((f) => f.patch).join("\n") } }
        : { name: p.action === "external_directory" ? "ExternalDirectory" : p.action, input: { resources: p.resources } };
    const requestId = crypto.randomUUID();
    ocToRequest.set(p.id, requestId);
    emit(live, { type: "permission_request", requestId, toolUseId, toolName: shown.name, input: shown.input, suggestions: [{ type: "session" }] });
    setState(live, "awaiting");
    const result = await new Promise<PermissionResult>((resolve) => {
      const req: PendingRequest = { kind: "permission", toolName: shown.name, toolUseId, input: shown.input, suggestions: [{ type: "session" }], resolve };
      live.pending.set(requestId, req);
    });
    ocToRequest.delete(p.id);
    if (result.behavior === "deny") return reply(p.id, "reject", result.message || "The person declined.");
    return reply(p.id, result.updatedPermissions?.length ? "always" : "once");
  }

  function cancelCard(ocId: string) {
    const requestId = ocToRequest.get(ocId);
    if (!requestId) return;
    ocToRequest.delete(ocId);
    const req = live.pending.get(requestId);
    if (!req) return;
    live.pending.delete(requestId);
    req.resolve({ behavior: "deny", message: "The request was cancelled." });
    emit(live, { type: "permission_resolved", requestId, decision: "cancelled" });
    if (live.pending.size === 0 && live.meta.status === "awaiting") setState(live, running ? "running" : "idle");
  }

  function onEvent(e: OcEvent) {
    const p = e.data as unknown as Fields;
    switch (e.type) {
      case "session.execution.started":
        running = true;
        submittedAt = 0;
        turnCost = 0;
        turnUsage = null;
        turnStartedAt = Date.now();
        ensureTurn(live, true);
        return;
      case "session.text.started": {
        const turn = ensureTurn(live);
        if (turn.segmentText && !turn.lastPartWasTool) appendText(live, turn, "\n\n");
        streamed.set(`${p.assistantMessageID}:${p.ordinal}`, "");
        return;
      }
      case "session.text.delta": {
        const key = `${p.assistantMessageID}:${p.ordinal}`;
        streamed.set(key, (streamed.get(key) ?? "") + p.delta);
        appendText(live, ensureTurn(live), p.delta);
        return;
      }
      case "session.text.ended":
        addText(`${p.assistantMessageID}:${p.ordinal}`, p.text);
        return;
      case "session.reasoning.delta":
        emit(live, { type: "thinking_delta", turnId: ensureTurn(live).id, text: p.delta });
        return;
      case "session.tool.input.started":
        toolNames.set(p.id, p.name);
        return;
      case "session.tool.called":
        toolUse(p.id, toolNames.get(p.id) ?? "tool", (p.input ?? {}) as Record<string, unknown>);
        return;
      case "session.tool.success":
        toolResult(p.id, contentText(p.content), false);
        return;
      case "session.tool.failed":
        toolResult(p.id, (p.error as { message?: string } | undefined)?.message ?? "Tool failed.", true);
        return;
      case "permission.asked":
        void onPermission(e.data as never);
        return;
      case "permission.replied":
        cancelCard((e.data as { requestID?: string }).requestID ?? "");
        return;
      case "session.step.ended":
      case "session.step.failed": {
        if (typeof p.cost === "number") turnCost += p.cost;
        const t = p.tokens as Usage | undefined;
        if (t) turnUsage = turnUsage
          ? { input: turnUsage.input + t.input, output: turnUsage.output + t.output, reasoning: turnUsage.reasoning + t.reasoning, cache: { read: turnUsage.cache.read + t.cache.read, write: turnUsage.cache.write + t.cache.write } }
          : t;
        if (e.type === "session.step.failed") failure = (p.error as { message?: string } | undefined)?.message ?? null;
        return;
      }
      case "session.retry.scheduled":
        return;
      case "session.execution.succeeded":
        endTurn("succeeded");
        return;
      case "session.execution.failed":
        endTurn("failed", (p.error as { message?: string } | undefined)?.message);
        return;
      case "session.execution.interrupted":
        endTurn("interrupted");
        return;
    }
  }

  /**
   * After a dropped event stream: fill in what was missed from the stored messages, restore approval cards
   * for requests still waiting, and end a turn that finished.
   */
  async function reconcile() {
    try {
      const [{ data: messages }, { data: info }, asked] = await Promise.all([
        server.api<{ data: Message[] }>("GET", `/api/session/${sid}/message`),
        server.api<{ data: { time: { busy?: number; idle?: number }; outcome?: "succeeded" | "failed" | "interrupted" } }>("GET", `/api/session/${sid}`),
        server.api<{ data?: Parameters<typeof onPermission>[0][] } | undefined>("GET", `/api/session/${sid}/permission`).catch(() => undefined),
      ]);
      // A prompt accepted before the outage whose start event was missed: it began if OpenCode went busy after it.
      const startedUnseen = !running && submittedAt > 0 && (info.time.busy ?? 0) >= submittedAt;
      if (startedUnseen) {
        running = true;
        turnStartedAt = submittedAt;
        submittedAt = 0;
        ensureTurn(live, true);
      }
      if (running) {
        // Messages come newest first; only those after the latest user message belong to this turn.
        const current: Message[] = [];
        for (const m of messages) {
          if (m.type === "user") break;
          if (m.type === "assistant") current.unshift(m);
        }
        for (const m of current) {
          let ordinal = 0;
          for (const part of m.content ?? []) {
            if (part.type === "text" && part.text) addText(`${m.id}:${ordinal++}`, part.text);
            if (part.type === "tool" && part.id && part.name) {
              toolNames.set(part.id, part.name);
              toolUse(part.id, part.name, part.state?.input ?? {});
              if (part.state?.status === "completed") toolResult(part.id, contentText(part.state.content), false);
              else if (part.state?.status === "error" || part.state?.status === "failed") toolResult(part.id, part.state.error?.message ?? "Tool failed.", true);
            }
          }
        }
      }
      for (const p of asked?.data ?? []) if (p?.id) void onPermission(p);
      const idle = (info.time.idle ?? 0) >= (info.time.busy ?? 0);
      if (running && idle && info.outcome) endTurn(info.outcome);
    } catch {
      // The next event or reconnect tries again.
    }
  }

  let fail: (err: Error) => void = () => {};
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  done.catch(() => {});
  const unsubscribe = server.subscribe(sid, {
    onEvent,
    onReconnect: () => void reconcile(),
    onExit: (err) => {
      release();
      fail(err);
    },
  });
  const unregister = registerMcpSession(sid, live);

  /** Detach from the server and Thunk's MCP endpoint and drop open cards; true the first time. */
  function release() {
    if (closed) return false;
    closed = true;
    unsubscribe();
    unregister();
    for (const ocId of [...ocToRequest.keys()]) cancelCard(ocId);
    return true;
  }

  const changed = live.meta.sdkSessionId !== sid || !live.events.some((e) => e.type === "init");
  live.meta.sdkSessionId = sid;
  if (changed)
    emit(live, { type: "init", sdkSessionId: sid, model: live.meta.model, cwd: live.meta.cwd, permissionMode: live.meta.permissionMode, tools: [] });

  async function sendNow(content: string, images: PromptImage[]) {
    if (!running) submittedAt = Date.now();
    await server.api("POST", `/api/session/${sid}/prompt`, {
      text: content,
      ...(images.length ? { files: images.map((img, i) => ({ uri: img.url, name: img.filename ?? `image-${i + 1}` })) } : {}),
    });
  }

  function shutdown() {
    if (!release()) return;
    if (running) void server.api("POST", `/api/session/${sid}/interrupt`).catch(() => {});
    finish();
  }

  return {
    run: () => done,
    send(content, images = []) {
      sendNow(content, images).catch((err: Error) => {
        if (running) {
          emit(live, { type: "error", message: err.message });
          return;
        }
        submittedAt = 0;
        emit(live, { type: "error", message: err.message });
        // OpenCode refused the prompt, so no turn will start: report a failed result so a worker
        // watching this session finishes instead of holding its slot until the timeout.
        if (err instanceof OpencodeApiError) emit(live, { type: "result", subtype: "error", isError: true, costUsd: 0, numTurns: 0, durationMs: 0 });
        if (live.meta.status === "running") setState(live, "idle");
      });
    },
    async interrupt() {
      await server.api("POST", `/api/session/${sid}/interrupt`);
    },
    async setModel(model) {
      await server.api("POST", `/api/session/${sid}/model`, { model: splitOpenModel(model) });
    },
    async setPermissionMode(mode) {
      // The caller updates live.meta.permissionMode (which the path checks read) only after this returns.
      await server.api("PATCH", `/api/session/${sid}`, { permissions: rules(mode) });
    },
    close: shutdown,
    get isClosed() {
      return closed;
    },
  };
}
