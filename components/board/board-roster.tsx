'use client';
import Link from 'next/link';
import { ArrowUpRightIcon, CircleIcon, CrosshairIcon, EllipsisIcon, PlusIcon, SquareIcon, UsersRoundIcon } from 'lucide-react';
import type { Actor, Presence, TurnSummary } from '@/lib/board/types';
import type { CanvasWorkerReport } from '@/lib/board/worker-reports';
import { BoardAvatar, BoardButton, BoardHoverCard, BoardPopover } from './board-ui';
import { agentPaint, presenceRect, turnDescription } from './board-presence';
import { NeedsYouTray } from './needs-you-tray';
import type { Card } from '@/lib/board/types';

export const AGENT_STATE = { working: 'Working', waiting: 'Needs you', done: 'Finished', idle: 'Idle' };
export type AgentChoice = { id: string; name: string; model?: string; state: Presence['state']; sessionId: string };

function AgentMark({ actor, state, color, background }: { actor: Actor; state: Presence['state']; color: number; background?: true }) {
    const glyph = state === 'waiting' ? '!' : state === 'done' ? '✓' : '';
    const order = actor.name.match(/ (\d+)$/)?.[1];
    const initials = actor.role === 'canvas' ? order ? `C${order}` : ({ claude: 'CL', codex: 'CX', opencode: 'OM' } as const)[actor.provider] : actor.name[0];
    return <span className="board-agent-mark" data-state={state} style={agentPaint(color)} aria-hidden="true">
        <BoardAvatar>{background ? <CircleIcon className="size-3.5"/> : initials}</BoardAvatar>
        <span>{glyph}</span>
    </span>;
}

