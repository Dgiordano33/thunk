// Model tiers the chief routes work by. Client-safe: no server imports.

export type ModelTier = "cheap" | "standard" | "strong";

export const MODEL_TIERS: readonly { tier: ModelTier; label: string; models: readonly string[]; use: string }[] = [
  {
    tier: "cheap", label: "Cheap/fast",
    models: ["deepseek/deepseek-v4-pro", "claude-sonnet-5-5", "claude-haiku-5-5"],
    use: "well-specified, self-contained work: small fixes, tests, docs, copy, mechanical refactors, scouts. Fan several out in parallel.",
  },
  {
    tier: "standard", label: "Standard",
    models: ["claude-opus-5-5", "gpt-6.2-sol"],
    use: "multi-file features, bugs with an unclear cause, changes to shared code.",
  },
  {
    tier: "strong", label: "Strong",
    models: ["claude-fable-5-1", "gpt-6.2-astra"],
    use: "architecture and design, hard debugging, security-sensitive changes, and work the standard tier got rejected on.",
  },
];

export function tierOf(model: string | null | undefined): ModelTier | null {
  return MODEL_TIERS.find((t) => model && t.models.includes(model))?.tier ?? null;
}

/** The chief's routing rules. */
export function modelRoutingPrompt() {
  return `Model routing. Choose a model for every task (model on delegate, or on each delegate_plan task) and show it in the plan. Tiers:
${MODEL_TIERS.map((t) => `- ${t.label}: ${t.models.join(", ")}. For ${t.use}`).join("\n")}
Start each task on the lowest tier likely to be accepted in one round. After a rejected round, move the task up one tier instead of retrying the same model. workers_history gives each model's tier, cost and first-round acceptance: when a model is usually rejected on similar work, start a tier higher; when a cheaper one is usually accepted, prefer it. If a model is unavailable, use another in the same tier. Use race with 2–3 models only when the approach is uncertain or quality matters more than cost; judge the racers' reports, then call workers_pick. A model the person names always wins.`;
}
