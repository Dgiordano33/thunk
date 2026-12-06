import { z } from "zod";
import { handle, HttpError, parseBody } from "@/lib/api/http";
import { OPEN_MODEL_PROVIDERS, type OpenModelProviderId } from "@/lib/agent/opencode/providers";
import { openModelKeys, publicOpenModelKeys, updateOpenModelKey } from "@/lib/integrations/config";

export const dynamic = "force-dynamic";

const status = async () => ({ providers: publicOpenModelKeys(await openModelKeys()) });

/** Open-model provider keys for Settings → Agents. Keys never leave the server. */
export const GET = handle(async () => Response.json(await status()));

export const PUT = handle(async (req: Request) => {
  const ids = OPEN_MODEL_PROVIDERS.map((p) => p.id) as [OpenModelProviderId, ...OpenModelProviderId[]];
  const body = await parseBody(req, z.object({ provider: z.enum(ids), apiKey: z.string().max(500) }));
  const provider = OPEN_MODEL_PROVIDERS.find((p) => p.id === body.provider)!;
  const key = body.apiKey.trim();
  // Check a new key before saving it, so a typo never replaces a working key.
  if (key) {
    const res = await fetch(provider.check, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res) throw new HttpError(502, `Could not reach ${provider.label} to check the key.`);
    if (res.status === 401 || res.status === 403) throw new HttpError(400, `${provider.label} rejected that key.`);
    if (!res.ok) throw new HttpError(502, `${provider.label} answered ${res.status} while checking the key.`);
  }
  await updateOpenModelKey(body.provider, key);
  return Response.json(await status());
});
