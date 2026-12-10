import "server-only";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { emit, setState, type LiveSession, type TurnState } from "./session-registry";
import { recordToolUse } from "@/lib/context/record";
import { claudeUsageError } from "./claude-usage";

const MAX_TOOL_RESULT_CHARS = 20_000;

/** Translate one Claude Agent SDK message into harness events. */
export function handleMessage(live: LiveSession, msg: SDKMessage) {
  const usageError = claudeUsageError(msg);
  if (usageError) emit(live, { type: "error", message: usageError });
  switch (msg.type) {
    case "system": {
      if (msg.subtype === "task_started" && !msg.ambient && !msg.skip_transcript) {
        const tool = live.events.findLast(e => e.type === "tool_use" && e.toolUseId === msg.tool_use_id);
        const launchedInBackground = tool?.type === "tool_use" && tool.name === "Bash" &&
          (tool.input as { run_in_background?: boolean } | null)?.run_in_background === true;
        if (msg.subagent_type || msg.task_type === "local_agent" || msg.is_backgrounded || launchedInBackground) {
          emit(live, { type: "background_task", taskId: msg.run_id ?? msg.task_id, description: msg.description.slice(0, 200) || "Background task" });
        }
        return;
      }
      if (msg.subtype === "task_notification") {
        emit(live, { type: "background_task", taskId: msg.run_id ?? msg.task_id });
        return;
      }
      if (msg.subtype !== "init") return;
      const changed =
        live.meta.sdkSessionId !== msg.session_id ||
        live.meta.model !== msg.model ||
        live.meta.permissionMode !== msg.permissionMode ||
        !live.events.some((e) => e.type === "init");
      live.meta.sdkSessionId = msg.session_id;
      live.meta.model = msg.model;
      live.meta.permissionMode = msg.permissionMode;
      if (changed) {
        emit(live, {
          type: "init",
          sdkSessionId: msg.session_id,
          model: msg.model,
          cwd: msg.cwd,
          permissionMode: msg.permissionMode,
          tools: msg.tools,
        });
      }
      return;
    }

    case "stream_event": {
      if (msg.parent_tool_use_id) return;
      const ev = msg.event;
      if (ev.type === "message_start") {
        const turn = ensureTurn(live, true);
        turn.streamedMessageIds.add(ev.message.id);
      } else if (ev.type === "content_block_start" && ev.content_block.type === "text") {
        const turn = ensureTurn(live);
        if (turn.segmentText && !turn.lastPartWasTool) appendText(live, turn, "\n\n");
      } else if (ev.type === "content_block_delta") {
        const turn = ensureTurn(live);
        if (ev.delta.type === "text_delta") appendText(live, turn, ev.delta.text);
        else if (ev.delta.type === "thinking_delta")
          emit(live, { type: "thinking_delta", turnId: turn.id, text: ev.delta.thinking });
      }
      return;
    }

    case "assistant": {
      if (msg.parent_tool_use_id) return;
      const streamed = live.turn?.streamedMessageIds.has(msg.message.id) ?? false;
      const turn = ensureTurn(live, !streamed);
      for (const block of msg.message.content) {
        if (block.type === "text" && !streamed) {
          if (turn.segmentText && !turn.lastPartWasTool) appendText(live, turn, "\n\n");
          appendText(live, turn, block.text);
        } else if (block.type === "tool_use") {
          turn.lastPartWasTool = true;
          recordToolUse(live.id, block.name, block.input);
          emit(live, {
            type: "tool_use",
            turnId: turn.id,
            toolUseId: block.id,
            name: block.name,
            input: block.input,
          });
        }
      }
      return;
    }

    case "user": {
      if (msg.parent_tool_use_id) return;
      const content = msg.message.content;
      if (!Array.isArray(content)) return;
      for (const block of content) {
        if (block.type !== "tool_result") continue;
        emit(live, {
          type: "tool_result",
          toolUseId: block.tool_use_id,
          content: stringifyToolResult(block.content),
          isError: Boolean(block.is_error),
        });
      }
      return;
    }

    case "result": {
      if (live.turn) finishTurn(live, live.turn, true);
      emit(live, {
        type: "result",
        subtype: msg.subtype,
        isError: msg.is_error,
        costUsd: msg.total_cost_usd,
        numTurns: msg.num_turns,
        durationMs: msg.duration_ms,
        usage: msg.usage && {
          inputTokens: msg.usage.input_tokens,
          outputTokens: msg.usage.output_tokens,
          cacheReadTokens: msg.usage.cache_read_input_tokens,
          cacheCreationTokens: msg.usage.cache_creation_input_tokens,
        },
      });
      if (live.pending.size === 0) setState(live, "idle");
      return;
    }
  }
}

/**
 * Get the current turn, starting one if needed. A queued follow-up marks the turn as `split`;
 * only honor that at the start of a new API message so an in-flight response isn't cut in two.
 */
export function ensureTurn(live: LiveSession, newMessage = false): TurnState {
  if (newMessage && live.turn?.split) finishTurn(live, live.turn, false);
  if (live.turn) return live.turn;
  const turn: TurnState = {
    id: crypto.randomUUID(),
    segmentText: "",
    lastPartWasTool: false,
    split: false,
    streamedMessageIds: new Set(),
  };
  live.turn = turn;
  emit(live, { type: "turn_start", turnId: turn.id });
  if (live.meta.status !== "awaiting") setState(live, "running");
  return turn;
}

export function appendText(live: LiveSession, turn: TurnState, text: string) {
  if (!text) return;
  if (turn.lastPartWasTool) {
    turn.segmentText = "";
    turn.lastPartWasTool = false;
  }
  turn.segmentText += text;
  emit(live, { type: "text_delta", turnId: turn.id, text });
}

export function finishTurn(live: LiveSession, turn: TurnState, final: boolean) {
  live.turn = null;
  const markdown = turn.lastPartWasTool ? "" : turn.segmentText.trim();
  const documentId = final && markdown ? crypto.randomUUID() : null;
  const parent = documentId ? live.pendingRevision : null;
  if (documentId) live.pendingRevision = null;
  emit(live, {
    type: "turn_complete",
    turnId: turn.id,
    documentId,
    markdown,
    parentDocumentId: parent?.documentId,
    version: parent ? parent.version + 1 : 1,
  });
}

export function stringifyToolResult(content: unknown): string {
  let text: string;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content))
    text = content
      .map((c) =>
        c && typeof c === "object" && "type" in c && c.type === "text" && "text" in c
          ? String(c.text)
          : `[${(c as { type?: string })?.type ?? "content"}]`,
      )
      .join("\n");
  else text = content == null ? "" : JSON.stringify(content);
  return text.length > MAX_TOOL_RESULT_CHARS
    ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n… [truncated ${text.length - MAX_TOOL_RESULT_CHARS} chars]`
    : text;
}
