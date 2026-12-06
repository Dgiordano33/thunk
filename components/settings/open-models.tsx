"use client";
import { ExternalLinkIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { refreshAgents } from "@/components/onboarding/agent-status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OPEN_MODEL_PROVIDERS, type OpenModelProviderId } from "@/lib/agent/opencode/providers";
import { cn } from "@/lib/utils";

type ProviderStatus = { provider: OpenModelProviderId; hasKey: boolean; keyHint: string | null; fromEnv: boolean };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

/** Settings → Agents → Open models: provider keys for OpenCode workers. */
export function OpenModelsSettings() {
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => call<{ providers: ProviderStatus[] }>("/api/integrations/open-models").then((s) => { setProviders(s.providers); setError(null); }, (e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  return (
    <section className="space-y-2" aria-labelledby="open-models-title">
      <div className="space-y-1">
        <h3 id="open-models-title" className="text-sm font-medium">Open models</h3>
        <p className="text-muted-foreground text-xs">
          Add a provider key to run sessions and workers on open models through OpenCode. Inference is billed by the provider.
          The key is passed to OpenCode&apos;s environment, so commands a session runs can read it: use a key with a spending cap.
          OpenCode has no sandbox; its permission rules are the only barrier.
        </p>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {!providers && !error && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      {providers?.map((p) => <ProviderRow key={p.provider} status={p} onSaved={(next) => { setProviders(next); void refreshAgents(true); }} />)}
    </section>
  );
}

function ProviderRow({ status, onSaved }: { status: ProviderStatus; onSaved: (next: ProviderStatus[]) => void }) {
  const info = OPEN_MODEL_PROVIDERS.find((p) => p.id === status.provider)!;
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async (apiKey: string) => {
    setBusy(true); setMessage(null);
    try {
      const next = await call<{ providers: ProviderStatus[] }>("/api/integrations/open-models", { method: "PUT", body: JSON.stringify({ provider: status.provider, apiKey }) });
      onSaved(next.providers);
      setKey("");
      setMessage({ ok: true, text: apiKey ? "Saved." : "Removed." });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Something went wrong" });
    } finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded-lg border bg-background/60 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-sm">
          <strong>{info.label}</strong>
          <span className="text-muted-foreground"> · {status.hasKey ? `Key ${status.keyHint}${status.fromEnv ? ` from ${info.env}` : ""}` : "No key"}</span>
        </p>
        <a href={info.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">Get a key <ExternalLinkIcon className="size-3" /></a>
      </div>
      {status.fromEnv ? (
        <p className="text-xs text-muted-foreground">Set by {info.env} in the server environment, which wins over a saved key.</p>
      ) : (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (key.trim()) void save(key.trim()); }}>
          <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={status.hasKey ? "Replace key" : `${info.label} API key`} aria-label={`${info.label} API key`} className="h-8 max-w-xs flex-1 text-xs" />
          <Button type="submit" size="sm" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Save"}</Button>
          {status.hasKey && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void save("")}>Remove</Button>}
        </form>
      )}
      {message && <p role={message.ok ? "status" : "alert"} className={cn("text-xs", message.ok ? "text-muted-foreground" : "text-destructive")}>{message.text}</p>}
    </div>
  );
}
