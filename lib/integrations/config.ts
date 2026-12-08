import "server-only";
import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readOptional, replaceFile, withFileLock } from "@/lib/notes/file-write";
import { sharedConfigDir } from "@/lib/projects/paths";
import { OPEN_MODEL_PROVIDERS, type OpenModelProviderId } from "@/lib/agent/opencode/providers";

/**
 * Integration credentials, in `~/.thunk/config/integrations.json` (0600). Agents may not read, edit or write it
 * (lib/agent/options.ts). SLACK_BOT_TOKEN, SLACK_USER_ID, LINEAR_API_KEY and open-model keys such as DEEPSEEK_API_KEY
 * in the environment win over the file.
 */
const Integrations = z.object({
  slack: z.object({
    botToken: z.string().optional(),
    /** Your Slack member ID: Thunk DMs you through the bot. */
    userId: z.string().optional(),
    enabled: z.boolean().default(false),
  }).default({ enabled: false }),
  linear: z.object({
    apiKey: z.string().optional(),
    /** Thunk project id → the Linear team whose issues assigned to you become its tasks. */
    projects: z.record(z.string(), z.object({ teamId: z.string(), teamKey: z.string(), teamName: z.string() })).default({}),
    /** Move issues when their tasks start or finish in Thunk (lib/integrations/linear/writeback.ts). */
    writeBack: z.boolean().default(true),
  }).default({ projects: {}, writeBack: true }),
  /** API keys for open-model providers run through OpenCode, by provider id (lib/agent/opencode/providers.ts). */
  openModels: z.object({
    keys: z.record(z.string(), z.string()).default({}),
  }).default({ keys: {} }),
});
type Integrations = z.infer<typeof Integrations>;

export const integrationsFile = () => path.join(sharedConfigDir(), "integrations.json");

async function read(): Promise<{ config: Integrations; raw: string | null }> {
  const raw = await readOptional(integrationsFile()).catch(() => null);
  try { return { config: Integrations.parse(raw ? JSON.parse(raw) : {}), raw }; }
  catch { return { config: Integrations.parse({}), raw }; }
}

export type SlackSettings = { botToken: string | null; userId: string | null; enabled: boolean; tokenFromEnv: boolean; userFromEnv: boolean };

export async function slackSettings(): Promise<SlackSettings> {
  const { slack } = (await read()).config;
  const envToken = process.env.SLACK_BOT_TOKEN?.trim();
  const envUser = process.env.SLACK_USER_ID?.trim();
  return { botToken: envToken || slack.botToken || null, userId: envUser || slack.userId || null, enabled: slack.enabled, tokenFromEnv: Boolean(envToken), userFromEnv: Boolean(envUser) };
}

async function write(mutate: (config: Integrations) => Integrations) {
  const file = integrationsFile();
  await withFileLock(file, async () => {
    const { config, raw } = await read();
    await mkdir(sharedConfigDir(), { recursive: true, mode: 0o700 });
    await replaceFile(file, JSON.stringify(mutate(config), null, 2) + "\n", raw);
    await chmod(file, 0o600);
  });
}

export type LinearTeamLink = Integrations["linear"]["projects"][string];
export type LinearSettings = { apiKey: string | null; keyFromEnv: boolean; projects: Record<string, LinearTeamLink>; writeBack: boolean };

export async function linearSettings(): Promise<LinearSettings> {
  const { linear } = (await read()).config;
  const envKey = process.env.LINEAR_API_KEY?.trim();
  return { apiKey: envKey || linear.apiKey || null, keyFromEnv: Boolean(envKey), projects: linear.projects, writeBack: linear.writeBack };
}

/** `apiKey: ""` clears the stored key. A project mapped to null stops syncing; its tasks stay. */
export async function updateLinearSettings(patch: { apiKey?: string; projects?: Record<string, LinearTeamLink | null>; writeBack?: boolean }) {
  await write((config) => {
    const linear = { ...config.linear, projects: { ...config.linear.projects } };
    if (patch.apiKey !== undefined) linear.apiKey = patch.apiKey.trim() || undefined;
    if (patch.writeBack !== undefined) linear.writeBack = patch.writeBack;
    for (const [projectId, link] of Object.entries(patch.projects ?? {})) {
      if (link) linear.projects[projectId] = link;
      else delete linear.projects[projectId];
    }
    return { ...config, linear };
  });
}

/** `botToken: ""` clears the stored token; leaving it out keeps it. */
export async function updateSlackSettings(patch: { botToken?: string; userId?: string; enabled?: boolean }) {
  await write((config) => {
    const slack = { ...config.slack };
    if (patch.botToken !== undefined) slack.botToken = patch.botToken.trim() || undefined;
    if (patch.userId !== undefined) slack.userId = patch.userId.trim() || undefined;
    if (patch.enabled !== undefined) slack.enabled = patch.enabled;
    return { ...config, slack };
  });
}

/** What the browser may see: never the token itself. */
export function publicSlack(s: SlackSettings) {
  return { hasToken: Boolean(s.botToken), tokenHint: s.botToken ? `…${s.botToken.slice(-4)}` : null, userId: s.userId, enabled: s.enabled, tokenFromEnv: s.tokenFromEnv, userFromEnv: s.userFromEnv };
}
export type PublicSlack = ReturnType<typeof publicSlack>;

export type OpenModelKey = { provider: OpenModelProviderId; key: string; fromEnv: boolean };

/** Configured open-model provider keys; the environment wins over the file. */
export async function openModelKeys(): Promise<OpenModelKey[]> {
  const { openModels } = (await read()).config;
  return OPEN_MODEL_PROVIDERS.flatMap((p) => {
    const envKey = process.env[p.env]?.trim();
    const key = envKey || openModels.keys[p.id]?.trim();
    return key ? [{ provider: p.id, key, fromEnv: Boolean(envKey) }] : [];
  });
}

/** `key: ""` clears the stored key. */
export async function updateOpenModelKey(provider: OpenModelProviderId, key: string) {
  await write((config) => {
    const keys = { ...config.openModels.keys };
    if (key.trim()) keys[provider] = key.trim();
    else delete keys[provider];
    return { ...config, openModels: { ...config.openModels, keys } };
  });
}

/** What the browser may see: never the key itself. */
export function publicOpenModelKeys(keys: OpenModelKey[]) {
  return OPEN_MODEL_PROVIDERS.map((p) => {
    const k = keys.find((x) => x.provider === p.id);
    return { provider: p.id, hasKey: Boolean(k), keyHint: k ? `…${k.key.slice(-4)}` : null, fromEnv: k?.fromEnv ?? false };
  });
}
export type PublicOpenModelKey = ReturnType<typeof publicOpenModelKeys>[number];
