import { handle } from "@/lib/api/http";
import { listCodexModels } from "@/lib/agent/codex/models";
import { listOpencodeModels } from "@/lib/agent/opencode/models";
import { CLAUDE_MODELS } from "@/lib/agent/types";

export const dynamic = "force-dynamic";

/**
 * Claude models are fixed; Codex models come from the local Codex install, if it's there and signed in;
 * open models come from OpenCode for the providers with a key in Settings → Integrations.
 */
export const GET = handle(async () => {
  const settle = <T,>(p: Promise<T[]>) => p.then((models) => ({ models, error: null }), (err: Error) => ({ models: [] as T[], error: err.message }));
  const [codex, opencode] = await Promise.all([settle(listCodexModels()), settle(listOpencodeModels())]);
  return Response.json({ models: [...CLAUDE_MODELS, ...codex.models, ...opencode.models], codexError: codex.error, opencodeError: opencode.error });
});
