import "server-only";
import type { ModelOption } from "../types";
import { OPEN_MODEL_PROVIDERS } from "./providers";
import { configuredProviders, opencodeServer } from "./server";

type OcModel = { id: string; providerID: string; name: string; type?: string; cost?: { input: number; output: number }[] };

const TTL_MS = 10 * 60_000;
const g = globalThis as typeof globalThis & { __thunkOpencodeModels?: { at: number; key: string; models: Promise<ModelOption[]> } };

/** Chat models of the providers with a key, as `provider/model` ids. Empty (and no server started) without a key. */
export async function listOpencodeModels(): Promise<ModelOption[]> {
  const providers = await configuredProviders();
  if (!providers.length) return [];
  const key = providers.join(",");
  const cached = g.__thunkOpencodeModels;
  if (cached && cached.key === key && Date.now() - cached.at < TTL_MS) return cached.models;
  const models = fetchModels(providers);
  g.__thunkOpencodeModels = { at: Date.now(), key, models };
  // Don't keep a failure, or an empty list from a catalog OpenCode was still loading: the next request retries.
  const forget = () => {
    if (g.__thunkOpencodeModels?.models === models) g.__thunkOpencodeModels = undefined;
  };
  models.then((list) => { if (!list.length) forget(); }, forget);
  return models;
}

async function fetchModels(providers: string[]): Promise<ModelOption[]> {
  const server = await opencodeServer();
  let list: OcModel[] = [];
  // OpenCode loads its catalog lazily; the first request can come back empty.
  for (let attempt = 0; attempt < 5 && !list.length; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 500));
    list = (await server.api<{ data: OcModel[] }>("GET", "/api/model")).data.filter((m) => providers.includes(m.providerID) && (m.type ?? "chat") === "chat");
  }
  const label = (id: string) => OPEN_MODEL_PROVIDERS.find((p) => p.id === id)?.label ?? id;
  return list.map((m) => {
    const cost = m.cost?.[0];
    return {
      id: `${m.providerID}/${m.id}`,
      label: m.name,
      provider: "opencode" as const,
      description: [label(m.providerID), cost ? `$${cost.input} / $${cost.output} per M tokens` : null].filter(Boolean).join(" · "),
    };
  });
}
