import { outputRecorder } from '@/lib/capture/outputs';
import 'server-only';
import { z } from 'zod';
import path from 'node:path';
import type { LiveSession } from '@/lib/agent/session-registry';
import type { HarnessEventBody } from '@/lib/agent/types';
import { projectBoardsDir } from '@/lib/projects/paths';
import { canvasPath } from '@/lib/routes';
import { validId } from './store';
import { storeImage, createCanvas, listCanvases } from './service';
import { readFile, stat } from 'node:fs/promises';
import { reanchor } from './anchors';
import { BOARD_COLORS, BOARD_SHAPES, MAX_CARD_TEXT, type Card, type Edge } from './types';
import { agentWork, type AgentOutput, type CanvasLive } from './agent-work';
import { placeInArea } from './areas';
import { bounds, contains, inflate } from './focus';
import { sectionContents, sectionOf } from './interaction';
import { diagramLayout, gridLayout, SECTION_PAD } from './layout';
import { estimateHeight } from './placement';
import { targetBoard } from './presence';
import { MAX_SLICES, chartHeight, chartShape, parseChart } from './chart';
const sourceCommand = z.string().min(1).max(4000);
const SOURCE_HELP = 'When the rows come from a query or script you ran, pass it as source_command: a shell command, run from the project workspace directory, that prints the chart data as JSON on stdout (an array of row objects, or {"rows": [...]}; for stat, an array of stats). The user can then press Refresh to re-run it and swap in fresh rows without a turn; they confirm the command the first time. Only pass a command you have run and that printed exactly this shape.';
const OBJECT_TOOLS = ['canvas_read', 'canvas_add_card', 'canvas_add_image', 'canvas_add_chart', 'canvas_edit_chart', 'canvas_edit_card',
    'canvas_add_group', 'canvas_add_diagram', 'canvas_add_section', 'canvas_connect', 'canvas_arrange'];
export const BOARD_TOOL_NAMES = [...OBJECT_TOOLS, 'canvas_reply', 'canvas_comment', 'canvas_delegate'];
export const CANVAS_TOOL_NAMES = ['canvas_list', 'canvas_create', ...OBJECT_TOOLS];

const WHITEBOARD_PROMPT = `Use canvas_read to find object ids and connections. Put separate ideas in short text cards and prose in one document. Use canvas_add_group for a labeled group; use stickies when the selection uses them or the person asks for them. Use canvas_add_diagram for processes, canvas_add_chart for real data, and canvas_add_image for other graphics. Use canvas_connect to link objects. Put substantive work on the board and give a short final summary. The server handles placement. Give canvas_arrange groups of cards from the selection the person asked about; it moves those cards into sections. Preserve the person's edits and never edit legacy prompt chips. Rich document blocks use fenced thunk-block-v1 JSON. Preserve their node types, attributes, IDs and nested content, and keep JSON valid. Keep tables in their own text cards. Chart source_command can register a command you ran that produced the rows, so the person can refresh the chart later.`;
export const boardPrompt = `${WHITEBOARD_PROMPT}
You collaborate on this Canvas. A canvas_update identifies the selection or pending changes and the person's instruction. Use the selection as material for that instruction. Cards marked seen="true" are unchanged since you saw them; canvas_read with card_ids returns their full text. An ask is a conversation: your final message is posted as the reply card under the selection, in a thread the person can continue. Write answers, explanations and prose there in markdown, and do not repeat them with canvas_add_card. Use the object tools when the person wants objects on the board (groups, diagrams, charts, images, edits or a new arrangement), and then keep the final message to a short note about what you made. New objects land inside your reserved area. To relate new work to an existing card pass source_card_id. Use canvas_edit_card for requested edits and canvas_reply for pending threads. Drawings and marked images are attached as PNG and can be read by the paths from canvas_read. Use AskUserQuestion for blocking questions.
When the person asks you to delegate or run a swarm, use canvas_delegate. It starts visible agents in this canvas's shared checkout and queues work past the concurrency limit. Use the requested model ID (for example deepseek/deepseek-v4-pro). Do not start agent CLIs through shell commands. Delegated agents can edit the repository unless you pass edit_repo: false (use that for research or review-only work); give concurrent editing tasks distinct files. Each delegated agent posts its result on the canvas. When every assignment has finished you get a follow-up turn with their result cards: review them and give one combined answer to the original ask. Do not wait or poll for them now. State which assignments started or queued, and report any launch failures.`;
export const canvasPrompt = `# Canvas
${WHITEBOARD_PROMPT}
When asked for a canvas or visual board, create it with canvas_create or find the requested canvas with canvas_list. Pass its canvas_id to every object tool. The project's main canvas has id "main". Canvas tools write Thunk data and are available in read-only sessions. Finish by naming the canvas and its path.`;

