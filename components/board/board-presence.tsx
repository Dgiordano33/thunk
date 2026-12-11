'use client';
import { useEffect, useRef } from 'react';
import { CornerDownLeftIcon, SparklesIcon, XIcon } from 'lucide-react';
import { bounds, type Rect } from '@/lib/board/focus';
import type { Card, Presence, TurnSummary } from '@/lib/board/types';
import type { BoardPlayback } from '@/lib/store/board-presence';
import { announceBoard } from './board-primitive';
import { BOARD_PANEL, BoardButton } from './board-ui';
import { NeedsYouTray, needsYou } from './needs-you-tray';
import { cn } from '@/lib/utils';

export const agentPaint = (color: number) => ({ '--actor': `var(--agent-${color})` }) as React.CSSProperties;
const boxStyle = (rect: Rect, color: number) => ({ left: rect.x, top: rect.y, width: rect.width, height: rect.height, ...agentPaint(color) });

export function presenceRect(member: Presence, cards: Card[]) {
    return member.target?.rect ?? (member.target?.cardIds?.length ? bounds(cards, member.target.cardIds) : null);
}
export function turnDescription(turn: TurnSummary) {
    return [
        turn.added ? `${turn.added} added` : '',
        turn.moved ? `${turn.moved} moved` : '',
        turn.edited ? `${turn.edited} edited` : '',
        turn.connected ? `${turn.connected} ${turn.connected === 1 ? 'connector' : 'connectors'}` : '',
    ].filter(Boolean).join(' · ') || 'Canvas updated';
}

export function BoardPresence({ members, cards, playback, turns, dismissed, dismiss, undo }: {
    members: Record<string, Presence>; cards: Card[]; playback: BoardPlayback | null;
    turns: TurnSummary[]; dismissed: Set<string>; dismiss: (id: string) => void; undo: (id: string) => void;
}) {
    const steps = useRef(new Map<string, number>());
    const list = Object.values(members);
    useEffect(() => {
        for (const id of steps.current.keys()) if (!members[id]) steps.current.delete(id);
        for (const member of Object.values(members)) {
            const id = member.actor.sessionId;
            if ((steps.current.get(id) ?? 0) >= member.step) continue;
            steps.current.set(id, member.step);
            if (member.doing) announceBoard(`${member.actor.name}. ${member.doing}`);
        }
    }, [members]);

    const landing = playback?.member, ghost = playback?.landed ? undefined : playback?.write.ghost;
    const cursors = landing && !members[landing.actor.sessionId] ? [...list, landing] : list;
    return <>
        {list.map(m => {
            if (!m.turn || dismissed.has(m.turn.id)) return null;
            const { id, ask, area } = m.turn;
            const saved = turns.find(t => t.id === id);
            const complete = m.state === 'done';
            if (complete && (!saved || saved.undone)) return null;
            // An answer lives in its thread. The work area only shows once the turn has put something else on the board.
            const made = cards.filter(c => c.turn === id);
            if (made.some(c => c.reply) && made.every(c => c.reply)) return null;
            return <div key={id} className="board-area" style={boxStyle(area, m.color)}>
                <div className="board-area-tab"><span className="board-unzoom">
                    <span className="board-area-label" title={ask}><SparklesIcon/><strong>{m.actor.name}</strong><span>{ask}</span></span>
                </span></div>
                {complete && saved && <div className="board-review"><div className="board-unzoom">
                    <div className={cn(BOARD_PANEL, 'board-review-bar')}>
                        <SparklesIcon className="size-3.5 text-(--actor)"/>
                        <strong>{m.actor.name} finished</strong><span className="text-muted-foreground">{turnDescription(saved)}</span>
                        <BoardButton variant="outline" size="xs" onClick={() => undo(id)}><CornerDownLeftIcon/>Undo turn</BoardButton>
                        <BoardButton variant="ghost" size="icon-xs" aria-label="Dismiss turn notice" onClick={() => dismiss(id)}><XIcon/></BoardButton>
                    </div>
                </div></div>}
            </div>;
        })}
        {ghost && landing && <div className="board-ghost" aria-hidden="true" style={boxStyle(ghost, landing.color)}><i/></div>}
        {cursors.map(m => {
            const isLanding = landing?.actor.sessionId === m.actor.sessionId;
            if (!isLanding && m.state !== 'working' && m.state !== 'waiting') return null;
            const actual = isLanding ? landing : m;
            const rect = isLanding && ghost ? ghost : presenceRect(actual, cards);
            const requests = needsYou(m);
            if (!rect && (!requests.length || !m.turn)) return null;
            const anchor = rect ?? m.turn!.area;
            const x = rect && !(isLanding && ghost) ? anchor.x + anchor.width : anchor.x;
            return <div key={m.actor.sessionId} className="board-cursor" style={{ ...agentPaint(m.color), transform: `translate(${x}px, ${anchor.y - 5}px)` }}>
                <div className="board-unzoom">
                    {rect && <><svg aria-hidden="true" viewBox="0 0 20 22" width="19" height="21"><path d="M1 1l17 10-8 2-4 8z" fill="var(--actor)" stroke="var(--background)" strokeWidth="1.2"/></svg>
                        <div className="board-cursor-tag" data-waiting={m.state === 'waiting' ? '' : undefined}>
                            <strong>{m.actor.name}</strong><span>{m.doing ?? 'Working'}</span>
                        </div></>}
                    {requests.length > 0 && <div className="board-cursor-requests"><NeedsYouTray member={m} compact/></div>}
                </div>
            </div>;
        })}
        {list.filter(m => m.state === 'working' || m.state === 'waiting').flatMap(m =>
            (m.target?.cardIds ?? []).flatMap(id => {
                const c = cards.find(c => c.id === id);
                return c ? [<div key={`${m.actor.sessionId}:${id}`} className="board-agent-ring" aria-hidden="true" style={boxStyle(c, m.color)}/>] : [];
            }))}
    </>;
}
