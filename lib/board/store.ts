import 'server-only';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { writes } from './shared-state';
import { protect } from './human-presence';
import path from 'node:path';
import { withFileLock, readOptional } from '@/lib/notes/file-write';
import { HttpError } from '@/lib/api/errors';
import { reanchor } from './anchors';
import type { Board, Card, Edge, Snapshot } from './types';
import { GAP, estimateHeight, estimateWidth, placement, type Placement } from './placement';
import { applyBoardDiff, changedKeys, equal, type BoardDiff, type Change } from './history';
import { summarizeTurn, type TurnJournal } from './turns';

/** Geometry can still be saved when a concurrent tool call edited a card's text. */
export const GEOMETRY = new Set(['x', 'y', 'width', 'height', 'below', 'fixedWidth', 'z']);
export type BoardRecord = Board & { journal?: TurnJournal[]; sharedOperations?: string[] };
type StoredSnapshot = { board: BoardRecord; cards: Card[] };
export const validId = (id: string) => /^[a-zA-Z0-9_-]{1,80}$/.test(id);
export function cardFile(dir: string, id: string) {
    if (!validId(id)) throw new HttpError(400, 'Invalid card id');
    return path.join(dir, 'cards', `${id}.json`);
}
export async function atomic(file: string, value: string | Buffer) {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
        await writeFile(tmp, value);
        await rename(tmp, file);
    } finally {
        await rm(tmp, { force: true });
    }
}
export const lock = <T>(dir: string, fn: () => Promise<T>) => withFileLock(dir, fn);

export async function readBoard(dir: string): Promise<BoardRecord> {
    const raw = await readOptional(path.join(dir, 'board.json'));
    if (!raw) return { id: path.basename(dir), rev: 0, viewport: { x: 0, y: 0, zoom: 1 }, edges: [], tombstones: [], agents: [], lastSend: null };
    const { agent, ...board } = JSON.parse(raw) as BoardRecord & { agent?: Pick<Board['agents'][number], 'sessionId' | 'sdkSessionId'> | null };
    board.agents ??= agent ? [{ ...agent, id: agent.sessionId, seen: {} }] : [];
    board.edges = board.edges.map((edge, i) => ({ ...edge, id: edge.id ?? `legacy-${i}` }));
    return board;
}
export async function saveBoard(dir: string, board: BoardRecord) {
    board.rev++;
    await atomic(path.join(dir, 'board.json'), JSON.stringify(board));
    writes.emit(dir, board.rev);
}
export async function readCard(dir: string, id: string): Promise<Card> {
    const raw = await readOptional(cardFile(dir, id));
    if (!raw) throw new HttpError(404, 'Card not found');
    const card = JSON.parse(raw) as Card;
    if (card.kind === 'doc' && !card.prompt) card.fixedWidth ??= card.width !== 900;
    return card;
}
export async function snapshot(dir: string): Promise<StoredSnapshot> {
    const entries = await readdir(path.join(dir, 'cards')).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [];
        throw e;
    });
    const [board, cards] = await Promise.all([readBoard(dir), Promise.all(entries.filter(f => f.endsWith('.json')).map(f => readCard(dir, f.slice(0, -5))))]);
    return { board, cards };
}
export function boardSnapshot({ board: { journal, sharedOperations: _receipts, ...board }, cards }: StoredSnapshot): Snapshot {
    void _receipts;
    return { board: { ...board, turns: journal?.map(summarizeTurn) ?? [] }, cards };
}
export async function saveCard(dir: string, card: Card) {
    const file = cardFile(dir, card.id);
    const [original, board] = await Promise.all([readOptional(file), readBoard(dir)]);
    const before = original ? JSON.parse(original) as Card : undefined;
    if (before && changedKeys(before, card).some(key => !GEOMETRY.has(key))) protect(dir, card.id);
    const next = { ...card, rev: (before?.rev ?? card.rev) + 1 };
    await atomic(file, JSON.stringify(next));
    try {
        await saveBoard(dir, board);
    } catch (error) {
        if (original) await atomic(file, original);
        else await rm(file, { force: true });
        throw error;
    }
    return next;
}

/** Defaults and estimates shared by editor routes and agent tools. */
export function newCard(input: Partial<Card> = {}): Card {
    const kind = input.kind ?? 'doc';
    const matched = { doc: [estimateWidth(input.markdown ?? ''), 28], sticky: [144, 144], shape: [180, 94],
        section: [430, 290], drawing: [120, 100], image: [420, 320], chart: [420, 320] }[kind];
    const width = input.width ?? matched[0];
    const height = input.height ?? (kind === 'doc' ? estimateHeight(input.markdown ?? '', width) : matched[1]);
    return {
        id: crypto.randomUUID(), rev: 0, kind, title: 'Untitled', x: 0, y: 0, width, height, author: 'user',
        markdown: '', baselineMarkdown: '', comments: [], strokes: [], sentAt: null,
        ...(kind === 'doc' ? { fixedWidth: input.width !== undefined } : {}), ...input,
    };
}

