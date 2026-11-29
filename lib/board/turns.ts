import type { Actor, Card, Edge, TurnSummary } from './types';
import { changedKeys, equal, type BoardContent, type BoardDiff, type Change } from './history';

type JournalChange<T> = Change<T> & { editedDuringTurn?: boolean };

export type TurnJournal = {
    id: string;
    actor: Actor;
    cards: JournalChange<Card>[];
    edges: JournalChange<Edge>[];
    undone?: boolean;
};

function mergeEntries<T extends Card | Edge>(previous: JournalChange<T>[], changes: Change<T>[]) {
    const entries = new Map(previous.map(change => [change.id, change]));
    for (const change of changes) {
        const earlier = entries.get(change.id);
        const intervened = earlier?.after && change.before && changedKeys(earlier.after, change.before).length > 0;
        entries.set(change.id, earlier ? { ...change, before: earlier.before, editedDuringTurn: earlier.editedDuringTurn || intervened || undefined } : change);
    }
    return [...entries.values()];
}

export function recordTurn(journals: TurnJournal[], id: string, actor: Actor, diff: BoardDiff, active: string[]) {
    if (!diff.cards.length && !diff.edges.length) return journals;
    const current = journals.find(j => j.id === id);
    const next = [
        ...journals.filter(j => j.id !== id),
        { id, actor, cards: mergeEntries(current?.cards ?? [], diff.cards), edges: mergeEntries(current?.edges ?? [], diff.edges) },
    ];
    const recent = new Set(next.slice(-20).map(j => j.id));
    return next.filter(j => recent.has(j.id) || active.includes(j.id));
}

export function summarizeTurn(turn: TurnJournal): TurnSummary {
    const moves = ['x', 'y', 'below'];
    const edits = turn.cards.filter(c => c.before && c.after).map(c => changedKeys(c.before!, c.after!));
    return {
        id: turn.id, actor: turn.actor, added: turn.cards.filter(c => !c.before).length, connected: turn.edges.length,
        moved: edits.filter(keys => keys.some(key => moves.includes(key))).length,
        edited: edits.filter(keys => keys.some(key => !moves.includes(key) && key !== 'by' && key !== 'turn')).length,
        undone: turn.undone,
    };
}

export function turnUndo(state: BoardContent, turn: TurnJournal) {
    const current = new Map(state.cards.map(c => [c.id, c])), edges = new Map(state.edges.map(e => [e.id, e]));
    const inverse = <T>(c: Change<T>): Change<T> => ({ id: c.id, before: c.after, after: c.before });
    const matchingEdges = turn.edges.filter(c => !c.editedDuringTurn && equal(edges.get(c.id) ?? null, c.after));
    const untouched = new Set(matchingEdges.map(e => e.id));
    const cards = turn.cards.filter(c => {
        if (c.editedDuringTurn) return false;
        const found = current.get(c.id);
        if (found && c.after ? changedKeys(found, c.after).length > 0 : !!found !== !!c.after) return false;
        // A later connection to a new object is also a change worth keeping.
        return c.before || !state.edges.some(e => (e.source === c.id || e.target === c.id) && !untouched.has(e.id));
    });
    const removed = new Set(cards.filter(c => !c.before).map(c => c.id));
    const wires = matchingEdges.filter(e => !e.before || ![e.before.source, e.before.target].some(id => removed.has(id) || !current.has(id)));
    return { diff: { cards: cards.map(inverse), edges: wires.map(inverse) }, skipped: turn.cards.length + turn.edges.length - cards.length - wires.length };
}