const placementShape = { source_card_id: z.string().optional(), placement: z.enum(['right', 'below']).optional() };
const cardIds = z.array(z.string().max(80)).min(1).max(100);
const title = z.string().trim().min(1).max(200);
const label = z.string().max(300);
const color = z.enum(BOARD_COLORS);
const shape = z.enum(BOARD_SHAPES);
const shapes = {
    read: { card_ids: z.array(z.string()).optional(), include_images: z.boolean().optional() },
    addCard: { markdown: z.string().max(MAX_CARD_TEXT), title: z.string().max(200).optional(), in_reply_to: z.string().optional(), width: z.number().min(120).max(2000).optional(), ...placementShape },
    addImage: { svg: z.string().max(2000000).optional(), path: z.string().max(4000).optional(), title: z.string().max(200).optional(), width: z.number().min(120).max(2000).optional(), ...placementShape },
    addChart: { ...chartShape, title: z.string().min(1).max(200), source_command: sourceCommand.optional(), width: z.number().min(240).max(2000).optional(), ...placementShape },
    editChart: { card_id: z.string(), title: z.string().min(1).max(200).optional(), source_command: sourceCommand.nullable().optional(), ...Object.fromEntries(Object.entries(chartShape).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof chartShape]: z.ZodOptional<(typeof chartShape)[K]> } },
    group: { items: z.array(z.object({ text: z.string().min(1).max(4000), color: color.optional() }).strict()).min(1).max(40), section_id: z.string().optional(), title: title.optional(), as: z.enum(['text', 'sticky']).default('text') },
    diagram: { nodes: z.array(z.object({ key: z.string().min(1).max(80), text: z.string().min(1).max(300), shape: shape.optional() }).strict()).min(1).max(30),
        edges: z.array(z.object({ from: z.string(), to: z.string(), label: label.optional() }).strict()).max(80), direction: z.enum(['right', 'down']).default('right') },
    section: { title, card_ids: cardIds.optional(), color: color.optional() },
    connect: { from: z.string(), to: z.string(), label: label.optional() },
    arrange: { groups: z.array(z.object({ title, card_ids: cardIds }).strict()).min(1).max(20) },
    editCard: { card_id: z.string(), markdown: z.string().max(MAX_CARD_TEXT).optional(), edits: z.array(z.object({ old_string: z.string().min(1), new_string: z.string() })).optional(), summary: z.string().optional() },
};
type Args<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>;
const DESCRIPTIONS = {
    read: 'Read Canvas objects, their geometry, sections, connectors, image paths and chart data. Pass card_ids for full text.',
    addCard: 'Add an open text card. It fits its text unless you specify a width.',
    addImage: 'Add a picture, diagram or other graphic as its own canvas object (plots of data go through canvas_add_chart). Provide exactly one of svg (inline SVG markup with width, height and viewBox) or path (absolute path to a PNG, JPEG, GIF, WebP or SVG file).',
    addChart: `Add a chart of data as its own canvas object. type "line" (change over time), "bar" (comparison across categories), "pie" (parts of a whole) and "scatter" (relationship between two measures) need x (the row key holding each row's x value), series (the numeric row keys to plot, at most 8, with display labels) and rows (one object per x value, in order). Line, bar and pie x values are unique labels; scatter x values are numbers and may repeat. A pie has exactly one series of non-negative values, one slice per row; more than ${MAX_SLICES} slices are folded into "Other", so prefer few. stacked=true stacks a bar chart's series into one bar per row (a breakdown of a total). All series share one y axis, so plot measures of different scale as separate charts. type "stat" shows headline numbers and needs stats instead. unit labels the values ("$", "%", "ms"). ${SOURCE_HELP}`,
    editChart: 'Change a chart card in place. Pass only the fields to replace; rows, series and stats are replaced whole. source_command replaces the Refresh command; pass null to remove it.',
    editCard: 'Edit the text in a document, sticky or shape. Each old_string must occur once.',
};

