import 'server-only';
import type { LiveSession } from '@/lib/agent/session-registry';
import { actorOf } from './actors';
import { placeInArea } from './areas';
import { emitBoardEvent, type BoardAddress } from './events';
import { bounds, overlaps, type Rect } from './focus';
import { historyDiff } from './history';
import { GAP, placement, type Placement } from './placement';
import { activeBoardTurns, activeJournalIds, boardToolTurnId, boardTurn, targetBoard } from './presence';
import { boardSnapshot, commitChanges, lock, newCard, newEdge, saveBoard, snapshot } from './store';
import { recordTurn } from './turns';
import { contentHash } from './pending';
import type { Card, Edge } from './types';

export type CanvasLive = Pick<LiveSession, 'id' | 'meta' | 'ctx' | 'events' | 'pending' | 'turn' | 'subscribers'>;

/** All tool sets and fallback replies use the same locked, attributed write path. */
export function agentWork(dir: string, address: BoardAddress, live: CanvasLive) {
    const actor = actorOf(live.meta);
    return {
        read: (full: string[]) => lock(dir, async () => {
            const state = await snapshot(dir), agent = state.board.agents.find(a => a.sessionId === live.id);
            if (agent) {
                const ids = new Set(full);
                let changed = false;
                for (const card of state.cards.filter(c => ids.has(c.id) || c.markdown.length <= 300)) {
                    const hash = contentHash(card);
                    if (agent.seen[card.id] !== hash) { agent.seen[card.id] = hash; changed = true; }
                }
                if (changed) await saveBoard(dir, state.board);
            }
            return state;
        }),
        target: (doing: string, cardIds: string[]) => targetBoard(address, live, doing, { cardIds }),
        write: <T>(doing: string, work: (output: AgentOutput) => T | Promise<T>) => lock(dir, async () => {
            const state = await snapshot(dir), run = boardTurn(address, live.id), turnId = boardToolTurnId(address, live);
            const otherTurns = activeBoardTurns(address, live.id), otherAreas = otherTurns.map(turn => turn.area);
            const cards = new Map(state.cards.map(c => [c.id, c])), edges = new Map(state.board.edges.map(e => [e.id, e]));
            const target = new Set<string>();
            const added: string[] = [];
            let area = run && { ...run.area };
            const output: AgentOutput = {
                cards: () => [...cards.values()],
                selection: run?.selection,
                area: () => area,
                get: id => {
                    const card = cards.get(id);
                    if (!card) throw new Error('Card not found');
                    target.add(id);
                    return structuredClone(card);
                },
                place: (width, height, source, direction, ignore = []) => {
                    const occupied = [...cards.values()].filter(c => !ignore.includes(c.id));
                    if (!area) return placement([...occupied.filter(c => c.kind !== 'section'), ...otherAreas], source, width, direction, height);
                    const preferred = source ? placement([], source, width, direction, height) : undefined;
                    const result = placeInArea(area, occupied, otherAreas, width, height, preferred);
                    if (!result) throw new Error('This work area is full. Use a smaller layout or ask for another turn.');
                    area = result.area;
                    return { x: result.at.x, y: result.at.y };
                },
                add: (input, source, direction = 'right') => {
                    const card = newCard({ author: 'agent', sentAt: new Date().toISOString(), ...input, by: actor, turn: turnId });
                    if (input.x === undefined || input.y === undefined) {
                        Object.assign(card, output.place(card.width, card.height, source, direction));
                        if (!run && source && direction === 'below' && card.x === source.x && card.y === source.y + source.height + GAP)
                            card.below = source.id;
                    }
                    if (otherAreas.some(area => overlaps(area, card))) throw new Error('Another agent is using that area');
                    cards.set(card.id, card);
                    added.push(card.id);
                    if (source) output.connect(source.id, card.id);
                    return card;
                },
                edit: card => {
                    if (card.prompt) throw new Error('Legacy prompt chips cannot be edited');
                    const next = { ...card, by: actor, turn: turnId };
                    cards.set(card.id, next);
                    return next;
                },
                connect: (from, to, raw) => {
                    // Match the routes, which trim labels, so user deletes and undo see the same value.
                    const label = raw?.trim();
                    if (!cards.has(from) || !cards.has(to) || from === to) throw new Error('Connect two different cards on this canvas');
                    const existing = [...edges.values()].find(e => e.source === from && e.target === to);
                    if (existing && (label === undefined || existing.label === label)) return existing;
                    const edge = existing ? { ...existing, label, by: actor } : newEdge(from, to, { label, by: actor });
                    edges.set(edge.id, edge);
                    target.add(from);
                    target.add(to);
                    return edge;
                },
            };
            const value = await work(output);
            if (live.meta.status === 'closed' || live.meta.status === 'error') throw new Error('Session stopped');
            const diff = historyDiff({ cards: state.cards, edges: state.board.edges }, { cards: [...cards.values()], edges: [...edges.values()] });
            if (!diff.cards.length && !diff.edges.length) return { value, cards: [], edges: [] };
            const ghost = bounds([...cards.values()], added) ?? undefined;
            targetBoard(address, live, doing, ghost ? { rect: ghost, cardIds: [...target] } : { cardIds: [...target] });
            const active = activeJournalIds(address);
            const agent = state.board.agents.find(agent => agent.sessionId === live.id);
            if (agent) for (const c of diff.cards) if (c.after) agent.seen[c.id] = contentHash(c.after);
            const board = { ...state.board, journal: recordTurn(state.board.journal ?? [], turnId, actor, diff, active) };
            const saved = await commitChanges(dir, state, diff, board);
            if (run && area) {
                const grew = area.width !== run.area.width || area.height !== run.area.height;
                run.area = area;
                if (grew) targetBoard(address, live, doing, ghost ? { rect: ghost, cardIds: [...target] } : { cardIds: [...target] });
            }
            const { rev, edges: allEdges, turns } = boardSnapshot({ board: saved.board, cards: [] }).board;
            emitBoardEvent(address, {
                type: 'card', cards: saved.cards, actor, ghost, board: { rev, edges: allEdges, turns },
                previous: { cards: diff.cards.flatMap(c => c.before ? [c.before] : []), edges: state.board.edges },
            });
            return { value, cards: saved.cards, edges: diff.edges.flatMap(e => e.after ? [e.after] : []) };
        }),
    };
}

export type AgentOutput = {
    cards: () => Card[];
    /** The cards a canvas ask was about; undefined outside an ask (chat, chief or worker sessions). */
    selection: Set<string> | undefined;
    area: () => Rect | undefined;
    get: (id: string) => Card;
    place: (width: number, height: number, source?: Card, direction?: Placement, ignore?: string[]) => { x: number; y: number };
    add: (input: Partial<Card>, source?: Card, direction?: Placement) => Card;
    edit: (card: Card) => Card;
    connect: (from: string, to: string, label?: string) => Edge;
};
