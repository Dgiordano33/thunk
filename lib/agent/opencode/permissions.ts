import path from "node:path";
import { readOnlyCommand } from "@/lib/workers/read-only";

/** One OpenCode permission rule; the last matching rule wins. */
export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" };

export type PolicyInput = {
  /** Harness permission mode: default, acceptEdits or bypassPermissions. */
  mode: string;
  /** Chiefs, scouts, memory sessions: never write. */
  readOnly: boolean;
  /** The top chief has no shell at all. */
  noShell: boolean;
  /** Thunk tool names this session has; the rest of the shared MCP catalog is hidden. */
  thunkTools: string[];
  /** Files no session may read (integrations.json, OpenCode's own config). */
  denyRead: string[];
};

/**
 * Session rules sent at create time. An allowlist: everything not named is denied, which also removes
 * OpenCode's extras (code mode, subagents, questions, web search, its own worktree tools) from the
 * catalog. `edit` and `external_directory` always ask so the driver can check paths (decide below);
 * `shell` asks unless the mode bypasses permissions.
 */
export function sessionRules(p: PolicyInput): Rule[] {
  const rules: Rule[] = [
    { action: "*", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "webfetch", resource: "*", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "ask" },
    ...p.thunkTools.map((name): Rule => ({ action: `thunk_${name}`, resource: "*", effect: "allow" })),
  ];
  if (!p.readOnly) rules.push({ action: "edit", resource: "*", effect: "ask" });
  if (!p.noShell) rules.push({ action: "shell", resource: "*", effect: !p.readOnly && p.mode === "bypassPermissions" ? "allow" : "ask" });
  for (const file of p.denyRead) rules.push({ action: "read", resource: file, effect: "deny" });
  return rules;
}

export type DecideInput = {
  action: string;
  resources: string[];
  mode: string;
  readOnly: boolean;
  cwd: string;
  /** Writable without asking in every writing mode: memory, notes, other repos, worktree Git metadata. */
  writableDirs: string[];
  /** Readable outside the cwd without asking (context dirs), for read-only sessions too. */
  readableDirs: string[];
  /** Never writable: Vault, project and shared config, OpenCode's own state. */
  protectedDirs: string[];
  /** Never reachable at all: OpenCode's own state (its config holds Thunk's MCP token). */
  hiddenDirs: string[];
};

export type Decision = { kind: "allow" } | { kind: "reject"; message: string } | { kind: "ask" };

const within = (file: string, dir: string) => {
  const rel = path.relative(dir, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
/** `external_directory` resources are globs such as `/tmp/*`; check the directory part. */
const globDir = (resource: string) => resource.replace(/\/\*+$/, "") || "/";

/** Answer an OpenCode permission request without the person, or say it needs a card. */
export function decide(d: DecideInput): Decision {
  const abs = (r: string) => path.resolve(d.cwd, r);
  switch (d.action) {
    case "shell": {
      if (!d.readOnly) return { kind: "ask" };
      for (const command of d.resources) {
        const ro = readOnlyCommand(command);
        if (!ro.ok) return { kind: "reject", message: ro.reason };
      }
      return { kind: "allow" };
    }
    case "edit": {
      const files = d.resources.map(abs);
      const blocked = files.find((f) => [...d.protectedDirs, ...d.hiddenDirs].some((dir) => within(f, dir)));
      if (blocked) return { kind: "reject", message: `${blocked} is managed by Thunk and can't be changed by an agent` };
      if (d.readOnly) return { kind: "reject", message: "file changes are not allowed" };
      if (d.mode === "bypassPermissions") return { kind: "allow" };
      const inside = (f: string) => d.writableDirs.some((dir) => within(f, dir));
      if (files.every(inside)) return { kind: "allow" };
      if (d.mode === "acceptEdits" && files.every((f) => within(f, d.cwd))) return { kind: "allow" };
      return { kind: "ask" };
    }
    case "external_directory": {
      const dirs = d.resources.map((r) => abs(globDir(r)));
      if (dirs.some((dir) => d.hiddenDirs.some((h) => within(dir, h) || within(h, dir))))
        return { kind: "reject", message: "that directory is managed by Thunk" };
      if (dirs.every((dir) => [...d.readableDirs, ...d.writableDirs].some((ok) => within(dir, ok)))) return { kind: "allow" };
      if (d.readOnly) return { kind: "reject", message: "this session only works in its own directory" };
      if (d.mode === "bypassPermissions") return { kind: "allow" };
      return { kind: "ask" };
    }
    default:
      return d.readOnly ? { kind: "reject", message: `${d.action} is not allowed` } : { kind: "ask" };
  }
}
