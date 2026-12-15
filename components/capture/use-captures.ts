"use client";
import { subscribeAppEvents } from "@/lib/client/app-events";
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Capture } from '@/lib/capture/types';

/** Open captures, kept current over the captures event stream, plus the actions a row can take. */
export function useCaptures() {
  const [rows, setRows] = useState<Capture[]>([]);
  const [limit, setLimit] = useState(8);
  const [error, setError] = useState('');
  const inflight = useRef(new Set<string>());
  const [pending, setPending] = useState<Set<string>>(new Set());
  // A redirect that names a project offers to keep that routing as a Home rule.
  const [rule, setRule] = useState<{ id: string; text: string } | null>(null);
  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/captures');
      if (!r.ok) throw new Error('Could not load thoughts');
      const data = await r.json();
      setRows(data.captures); setLimit(data.limit); setError('');
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => {
    const unsubscribe = subscribeAppEvents("captures", { onOpen: () => void refresh(), onEvent: () => void refresh() });
    return () => unsubscribe();
  }, [refresh]);
  const act = useCallback(async function act(id: string, action: string, text?: string, expectedUpdate?: string): Promise<boolean> {
    if (inflight.current.has(id)) return false;
    inflight.current.add(id); setPending(new Set(inflight.current));
    try {
      const r = await fetch(`/api/captures/${id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, expectedUpdate }) });
      if (!r.ok) throw new Error((await r.json()).error);
      await refresh();
      if (action === 'redirect' && text?.includes('#')) setRule({ id, text });
      if (action === 'discard') toast('Thought discarded', { action: { label: 'Undo', onClick: () => void act(id, 'restore') } });
      return true;
    } catch (e) { setError((e as Error).message); return false; }
    finally { inflight.current.delete(id); setPending(new Set(inflight.current)); }
  }, [refresh]);
  const retry = useCallback(async (id: string, projectId?: string) => {
    if (inflight.current.has(id)) return;
    inflight.current.add(id); setPending(new Set(inflight.current));
    try {
    const r = await fetch(`/api/captures/${id}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId }) });
    if (!r.ok) throw new Error((await r.json()).error);
    await refresh();
    } catch(e) { setError((e as Error).message); }
    finally { inflight.current.delete(id); setPending(new Set(inflight.current)); }
  }, [refresh]);
  return { rows, pending, limit, error, refresh, act, retry, rule, setRule };
}
export type Captures = ReturnType<typeof useCaptures>;
