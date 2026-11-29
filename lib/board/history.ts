import type { Card, Edge } from './types';
import type { Point } from './interaction';

export type BoardContent = { cards: Card[]; edges: Edge[] };
export type Change<T> = { id: string; before: T | null; after: T | null };
export type BoardDiff = { cards: Change<Card>[]; edges: Change<Edge>[] };
type Item = Card | Edge;

export function equal(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, i) => equal(value, b[i]));
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(b)) return false;
    const first = Object.entries(a).filter(([, value]) => value !== undefined);
    const next = b as Record<string, unknown>;
    return first.length === Object.values(next).filter(value => value !== undefined).length &&
        first.every(([key, value]) => Object.hasOwn(next, key) && equal(value, next[key]));
}
export function changedKeys<T extends Item>(before: T, after: T) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key =>
        key !== 'rev' && key !== 'id' && !equal(before[key as keyof T], after[key as keyof T])) as (keyof T)[];
}

function differences<T extends Item>(before: T[], after: T[]): Change<T>[] {
    const prior = new Map(before.map(x => [x.id, x])), next = new Map(after.map(x => [x.id, x]));
    return [...new Set([...prior.keys(), ...next.keys()])].flatMap(id => {
        const a = prior.get(id) ?? null, b = next.get(id) ?? null;
        return a && b && !changedKeys(a, b).length ? [] : [{ id, before: a, after: b }];
    });
}

/** A step carries enough to re-create a deleted card and changes only the fields the gesture touched. */
export function historyDiff(from: BoardContent, to: BoardContent): BoardDiff {
    return { cards: differences(from.cards, to.cards), edges: differences(from.edges, to.edges) };
}

export function applyChange<T extends Item>(current: T | undefined, { before, after }: Change<T>): T | null {
    if (!after) return null;
    if (!current || !before) return after;
    const next = { ...current };
    for (const key of changedKeys(before, after)) {
        if (after[key] === undefined) delete next[key];
        else next[key] = after[key];
    }
    return next;
}

function apply<T extends Item>(items: T[], changes: Change<T>[]) {
    const next = new Map(items.map(item => [item.id, item]));
    for (const change of changes) {
        const value = applyChange(next.get(change.id), change);
        if (value) next.set(change.id, value);
        else next.delete(change.id);
    }
    return [...next.values()];
}

/** Map a remote write into every snapshot, preserving earlier local changes to untargeted fields. */
export function applyBoardDiff(state: BoardContent, diff: BoardDiff, includeMissing = true): BoardContent {
    if (!includeMissing) {
        const cards = new Set(state.cards.map(c => c.id)), edges = new Set(state.edges.map(e => e.id));
        diff = { cards: diff.cards.filter(c => cards.has(c.id)), edges: diff.edges.filter(e => edges.has(e.id)) };
    }
    const cards = apply(state.cards, diff.cards);
    const ids = new Set(cards.map(c => c.id));
    return { cards, edges: apply(state.edges, diff.edges).filter(e => ids.has(e.source) && ids.has(e.target)) };
}

/** Authoritative agent fields can arrive after a newer autosave has already returned the card. */
export function landedChanges(before: BoardContent, written: BoardContent, live: BoardContent): BoardDiff {
    const diff = historyDiff(before, written);
    const present = <T extends Item>(changes: Change<T>[], items: T[]) => {
        const byId = new Map(items.map(item => [item.id, item]));
        return changes.flatMap(change => {
            const current = byId.get(change.id), { before, after } = change;
            if (!after) return current ? [] : [change];
            if (!current) return [];
            if (!before) return [{ ...change, after: current }];
            const fields = changedKeys(before, after).filter(key => equal(current[key], after[key]));
            if (!fields.length) return [];
            const next = { ...before };
            for (const key of fields) next[key] = after[key];
            return [{ ...change, after: next }];
        });
    };
    return { cards: present(diff.cards, live.cards), edges: present(diff.edges, live.edges) };
}

export function duplicateContent(source: BoardContent, delta: Point): BoardContent {
    const ids = new Map(source.cards.map(c => [c.id, crypto.randomUUID()]));
    const cards: Card[] = source.cards.map(c => ({
        ...c, id: ids.get(c.id)!, rev: 0, x: c.x + delta.x, y: c.y + delta.y, author: 'user',
        by: undefined, turn: undefined, baselineMarkdown: '', baselineChart: undefined,
        comments: [], sentAt: null, agentEdit: undefined,
        chartSource: c.chartSource && { command: c.chartSource.command },
        strokes: c.strokes.map(s => ({ ...s, id: crypto.randomUUID(), sentAt: null })),
        below: c.below ? ids.get(c.below) ?? null : null,
    }));
    const edges = source.edges.filter(e => ids.has(e.source) && ids.has(e.target)).map(e => ({
        id: crypto.randomUUID(), source: ids.get(e.source)!, target: ids.get(e.target)!, label: e.label,
    }));
    return { cards, edges };
}
