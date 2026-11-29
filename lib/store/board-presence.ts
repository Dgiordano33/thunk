'use client';
import { useEffect, useRef, useState } from 'react';
import type { BoardEvent, Presence } from '@/lib/board/types';

type Landed = Extract<BoardEvent, { type: 'card' }>;
export type BoardPlayback = { write: Landed; member?: Presence; landed?: boolean };
const initial = { members: {} as Record<string, Presence>, queued: 0, playback: null as BoardPlayback | null };

export function useBoardPresence(projectId: string, boardId: string, callbacks: {
    onWrite: (event: Landed) => boolean;
    onReconnect: () => void;
    onNotice: (message: string, error?: boolean) => void;
}) {
    const [state, setState] = useState(initial);
    const latest = useRef(callbacks);
    useEffect(() => { latest.current = callbacks; });
    useEffect(() => {
        const source = new EventSource(`/api/projects/${projectId}/board/events?board=${encodeURIComponent(boardId)}`);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let members: Record<string, Presence> = {};
        const writes: BoardPlayback[] = [];
        const playNext = () => {
            const playback = writes.shift();
            if (!playback) { setState(s => ({ ...s, playback: null })); return; }
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            const advance = () => { timer = undefined; playNext(); };
            const land = () => {
                const moved = latest.current.onWrite(playback.write);
                if (moved && !reduced) {
                    setState(s => ({ ...s, playback: { ...playback, landed: true } }));
                    timer = setTimeout(advance, 520);
                } else advance();
            };
            if (!playback.write.actor) { land(); return; }
            setState(s => ({ ...s, playback }));
            timer = setTimeout(land, reduced ? 0 : playback.write.ghost ? 360 : 70);
        };
        source.onmessage = message => {
            let event: BoardEvent;
            try { event = JSON.parse(message.data); } catch { return; }
            if (event.type === 'ready') {
                clearTimeout(timer); timer = undefined; writes.length = 0;
                members = Object.fromEntries(event.presence.map(p => [p.actor.sessionId, p]));
                setState({ members, queued: event.queued, playback: null });
                latest.current.onReconnect();
            } else if (event.type === 'presence') {
                members = { ...members, [event.presence.actor.sessionId]: event.presence };
                setState(s => ({ ...s, members }));
            } else if (event.type === 'left') {
                members = { ...members };
                delete members[event.sessionId];
                setState(s => ({ ...s, members }));
            } else if (event.type === 'queue') setState(s => ({ ...s, queued: event.queued }));
            else if (event.type === 'notice') latest.current.onNotice(event.message, event.error);
            else if (event.type === 'card') {
                writes.push({ write: event, member: event.actor && members[event.actor.sessionId] });
                if (!timer) playNext();
            }
        };
        return () => { clearTimeout(timer); source.close(); };
    }, [projectId, boardId]);
    return state;
}
