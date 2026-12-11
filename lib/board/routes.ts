import 'server-only';
import { z } from 'zod';
import path from 'node:path';
import { atomic, boardSnapshot, commitChanges, newEdge, validId } from './store';
import { BOARD_COLORS, BOARD_SHAPES, MAX_CARD_TEXT, type Card } from './types';
import { emitBoardEvent } from './events';
import { turnUndo } from './turns';
import { duplicateContent, type BoardDiff } from './history';
import { placement, placementSide } from './placement';
import { PORTS } from './connector';
import { activeBoardTurns, activeJournalIds } from './presence';
import { visualKey } from './pending';
import { handle, HttpError, parseBody } from '@/lib/api/http';
import { AGENT_PROVIDERS } from '@/lib/agent/types';
import { boardFor, addImageCard, createCanvas, updateCanvas } from './service';
import { listCanvasesWithStatus } from './canvases';
import { addCard, assetBytes, lock, patchCard, readBoard, readCard, saveBoard, saveCard, snapshot } from './store';
import { sendBoard } from './session';
import { parseChart } from './chart';
import { refreshChart } from './refresh';
const validChart = (input: unknown) => { try {
    return parseChart(input);
}
catch (e) {
    throw new HttpError(400, e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message);
} };
type ProjectCtx = {
    params: Promise<{
        id: string;
        boardId?: string;
    }>;
};
type Ctx = {
    params: Promise<{
        id: string;
        boardId?: string;
        cardId: string;
    }>;
};
const point = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
const reply = z.object({ id: z.string().max(80), body: z.string().max(20000), author: z.enum(['user', 'agent']), sentAt: z.string().nullable() });
const stroke = z.object({ id: z.string().max(80), points: z.array(point).max(10000), sentAt: z.string().nullable(), color: z.enum(BOARD_COLORS).optional() });
const coord = z.number().finite().min(-1e6).max(1e6);
const id = z.string().refine(validId, 'Invalid object id');
const width = z.number().min(24).max(20000), height = z.number().min(1).max(100000);
const contentJson = z.record(z.string(), z.unknown());
const markdown = z.string().max(MAX_CARD_TEXT);
const comments = z.array(reply.extend({
    quote: markdown, resolved: z.boolean(), detached: z.boolean().optional(), replies: z.array(reply).max(500),
    x: point.shape.x.optional(), y: point.shape.y.optional(),
    anchor: z.object({ x: z.union([z.string().max(200), z.number().finite()]), series: z.string().max(80).optional(), row: z.number().int().min(0).optional() }).strict().optional(),
})).max(500);
const strokes = z.array(stroke).max(500);
const color = z.enum(BOARD_COLORS), shape = z.enum(BOARD_SHAPES);
const kind = z.enum(['doc', 'image', 'drawing', 'chart', 'sticky', 'shape', 'section']);
const geometry = { x: coord, y: coord, width, height };
const layout = { color: color.optional(), shape: shape.optional(), z: z.number().int().optional(), fixedWidth: z.boolean().optional() };
const patch = z.object({
    baseRev: z.number().int().min(0), below: z.null().optional(), title: z.string().max(200).optional(),
    ...z.object(geometry).partial().shape, ...layout,
    markdown: markdown.optional(), contentJson: contentJson.optional(), comments: comments.optional(), chart: z.unknown().optional(), strokes: strokes.optional(),
}).strict();

