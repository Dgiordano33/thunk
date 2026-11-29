'use client';
import { create } from 'zustand';
import type { Board, Card, Snapshot } from '@/lib/board/types';
import { stack } from '@/lib/board/layout';
import { changedKeys, equal, historyDiff, type BoardContent, type BoardDiff } from '@/lib/board/history';
import type { Point } from '@/lib/board/interaction';

const GEOMETRY = new Set(['x', 'y', 'width', 'height', 'below', 'fixedWidth', 'z']);
type Dirty = Record<string, Partial<Card>>;
type Size = { width?: number; height: number };
type BoardMeta = Partial<Board> & { rev: number };
type Results = { cards: Card[]; deleted?: string[]; board?: BoardMeta };
type Editing = { id: string; at?: Point };

function settle(cards: Card[], dirty: Dirty) {
    const moves = stack(cards);
    if (!Object.keys(moves).length) return { cards, dirty };
    const next = { ...dirty };
    for (const [id, at] of Object.entries(moves)) next[id] = { ...next[id], ...at };
    return { cards: cards.map(c => moves[c.id] ? { ...c, ...moves[c.id] } : c), dirty: next };
}
const worthSaving = (c: Card) => !!c.markdown.trim() || c.comments.length > 0;

type State = {
    key: string;
    board: Board | null;
    cards: Card[];
    saved: Record<string, Card>;
    dirty: Dirty;
    sizes: Record<string, Size>;
    drafts: Record<string, true>;
    selected: string[];
    selectedEdge: string | null;
    editing: Editing | null;
    error: string | null;
    init: (key: string, snapshot: Snapshot) => void;
    select: (ids: string[], edge?: string | null) => void;
    edit: (id: string, patch: Partial<Card>) => void;
    editMany: (patches: Dirty) => void;
    measure: (id: string, size: Size) => void;
    draft: (card: Card) => void;
    discard: (id: string) => void;
    merge: (card: Card) => void;
    install: (results: Results, external?: boolean) => BoardDiff;
};

export const useBoard = create<State>((set, get) => ({
    key: '', board: null, cards: [], saved: {}, dirty: {}, sizes: {}, drafts: {}, selected: [], selectedEdge: null, editing: null, error: null,
    init: (key, s) => set({ ...s, key, saved: Object.fromEntries(s.cards.map(c => [c.id, c])), dirty: {}, sizes: {}, drafts: {},
        error: null, selected: [], selectedEdge: null, editing: null }),
    select: (selected, selectedEdge = null) => set({ selected, selectedEdge }),
    edit: (id, patch) => get().editMany({ [id]: patch }),
    editMany: patches => set(s => {
        const dirty = { ...s.dirty };
        const cards = s.cards.map(c => {
            if (!patches[c.id]) return c;
            dirty[c.id] = { ...dirty[c.id], ...patches[c.id] };
            const next = { ...c, ...patches[c.id] };
            if (patches[c.id].chart) {
                const baseline = c.baselineChart ?? c.chart;
                next.baselineChart = equal(baseline, next.chart) ? undefined : baseline;
            }
            return next;
        });
        return settle(cards, dirty);
    }),
    measure: (id, size) => set(s => {
        const card = s.cards.find(c => c.id === id);
        if (!card || Math.abs(card.height - size.height) < 2 && (size.width === undefined || Math.abs(card.width - size.width) < 2)) return {};
        return { ...settle(s.cards.map(c => c.id === id ? { ...c, ...size } : c), s.dirty), sizes: { ...s.sizes, [id]: size } };
    }),
    draft: card => set(s => ({ cards: [...s.cards, card], drafts: { ...s.drafts, [card.id]: true } })),
    discard: id => { get().install({ cards: [], deleted: [id] }); },
    merge: card => { get().install({ cards: [card] }, true); },
    install: ({ cards: received, deleted, board }, external) => {
        const state = get(), save = { ...state.saved }, cards = new Map(state.cards.map(c => [c.id, c]));
        const dirty = { ...state.dirty }, sizes = { ...state.sizes }, drafts = { ...state.drafts };
        let error = state.error;
        for (const next of received) {
            const before = save[next.id], local = dirty[next.id];
            if (external && before && before.rev >= next.rev) continue;
            if (!external && before && before.rev > next.rev) continue;
            save[next.id] = next;
            const conflicts = external && before && local && changedKeys(before, next).some(key =>
                key in local && !GEOMETRY.has(key) && local[key] !== next[key]);
            if (external && before && (before.markdown !== next.markdown || before.width !== next.width || before.height !== next.height))
                delete sizes[next.id];
            const revision = conflicts ? cards.get(next.id)?.rev ?? before.rev : next.rev;
            cards.set(next.id, { ...next, ...sizes[next.id], ...local, rev: revision });
            if (conflicts) error = 'This card changed while you were editing. Copy your text before reloading.';
        }
        for (const id of deleted ?? []) {
            if (external && dirty[id]) { error = 'A card you’re editing was removed. Copy your text before reloading.'; continue; }
            delete save[id]; delete dirty[id]; delete drafts[id]; delete sizes[id]; cards.delete(id);
        }
        const nextBoard = state.board && board && board.rev >= state.board.rev ? { ...state.board, ...board } : state.board;
        set({ ...settle([...cards.values()], dirty), saved: save, drafts, sizes, error, board: nextBoard,
            selected: state.selected.filter(id => cards.has(id)),
            selectedEdge: nextBoard?.edges.some(e => e.id === state.selectedEdge) ? state.selectedEdge : null,
            editing: state.editing && cards.has(state.editing.id) ? state.editing : null,
        });
        return historyDiff({ cards: Object.values(state.saved), edges: state.board?.edges ?? [] },
            { cards: Object.values(save), edges: nextBoard?.edges ?? [] });
    },
}));