const sectionCard = (title: string, box: Partial<Card>, color?: Card['color']): Partial<Card> =>
    ({ kind: 'section', title, markdown: title, baselineMarkdown: title, color: color ?? 'gray', ...box });

function assertSelected(out: AgentOutput, ids: string[]) {
    if (out.selection && ids.some(id => !out.selection!.has(id))) throw new Error('You can move only cards from the selection in this ask');
}

function tool<S extends z.ZodRawShape>(name: string, description: string, schema: S, run: (args: Args<S>) => Promise<string>) {
    return { name, description, schema, handler: async (input: unknown) => {
        try {
            return { content: [{ type: 'text' as const, text: await run(z.strictObject(schema).parse(input)) }] };
        } catch (error) {
            return { isError: true, content: [{ type: 'text' as const, text: String(error) }] };
        }
    } };
}

function objectTools(live: CanvasLive, resolve: (canvasId?: string) => Promise<{ dir: string; boardId: string }>, targeted: boolean,
    emit?: (live: LiveSession, body: HarnessEventBody) => void) {
    const project = live.ctx.project;
    const address = (boardId: string) => ({ projectId: project.id, boardId });
    const object = <S extends z.ZodRawShape>(name: string, description: string, schema: S, run: (dir: string, boardId: string, args: Args<S>) => Promise<string>) => {
        if (!targeted) return tool(name, description, schema, async args => {
            const { dir, boardId } = await resolve();
            return run(dir, boardId, args);
        });
        return tool(name, description, { ...schema, canvas_id: z.string().max(80).describe('The canvas id from canvas_list or canvas_create') }, async input => {
            const { canvas_id, ...args } = input as { canvas_id: string } & Args<S>;
            const { dir, boardId } = await resolve(canvas_id);
            return run(dir, boardId, args as unknown as Args<S>);
        });
    };
    const write = <S extends z.ZodRawShape>(name: string, description: string, schema: S, doing: string, work: (out: AgentOutput, args: Args<S>, dir: string) => Card | Edge | void | Promise<Card | Edge | void>) =>
        object(name, description, schema, async (dir, boardId, args) => {
            const record = outputRecorder(live);
            const { value, cards, edges } = await agentWork(dir, address(boardId), live).write(doing, out => work(out, args, dir));
            await record(cards.map(card => ({ label: card.title || "Canvas item", href: canvasPath(project, boardId, card.id) })));
            for (const card of cards) {
                try { emit?.(live as LiveSession, { type: 'board_op', boardId, op: { card } }); }
                catch (error) { console.error('board_op broadcast failed', error); }
            }
            const result = (card: Card) => targeted
                ? { ...card, contentJson: undefined, canvas_id: boardId, path: canvasPath(project, boardId, card.id) } : card;
            if (value && 'kind' in value) return JSON.stringify(result(cards.find(c => c.id === value.id) ?? value));
            if (value) return JSON.stringify(value);
            return JSON.stringify({ cards: cards.map(result), edges });
        });
    const tools = [
        object('canvas_read', DESCRIPTIONS.read, shapes.read, async (dir, boardId, args) => {
            const work = agentWork(dir, address(boardId), live);
            const { cards, board } = await work.read(args.card_ids ?? []), ids = args.card_ids?.length ? args.card_ids : cards.map(c => c.id);
            work.target('Reading canvas', cards.filter(c => ids.includes(c.id)).map(c => c.id));
            return JSON.stringify(cards.map(c => ({
                ...c, contentJson: undefined,
                markdown: args.card_ids?.includes(c.id) ? c.markdown : c.markdown.slice(0, 300),
                section_id: sectionOf(cards, c)?.id,
                card_ids: c.kind === 'section' ? sectionContents(cards, c) : undefined,
                edges: board.edges.filter(e => e.source === c.id),
                strokes: c.kind === 'drawing' ? c.strokes.length : c.strokes,
                asset: c.asset ? path.join(dir, 'assets', c.asset) : undefined,
                drawing: c.kind === 'drawing' || c.kind === 'chart' && c.strokes.length ? path.join(dir, 'assets', `${c.id}.annotated.png`) : undefined,
            })));
        }),
        write('canvas_add_card', DESCRIPTIONS.addCard, shapes.addCard, 'Writing text', (out, a) => {
            const sourceId = a.source_card_id ?? (a.in_reply_to ? out.cards().find(c => c.comments.some(t => t.id === a.in_reply_to))?.id : undefined);
            if (a.in_reply_to && !sourceId) throw new Error('Reply target not found');
            return out.add({ ...(a.width ? { width: a.width } : {}), title: a.title || 'Response', markdown: a.markdown, baselineMarkdown: a.markdown }, sourceId ? out.get(sourceId) : undefined, a.placement);
        }),
        write('canvas_add_image', DESCRIPTIONS.addImage, shapes.addImage, 'Adding an image', async (out, a, dir) => {
            if ((a.svg === undefined) === (a.path === undefined)) throw new Error('Provide svg or path');
            if (a.svg !== undefined && !/<svg[\s>]/i.test(a.svg)) throw new Error('svg must be SVG markup');
            if (a.path !== undefined && !path.isAbsolute(a.path)) throw new Error('path must be absolute');
            const ext = a.path ? path.extname(a.path).slice(1).toLowerCase() : 'svg';
            const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' } as Record<string, string>)[ext];
            if (!mime) throw new Error('Unsupported image type');
            const source = a.source_card_id ? out.get(a.source_card_id) : undefined;
            const input = await storeImage(dir, { bytes: a.path ? await readFile(a.path) : Buffer.from(a.svg!), mime, origin: 'generated', prompt: a.title, width: a.width ?? 640 });
            return out.add(input, source, a.placement);
        }),
        write('canvas_add_chart', DESCRIPTIONS.addChart, shapes.addChart, 'Plotting data', (out, { title, source_command, source_card_id, width = 640, placement, ...spec }) => {
            const chart = parseChart(spec);
            return out.add({ kind: 'chart', chart, title, width, height: chartHeight(chart, width), ...(source_command ? { chartSource: { command: source_command } } : {}) }, source_card_id ? out.get(source_card_id) : undefined, placement);
        }),
        write('canvas_edit_chart', DESCRIPTIONS.editChart, shapes.editChart, 'Editing a chart', (out, { card_id, title, source_command, ...changes }) => {
            const c = out.get(card_id);
            if (c.kind !== 'chart' || !c.chart) throw new Error('Not a chart');
            c.chart = parseChart({ ...c.chart, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) });
            delete c.baselineChart;
            if (title) c.title = title;
            if (source_command === null) delete c.chartSource;
            else if (source_command && source_command !== c.chartSource?.command) c.chartSource = { command: source_command };
            return out.edit(c);
        }),
        write('canvas_edit_card', DESCRIPTIONS.editCard, shapes.editCard, 'Editing text', (out, a) => {
            const c = out.get(a.card_id);
            if (!['doc', 'sticky', 'shape'].includes(c.kind)) throw new Error('The card has no editable text');
            if ((a.markdown === undefined) === (a.edits === undefined)) throw new Error('Provide markdown or edits');
            let markdown = a.markdown ?? c.markdown;
            for (const edit of a.edits ?? []) {
                if (markdown.split(edit.old_string).length !== 2) throw new Error('old_string must match exactly once');
                markdown = markdown.replace(edit.old_string, () => edit.new_string);
            }
            if (markdown.length > MAX_CARD_TEXT) throw new Error(`The edited text is over ${MAX_CARD_TEXT} characters`);
            c.agentEdit ??= { markdown: c.markdown, contentJson: c.contentJson, summary: a.summary || 'Edited by agent' };
            c.markdown = markdown;
            c.baselineMarkdown = markdown;
            delete c.contentJson;
            c.comments = reanchor(markdown, c.comments);
            return out.edit(c);
        }),
        write('canvas_add_group', 'Lay out short text cards or stickies inside an existing section or a new titled section.', shapes.group, 'Adding a group', (out, a) => {
            if (!!a.section_id === !!a.title) throw new Error('Provide a section_id or a title');
            const sticky = a.as === 'sticky', width = sticky ? 144 : 220;
            const sizes = a.items.map(item => ({ width, height: sticky ? width : estimateHeight(item.text, width) }));
            const section = a.section_id ? out.get(a.section_id) : undefined;
            const area = out.area();
            if (section && (section.kind !== 'section' || area && !contains(area, section))) throw new Error('Choose a section in your work area or create a new one');
            if (section) {
                let box = section;
                for (const [i, item] of a.items.entries()) {
                    const { width, height } = sizes[i];
                    const others = out.cards().filter(c => c.id !== section.id && !(c.kind === 'section' && contains(c, section)));
                    const result = placeInArea(box, others, [], width, height);
                    if (!result || area && !contains(area, result.area)) throw new Error('The section has no room for this group');
                    box = { ...box, ...result.area };
                    out.add({ ...result.at, width, height, kind: sticky ? 'sticky' : 'doc', markdown: item.text, baselineMarkdown: item.text, color: item.color });
                }
                if (box.width !== section.width || box.height !== section.height) out.edit(box);
                return;
            }
            const grid = gridLayout(sizes), at = out.place(grid.width, grid.height);
            out.add(sectionCard(a.title!, { ...at, width: grid.width, height: grid.height }));
            for (const [i, item] of a.items.entries()) {
                const b = grid.boxes[i];
                out.add({ ...b, x: at.x + b.x, y: at.y + b.y, kind: sticky ? 'sticky' : 'doc', markdown: item.text, baselineMarkdown: item.text, color: item.color });
            }
        }),
        write('canvas_add_diagram', 'Lay out labeled shapes in layers, linked by directed connectors. Use direction right or down.', shapes.diagram, 'Drawing a flow', (out, a) => {
            const keys = a.nodes.map(n => n.key), set = new Set(keys);
            if (set.size !== keys.length || a.edges.some(e => e.from === e.to || !set.has(e.from) || !set.has(e.to))) throw new Error('Use unique node keys and link different nodes');
            const layout = diagramLayout(keys, a.edges, a.direction), at = out.place(layout.width, layout.height), ids = new Map<string, string>();
            for (const node of a.nodes) {
                const b = layout.boxes[node.key];
                const c = out.add({ ...b, x: at.x + b.x, y: at.y + b.y, kind: 'shape', shape: node.shape ?? 'rect', markdown: node.text, baselineMarkdown: node.text });
                ids.set(node.key, c.id);
            }
            for (const edge of a.edges) out.connect(ids.get(edge.from)!, ids.get(edge.to)!, edge.label);
        }),
        write('canvas_add_section', 'Create a section. Pass card_ids to wrap existing cards in place, or omit them for an empty section.', shapes.section, 'Adding a section', (out, a) => {
            if (a.card_ids) {
                const contents = a.card_ids.map(out.get).filter(c => !c.prompt);
                const rect = bounds(contents, a.card_ids);
                if (!rect) throw new Error('The section needs at least one object');
                return out.add(sectionCard(a.title, inflate(rect, SECTION_PAD), a.color));
            }
            return out.add(sectionCard(a.title, {}, a.color));
        }),
        write('canvas_connect', 'Connect two cards, or set the label of their existing connector.', shapes.connect, 'Connecting cards', (out, a) => out.connect(a.from, a.to, a.label)),
        write('canvas_arrange', 'Move cards from the selection in this ask into titled sections. Give each card once.', shapes.arrange, 'Sorting cards into sections', (out, a) => {
            const ids = a.groups.flatMap(g => g.card_ids);
            assertSelected(out, ids);
            if (new Set(ids).size !== ids.length) throw new Error('Put each card in one group');
            const remaining = [...ids], moving = new Set(ids);
            for (const card of out.cards())
                if (card.below && moving.has(card.below) && !moving.has(card.id))
                    out.edit({ ...out.get(card.id), below: null });
            for (const group of a.groups) {
                const items = group.card_ids.map(out.get);
                if (items.some(c => c.kind === 'section' || c.prompt)) throw new Error('Arrange the objects inside sections');
                const grid = gridLayout(items), at = out.place(grid.width, grid.height, undefined, undefined, remaining);
                out.add(sectionCard(group.title, { ...at, width: grid.width, height: grid.height }));
                for (const [i, card] of items.entries()) {
                    const b = grid.boxes[i];
                    out.edit({ ...card, x: at.x + b.x, y: at.y + b.y, below: null });
                    remaining.splice(remaining.indexOf(card.id), 1);
                }
            }
        }),
    ];
    if (targeted) return tools;
    return [
        ...tools,
        write('canvas_comment', 'Comment on quoted text.', { card_id: z.string(), quote: z.string(), body: z.string().max(20000), kind: z.enum(['change', 'question', 'side_chat', 'inline']).optional() }, 'Commenting', (out, a) => {
            const c = out.get(a.card_id);
            c.comments.push({ id: crypto.randomUUID(), body: a.body, quote: a.quote, resolved: false, replies: [], author: 'agent', sentAt: new Date().toISOString(), detached: !c.markdown.includes(a.quote) });
            return out.edit(c);
        }),
        write('canvas_reply', 'Reply to a comment or image pin.', { card_id: z.string(), target_id: z.string(), body: z.string().max(20000), resolve: z.boolean().optional() }, 'Replying to a comment', (out, a) => {
            const c = out.get(a.card_id), thread = c.comments.find(t => t.id === a.target_id);
            if (!thread) throw new Error('Thread not found');
            thread.replies.push({ id: crypto.randomUUID(), author: 'agent', body: a.body, sentAt: new Date().toISOString() });
            if (a.resolve !== undefined) thread.resolved = a.resolve;
            return out.edit(c);
        }),
    ];
}