const actor = z.object({ sessionId: id, name: z.string().max(200), role: z.enum(['canvas', 'chief', 'worker', 'scout', 'chat']), provider: z.enum(AGENT_PROVIDERS) });
const chartSchema = z.unknown().transform(validChart);
const cardSchema = z.object({
    id, rev: z.number().int().min(0), kind, title: z.string().max(200), ...geometry, ...layout, markdown,
    baselineMarkdown: markdown, contentJson: contentJson.optional(), comments, strokes,
    author: z.enum(['user', 'agent']), by: actor.optional(), turn: id.optional(),
    sentAt: z.string().nullable(), below: id.nullable().optional(), prompt: z.boolean().optional(),
    reply: z.object({ ask: z.string().max(20000).optional(), agentId: id.optional() }).strict().optional(),
    asset: z.string().regex(/^[a-zA-Z0-9_-]+\.(png|jpg|gif|webp|svg)$/).optional(), mime: z.string().startsWith('image/').optional(),
    chart: chartSchema.optional(), baselineChart: chartSchema.optional(),
    chartSource: z.object({ command: z.string().max(4000) }).optional(),
    agentEdit: z.object({ markdown, contentJson: contentJson.optional(), summary: z.string().max(4000) }).optional(),
});
const createEdge = z.object({ source: id, target: id, label: z.string().trim().max(300).optional() });
const edgeSchema = createEdge.extend({ id, by: actor.optional() });
const change = <T extends z.ZodType>(value: T) => z.object({ id, before: value.nullable(), after: value.nullable() }).strict();
const historySchema = z.object({ cards: z.array(change(cardSchema)).max(1000), edges: z.array(change(edgeSchema)).max(2000) }).strict();
export const collection = {
    GET: handle(async (_: Request, ctx: ProjectCtx) => { const { dir } = await boardFor((await ctx.params).id, (await ctx.params).boardId); return Response.json(boardSnapshot(await lock(dir, () => snapshot(dir)))); }),
    PATCH: handle(async (req: Request, ctx: ProjectCtx) => {
        const { dir } = await boardFor((await ctx.params).id, (await ctx.params).boardId);
        const body = await parseBody(req, z.object({ viewport: z.object({ x: z.number().finite(), y: z.number().finite(), zoom: z.number().min(.1).max(4) }).optional(), name: z.string().trim().min(1).max(200).optional(), model: z.string().trim().max(200).nullable().optional() }).strict());
        if (body.viewport) { const viewport = body.viewport; await lock(dir, async () => { const b = await readBoard(dir); b.viewport = viewport; await saveBoard(dir, b); }); }
        if (body.name !== undefined || body.model !== undefined) await updateCanvas(dir, { name: body.name, model: body.model });
        return Response.json({ ok: true });
    }),
};
export const cards = { POST: handle(async (req: Request, ctx: ProjectCtx) => {
        const { dir } = await boardFor((await ctx.params).id, (await ctx.params).boardId);
        if (req.headers.get('content-type')?.includes('multipart/form-data')) {
            const form = await req.formData();
            const file = form.get('file');
            if (!(file instanceof File))
                throw new HttpError(400, 'Image required');
            if (file.type === 'image/svg+xml')
                throw new HttpError(400, 'Upload a PNG, JPEG, GIF or WebP');
            if (file.size > 5000000)
                throw new HttpError(413, 'Image exceeds 5 MB');
            const at = z.object({ x: z.coerce.number().pipe(coord), y: z.coerce.number().pipe(coord) }).safeParse({ x: form.get('x'), y: form.get('y') });
            return Response.json({ card: await addImageCard(dir, { bytes: Buffer.from(await file.arrayBuffer()), mime: file.type, origin: 'user', ...(form.has('x') && form.has('y') && at.success ? at.data : {}) }) });
        }
        const body = await parseBody(req, z.object({
            id: id.optional(), contentJson: contentJson.optional(), markdown: markdown.default(''), title: z.string().max(200).default('Untitled'),
            kind: z.enum(['doc', 'drawing', 'sticky', 'shape', 'section']).optional(), ...z.object(geometry).partial().shape, ...layout,
            strokes: z.array(stroke.extend({ sentAt: z.null().default(null) })).max(500).optional(), comments: comments.optional(),
        }).strict());
        return Response.json({ card: await lock(dir, () => addCard(dir, body)) });
    }) };
export const item = {
    PATCH: handle(async (req: Request, ctx: Ctx) => {
        const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId), { baseRev, chart, ...body } = await parseBody(req, patch);
        return Response.json({ card: await patchCard(dir, p.cardId, baseRev, { ...body, ...(chart !== undefined ? { chart: validChart(chart) } : {}) }) });
    }),
    DELETE: handle(async (req: Request, ctx: Ctx) => {
        const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
        const { baseRev } = await parseBody(req, z.object({ baseRev: z.number().int() }));
        await lock(dir, async () => {
            const state = await snapshot(dir), card = state.cards.find(c => c.id === p.cardId);
            if (!card) throw new HttpError(404, 'Card not found');
            if (card.rev !== baseRev) throw new HttpError(409, 'Card changed');
            await commitChanges(dir, state, { cards: [{ id: card.id, before: card, after: null }], edges: [] });
        });
        return Response.json({ ok: true });
    }),

};
export const file = { GET: handle(async (_: Request, ctx: Ctx) => { const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId), c = await readCard(dir, p.cardId); return new Response(new Uint8Array(await assetBytes(dir, c)), { headers: { 'Content-Type': c.mime || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'no-store' } }); }) };
export const revert = { POST: handle(async (req: Request, ctx: Ctx) => { const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId); const body = await parseBody(req, z.object({ baseRev: z.number().int(), keep: z.boolean().default(false) })); return Response.json({ card: await lock(dir, async () => { const c = await readCard(dir, p.cardId); if (c.rev !== body.baseRev)
            throw new HttpError(409, 'Card changed'); if (c.agentEdit && !body.keep) {
            c.markdown = c.agentEdit.markdown;
            c.contentJson = c.agentEdit.contentJson;
        } delete c.agentEdit; return saveCard(dir, c); }) }); }) };
