'use client';
import { useRef, useState } from 'react';
import { ArrowUpIcon, ChevronDownIcon, SparklesIcon } from 'lucide-react';
import { ModelSelect } from '@/components/chat/model-select';
import type { ModelOption } from '@/lib/agent/types';
import type { Rect } from '@/lib/board/focus';
import type { AskAgent, Scope } from '@/lib/board/pending';
import { BOARD_VERBS } from '@/lib/board/verbs';
import { AGENT_STATE, type AgentChoice } from './board-roster';
import { BoardButton, BoardMentions, BoardPopover, BoardShortcutHint } from './board-ui';

const AUTO = '@auto', NEW = '@new';

export function BoardAsk({ anchor, ids, subject, open, onOpen, agents, models, defaultModel, newAgent, pending, quiet, send }: {
    anchor: Rect | null; ids: string[]; subject: string; open: boolean; onOpen: (open: boolean) => void;
    agents: AgentChoice[]; models: ModelOption[]; defaultModel: string; newAgent: boolean; pending: number; quiet: boolean;
    send: (scope?: Scope, agent?: AskAgent) => void;
}) {
    const [instruction, setInstruction] = useState('');
    const [selection, select] = useState(newAgent ? NEW : AUTO), [model, setModel] = useState(defaultModel), [allowRepoEdits, setAllow] = useState(false);
    const input = useRef<HTMLInputElement>(null), asksSelection = ids.length > 0;
    const picked = agents.find(a => a.id === selection);
    const changeOpen = (nextOpen: boolean) => {
        setAllow(false);
        onOpen(nextOpen);
    };
    const submit = () => {
        if (!asksSelection) {
            if (pending) send();
        } else {
            send({ focus: ids, prompt: instruction.trim() || undefined }, {
                ...(picked ? { agentId: picked.id, ...(model !== (picked.model ?? defaultModel) ? { model } : {}) } : {}),
                ...(selection === NEW ? { newAgent: true, model } : {}),
                ...(allowRepoEdits ? { allowRepoEdits: true } : {}),
            });
        }
        setInstruction('');
        changeOpen(false);
    };
    return <div className={anchor ? 'board-ask-anchor' : 'board-ask-pending'} style={anchor ? { left: anchor.x + anchor.width / 2, top: anchor.y + anchor.height } : undefined}>
        <div className={anchor ? 'board-unzoom board-ask-align' : undefined}>
            <BoardPopover open={open} onOpenChange={changeOpen} title={asksSelection ? `Ask about ${subject}` : 'Send pending changes'}
                side={anchor ? 'bottom' : 'top'} initialFocus="[data-board-ask-input]"
                className={asksSelection ? 'board-ask-form' : 'w-64'}
                trigger={<BoardButton variant="outline" size="xs" className={anchor && !quiet ? 'board-ask-trigger' : 'sr-only'} tabIndex={anchor && !quiet ? 0 : -1}
                    aria-label={`Ask about ${subject}`}><SparklesIcon/><span className="truncate">Ask · {subject}</span></BoardButton>}>
                {asksSelection ? <form onSubmit={e => { e.preventDefault(); submit(); }}>
                    <div className="board-ask-row">
                        <span className="board-ask-subject" title={subject}>{subject}</span>
                        <BoardMentions label={`Ask about ${subject}`} placeholder="Ask about this selection…" input={input}
                            items={agents.map(a => ({ value: a.id, label: a.name }))} onChoose={id => { select(id); setModel(agents.find(a => a.id === id)?.model ?? defaultModel); }}
                            value={instruction} onInput={setInstruction}/>
                        <BoardPopover title="Choose canvas agent" side="bottom" align="end" className="w-60"
                            trigger={<BoardButton variant="outline" size="xs">{picked?.name ?? (selection === NEW ? 'New agent' : 'Automatic')}<ChevronDownIcon/></BoardButton>}>
                            <div className="grid gap-1">
                                {[{ id: AUTO, name: 'Automatic' }, ...agents, { id: NEW, name: 'New agent' }].map(a =>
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
                        <BoardButton size="icon-xs" type="submit" aria-label="Send ask"><ArrowUpIcon/></BoardButton>
                    </div>
                    <div className="board-verbs">
                        {BOARD_VERBS.map(verb => <BoardButton key={verb.label} type="button" size="xs" variant="outline" onClick={() => { setInstruction(verb.instruction); input.current?.focus(); }}>{verb.label}</BoardButton>)}
                        <BoardShortcutHint keys="enter"/>
                    </div>
                </form> : <div className="space-y-2">
                    <p className="font-medium">Send pending changes</p>
                    <p className="text-xs text-muted-foreground">{pending ? `${pending} pending ${pending === 1 ? 'change' : 'changes'} will go to the default agent.` : 'Write or select objects to send them to an agent.'}</p>
                    <BoardButton size="sm" disabled={!pending} onClick={submit}>Send pending <BoardShortcutHint keys="mod+shift+enter"/></BoardButton>
                </div>}
            </BoardPopover>
        </div>
    </div>;
}
