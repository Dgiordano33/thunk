import { createHash } from 'node:crypto';
import { reanchor } from './anchors';
import { within } from './focus';
import { z } from 'zod';
import { HttpError } from '@/lib/api/errors';
import { commitChanges, lock, newCard, newEdge, snapshot } from './store';
import { participants, protect, touch, writer } from './human-presence';
import { writes } from './shared-state';
import { emitBoardEvent } from './events';
import type { BoardDiff } from './history';
import type { BoardAddress } from './events';
import { MAX_CARD_TEXT } from './types';

const coord = z.number().min(-1e6).max(1e6);
const revision = z.number().int().nonnegative();
const card = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const command = z.discriminatedUnion('type', [
    z.object({ type: z.literal('presence'), x: coord.optional(), y: coord.optional() }),
    z.object({ type: z.literal('edit'), id: card, rev: revision }),
    z.object({ type: z.literal('release') }),
    z.object({ type: z.literal('save'), id: card, rev: revision, text: z.string().max(MAX_CARD_TEXT) }),
    z.object({ type: z.literal('move'), id: card, rev: revision, x: coord, y: coord, members: z.array(z.object({ id: card, rev: revision })).max(1000).optional() }),
    z.object({ type: z.literal('add'), kind: z.enum(['sticky','doc','section','shape']).optional(), x: coord, y: coord }),
    z.object({ type: z.literal('connect'), source: card, target: card, sourceRev: revision, targetRev: revision }),
    z.object({ type: z.literal('undo'), operation: z.uuid() }),
]);
export const sharedInput = z.object({ tab: z.uuid(), op: z.uuid(), command });
export async function sharedSnapshot(dir: string) {
    return lock(dir, async () => {
        const { board, cards } = await snapshot(dir);
        return { name: board.name ?? 'Canvas', rev: board.rev, viewport: board.viewport,
            cards: cards.map(({ id, kind, title, markdown, x, y, width, height, rev, color, shape, strokes, chart, asset, z }) =>
                ({ id, kind, title, markdown, x, y, width, height, rev, color, shape, z, chart, strokes: strokes?.map(({ points, color }) => ({ points, color })), image: kind === 'image' && !!asset })),
            edges: board.edges.map(({ id, source, target, label }) => ({ id, source, target, label })) };
    });
}
export type SharedSnapshot = Awaited<ReturnType<typeof sharedSnapshot>>;
type Receipt = { inverse: BoardDiff };
const globalState = globalThis as typeof globalThis & { __canvasOps?: Map<string, Receipt> };
const receipts: Map<string, Receipt> = globalState.__canvasOps ??= new Map();
export async function applyShared(dir: string, grant: BoardAddress & { name: string; token: string }, input: z.infer<typeof sharedInput>) {
    return lock(dir, async () => {
        const { tab, op, command: c } = input;
        const p = touch(dir, grant.token, grant.name, tab);
        if (c.type === 'presence' || c.type === 'release') {
            if (c.type === 'release') delete p.editing;
            else if (c.x !== undefined && c.y !== undefined) Object.assign(p, { x: c.x, y: c.y, moved: Date.now() });
            writes.emit(dir + ':people');
            return { editing: p.editing };
        }
        const key = grant.token + ':' + tab + ':' + grant.name + ':';
        if (receipts.has(key + op)) return {};
        const state = await snapshot(dir);
        const digest = createHash('sha256').update(key + op).digest('hex');
        if (state.board.sharedOperations?.includes(digest)) return {};
        const current = (id: string, rev: number) => {
            const found = state.cards.find(card => card.id === id);
            if (!found || found.rev !== rev) throw new HttpError(409, 'The object changed. Review its latest version.');
            return found;
        };
        let diff: BoardDiff = { cards: [], edges: [] };
        if (c.type === 'edit' || c.type === 'save' || c.type === 'move') {
            const before = c.type === 'save' && p.editing === c.id && p.editRev === c.rev
                ? state.cards.find(item => item.id === c.id) : current(c.id, c.rev);
            if (!before) throw new HttpError(409, 'Card was removed');
            if (c.type !== 'move' && !['doc', 'sticky', 'shape'].includes(before.kind)) throw new HttpError(400, 'This object has no editable text');
            if (c.type === 'edit') {
                writer.run(p, () => protect(dir, c.id));
                p.editing = c.id; p.editRev = c.rev;
                writes.emit(dir + ':people');
                return { editing: p.editing };
            }
            if (c.type === 'save' && p.editing !== c.id) throw new HttpError(409, 'Your edit expired. Review the current text.');
            if (c.type === 'move' && before.kind === 'section') {
                const inside = within(state.cards.filter(item => item.id !== c.id), before);
                const members = new Map(c.members?.map(item => [item.id, item.rev]));
                if (inside.length !== members.size) throw new HttpError(409, 'Section contents changed');
                for (const id of inside) {
                    const child = current(id, members.get(id) ?? -1);
                    diff.cards.push({ id, before: child, after: { ...child, x: child.x + c.x - before.x, y: child.y + c.y - before.y } });
                }
            }
            const after = c.type === 'save' ? { ...before, markdown: c.text, comments: reanchor(c.text, before.comments), contentJson: undefined } : { ...before, x: c.x, y: c.y, below: null };
            diff.cards.push({ id: before.id, before, after });
        } else if (c.type === 'add') {
            const after = newCard({ id: op, kind: c.kind ?? 'sticky', title: ({ doc: 'Text', sticky: 'Sticky', section: 'Section', shape: 'Shape' })[c.kind ?? 'sticky'], x: c.x, y: c.y });
            diff.cards.push({ id: op, before: null, after });
        } else if (c.type === 'connect') {
            current(c.source, c.sourceRev); current(c.target, c.targetRev);
            const after = { ...newEdge(c.source, c.target), id: op };
            diff.edges.push({ id: op, before: null, after });
        } else {
            const receipt = receipts.get(key + c.operation);
            if (!receipt) throw new HttpError(409, 'Undo history expired');
            diff = receipt.inverse;
            const removed = new Set(diff.cards.filter(change => !change.after).map(change => change.id));
            if (state.board.edges.some(edge => removed.has(edge.source) || removed.has(edge.target))) throw new HttpError(409, 'A connector now uses this object');
        }
        const saved = await writer.run(p, () => commitChanges(dir, state, diff, { ...state.board, sharedOperations: [...(state.board.sharedOperations ?? []).slice(-1023), digest] }));
        if (c.type === 'save') delete p.editing;
        receipts.set(key + op, { inverse: {
            cards: diff.cards.map(({ id, before, after }) => ({ id, before: after, after: before })),
            edges: diff.edges.map(({ id, before, after }) => ({ id, before: after, after: before })),
        } });
        if (receipts.size > 2000) receipts.delete(receipts.keys().next().value!);
        emitBoardEvent(grant, { type: 'card', cards: saved.cards, deleted: saved.deleted, board: { rev: saved.board.rev, edges: saved.board.edges } });
        writes.emit(dir + ':people');
        return {};
    });
}
export function roster(dir: string) {
    return participants(dir).map(({ tab, name, x, y, editing, moved }) => ({ tab, name, x: moved && Date.now() - moved < 10000 ? x : undefined, y, editing }));
}