export const send = { POST: handle(async (req: Request, ctx: ProjectCtx) => {
    const p = await ctx.params;
    const { scope, agent } = await parseBody(req, z.object({
        scope: z.union([z.object({ cardId: id, targetId: id }).strict(),
            z.object({ focus: z.array(id).min(1).max(1000), prompt: z.string().max(20000).optional() }).strict()]).optional(),
        agent: z.object({ agentId: id.optional(), newAgent: z.boolean().optional(), model: z.string().trim().min(1).max(200).optional(),
            allowRepoEdits: z.boolean().optional() }).strict().optional(),
    }).strict());
    return Response.json(await sendBoard(p.id, scope, p.boardId, agent));
}) };

export const measure = { PATCH: handle(async (req: Request, ctx: Ctx) => {
    const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
    const { baseRev, ...size } = await parseBody(req, z.object({ baseRev: z.number().int(), width: width.optional(), height }).strict());
    return Response.json({ card: await patchCard(dir, p.cardId, baseRev, size, true) });
}) };

export const history = { POST: handle(async (req: Request, ctx: ProjectCtx) => {
    const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
    const diff: BoardDiff = await parseBody(req, historySchema);
    return Response.json(await lock(dir, async () => {
        const state = await snapshot(dir);
        const sources = new Map(state.cards.map(card => [card.id, card.chartSource]));
        // Only the stored card can vouch for this command. Restore its refresh metadata
        // on both sides so unrelated undo steps still compare and merge correctly.
        for (const change of diff.cards) {
            const stored = sources.get(change.id);
            if (!stored) continue;
            for (const card of [change.before, change.after]) {
                if (card?.chartSource?.command === stored.command) card.chartSource = stored;
            }
        }
        const saved = await commitChanges(dir, state, diff);
        return { ...saved, board: boardSnapshot(saved).board };
    }));
}) };

type EdgeCtx = { params: Promise<{ id: string; boardId?: string; edgeId: string }> };
export const edges = { POST: handle(async (req: Request, ctx: ProjectCtx) => {
    const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
    const { source, target, label } = await parseBody(req, createEdge.strict());
    return Response.json(await lock(dir, async () => {
        const state = await snapshot(dir), existing = state.board.edges.find(e => e.source === source && e.target === target);
        if (existing) return { edge: existing, board: boardSnapshot(state).board };
        if (!state.cards.some(c => c.id === source && !c.prompt) || !state.cards.some(c => c.id === target && !c.prompt))
            throw new HttpError(400, 'Connect two objects on this canvas');
        const edge = newEdge(source, target, { label });
        const saved = await commitChanges(dir, state, { cards: [], edges: [{ id: edge.id, before: null, after: edge }] });
        return { edge, board: boardSnapshot(saved).board };
    }));
}) };

async function changeEdge(ctx: EdgeCtx, label: string | null) {
    const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
    return lock(dir, async () => {
        const state = await snapshot(dir), before = state.board.edges.find(e => e.id === p.edgeId);
        if (!before) throw new HttpError(404, 'Connector not found');
        const edge = label === null ? null : { ...before, label: label || undefined };
        const saved = await commitChanges(dir, state, { cards: [], edges: [{ id: before.id, before, after: edge }] });
        return Response.json({ edge, board: boardSnapshot(saved).board });
    });
}
export const edge = {
    PATCH: handle(async (req: Request, ctx: EdgeCtx) => changeEdge(ctx, (await parseBody(req, z.object({ label: z.string().trim().max(300) }))).label)),
    DELETE: handle(async (_: Request, ctx: EdgeCtx) => changeEdge(ctx, null)),
};

export const quickAdd = { POST: handle(async (req: Request, ctx: Ctx) => {
    const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
    const { side } = await parseBody(req, z.object({ side: z.enum(PORTS) }));
    return Response.json(await lock(dir, async () => {
        const state = await snapshot(dir), source = state.cards.find(c => c.id === p.cardId);
        if (!source || source.prompt || !['doc', 'sticky', 'shape'].includes(source.kind)) throw new HttpError(400, 'Choose a text card, sticky or shape');
        const card = duplicateContent({ cards: [source], edges: [] }, { x: 0, y: 0 }).cards[0];
        const areas = activeBoardTurns({ projectId: p.id, boardId: p.boardId ?? 'main' }).map(t => t.area);
        Object.assign(card, placement([...state.cards.filter(c => c.kind !== 'section'), ...areas], source, card.width, placementSide[side], card.height));
        const edge = newEdge(source.id, card.id);
        const saved = await commitChanges(dir, state, { cards: [{ id: card.id, before: null, after: card }], edges: [{ id: edge.id, before: null, after: edge }] });
        return { ...saved, board: boardSnapshot(saved).board };
    }));
}) };

