'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpIcon, ChevronDownIcon } from 'lucide-react';
import { ModelSelect } from '@/components/chat/model-select';
import type { ModelOption } from '@/lib/agent/types';
import type { Rect } from '@/lib/board/focus';
import type { AskAgent } from '@/lib/board/pending';
import { BOARD_VERBS } from '@/lib/board/verbs';
import { AGENT_STATE, type AgentChoice } from './board-roster';
import { BOARD_PANEL, BoardButton, BoardMentions, BoardPopover, BoardShortcutHint, Hint } from './board-ui';
import { cn } from '@/lib/utils';

const AUTO = '@auto', NEW = '@new';

/**
 * The bar under a selection. Send pushes the selection to an agent as the prompt; typing first asks a question
 * about it. Under a thread it is the reply box.
 */
export function BoardAsk({ anchor, ids, subject, agents, models, defaultModel, thread, threadAgent, focus, quiet, send, leave, onExport }: {
    anchor: Rect; ids: string[]; subject: string; agents: AgentChoice[]; models: ModelOption[]; defaultModel: string;
    /** The selection already has replies under it, so this continues that conversation. */
    thread: boolean;
    /** The agent that wrote the thread under the selection; a reply goes back to it unless another is picked. */
    threadAgent?: string;
    /** Changes when the bar should take the keyboard; `agent` preselects a new agent. */
    focus: { key: number; agent: boolean };
    quiet: boolean;
    send: (prompt: string | undefined, agent: AskAgent) => void;
    leave: () => void;
    onExport: () => void;
}) {
    const [instruction, setInstruction] = useState('');
    const [selection, select] = useState(AUTO), [model, setModel] = useState(defaultModel), [allowRepoEdits, setAllow] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    // A new selection is a new ask: drop the draft and the agent picked for the last one.
    const key = ids.join(' '), [shown, setShown] = useState({ key, focus: focus.key });
    if (shown.key !== key || shown.focus !== focus.key) {
        setShown({ key, focus: focus.key });
        if (shown.key !== key) { setInstruction(''); setAllow(false); select(AUTO); setModel(defaultModel); }
        if (shown.focus !== focus.key && focus.agent) select(NEW);
    }
    useEffect(() => { if (focus.key) input.current?.focus({ preventScroll: true }); }, [focus.key]);

    const picked = agents.find(a => a.id === selection), replying = agents.find(a => a.id === threadAgent);
    const question = instruction.trim();
    const submit = () => {
        if (thread && !question) return;
        send(question || undefined, {
            ...(picked ? { agentId: picked.id, ...(model !== (picked.model ?? defaultModel) ? { model } : {}) } : {}),
            ...(selection === NEW ? { newAgent: true, model } : {}),
            ...(allowRepoEdits ? { allowRepoEdits: true } : {}),
        });
        setInstruction('');
        setAllow(false);
    };
    const label = thread ? `Reply about ${subject}` : `Ask about ${subject}`;
    return <div className="board-ask-anchor" hidden={quiet} style={{ left: anchor.x, top: anchor.y + anchor.height }}>
        <div className="board-unzoom board-ask" data-board-control>
            <form className={cn(BOARD_PANEL, 'board-ask-bar')} onSubmit={e => { e.preventDefault(); submit(); }}>
                <BoardMentions label={label} placeholder={thread ? 'Reply…' : 'Ask about this…'} input={input}
                    items={agents.map(a => ({ value: a.id, label: a.name }))} onChoose={id => { select(id); setModel(agents.find(a => a.id === id)?.model ?? defaultModel); }}
                    value={instruction} onInput={setInstruction} onKeyDown={e => {
                        if (e.defaultPrevented) return;
                        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); leave(); }
                        else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
                    }}/>
                <BoardPopover title="Choose canvas agent" side="bottom" align="end" className="w-60"
                    trigger={<BoardButton variant="ghost" size="xs" className="text-muted-foreground" aria-label="Choose canvas agent">
                        {picked?.name ?? (selection === NEW ? 'New agent' : replying?.name ?? 'Automatic')}<ChevronDownIcon/></BoardButton>}>
                    <div className="grid gap-1">
                        {[{ id: AUTO, name: replying ? `${replying.name} (this thread)` : 'Automatic' }, ...agents, { id: NEW, name: 'New agent' }].map(a =>
                            <button key={a.id} type="button" aria-pressed={a.id === selection} className="board-agent-option"
                                onClick={() => { select(a.id); setModel(('model' in a ? a.model : undefined) as string || defaultModel); }}>
                                {a.name}{'state' in a && <small>{AGENT_STATE[a.state as keyof typeof AGENT_STATE]}</small>}
                            </button>)}
                    </div>
                    {selection !== AUTO && <div className="mt-3 flex items-center justify-between gap-2 text-xs"><span>Model</span><ModelSelect models={models} value={model} onValueChange={setModel}/></div>}
                    <label className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
                        <input type="checkbox" className="mt-0.5 accent-primary" checked={allowRepoEdits} onChange={e => setAllow(e.target.checked)}/>
                        Allow repository edits for this ask
                    </label>
                </BoardPopover>
                <BoardButton type="button" size="xs" variant="ghost" onClick={onExport}>Export…</BoardButton>
                {thread
                    ? <BoardButton size="xs" type="submit" disabled={!question} aria-label="Send reply">Reply<ArrowUpIcon/></BoardButton>
                    : <Hint label={question ? 'Ask this about the selection' : 'Send the selection as the prompt'} shortcut={question ? 'enter' : 'mod+enter'}>
                        <BoardButton size="xs" type="submit" aria-label={question ? 'Send ask' : 'Send as prompt'}>
                            {question ? <>Ask<ArrowUpIcon/></> : <>Send as prompt<ArrowUpIcon/></>}
                        </BoardButton>
                    </Hint>}
            </form>
            {!thread && <div className="board-verbs">
                {BOARD_VERBS.map(verb => <BoardButton key={verb.label} type="button" size="xs" variant="outline" className="bg-card"
                    onClick={() => { setInstruction(verb.instruction); input.current?.focus(); }}>{verb.label}</BoardButton>)}
            </div>}
        </div>
    </div>;
}

/** With nothing selected, Ask sends what changed on the board since the last send. */
export function BoardPending({ open, onOpen, pending, send }: { open: boolean; onOpen: (open: boolean) => void; pending: number; send: () => void }) {
    return <div className="board-ask-pending">
        <BoardPopover open={open} onOpenChange={onOpen} title="Send pending changes" side="top" className="w-64"
            trigger={<BoardButton variant="outline" size="xs" className="sr-only" tabIndex={-1} aria-label="Send pending changes"/>}>
            <div className="space-y-2">
                <p className="font-medium">Send pending changes</p>
                <p className="text-xs text-muted-foreground">{pending ? `${pending} pending ${pending === 1 ? 'change' : 'changes'} will go to the default agent.` : 'Select objects to send them to an agent, or to ask about them.'}</p>
                <BoardButton size="sm" disabled={!pending} onClick={() => { send(); onOpen(false); }}>Send pending <BoardShortcutHint keys="mod+shift+enter"/></BoardButton>
            </div>
        </BoardPopover>
    </div>;
}
