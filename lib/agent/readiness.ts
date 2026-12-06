export type AgentReadiness = { state: "ready" | "missing" | "signed-out" | "unavailable"; message: string; command?: string };
import type { AgentProvider } from "./types";
export type AgentStatuses = Record<AgentProvider, AgentReadiness>;
const INSTALL: Record<AgentProvider, string> = { claude: "npm install -g @anthropic-ai/claude-code", codex: "npm install -g @openai/codex", opencode: "npm install" };
export function checkResult(provider: AgentProvider, result: { missing?: boolean; signedIn?: boolean; error?: boolean }): AgentReadiness {
  if (result.missing) return { state: "missing", message: "Not installed", command: INSTALL[provider] };
  if (provider === "opencode" && result.signedIn === false) return { state: "signed-out", message: "Add a provider key in Settings → Agents" };
  if (result.signedIn === false) return { state: "signed-out", message: "Sign in to start sessions", command: provider === "claude" ? "claude auth login" : "codex login" };
  if (result.error) return { state: "unavailable", message: "Could not check this agent. Check again or inspect its installation." };
  if (provider === "opencode") return { state: "ready", message: "Provider key added" };
  return { state: "ready", message: result.signedIn ? "Signed in" : "Installed · sign-in not verified" };
}
