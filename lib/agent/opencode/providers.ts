// Shared between server and client. Keep free of server-only imports.

/**
 * Open-model providers Thunk can hold a key for. `env` is the variable OpenCode reads the key from;
 * `check` answers 200 to a valid key (sent as a bearer token).
 */
export const OPEN_MODEL_PROVIDERS = [
  { id: "deepseek", label: "DeepSeek", env: "DEEPSEEK_API_KEY", url: "https://platform.deepseek.com/api_keys", check: "https://api.deepseek.com/models" },
  { id: "openrouter", label: "OpenRouter", env: "OPENROUTER_API_KEY", url: "https://openrouter.ai/settings/keys", check: "https://openrouter.ai/api/v1/key" },
] as const;

export type OpenModelProviderId = (typeof OPEN_MODEL_PROVIDERS)[number]["id"];

export const isOpenModelProvider = (id: string): id is OpenModelProviderId => OPEN_MODEL_PROVIDERS.some((p) => p.id === id);

/** `deepseek/deepseek-flash` → provider `deepseek`, model `deepseek-flash`; the model part may itself contain `/`. */
export function splitOpenModel(model: string): { providerID: string; id: string } {
  const i = model.indexOf("/");
  return { providerID: model.slice(0, i), id: model.slice(i + 1) };
}