export const copyCards = { POST: handle(async (req: Request, ctx: ProjectCtx) => {
    const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
    const body = await parseBody(req, z.object({ cards: z.array(cardSchema).min(1).max(1000), edges: z.array(edgeSchema).max(2000),
        dx: coord, dy: coord, from: z.object({ projectId: id, boardId: id }).optional() }).strict());
    const origin = body.from ? (await boardFor(body.from.projectId, body.from.boardId)).dir : dir;
    const content = duplicateContent({ cards: body.cards.filter(c => !c.prompt) as Card[], edges: body.edges }, { x: body.dx, y: body.dy });
    return Response.json(await lock(dir, async () => {
        for (const card of content.cards) {
            if (card.kind !== 'image' || !card.asset) continue;
            const bytes = await assetBytes(origin, card);
            if (origin !== dir) await atomic(path.join(dir, 'assets', card.asset), bytes);
        }
        const state = await snapshot(dir);
        const saved = await commitChanges(dir, state, {
            cards: content.cards.map(after => ({ id: after.id, before: null, after })),
            edges: content.edges.map(after => ({ id: after.id, before: null, after })),
        });
        return { ...saved, board: boardSnapshot(saved).board };
    }));
}) };

type TurnCtx = { params: Promise<{ id: string; boardId?: string; turnId: string }> };
export const undoTurn = { POST: handle(async (_: Request, ctx: TurnCtx) => {
    const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId), address = { projectId: p.id, boardId: p.boardId ?? 'main' };
    return Response.json(await lock(dir, async () => {
        const state = await snapshot(dir), journal = state.board.journal ?? [], turn = journal.find(t => t.id === p.turnId);
        if (!turn || turn.undone) throw new HttpError(404, 'This turn is no longer available');
        if (activeJournalIds(address).includes(p.turnId)) throw new HttpError(409, 'Wait for the turn to finish');
        const { diff, skipped } = turnUndo({ cards: state.cards, edges: state.board.edges }, turn);
        const saved = await commitChanges(dir, state, diff, { ...state.board, journal: journal.map(t => t === turn ? { ...t, undone: true } : t) });
        const board = boardSnapshot(saved).board;
        emitBoardEvent(address, { type: 'card', cards: saved.cards, deleted: saved.deleted, board });
        return { ...saved, board, skipped };
    }));
}) };
export const annotated = { PUT: handle(async (req: Request, ctx: Ctx) => {
        const p = await ctx.params, { dir } = await boardFor(p.id, p.boardId);
        const form = await req.formData(), image = form.get('file'), key = form.get('key');
        if (!(image instanceof File) || image.type !== 'image/png' || image.size > 5000000 || typeof key !== 'string')
            throw new HttpError(400, 'Annotated PNG up to 5 MB and its key required');
        const bytes = Buffer.from(await image.arrayBuffer());
        if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
            throw new HttpError(400, 'Invalid PNG');
        await lock(dir, async () => { const c = await readCard(dir, p.cardId); if (visualKey(c) !== key)
            throw new HttpError(409, 'Image changed; retry send'); await atomic(path.join(dir, 'assets', `${c.id}.annotated.png`), bytes); await atomic(path.join(dir, 'assets', `${c.id}.annotated.key`), key); });
        return Response.json({ ok: true });
    }) };
/** Re-runs a chart's source command. The client sends the command it showed the user, so a command changed since then is refused. */
export const refresh = { POST: handle(async (req: Request, ctx: Ctx) => { const p = await ctx.params, { project, dir } = await boardFor(p.id, p.boardId); const { command } = await parseBody(req, z.object({ command: z.string().max(4000) }).strict()); return Response.json({ card: await refreshChart(project, dir, p.cardId, command) }); }) };

export const sessions = {
    GET: handle(async (_: Request, ctx: ProjectCtx) => {
        const { project } = await boardFor((await ctx.params).id);
        return Response.json({ sessions: await listCanvasesWithStatus(project.dataKey, project.id) });
    }),
    POST: handle(async (req: Request, ctx: ProjectCtx) => {
        const { project } = await boardFor((await ctx.params).id);
        const { name } = await parseBody(req, z.object({ name: z.string().trim().min(1).max(200) }).strict());
        return Response.json({ session: await createCanvas(project.dataKey, name) }, { status: 201 });
    }),
};
