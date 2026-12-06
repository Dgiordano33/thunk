import "server-only";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { SessionOrigin } from "../types";
import type { LiveSession } from "../session-registry";
import { sessionTools, type SessionTool } from "../session-tools";

/**
 * Thunk's tools for OpenCode sessions, as a stateless MCP server (JSON-RPC over HTTP POST) on a loopback port
 * inside this process. OpenCode's server is shared by every session, so its MCP catalog is the union of Thunk's
 * tools; each call names its OpenCode session in `_meta["ai.opencode/sessionID"]`, runs with that session's own
 * tools, and per-session permission rules hide the tools a session doesn't have (driver.ts).
 */

export const MCP_SERVER_NAME = "thunk";
const SESSION_META = "ai.opencode/sessionID";

type Endpoint = { url: string; token: string; server: Server };

const g = globalThis as typeof globalThis & {
  __thunkOpencodeMcp?: Promise<Endpoint>;
  /** OpenCode session id → live Thunk sessions registered by drivers, newest last (resumes can race). */
  __thunkOpencodeMcpSessions?: Map<string, LiveSession[]>;
};
const sessions = (g.__thunkOpencodeMcpSessions ??= new Map());

export function registerMcpSession(opencodeSessionId: string, live: LiveSession) {
  const stack = sessions.get(opencodeSessionId) ?? [];
  stack.push(live);
  sessions.set(opencodeSessionId, stack);
  return () => {
    const i = stack.indexOf(live);
    if (i >= 0) stack.splice(i, 1);
    if (!stack.length && sessions.get(opencodeSessionId) === stack) sessions.delete(opencodeSessionId);
  };
}

/** Thunk tool names a session may call, for its permission rules. */
export function sessionToolNames(live: LiveSession) {
  return sessionTools(live).map((t) => t.name);
}

/** Every tool any session kind can have, for `tools/list` (handlers unused). */
function catalog(): SessionTool[] {
  // Board last: its object tools share names with the canvas tools (which add canvas_id); only its reply and comment tools are new.
  const origins: (SessionOrigin | null)[] = [{ kind: "chief" }, { kind: "top_chief" }, null, { kind: "board", boardId: "main" }];
  const seen = new Map<string, SessionTool>();
  for (const origin of origins) {
    const stub = {
      id: "catalog",
      meta: { projectId: "", origin },
      ctx: { project: { id: "", dataKey: "" }, workspace: { id: "", slug: "", visibility: "workspace" } },
      events: [],
    } as unknown as LiveSession;
    for (const tool of sessionTools(stub)) if (!seen.has(tool.name)) seen.set(tool.name, tool);
  }
  return [...seen.values()];
}

const jsonSchema = (tool: SessionTool) => {
  const schema = z.toJSONSchema(z.strictObject(tool.schema)) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
};

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

export async function handleRpc(msg: Rpc): Promise<unknown | undefined> {
  if (msg.id === undefined || msg.id === null) return undefined; // notification
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "thunk", version: "0.1.0" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: catalog().map((t) => ({ name: t.name, description: t.description, inputSchema: jsonSchema(t) })) });
    case "tools/call": {
      const params = (msg.params ?? {}) as { name?: string; arguments?: unknown; _meta?: Record<string, unknown> };
      const live = sessions.get(String(params._meta?.[SESSION_META] ?? ""))?.at(-1);
      if (!live) return reply({ content: [{ type: "text", text: "This session is not connected to Thunk." }], isError: true });
      const tool = sessionTools(live).find((t) => t.name === params.name);
      if (!tool) return reply({ content: [{ type: "text", text: `${params.name} is not available in this session.` }], isError: true });
      let args = params.arguments ?? {};
      // The shared catalog lists the canvas_id form of canvas object tools; a canvas's own agent works on its canvas only.
      if (args && typeof args === "object" && "canvas_id" in args && !("canvas_id" in tool.schema)) {
        args = { ...(args as Record<string, unknown>) };
        delete (args as Record<string, unknown>).canvas_id;
      }
      const result = await tool.handler(args);
      return reply({ content: result.content, isError: Boolean(result.isError) });
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

function authorized(req: IncomingMessage, token: string) {
  const got = Buffer.from(req.headers.authorization ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Start (once per process) and return the endpoint OpenCode's config points at. */
export function mcpEndpoint(): Promise<Endpoint> {
  return (g.__thunkOpencodeMcp ??= new Promise<Endpoint>((resolve, reject) => {
    const token = randomBytes(32).toString("hex");
    const server = createServer(async (req, res) => {
      const remote = req.socket.remoteAddress ?? "";
      if (!/^(127\.|::1$|::ffff:127\.)/.test(remote) || !authorized(req, token)) {
        res.writeHead(401).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" }).end();
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const parsed = JSON.parse(body) as Rpc | Rpc[];
        const out = Array.isArray(parsed)
          ? (await Promise.all(parsed.map(handleRpc))).filter((r) => r !== undefined)
          : await handleRpc(parsed);
        if (out === undefined || (Array.isArray(out) && !out.length)) res.writeHead(202).end();
        else res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: (err as Error).message } }));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.unref();
      resolve({ url: `http://127.0.0.1:${port}/mcp`, token, server });
    });
  }).catch((err) => {
    g.__thunkOpencodeMcp = undefined;
    throw err;
  }));
}
