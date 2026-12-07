import assert from "node:assert/strict";
import test from "node:test";
import { MODEL_TIERS, modelRoutingPrompt, tierOf } from "./model-tiers.ts";

test("each model sits in exactly one tier", () => {
  const all = MODEL_TIERS.flatMap((t) => t.models);
  assert.equal(new Set(all).size, all.length);
  assert.equal(tierOf("deepseek/deepseek-v4-pro"), "cheap");
  assert.equal(tierOf("claude-haiku-5-5"), "cheap");
  assert.equal(tierOf("gpt-6.2-sol"), "standard");
  assert.equal(tierOf("claude-fable-5-1"), "strong");
  assert.equal(tierOf("deepseek/deepseek-flash"), null);
  assert.equal(tierOf(null), null);
});

test("the chief's routing rules list every tier and the escalation rule", () => {
  const prompt = modelRoutingPrompt();
  for (const t of MODEL_TIERS) assert.ok(prompt.includes(`${t.label}: ${t.models.join(", ")}`));
  assert.match(prompt, /move the task up one tier/);
  assert.match(prompt, /workers_pick/);
});