export function boardTools(live: LiveSession, emit: (live: LiveSession, body: HarnessEventBody) => void) {
    if (live.meta.origin?.kind !== 'board') return [];
    const boardId = live.meta.origin.boardId ?? 'main', dir = projectBoardsDir(live.ctx.project.dataKey, boardId);
    return [
        ...objectTools(live, async () => ({ boardId, dir }), false, emit),
        tool('canvas_delegate', 'Delegate assignments to separately tracked agents in this canvas’s shared checkout. The agents post their results on the canvas, and you get a follow-up turn with those results once all of them finish. Only the original canvas ask can delegate.', {
            tasks: z.array(z.strictObject({
                title,
                brief: z.string().trim().min(1).max(20_000),
                model: z.string().trim().min(1).max(200).optional().describe('Optional model ID, e.g. deepseek/deepseek-v4-pro. Defaults to your model.'),
                edit_repo: z.boolean().optional().describe('Repository edits are allowed by default (edits are auto-approved inside the checkout). Pass false for read-only research or review. Assign distinct files to concurrent editors.'),
            })).min(1).max(12),
        }, async ({ tasks }) => {
            const { delegateBoard } = await import('./session');
            return JSON.stringify(await delegateBoard(live, tasks));
        }),
    ];
}

/** Everything except the canvas's own agents and the top-level routing chief. */
export const hasCanvasTools = (live: Pick<LiveSession, 'meta'>) => live.meta.origin?.kind !== 'board' && live.meta.origin?.kind !== 'top_chief';

