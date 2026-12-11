import 'server-only';
import type { LiveSession } from '@/lib/agent/session-registry';
import type { HarnessEventBody } from '@/lib/agent/types';
import type { PendingRequest } from '@/lib/store/session-store';
import { sessionPath } from '@/lib/routes';
import { actorOf } from './actors';
import { boardKey, emitBoardEvent, type BoardAddress } from './events';
import type { Rect } from './focus';
import { canvasStatus } from './status';
import type { CanvasStatus, Presence, PresenceTarget } from './types';

type Session = Pick<LiveSession, 'id' | 'meta' | 'ctx' | 'events' | 'pending' | 'turn' | 'subscribers'>;
export type ActiveBoardTurn = { id: string; ask: string; area: Rect; selection: Set<string>; taskTitle?: string; batch?: string; reply?: string };
type Member = { presence: Presence; run?: ActiveBoardTurn; externalTurn?: string; tasks?: Map<string, Presence> };
type Room = { address: BoardAddress; members: Map<string, Member>; nextColor: number; queued: number };
const g = globalThis as typeof globalThis & {
    __thunkBoardPresence?: Map<string, Room>;
    __thunkBoardPresenceObservers?: WeakSet<Session>;
};
const observing = (g.__thunkBoardPresenceObservers ??= new WeakSet<Session>());
const rooms: Map<string, Room> = (g.__thunkBoardPresence ??= new Map());

function room(address: BoardAddress) {
    const key = boardKey(address);
    let found = rooms.get(key);
    if (!found) {
        found = { address, members: new Map(), nextColor: 0, queued: 0 };
        rooms.set(key, found);
    }
    return found;
}

function requestOf(event: HarnessEventBody): PendingRequest | undefined {
    if (event.type === 'ask_question')
        return { id: event.requestId, kind: 'question', toolUseId: event.toolUseId, questions: event.questions, routedTo: event.routedTo, status: 'pending' };
    if (event.type === 'permission_request')
        return { ...event, id: event.requestId, kind: 'permission', status: 'pending' };
    if (event.type === 'plan_proposed')
        return { id: event.requestId, kind: 'plan', toolUseId: event.toolUseId, documentId: event.documentId, status: 'pending' };
}

function member(address: BoardAddress, live: Session): Member {
    const r = room(address), actor = actorOf(live.meta), found = r.members.get(live.id);
    if (found) return found;
    if (!observing.has(live)) {
        observing.add(live);
        live.subscribers.add(event => observeBoardSession(live, event));
    }
    const requests = (live.events ?? []).flatMap(event => {
        if (!('requestId' in event) || !live.pending?.has(event.requestId)) return [];
        const request = requestOf(event);
        return request ? [request] : [];
    });
    const origin = live.meta.origin;
    const presence: Presence = {
        actor, color: (r.nextColor++ % 6) + 1, step: 0, requests,
        model: live.meta.model, agentId: origin?.kind === 'board' ? origin.agentId : undefined,
        href: origin?.kind !== 'board' && live.ctx?.workspace?.slug ? sessionPath(live.ctx.project, live.ctx.workspace, live.id) : undefined,
        state: requests.some(request => request.kind !== 'question' || !request.routedTo) ? 'waiting' : 'idle',
    };
    const entry = { presence };
    r.members.set(live.id, entry);
    return entry;
}

function update(r: Room, entry: Member, patch: Partial<Presence>) {
    entry.presence = { ...entry.presence, ...patch };
    emitBoardEvent(r.address, { type: 'presence', presence: entry.presence });
}

export function boardPresence(address: BoardAddress) {
    const r = rooms.get(boardKey(address));
    return { presence: [...(r?.members.values() ?? [])].flatMap(m => [m.presence, ...(m.tasks?.values() ?? [])]), queued: r?.queued ?? 0 };
}

export function presenceStatus(projectId: string): { boardId: string; status: CanvasStatus }[] {
    return [...rooms.values()].filter(r => r.address.projectId === projectId).map(r => ({
        boardId: r.address.boardId, status: roomStatus(r),
    }));
}

function roomStatus(r: Room): CanvasStatus {
    return canvasStatus([...r.members.values()].flatMap(m => m.tasks?.size ? [m.presence.state, 'working' as const] : [m.presence.state]));
}

export function boardHasBackgroundTasks(address: BoardAddress, sessionId: string) {
    return !!rooms.get(boardKey(address))?.members.get(sessionId)?.tasks?.size;
}

export function activeCanvasStatuses(): import('@/lib/ambient/types').CanvasActivity[] {
    return [...rooms.values()].map(r => ({
        ...r.address, status: roomStatus(r),
        agents: [...r.members.values()].flatMap(({ presence: { actor, state } }) =>
            actor.role === 'canvas' && (state === 'working' || state === 'waiting') ? [{ id: actor.sessionId, state }] : []),
    }));
}

export function setBoardQueue(address: BoardAddress, queued: number) {
    const r = room(address);
    r.queued = queued;
    if (!queued && !r.members.size) rooms.delete(boardKey(address));
    emitBoardEvent(address, { type: 'queue', queued });
}

export function boardTurn(address: BoardAddress, sessionId: string) {
    return rooms.get(boardKey(address))?.members.get(sessionId)?.run;
}

export function activeBoardTurns(address: BoardAddress, except?: string) {
    return [...(rooms.get(boardKey(address))?.members.entries() ?? [])].flatMap(([id, m]) => m.run && id !== except ? [m.run] : []);
}

export function activeJournalIds(address: BoardAddress) {
    return [...(rooms.get(boardKey(address))?.members.values() ?? [])].flatMap(m => {
        const id = m.run?.id ?? m.externalTurn;
        return id && (m.presence.state === 'working' || m.presence.state === 'waiting') ? [id] : [];
    });
}

