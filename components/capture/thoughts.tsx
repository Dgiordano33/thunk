"use client";
import type { Capture } from '@/lib/capture/types';
import type { Captures } from './use-captures';
import { parseThread } from '@/lib/capture/thread';
import { ReviewParts } from '@/components/inbox/review-card';

const STATE: Record<Capture['status'], string> = { routing: 'Routing', queued: 'Queued', working: 'Working', ready: 'Answered', kept: 'Conversation closed', discarded: 'Discarded', failed: 'Interrupted' };
const minutes = (row: Capture) => Math.max(0, Math.round((Date.parse(row.updated_at) - Date.parse(row.created_at)) / 60000));

/**
 * Thoughts that don't need you yet (routing, queued, working) or need a retry. New thoughts come from the Capture bar.
 * Ready thoughts are Decisions in the feed below, in time order with everything else; `inFeed` names those.
 */
export function Thoughts({ projects, captures, inFeed }: { projects: { id: string; name: string }[]; captures: Captures; inFeed: Set<string> }) {
  const { rows, error, act, retry, rule, setRule, pending } = captures;
  const quiet = rows.filter((r) => !inFeed.has(r.id));
  if (!error && !rule && quiet.length === 0) return null;
  const name = (row: Capture) => projects.find((p) => p.id === row.project_id)?.name ?? 'Home';
  return <section aria-label="Thoughts" className="shrink-0 space-y-3 border-b px-5 py-4 sm:px-8">
    {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
    {rule && <p role="status" className="text-xs">Save this redirect as a Home routing rule? <button className="underline" onClick={() => { void act(rule.id, 'rule', rule.text); setRule(null); }}>Save rule</button> <button className="ml-2 underline" onClick={() => setRule(null)}>Not now</button></p>}
    {quiet.length > 0 && <ul aria-label="Thoughts in progress" className="max-h-48 space-y-1 overflow-y-auto">
      {quiet.map((row) => <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <a href={`/inbox/relays/${row.id}`} className="min-w-0 flex-1 truncate hover:underline" title={row.text}>{row.text}</a>
        <span role="status" className="text-muted-foreground shrink-0 text-xs">{row.status === 'routing' ? STATE.routing : `${STATE[row.status]} · ${name(row)}`}</span>
        {row.session_id && row.workspace_id && <a className="shrink-0 text-xs underline" href={`/w/${row.workspace_id}/s/${row.session_id}`}>Open session</a>}
        {row.status === 'ready' && <button className="shrink-0 text-xs underline" disabled={pending.has(row.id)} onClick={() => void act(row.id, 'close')}>Close conversation</button>}
        {row.status !== 'routing' && <button className="shrink-0 text-xs underline" disabled={pending.has(row.id)} onClick={() => void act(row.id, 'discard')}>Stop & discard</button>}
        {row.summary && <details className="basis-full text-sm"><summary className="text-muted-foreground cursor-pointer text-xs">Conversation · {parseThread(row.summary).at(-1)?.who === 'you' ? 'your reply is saved' : 'previous answer'}</summary><ol className="mt-2 space-y-2">{parseThread(row.summary).map((turn, i) => <li key={i}><span className="text-muted-foreground block text-xs">{turn.who === 'you' ? 'You' : 'Chief'}</span><p className="whitespace-pre-wrap">{turn.text}</p></li>)}</ol></details>}
        {row.status === 'queued' && <p className="text-muted-foreground basis-full text-xs">Your message is saved and waiting for the chief to finish its current turn.</p>}
        {row.status === 'failed' && (row.session_id ? <div className="basis-full space-y-2 text-xs">
          <p role="alert" className="text-destructive whitespace-pre-wrap">{row.error}</p>
          <button disabled={pending.has(row.id)} className="rounded border px-2 py-1 disabled:opacity-50" onClick={() => void act(row.id, 'resume')}>{pending.has(row.id) ? 'Resuming…' : 'Resume unfinished work'}</button>
        </div> : <RetryForm row={row} projects={projects} onRetry={retry} />)}
      </li>)}
    </ul>}
  </section>;
}

function RetryForm({ row, projects, onRetry }: { row: Capture; projects: { id: string; name: string }[]; onRetry: (id: string, projectId?: string) => Promise<void> }) {
  return <form className="flex basis-full items-center gap-2 text-xs" onSubmit={(e) => { e.preventDefault(); void onRetry(row.id, String(new FormData(e.currentTarget).get('projectId') || '') || undefined); }}>
    <span role="alert" className="text-destructive min-w-0 flex-1 whitespace-pre-wrap" title={row.error ?? ''}>{row.error}</span>
    <select name="projectId" aria-label="Retry project" className="rounded border bg-background px-1 py-0.5"><option value="">Choose automatically</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
    <button className="rounded border px-2 py-0.5">Retry</button>
  </form>;
}

const viaChief = (row: Capture) => !row.task_id && Boolean(row.project_id && row.session_id);

/**
 * The body of a ready thought's Decision card. A thought a chief handled reads as a conversation with that chief,
 * with a reply field; a Home scout's shows what it assumed and did.
 */
export function ThoughtReview({ row, tab, onRedirect, pending = false }: { row: Capture; tab: number; pending?: boolean; onRedirect: (text: string) => void }) {
  const chief = viaChief(row);
  const turns = parseThread(row.summary);
  return <div className="mt-2 space-y-2 text-sm">
    {chief ? <ol aria-label="Conversation with the chief" className="space-y-2">
      <li><span className="text-muted-foreground block text-xs">You</span><span className="whitespace-pre-wrap">{row.text}</span></li>
      {turns.map((turn, i) => <li key={i} className={turn.who === 'chief' ? 'border-l-2 pl-3' : undefined}><span className="text-muted-foreground block text-xs">{turn.who === 'chief' ? 'Chief' : 'You'}</span><span className="whitespace-pre-wrap">{turn.text}</span></li>)}
    </ol> : <>
      <p><span className="text-muted-foreground text-xs">You said </span>{row.text}</p>
      {row.assumptions.length > 0 && <p><span className="text-muted-foreground text-xs">Assumed </span>{row.assumptions.join(' · ')}</p>}
      {turns.map((turn,i)=><div key={i}><span className="text-muted-foreground text-xs">{turn.who==="you"?"You":"Did"} </span><span className="whitespace-pre-wrap">{turn.text}</span></div>)}
    </>}
    {!chief && row.mode === 'worktree' && row.status === 'ready' && row.session_id && row.workspace_id && <ReviewParts sessionId={row.session_id} workspaceId={row.workspace_id} tab={tab} />}
    {row.next_step && <p><span className="text-muted-foreground text-xs">{chief ? 'Waiting on your go-ahead ' : 'Next '}</span>{row.next_step}</p>}
    {!chief && <p className="text-muted-foreground font-mono text-[11px]">${Number(row.cost_usd).toFixed(4)} · {minutes(row)} min since capture{row.diff_stat ? ` · ${JSON.stringify(row.diff_stat)}` : ''}</p>}
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); const text = String(new FormData(e.currentTarget).get('text') ?? ''); onRedirect(text); }}>
      <input disabled={pending} name="text" data-redirect="" tabIndex={tab} aria-label={chief ? 'Reply to the chief' : 'Reply to the scout'} placeholder={chief ? 'Reply to the chief…' : 'Reply… (#project moves it)'} required className="min-w-0 flex-1 rounded border bg-background px-2 py-1 text-sm" />
      <button disabled={pending} tabIndex={tab} className="rounded border px-2 text-sm">{pending ? "Sending…" : "Send"}</button>
    </form>
  </div>;
}
