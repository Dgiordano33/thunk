import "server-only";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import path from "node:path";
import { env } from "@/lib/env";
import { openModelKeys } from "@/lib/integrations/config";
import { DATA_DIR } from "@/lib/projects/paths";
import { OPEN_MODEL_PROVIDERS } from "./providers";
import { MCP_SERVER_NAME, mcpEndpoint } from "./mcp";

/**
 * One `opencode serve` process shared by every OpenCode session (one process each costs ~350 MB; a shared
 * server ran four sessions in ~370 MB, see docs/opencode.md). Bound to 127.0.0.1 with a random password,
 * state under ~/.thunk/opencode, a minimal environment, and Thunk's MCP endpoint in its config.
 * Pinned to globalThis so HMR doesn't orphan it.
 */

export const opencodeDir = () => path.join(DATA_DIR, "opencode");

/** A decoded `/api/event` event. Durable ones carry `durable.seq` per session. */
export type OcEvent = { id: string; type: string; data: Record<string, unknown> & { sessionID?: string }; durable?: { aggregateID: string; seq: number } };

export type SessionListener = {
  onEvent(event: OcEvent): void;
  /** The event stream dropped and came back; events in between were missed. */
  onReconnect(): void;
  /** The server process exited. */
  onExit(error: Error): void;
};

type Host = { platform: string; arch: string; musl: boolean; avx2: boolean };

/** Platform packages to try, best first; mirrors the pinned @opencode/cli postinstall (CPU and libc aware). */
export function binaryPackages({ platform, arch, musl, avx2 }: Host): string[] {
  const base = `@opencode/cli-${platform}-${arch}`;
  if (arch !== "x64") return platform === "linux" ? (musl ? [`${base}-musl`, base] : [base, `${base}-musl`]) : [base];
  const glibc = avx2 ? [base, `${base}-baseline`] : [`${base}-baseline`, base];
  if (platform !== "linux") return glibc;
  const muslPkgs = avx2 ? [`${base}-musl`, `${base}-baseline-musl`] : [`${base}-baseline-musl`, `${base}-musl`];
  return musl ? [...muslPkgs, ...glibc] : [...glibc, ...muslPkgs];
}

function hostIsMusl() {
  if (process.platform !== "linux") return false;
  if (existsSync("/etc/alpine-release")) return true;
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return !report?.header?.glibcVersionRuntime;
}

function hostHasAvx2() {
  if (process.arch !== "x64") return false;
  try {
    if (process.platform === "linux") return /(^|\s)avx2(\s|$)/i.test(readFileSync("/proc/cpuinfo", "utf8"));
    if (process.platform === "darwin") return spawnSync("sysctl", ["-n", "hw.optional.avx2_0"], { encoding: "utf8", timeout: 1500 }).stdout?.trim() === "1";
  } catch { /* unknown: prefer the baseline build */ }
  return false;
}

/** The binary of the pinned @opencode/cli platform package that suits this machine. */
export function opencodeBinary(): string {
  if (env.OPENCODE_BIN) return env.OPENCODE_BIN;
  const require = createRequire(path.join(process.cwd(), "package.json"));
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const exe = process.platform === "win32" ? "opencode.exe" : "opencode";
  for (const name of binaryPackages({ platform, arch: process.arch, musl: hostIsMusl(), avx2: hostHasAvx2() })) {
    try {
      const file = path.join(path.dirname(require.resolve(`${name}/package.json`)), "bin", exe);
      if (existsSync(file)) return file;
    } catch { /* not installed for this platform */ }
  }
  return "opencode";
}

const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "SSH_AUTH_SOCK"];

export class OpencodeServer {
  /**
   * Listeners per OpenCode session, newest last; only the newest gets events. Two drivers can briefly share
   * a session when resumes race, and the loser closing must not detach the winner.
   */
  private readonly stacks = new Map<string, SessionListener[]>();
  /** Sessions with a driver attached. */
  get sessionCount() {
    return this.stacks.size;
  }
  private alive = true;
  private streamAbort: AbortController | null = null;
  readonly exited: Promise<Error>;

  constructor(readonly url: string, private readonly auth: string, readonly proc: ChildProcess, readonly configHash: string, readonly stderrTail: string[]) {
    this.exited = new Promise((resolve) => proc.once("exit", (code, signal) => {
      this.alive = false;
      this.streamAbort?.abort();
      const err = new Error(`opencode serve exited (${signal ?? `code ${code}`})${stderrTail.length ? `: ${stderrTail.slice(-3).join("").trim()}` : ""}`);
      for (const stack of this.stacks.values()) for (const l of [...stack]) l.onExit(err);
      resolve(err);
    }));
  }

  get isAlive() {
    return this.alive;
  }

