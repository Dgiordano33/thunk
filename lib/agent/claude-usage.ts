import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

export function isClaudeUsageLimit(message: string) {
  return /\b(?:rate[_ -]limit(?:ed|_error)?|(?:hit|reached|exceeded) your [^.\n]*limit|usage limit|credit balance is too low|out of credits|insufficient[_ ](?:quota|credits)|credits_required)\b/i.test(message);
}

export function claudeUsageError(msg: SDKMessage): string | undefined {
  if (msg.type === "assistant" && !msg.parent_tool_use_id && msg.error === "rate_limit")
    return "Anthropic rate limit reached.";
  if (msg.type === "rate_limit_event" && msg.rate_limit_info.status === "rejected" &&
      !["allowed", "allowed_warning"].includes(msg.rate_limit_info.overageStatus ?? ""))
    return "Anthropic usage limit reached.";
  if (msg.type === "result" && msg.is_error)
    return (msg.subtype === "success" ? [msg.result] : msg.errors).find(isClaudeUsageLimit);
}