export function BoardRoster({ members, agents, turns, cards, queued, following, follow, stop, undo, start, canStart, reports }: {
    members: Presence[]; agents: AgentChoice[]; turns: TurnSummary[]; cards: Card[]; queued: number; following: string | null;
    follow: (id: string | null) => void; stop: (id: string) => void; undo: (turnId: string) => void; start: () => void; canStart: boolean;
    reports: CanvasWorkerReport[];
}) {
    const liveIds = new Set(members.map(m => m.actor.sessionId)), agentIds = new Set(agents.map(a => a.sessionId));
    const recent = new Map<string, TurnSummary>();
    for (const turn of turns) recent.set(turn.actor.sessionId, turn);
    const ordered = [...members].sort((a, b) => a.color - b.color);
    const avatars = ordered.filter(m => !m.background);
    const backgroundCount = ordered.length - avatars.length;
    const idle = agents.filter(agent => !liveIds.has(agent.sessionId));
    const offBoard = [...recent.values()].filter(t => !liveIds.has(t.actor.sessionId) && !agentIds.has(t.actor.sessionId) && !t.undone);
    const action = (sessionId: string, active = false) => {
        const turn = recent.get(sessionId);
        if (!turn || turn.undone || active) return null;
        return <BoardButton variant="ghost" size="xs" onClick={() => undo(turn.id)} title={turnDescription(turn)}>Undo turn</BoardButton>;
    };

    return <div className="board-panel board-roster">
        {avatars.slice(0, 6).map(m => <BoardHoverCard key={m.actor.sessionId} trigger={<BoardButton variant="ghost" size="icon-sm" className="rounded-full"
            aria-label={`${m.actor.name}, ${AGENT_STATE[m.state]}`} onClick={() => follow(following === m.actor.sessionId ? null : m.actor.sessionId)}>
              <AgentMark actor={m.actor} state={m.state} color={m.color}/>
            </BoardButton>}>
            <p className="font-semibold">{m.actor.name} <span className="font-normal text-muted-foreground">· {AGENT_STATE[m.state]}</span></p>
            {m.doing && <p className="mt-1 text-xs text-muted-foreground">{m.doing}</p>}
            {m.turn && <p className="mt-1 line-clamp-2 text-xs">{m.turn.ask}</p>}
        </BoardHoverCard>)}
        {!!reports.length && <BoardPopover title="Worker reports" align="end" className="max-h-[60vh] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto" trigger={
            <BoardButton variant="ghost" size="sm">Worker reports</BoardButton>
        }>
            <h2 className="mb-2 font-semibold">Worker reports</h2>
            {reports.map(report => <details key={report.sessionId} className="border-t py-2">
                <summary className="cursor-pointer font-medium">{report.title}</summary>
                <p className="my-2 text-xs wrap-anywhere whitespace-pre-wrap">{report.body}</p>
                <BoardButton variant="ghost" size="xs" render={<Link href={report.href}/>}>Open session<ArrowUpRightIcon/></BoardButton>
            </details>)}
        </BoardPopover>}
        <BoardPopover title="Canvas agents" align="end" className="w-84 max-w-[calc(100vw-2rem)]" trigger={
            <BoardButton variant="ghost" size={backgroundCount || !avatars.length ? 'sm' : 'icon-sm'} aria-label={backgroundCount ? `Canvas agents, ${backgroundCount} background tasks` : 'Canvas agents'}>
                {backgroundCount ? <><UsersRoundIcon/><span className="tabular-nums">{backgroundCount}</span></> : avatars.length ? <EllipsisIcon/> : <><UsersRoundIcon/>Agents</>}
            </BoardButton>}>
            <div className="mb-2 flex items-center justify-between gap-2">
                <strong>Canvas agents</strong>
                <BoardButton variant="outline" size="xs" disabled={!canStart} onClick={start}><PlusIcon/>New agent</BoardButton>
            </div>
            {!!queued && <p role="status" className="mb-1 text-xs text-muted-foreground">{queued} {queued === 1 ? 'ask' : 'asks'} waiting for an agent</p>}
            {!ordered.length && !idle.length && <p className="py-2 text-muted-foreground">Select objects and ask an agent to work on them.</p>}
            {ordered.map(m => {
                const id = m.actor.sessionId, busy = m.state === 'working' || m.state === 'waiting';
                return <div key={id} className="board-roster-row">
                    <AgentMark actor={m.actor} state={m.state} color={m.color} background={m.background}/>
                    <div className="min-w-0">
                        <p className="break-words font-medium">{m.actor.name} <span className="text-xs font-normal text-muted-foreground">· {AGENT_STATE[m.state]}</span></p>
                        {m.turn && <p className="line-clamp-2 text-xs text-muted-foreground">{m.turn.ask}</p>}
                        {m.background && <p className="text-xs text-muted-foreground">{m.doing}</p>}
                        {busy && m.model && <p className="break-words text-xs text-muted-foreground">{m.model}</p>}
                    </div>
                    <div className="col-start-2 flex flex-wrap gap-1">
                        {(presenceRect(m, cards) || m.turn && busy || following === id) && <BoardButton variant="ghost" size="xs" onClick={() => follow(following === id ? null : id)}><CrosshairIcon/>{following === id ? 'Stop following' : 'Follow'}</BoardButton>}
                        {busy && !m.background && <BoardButton variant="ghost" size="xs" onClick={() => stop(id)}><SquareIcon/>Stop</BoardButton>}
                        {m.href && <BoardButton variant="ghost" size="xs" render={<Link href={m.href}/>}>Open session<ArrowUpRightIcon/></BoardButton>}
                        {action(id, busy)}
                    </div>
                    <div className="col-start-2"><NeedsYouTray member={m}/></div>
                </div>;
            })}
            {idle.map(a => <div key={a.id} className="board-roster-row">
                <CircleIcon className="ml-1 size-4 text-muted-foreground"/><div className="flex items-center justify-between">
                    <span>{a.name} <span className="text-xs text-muted-foreground">· Idle</span></span>{action(a.sessionId)}
                </div>
            </div>)}
            {!!offBoard.length && <div className="mt-2 border-t pt-2">
                <p className="text-xs font-medium text-muted-foreground">Recent turns</p>
                {offBoard.slice(-6).reverse().map(t => <div className="flex items-center justify-between gap-2 py-1" key={t.id}>
                    <span className="text-xs">{t.actor.name} · {turnDescription(t)}</span>{action(t.actor.sessionId)}
                </div>)}
            </div>}
        </BoardPopover>
    </div>;
}