export async function addCard(dir: string, input: Partial<Card>, sourceId?: string, direction: Placement = 'right') {
    const state = await snapshot(dir), { cards } = state;
    const source = sourceId ? cards.find(c => c.id === sourceId) : undefined;
    if (sourceId && !source) throw new HttpError(404, 'Source card not found');
    const card = newCard(input);
    if (!validId(card.id) || cards.some(c => c.id === card.id)) throw new HttpError(409, 'Card id unavailable');
    if (input.x === undefined || input.y === undefined) {
        Object.assign(card, placement(cards.filter(c => c.kind !== 'section'), source, card.width, direction, card.height));
        if (source && direction === 'below' && card.x === source.x && card.y === source.y + source.height + GAP) card.below = source.id;
    }
    const edge = sourceId ? newEdge(sourceId, card.id) : null;
    return (await commitChanges(dir, state, { cards: [{ id: card.id, before: null, after: card }], edges: edge ? [{ id: edge.id, before: null, after: edge }] : [] })).cards[0];
}

export const newEdge = (source: string, target: string, extra: Partial<Pick<Edge, 'label' | 'by'>> = {}): Edge =>
    ({ id: crypto.randomUUID(), source, target, ...extra });

/** Serialize board edits under its lock. Check preconditions before writing, and roll back if a file write fails. */
export async function commitChanges(dir: string, state: StoredSnapshot, diff: BoardDiff, board: BoardRecord = state.board) {
    const original = { cards: state.cards, edges: state.board.edges };
    function check<T extends Card | Edge>(items: T[], changes: Change<T>[]) {
        const byId = new Map(items.map(c => [c.id, c]));
        const ids = new Set<string>();
        for (const c of changes) {
            const current = byId.get(c.id);
            if (ids.has(c.id) || c.before?.id && c.before.id !== c.id || c.after?.id && c.after.id !== c.id)
                throw new HttpError(400, 'Invalid change');
            ids.add(c.id);
            if (!c.before && current || c.before && !current) throw new HttpError(409, 'An object changed on the canvas');
            if (!current || !c.before) continue;
            const keys = c.after ? changedKeys(c.before, c.after) : changedKeys(c.before, current);
            if (keys.some(key => !equal(c.before![key], current[key]))) throw new HttpError(409, 'An object changed on the canvas');
        }
    }
    for (const c of diff.cards) if (!c.after || c.before && changedKeys(c.before, c.after).some(k => !GEOMETRY.has(k))) protect(dir, c.id);
    check(original.cards, diff.cards);
    check(original.edges, diff.edges);
    const next = applyBoardDiff(original, diff);
    const ids = new Set(next.cards.map(c => c.id));
    if (diff.edges.some(e => e.after && (e.after.source === e.after.target || !ids.has(e.after.source) || !ids.has(e.after.target))))
        throw new HttpError(400, 'Connect two objects on this canvas');
    const removed = diff.cards.filter(c => !c.after);
    const tombstones = new Set(board.tombstones);
    for (const c of removed)
        if (c.before?.sentAt || c.before?.baselineMarkdown) tombstones.add(c.id);
    for (const c of diff.cards)
        if (!c.before && c.after) tombstones.delete(c.id);
    const result = { ...board, edges: next.edges, tombstones: [...tombstones] };
    const revisions = new Map(original.cards.map(c => [c.id, c.rev]));
    const changed = new Set(diff.cards.map(c => c.id));
    const saved = next.cards.filter(c => changed.has(c.id)).map(c => ({ ...c, rev: revisions.get(c.id) ?? (c.rev ? Math.max(c.rev, state.board.rev) : 0) }));
    try {
        for (const card of saved) {
            card.rev++;
            await atomic(cardFile(dir, card.id), JSON.stringify(card));
        }
        for (const c of removed) await rm(cardFile(dir, c.id), { force: true });
        await saveBoard(dir, result);
    } catch (error) {
        await Promise.allSettled(diff.cards.map(c => {
            const before = original.cards.find(card => card.id === c.id);
            return before ? atomic(cardFile(dir, c.id), JSON.stringify(before)) : rm(cardFile(dir, c.id), { force: true });
        }));
        throw error;
    }
    return { cards: saved, deleted: removed.map(c => c.id), board: result };
}

function trackChartEdit(before: Card, next: Card) {
    if (before.kind !== 'chart') throw new HttpError(400, 'Not a chart');
    const baseline = before.baselineChart ?? before.chart;
    if (!baseline || equal(baseline, next.chart)) delete next.baselineChart;
    else next.baselineChart = baseline;
}

export async function patchCard(dir: string, id: string, baseRev: number, patch: Partial<Card>, measure = false) {
    return lock(dir, async () => {
        const card = await readCard(dir, id);
        if (measure && card.rev !== baseRev) return card;
        if (card.rev !== baseRev && !Object.keys(patch).every(k => GEOMETRY.has(k)))
            throw new HttpError(409, 'Card changed. Reload before saving; local changes are preserved.');
        const next = { ...card, ...patch };
        if (patch.chart !== undefined) trackChartEdit(card, next);
        if (patch.markdown !== undefined) next.comments = reanchor(next.markdown, next.comments);
        // Automatic measurement should not prevent reversing an otherwise untouched agent turn.
        if (measure && card.turn) {
            const state = await snapshot(dir);
            const entry = state.board.journal?.find(j => j.id === card.turn)?.cards.find(c => c.id === id);
            if (entry?.after && !changedKeys(entry.after, card).length) {
                entry.after = next;
                return (await commitChanges(dir, state, { cards: [{ id, before: card, after: next }], edges: [] })).cards[0];
            }
        }
        return saveCard(dir, next);
    });
}
export async function assetBytes(dir: string, card: Card) {
    if (!card.asset || path.basename(card.asset) !== card.asset) throw new HttpError(404, 'Image missing');
    return readFile(path.join(dir, 'assets', card.asset));
}
