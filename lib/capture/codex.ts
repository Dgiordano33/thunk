import "server-only";
import { tmpdir } from "node:os";
import { CodexRpc } from "@/lib/agent/codex/rpc";

export const RELAY_FALLBACK_MODEL = "gpt-6.2-sol";

/** Run the router in a short-lived, read-only Codex thread without Thunk tools. */
export async function routeWithCodex(prompt: string, signal: AbortSignal, instructions: string) {
  signal.throwIfAborted();
  let threadId: string;
  let answer: string | undefined;
  const result = Promise.withResolvers<string>();
  const rpc = new CodexRpc({
    cwd: tmpdir(),
    onNotification(method, params) {
      if (method !== "item/completed" && method !== "turn/completed") return;
      const { threadId: source, item, turn } = params as {
        threadId?: string;
        item?: { type: string; text?: string };
        turn?: { status: string; error?: { message: string } };
      };
      if (source !== threadId) return;
      if (method === "item/completed" && item?.type === "agentMessage") answer = item.text;
      if (method === "turn/completed") {
        if (turn?.status === "completed" && answer) result.resolve(answer);
        else result.reject(new Error(turn?.error?.message ?? "Codex routing returned no answer."));
      }
    },
  });
  const stop = () => rpc.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const start = async () => {
      await rpc.initialize();
      const { thread } = await rpc.request<{ thread: { id: string } }>("thread/start", {
        model: RELAY_FALLBACK_MODEL,
        cwd: tmpdir(),
        sandbox: "read-only",
        approvalPolicy: "never",
        ephemeral: true,
        developerInstructions: instructions,
        config: { mcp_servers: {}, web_search: "disabled", features: { shell_tool: false, apps: false } },
      });
      threadId = thread.id;
      await rpc.request("turn/start", { threadId, input: [{ type: "text", text: prompt, text_elements: [] }] });
    };
    const [answer] = await Promise.race([
      Promise.all([result.promise, start()]),
      rpc.exited.then(() => { throw new Error(signal.aborted ? "Codex routing timed out." : "Codex exited during routing."); }),
    ]);
    return answer;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