  async api<T = unknown>(method: string, route: string, body?: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
    const res = await fetch(this.url + route, {
      method,
      headers: { authorization: this.auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new OpencodeApiError(res.status, `${method} ${route}: ${res.status} ${text.slice(0, 500)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  subscribe(sessionId: string, listener: SessionListener) {
    const stack = this.stacks.get(sessionId) ?? [];
    stack.push(listener);
    this.stacks.set(sessionId, stack);
    return () => {
      const i = stack.indexOf(listener);
      if (i >= 0) stack.splice(i, 1);
      if (!stack.length && this.stacks.get(sessionId) === stack) this.stacks.delete(sessionId);
    };
  }

  /** Read `/api/event` for the server's lifetime, reconnecting on drop. */
  async pump() {
    let connectedBefore = false;
    while (this.alive) {
      this.streamAbort = new AbortController();
      try {
        const res = await fetch(this.url + "/api/event", { headers: { authorization: this.auth }, signal: this.streamAbort.signal });
        if (!res.ok || !res.body) throw new Error(`event stream ${res.status}`);
        const decoder = new TextDecoder();
        let buf = "";
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buf += decoder.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            for (const line of block.split("\n")) {
              if (!line.startsWith("data: ")) continue;
              let event: OcEvent;
              try { event = JSON.parse(line.slice(6)); } catch { continue; }
              if (event.type === "server.connected") {
                if (connectedBefore) for (const stack of this.stacks.values()) stack.at(-1)?.onReconnect();
                connectedBefore = true;
                continue;
              }
              const sid = event.data?.sessionID;
              if (sid) this.stacks.get(sid)?.at(-1)?.onEvent(event);
            }
          }
        }
      } catch { /* dropped; retry below */ }
      if (this.alive) await new Promise((r) => setTimeout(r, 500));
    }
  }

  kill() {
    this.alive = false;
    this.streamAbort?.abort();
    this.proc.kill();
  }
}

export class OpencodeApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const g = globalThis as typeof globalThis & { __thunkOpencodeServer?: Promise<OpencodeServer> };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

async function writeConfig(mcp: { url: string; token: string }) {
  const dir = path.join(opencodeDir(), "config", "opencode");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const config = {
    share: "disabled",
    automations: false,
    policies: [
      { action: "tool.use", resource: "generate_image", effect: "deny" },
      { action: "provider.use", resource: "opencode", effect: "deny" },
    ],
    mcp: { servers: { [MCP_SERVER_NAME]: { type: "remote", url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` }, oauth: false, codemode: false } } },
  };
  await writeFile(path.join(dir, "opencode.json"), JSON.stringify(config, null, 2), { mode: 0o600 });
  // A global AGENTS.md also stops OpenCode falling back to ~/.claude/CLAUDE.md. Per-session instructions go through its API.
  await writeFile(path.join(dir, "AGENTS.md"), "You are a worker in Thunk. Follow the session instructions Thunk gives you.\n");
}

async function start(keys: { env: string; key: string }[], hash: string): Promise<OpencodeServer> {
  const mcp = await mcpEndpoint();
  await writeConfig(mcp);
  const root = opencodeDir();
  const password = randomBytes(24).toString("hex");
  const port = await freePort();
  const childEnv: Record<string, string> = {};
  for (const name of PASS_ENV) if (process.env[name]) childEnv[name] = process.env[name]!;
  Object.assign(childEnv, {
    XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"),
    XDG_CACHE_HOME: path.join(root, "cache"),
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_FREE_MODELS: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
  });
  for (const k of keys) childEnv[k.env] = k.key;
  const proc = spawn(opencodeBinary(), ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { env: childEnv as NodeJS.ProcessEnv, stdio: ["ignore", "ignore", "pipe"] });
  const stderrTail: string[] = [];
  proc.stderr?.on("data", (d: Buffer) => {
    stderrTail.push(d.toString());
    if (stderrTail.length > 20) stderrTail.shift();
  });
  const spawnError = new Promise<never>((_, reject) => proc.once("error", reject));
  spawnError.catch(() => {});
  process.once("exit", () => proc.kill());
  const server = new OpencodeServer(`http://127.0.0.1:${port}`, "Basic " + Buffer.from(`opencode:${password}`).toString("base64"), proc, hash, stderrTail);
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (!server.isAlive) throw await server.exited;
    try {
      await Promise.race([server.api("GET", "/api/info", undefined, { timeoutMs: 2000 }), spawnError]);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error("OpenCode is not installed (run npm install, or set OPENCODE_BIN).");
      if (Date.now() > deadline) {
        server.kill();
        throw new Error(`opencode serve did not start: ${(err as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  void server.pump();
  return server;
}

async function providerKeys() {
  const keys = await openModelKeys();
  return keys.map((k) => ({ env: OPEN_MODEL_PROVIDERS.find((p) => p.id === k.provider)!.env, key: k.key }));
}

/**
 * The running server, started on first use. A key change restarts it once no session is attached,
 * since OpenCode reads provider keys from its environment.
 */
export async function opencodeServer(): Promise<OpencodeServer> {
  const keys = await providerKeys();
  const hash = createHash("sha256").update(JSON.stringify(keys)).digest("hex");
  const current = g.__thunkOpencodeServer;
  if (current) {
    const server = await current.catch(() => null);
    if (server?.isAlive && (server.configHash === hash || server.sessionCount > 0)) return server;
    if (g.__thunkOpencodeServer === current) {
      server?.kill();
      g.__thunkOpencodeServer = undefined;
    }
  }
  const next = (g.__thunkOpencodeServer ??= start(keys, hash));
  next.catch(() => {
    if (g.__thunkOpencodeServer === next) g.__thunkOpencodeServer = undefined;
  });
  return next;
}

export async function configuredProviders() {
  return (await openModelKeys()).map((k) => k.provider);
}