export function boardContent(): BoardContent {
    const s = useBoard.getState();
    return { cards: s.cards.filter(c => !s.drafts[c.id] || worthSaving(c)), edges: s.board?.edges ?? [] };
}

export function unsavedIds(state = useBoard.getState()) {
    const { dirty, drafts, cards, sizes } = state;
    return [...new Set([...Object.keys(dirty), ...Object.keys(sizes)])].filter(id => {
        const card = cards.find(c => c.id === id);
        return !!card && (!drafts[id] || worthSaving(card));
    });
}

export async function boardRequest<T = Record<string, never>>(url: string, method = 'GET', body?: unknown): Promise<T> {
    const r = await fetch(url, { method, ...(body instanceof FormData ? { body } : body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Request failed');
    return data;
}

let saving: Promise<void> = Promise.resolve();
const savedRevs = new Map<string, number>();

function draftBody(card: Card) {
    const { id, kind, title, markdown, contentJson, x, y, width, height, fixedWidth, comments } = card;
    return { id, kind, title, markdown, contentJson, x, y, width, height, fixedWidth, comments };
}

async function persist(state: State, id: string, detached = false) {
    const card = state.cards.find(c => c.id === id);
    if (!card) return;
    const base = `${state.key}/cards`, patch = state.dirty[id], size = state.sizes[id];
    const previous = savedRevs.get(id), create = state.drafts[id] && (!detached || !previous);
    const baseRev = detached ? Math.max(card.rev, previous ?? 0) : card.rev;
    let saved: Card | undefined;
    if (create) {
        ({ card: saved } = await boardRequest<{ card: Card }>(base, 'POST', draftBody(card)));
    } else if (patch) {
        ({ card: saved } = await boardRequest<{ card: Card }>(`${base}/${id}`, 'PATCH', { ...patch, baseRev }));
    }
    if (size && !create && !detached) {
        ({ card: saved } = await boardRequest<{ card: Card }>(`${base}/${id}/measure`, 'PATCH', { ...size, baseRev: saved?.rev ?? baseRev }));
    }
    if (!saved) return;
    savedRevs.set(id, saved.rev);
    const current = useBoard.getState();
    if (current.key !== state.key || detached && current.dirty[id] !== patch) return;
    // The card was discarded while this save was in flight; don't bring it back.
    if (!current.cards.some(c => c.id === id)) {
        if (create) void boardRequest(`${base}/${id}`, 'DELETE', { baseRev: saved.rev }).catch(() => {});
        return;
    }
    const dirty = { ...current.dirty }, drafts = { ...current.drafts }, sizes = { ...current.sizes };
    delete drafts[id];
    if (sizes[id] === size) delete sizes[id];
    const remaining = { ...dirty[id] };
    for (const key of Object.keys(patch ?? {}) as (keyof Card)[])
        if (remaining[key] === patch?.[key]) delete remaining[key];
    if (Object.keys(remaining).length) dirty[id] = remaining;
    else delete dirty[id];
    useBoard.setState({ dirty, drafts, sizes });
    current.install({ cards: [saved] });
}

export function flushAll(projectId: string, boardId = 'main'): Promise<void> {
    const key = boardBase(projectId, boardId);
    saving = saving.catch(() => {}).then(async () => {
        for (;;) {
            const state = useBoard.getState();
            if (state.key !== key) break;
            const id = unsavedIds(state)[0];
            if (!id) break;
            await persist(state, id);
        }
    });
    return saving;
}

export function mountBoard(projectId: string, boardId = 'main') {
    const key = boardBase(projectId, boardId);
    return () => {
        const state = useBoard.getState();
        if (state.key !== key) return;
        const ids = unsavedIds(state).filter(id => state.dirty[id]);
        saving = saving.catch(() => {}).then(async () => {
            for (const id of ids) {
                if (useBoard.getState().key === key && useBoard.getState().dirty[id] !== state.dirty[id]) continue;
                await persist(state, id, true).catch(error => console.error('[thunk] saving canvas edits on leave failed', error));
            }
            for (const id of Object.keys(state.saved)) savedRevs.delete(id);
        });
    };
}

if (typeof window !== 'undefined' && process.env.NEXT_PUBLIC_THUNK_E2E === '1')
    (window as unknown as { __thunkBoard: typeof useBoard }).__thunkBoard = useBoard;

export const boardBase = (projectId: string, boardId: string) => `/api/projects/${projectId}/${boardId === 'main' ? 'board' : `boards/${boardId}`}`;