export function startBoardTurn(address: BoardAddress, live: Session, run: ActiveBoardTurn) {
    const entry = member(address, live);
    entry.run = run;
    const { id, ask, area } = run;
    update(room(address), entry, { turn: { id, ask, area }, target: undefined, state: 'working', doing: 'Starting', step: entry.presence.step + 1 });
}

export function finishBoardTurn(address: BoardAddress, sessionId: string, turnId: string) {
    const r = rooms.get(boardKey(address)), entry = r?.members.get(sessionId);
    if (!r || !entry || entry.run?.id !== turnId) return;
    delete entry.run;
    update(r, entry, { state: 'done', doing: 'Finished', target: undefined });
}

export function targetBoard(address: BoardAddress, live: Session, doing: string, target?: PresenceTarget) {
    if (live.meta.status === 'closed' || live.meta.status === 'error') return;
    const entry = member(address, live);
    const run = entry.run;
    update(room(address), entry, {
        state: entry.presence.state === 'waiting' ? 'waiting' : 'working', doing,
        target: target ?? entry.presence.target, step: entry.presence.step + 1,
        ...(run ? { turn: { id: run.id, ask: run.ask, area: run.area } } : {}),
    });
}

export function boardToolTurnId(address: BoardAddress, live: Session) {
    const entry = member(address, live);
    if (entry.run) return entry.run.id;
    return entry.externalTurn = live.turn?.id ?? entry.externalTurn ?? crypto.randomUUID();
}

const activity = (name: string) => {
    const tool = name.split('__').at(-1) ?? name;
    if (tool.startsWith('canvas_')) return undefined; // Operations name their real targets.
    if (/^(Read|Glob|Grep|Search)$/i.test(tool)) return 'Reading files';
    if (/^(Edit|Write|ApplyPatch)$/i.test(tool)) return 'Editing files';
    if (/^(Bash|exec_command|commandExecution)$/i.test(tool)) return 'Running a command';
    if (tool === 'AskUserQuestion') return 'Asking a question';
    return 'Using tools';
};

/** Observe the live stream after a session has joined a canvas, without replay or a second session stream. */
export function observeBoardSession(live: Session, event: HarnessEventBody) {
    if (event.type === 'text_delta' || event.type === 'thinking_delta' || event.type === 'board_op') return;
    for (const [key, r] of rooms) {
        const entry = r.members.get(live.id);
        if (!entry) continue;
        const { requests, step, state } = entry.presence;
        if (event.type === 'background_task') {
            const id = `${live.id}/task/${event.taskId}`;
            if (event.description) {
                const presence: Presence = {
                    actor: { ...entry.presence.actor, sessionId: id, name: event.description },
                    background: true, state: 'working', color: entry.presence.color, step: 0, requests: [],
                    doing: `Started by ${entry.presence.actor.name}`,
                };
                (entry.tasks ??= new Map()).set(id, presence);
                emitBoardEvent(r.address, { type: 'presence', presence });
            } else if (entry.tasks?.delete(id)) {
                emitBoardEvent(r.address, { type: 'left', sessionId: id });
            }
        } else if (event.type === 'status') {
            if (event.state === 'closed' || event.state === 'error') {
                r.members.delete(live.id);
                for (const id of entry.tasks?.keys() ?? []) emitBoardEvent(r.address, { type: 'left', sessionId: id });
                emitBoardEvent(r.address, { type: 'left', sessionId: live.id });
                if (!r.members.size && !r.queued) rooms.delete(key);
            } else if (event.state === 'idle' && !entry.run) {
                delete entry.externalTurn;
                if (state !== 'done') update(r, entry, { state: 'done', target: undefined, doing: 'Finished' });
            } else if (event.state === 'running' || event.state === 'starting') {
                if (state !== 'working') update(r, entry, { state: 'working', doing: 'Working', step: step + 1 });
            } else if (event.state === 'awaiting' && event.waitingOn !== 'chief' && state !== 'waiting') {
                update(r, entry, { state: 'waiting', doing: 'Needs you', step: step + 1 });
            }
        } else if (event.type === 'tool_use') {
            const doing = activity(event.name);
            if (doing) update(r, entry, { doing, step: step + 1 });
        } else if (event.type === 'turn_start' && !entry.run) {
            entry.externalTurn = event.turnId;
            update(r, entry, { state: 'working', doing: 'Working', target: undefined, step: step + 1 });
        } else if (event.type === 'error' && entry.presence.actor.role === 'canvas') {
            emitBoardEvent(r.address, { type: 'notice', message: event.message, error: true });
        } else if (event.type === 'question_escalated') {
            update(r, entry, { state: 'waiting', doing: 'Needs you', step: step + 1,
                requests: requests.map(request => request.id === event.requestId && request.kind === 'question'
                    ? { ...request, routedTo: undefined, escalation: { reason: event.reason, recommendation: event.recommendation } } : request),
            });
        } else if (event.type === 'permission_resolved' || event.type === 'question_resolved' || event.type === 'plan_resolved') {
            const next = requests.filter(request => request.id !== event.requestId);
            if (next.length !== requests.length) update(r, entry, { requests: next });
        } else {
            const request = requestOf(event);
            if (!request) continue;
            const routed = request.kind === 'question' && request.routedTo;
            update(r, entry, {
                requests: [...requests.filter(old => old.id !== request.id), request], state: routed ? state : 'waiting',
                doing: routed ? 'Waiting for the chief' : 'Needs you', step: step + 1,
            });
        }
    }
}