export function canvasTools(live: CanvasLive) {
    if (!hasCanvasTools(live)) return [];
    const project = live.ctx.project;
    return [
        tool('canvas_list', 'List the project’s canvases, ids and paths.', {}, async () =>
            JSON.stringify((await listCanvases(project.dataKey)).map(c => ({ id: c.id, name: c.name, path: canvasPath(project, c.id) })))),
        tool('canvas_create', 'Create a new canvas and return its id and path.', { name: title }, async ({ name }) => {
            const record = outputRecorder(live);
            const created = await createCanvas(project.dataKey, name);
            await record([{ label: created.name, href: canvasPath(project, created.id) }]);
            targetBoard({ projectId: project.id, boardId: created.id }, live, 'Created canvas');
            return JSON.stringify({ id: created.id, name: created.name, path: canvasPath(project, created.id) });
        }),
        ...objectTools(live, async (boardId = 'main') => {
            if (!validId(boardId)) throw new Error('Invalid canvas_id; use canvas_list or canvas_create');
            const dir = projectBoardsDir(project.dataKey, boardId);
            if (boardId !== 'main') await stat(path.join(dir, 'board.json')).catch(() => {
                throw new Error(`Canvas ${boardId} not found; use canvas_list or canvas_create`);
            });
            return { dir, boardId };
        }, true),
    ];
}
