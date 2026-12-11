'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { EllipsisIcon, LayoutDashboardIcon, PlusIcon } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/client/api';
import { useModels } from '@/lib/client/use-models';
import { useBoardPersistence } from '@/lib/client/use-board-persistence';
import { agentName } from '@/lib/board/actors';
import { flattenChart, flattenDrawing, flattenImage } from '@/lib/board/flatten.client';
import { bounds, connectedIds, sidesOf } from '@/lib/board/focus';
import { historyDiff, landedChanges, type BoardContent, type BoardDiff } from '@/lib/board/history';
import { boxesOf, moveGroup, movePatches, positionsOf, resizePatch, sameIds, sectionContents, selectable, selectionContents, stackGroup, type Point } from '@/lib/board/interaction';
import { threadOf } from '@/lib/board/thread';
import { attachments, isFocus, isVisual, pendingOf, visualKey, type AskAgent, type Scope } from '@/lib/board/pending';
import { extendDrawing } from '@/lib/board/drawing';
import type { Board, BoardEvent, CanvasSession, Card, Snapshot } from '@/lib/board/types';
import type { Port } from '@/lib/board/connector';
import { canvasPath, newChatPath, projectSectionPath } from '@/lib/routes';
import { boardBase, boardContent, boardRequest, flushAll, mountBoard, useBoard } from '@/lib/store/board-store';
import { useBoardPresence } from '@/lib/store/board-presence';
import { ModelSelect } from '@/components/chat/model-select';
import { NewCanvasDialog } from './canvas-name-dialog';
import { itemLabel, type CardAction, type ItemActions } from './board-item';
import { BoardButton, BoardPopover } from './board-ui';
import { CanvasExport } from './canvas-export';
import { ShareCanvas } from './share-canvas';
import { BoardDock, BoardUndo, BoardZoom, type ToolSettings } from './board-dock';
import { BoardAsk, BoardPending } from './board-ask';
import { BoardRoster } from './board-roster';
import { BoardSurface } from './board-surface';
import { BoardInlineInput, useBoardHistory, useBoardPart, useBoardPrimitive } from './use-board-primitive';
import type { Tool } from './board-primitive';

const DRAWING_REACH = 48, CANVAS_TITLE = '@title';
const CLIPBOARD_TYPE = 'application/x-thunk-canvas';
const CLIPBOARD_WEB = `web ${CLIPBOARD_TYPE}`;
type Copy = BoardContent & { from: { projectId: string; boardId: string } };
type Mutation = { cards: Card[]; deleted?: string[]; board?: Board };
let copied: { content: Copy; text: string } | undefined;
function saveClipboard(content: Copy) {
    return copied = { content, text: content.cards.map(c => c.markdown || itemLabel(c)).join('\n\n') };
}

const fail = (error: unknown) => toast.error('Canvas', { description: error instanceof Error ? error.message : String(error) });
const makeDoc = (at: Point, markdown = ''): Card => ({
    id: crypto.randomUUID(), rev: 0, author: 'user', kind: 'doc', title: 'Untitled',
    x: Math.round(at.x - 4), y: Math.round(at.y - 15), width: 48, height: 34, fixedWidth: false,
    markdown, baselineMarkdown: '', comments: [], strokes: [], sentAt: null,
});

export function BoardView({ projectId, slug, initial, boardId, sessions, repos, model: initialModel, focusCard, reports }: {
    repos: { id: string; name: string }[]; projectId: string; boardId: string; sessions: CanvasSession[]; slug: string;
    reports: React.ComponentProps<typeof BoardRoster>['reports'];
    model: string; focusCard?: string; initial: Snapshot;
}) {
    const router = useRouter(), base = boardBase(projectId, boardId);
    const cards = useBoard(s => s.cards), board = useBoard(s => s.board);
    const selected = useBoard(s => s.selected), editing = useBoard(s => s.editing);
    const [exportScope, setExportScope] = useState<{ ids: string[]; whole: boolean }>();
    const [creating, setCreating] = useState(false), [model, setModel] = useState(initialModel);
    const [title, setTitle] = useState(sessions.find(s => s.id === boardId)?.name ?? 'Canvas');
    const [tool, setTool] = useState<Tool>('write');
    const [settings, setSettings] = useState<ToolSettings>({ shape: 'rect', stickySize: 144 });
    const [commenting, setCommenting] = useState<{ id: string }>();
    // `open` is the pending-changes popover shown with nothing selected; `key` hands the keyboard to the ask bar.
    const [ask, setAsk] = useState({ open: false, agent: false, key: 0 });
    const [following, follow] = useState<string | null>(null);
    const [dismissed, setDismissed] = useState(new Set<string>()), [animated, setAnimated] = useState(new Set<string>());
    const imageInput = useRef<HTMLInputElement>(null), imagePoint = useRef<Point>(undefined);
    const space = useRef(false), frame = useRef<HTMLDivElement>(null);
    const models = useModels();
    const mounted = useRef(false), initialized = useRef(false), initialState = useRef(initial);
    const animation = useRef<ReturnType<typeof setTimeout>>(undefined);
    useLayoutEffect(() => {
        const dispose = mountBoard(projectId, boardId);
        mounted.current = true;
        if (!initialized.current) { initialized.current = true; useBoard.getState().init(base, initialState.current); }
        return () => { mounted.current = false; clearTimeout(animation.current); dispose(); };
    }, [base, projectId, boardId]);
    useBoardPersistence(projectId, boardId);

    const flush = () => flushAll(projectId, boardId);
    const install = (result: Mutation) => {
        if (mounted.current && useBoard.getState().key === base) useBoard.getState().install(result);
    };
    const applyHistory = async (diff: BoardDiff) => {
        await flush();
        install(await boardRequest<Mutation>(`${base}/history`, 'POST', diff));
    };
    const history = useBoardHistory({ cards: initial.cards, edges: initial.board.edges }, applyHistory, fail);
    const record = () => { if (mounted.current && useBoard.getState().key === base) history.record(); };
    const absorb = (result: { cards: Card[]; deleted?: string[]; board?: Partial<Board> & { rev: number } }, includeMissing: boolean) => {
        if (mounted.current && useBoard.getState().key === base)
            history.external(useBoard.getState().install(result, true), includeMissing);
    };
    const reload = async () => {
        const before = useBoard.getState(), result = await boardRequest<Snapshot>(base), current = useBoard.getState();
        if (current.key !== base || result.board.rev < (current.board?.rev ?? 0)) return;
        const ids = new Set(result.cards.map(c => c.id));
        absorb({ ...result, deleted: Object.values(before.saved).filter(c => !ids.has(c.id) && current.saved[c.id] === c).map(c => c.id) }, true);
    };

    const accept = (event: Extract<BoardEvent, { type: 'card' }>) => {
        const old = useBoard.getState().saved;
        const moved = event.actor && event.cards.filter(c => old[c.id] && (old[c.id].x !== c.x || old[c.id].y !== c.y)).map(c => c.id);
        if (moved?.length) {
            clearTimeout(animation.current);
            setAnimated(ids => new Set([...ids, ...moved]));
            animation.current = setTimeout(() => setAnimated(new Set()), 560);
        }
        if (event.previous && useBoard.getState().key === base && mounted.current) {
            useBoard.getState().install(event, true);
            const current = useBoard.getState();
            history.external(landedChanges(event.previous, { cards: event.cards, edges: event.board?.edges ?? [] },
                { cards: Object.values(current.saved), edges: current.board?.edges ?? [] }));
        } else absorb(event, !event.bookkeeping);
        return !!moved?.length;
    };
    const presence = useBoardPresence(projectId, boardId, {
        onWrite: accept,
        onReconnect: () => { void reload().catch(fail); },
        onNotice: (message, error) => error ? toast.error('Canvas agent', { description: message }) : toast(message),
    });
    const currentAgents = board?.agents ?? initial.board.agents;
    const agents = currentAgents.map((agent, i) => ({
        ...agent, name: agentName(currentAgents, i, model),
        state: presence.members[agent.sessionId]?.state ?? 'idle' as const,
    }));
    const turns = board?.turns ?? [];
    const members = Object.values(presence.members);
    const selection = useMemo(() => selectionContents(cards, selected), [cards, selected]);
    const box = bounds(cards, selection);
    // One selected card answers for its whole thread, so the bar sits under the last reply and reads as the reply box.
    const thread = useMemo(() => selected.length === 1 ? threadOf(cards, selected[0]) : [], [cards, selected]);
    const askBox = selected.length === 1 ? bounds(cards, stackGroup(cards, selected[0])) : box;
    const threadAgent = thread.findLast(c => c.reply?.agentId)?.reply?.agentId;
    const sectionCounts = useMemo(() => new Map(cards.filter(c => c.kind === 'section').map(c => [c.id, sectionContents(cards, c).length])), [cards]);
    const subjectCard = selected.length === 1 ? cards.find(c => c.id === selected[0]) : undefined;
    const subject = subjectCard ? itemLabel(subjectCard) : selection.length ? `${selection.length} objects` : 'pending changes';
    const positions = useMemo(() => positionsOf(cards), [cards]);
    const boxes = useMemo(() => boxesOf(cards), [cards]);

    const scopeCards = (card?: Card) => {
        const s = useBoard.getState();
        const ids = card && !s.selected.includes(card.id) ? [card.id] : s.selected;
        return selectionContents(s.cards, ids);
    };
    const selectionContent = (ids: string[]): Copy => {
        const all = boardContent(), keys = new Set(ids);
        return {
            cards: all.cards.filter(c => keys.has(c.id) && selectable(c)),
            edges: all.edges.filter(e => keys.has(e.source) && keys.has(e.target)), from: { projectId, boardId },
        };
    };
    const remember = (ids: string[]) => {
        const content = selectionContent(ids);
        if (!content.cards.length) return;
        return saveClipboard(content);
    };
    const copyNative = (data: DataTransfer) => {
        const payload = remember(scopeCards());
        if (!payload) return false;
        data.setData(CLIPBOARD_TYPE, JSON.stringify(payload.content));
        data.setData('text/plain', payload.text);
        return true;
    };
    const copyMenu = (card: Card) => {
        const payload = remember(scopeCards(card));
        if (!payload) return;
        const write = navigator.clipboard;
        if (!write) return;
        const plain = () => write.writeText(payload.text);
        if (typeof ClipboardItem !== 'undefined' && ClipboardItem.supports?.(CLIPBOARD_WEB)) {
            void write.write([new ClipboardItem({
                [CLIPBOARD_WEB]: new Blob([JSON.stringify(payload.content)], { type: CLIPBOARD_TYPE }),
                'text/plain': new Blob([payload.text], { type: 'text/plain' }),
            })]).catch(plain).catch(fail);
        } else void plain().catch(fail);
    };
    const pasteContent = async (content: Copy, dx: number, dy: number) => {
        const res = await boardRequest<Mutation>(`${base}/copies`, 'POST', { ...content, dx, dy });
        if (!mounted.current) return;
        install(res); useBoard.getState().select(res.cards.map(c => c.id)); record();
    };
    const duplicate = (ids: string[], dx = 32, dy = 32) => {
        const content = selectionContent(ids);
        if (content.cards.length) void pasteContent(content, dx, dy).catch(fail);
    };
    const createDoc = (at: Point, markdown = '', write = true) => {
        const card = makeDoc(at, markdown);
        useBoard.getState().draft(card);
        useBoard.getState().select([card.id]);
        if (markdown) useBoard.getState().edit(card.id, { markdown });
        if (write) useBoard.setState({ editing: { id: card.id } });
        else if (markdown) record();
        return card;
    };
    /** A comment started on empty canvas makes a blank card; drop it if no comment was left. */
    const dropEmptyDraft = (id: string) => {
        const s = useBoard.getState(), card = s.cards.find(c => c.id === id);
        if (card && s.drafts[id] && !card.markdown.trim() && !card.comments.length) s.discard(id);
    };
    const endEdit = (card: Card) => {
        const s = useBoard.getState();
        if (s.editing?.id !== card.id) return;
        useBoard.setState({ editing: null });
        if (s.drafts[card.id] && !card.markdown.trim() && !card.comments.length) s.discard(card.id);
        record();
    };

    const handle = useBoardPrimitive(initial.board.viewport, base, fail, {
        panning: () => space.current, tool: () => tool, positions, boxes, selected,
        selectable: id => !useBoard.getState().cards.find(c => c.id === id)?.prompt,
        label: id => { const card = useBoard.getState().cards.find(c => c.id === id); return card && itemLabel(card) || 'Object'; },
        group: id => { const s = useBoard.getState(); return moveGroup(s.cards, s.selected, id); },
        onSelectedChange: ids => {
            const s = useBoard.getState();
            if (s.editing && !ids.includes(s.editing.id)) endEdit(s.cards.find(c => c.id === s.editing?.id)!);
            s.select(ids);
        },
        onPositionsChange: (next, { active, duplicate: copy }) => {
            const s = useBoard.getState(), card = s.cards.find(c => c.id === active), at = next[active];
            if (copy && card && at) { duplicate(Object.keys(next), at.x - card.x, at.y - card.y); return; }
            s.editMany(movePatches(s.cards, next)); record();
        },
        aspect: id => { const c = cards.find(c => c.id === id); return c?.kind === 'image' ? c.width / c.height : undefined; },
        onBoxesChange: (id, box) => {
            const s = useBoard.getState(), card = s.cards.find(c => c.id === id);
            if (!card) return;
            s.edit(id, resizePatch(card, box)); record();
        },
        onTap: (at, _event, id) => tap(at, id),
        onEdit: (id, event) => startEdit(id, event),
        onCreate: at => createDoc(at),
        onConnect: (source, target) => void editWire('POST', undefined, { source, target }),
        readText: id => {
            const s = useBoard.getState();
            if (id === CANVAS_TITLE) return title;
            if (id.startsWith('edge:')) return s.board?.edges.find(e => e.id === id.slice(5))?.label ?? '';
            const c = s.cards.find(c => c.id === id);
            return c?.markdown || (c?.kind === 'section' ? c.title : '');
        },
        onRename: (id, value) => {
            const name = value.trim();
            if (id === CANVAS_TITLE) {
                if (!name) return false;
                void boardRequest(base, 'PATCH', { name }).then(() => { setTitle(name); router.refresh(); }).catch(fail);
            } else if (id.startsWith('edge:')) void editWire('PATCH', id.slice(5), { label: name });
            else {
                const state = useBoard.getState(), card = state.cards.find(c => c.id === id);
                if (!card || (card.kind === 'section' && !name)) return false;
                state.edit(id, { markdown: value, ...(card.kind === 'section' ? { title: name } : {}) });
                record();
            }
            return true;
        },
    });
    const inline = useBoardPart(handle, s => s.editing);
    const focusCanvas = () => frame.current?.querySelector<HTMLElement>('[data-board-surface]')?.focus({ preventScroll: true });
    const focusObject = (id: string) => frame.current?.querySelector<HTMLElement>(`[data-card][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    useEffect(() => {
        if (!focusCard) return;
        const c = initialState.current.cards.find(c => c.id === focusCard);
        if (!c) { toast('That card is no longer on this canvas'); return; }
        const tick = requestAnimationFrame(() => {
            handle.api.viewport.fit(sidesOf(c), { padding: 100, maxZoom: 1 });
            if (!c.prompt) useBoard.getState().select([c.id]);
            frame.current?.querySelector<HTMLElement>(`[data-card][data-id="${CSS.escape(c.id)}"]`)?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(tick);
    }, [focusCard, handle]);

    const center = () => {
        const v = handle.api.viewport.visible();
        return { x: (v.left + v.right) / 2, y: (v.top + v.bottom) / 2 };
    };
    const choose = (next: Tool) => {
        const s = useBoard.getState();
        if (s.editing) endEdit(s.cards.find(c => c.id === s.editing?.id)!);
        setTool(next);
        setAsk(a => ({ ...a, open: false }));
        if (next !== 'connector') handle.api.connect.cancel();
        focusCanvas();
    };
    const startEdit = (id: string, event?: { clientX: number; clientY: number }) => {
        const s = useBoard.getState(), card = s.cards.find(c => c.id === id);
        if (!card || card.prompt) return;
        if (card.kind === 'doc') {
            if (s.editing?.id === id) return;
            if (s.editing) endEdit(s.cards.find(c => c.id === s.editing?.id)!);
            s.select([id]);
            useBoard.setState({ editing: { id, at: event && { x: event.clientX, y: event.clientY } } });
        } else if (['sticky', 'shape', 'section'].includes(card.kind)) handle.api.inline.start(id);
    };
    const create = async (body: Record<string, unknown>) => {
        const { card } = await boardRequest<{ card: Card }>(`${base}/cards`, 'POST', body);
        if (!mounted.current) return card;
        install({ cards: [card] }); useBoard.getState().select([card.id]); record();
        return card;
    };
    const tap = (at: Point, id?: string) => {
        const s = useBoard.getState();
        setAsk(a => ({ ...a, open: false }));
        if (tool === 'hand' || tool === 'draw') return;
        if (tool === 'connector') {
            if (!id) { handle.api.connect.cancel(); s.select([]); }
            else s.select([id]);
            return;
        }
        if (s.editing && id !== s.editing.id) endEdit(s.cards.find(c => c.id === s.editing?.id)!);
        if (commenting && id !== commenting.id) dropEmptyDraft(commenting.id);
        if (tool !== 'write') {
            setTool('write');
            if (tool === 'text') { createDoc(at); return; }
            if (tool === 'comment') {
                const target = id ? s.cards.find(c => c.id === id && !c.prompt) : undefined;
                const card = target ?? createDoc(at, '', false);
                s.select([card.id]);
                setCommenting({ id: card.id });
                return;
            }
            if (tool === 'image') { imagePoint.current = at; imageInput.current?.click(); return; }
            const body = {
                ...at, kind: tool, color: settings.color, title: tool === 'section' ? 'Section' : tool === 'sticky' ? 'Sticky note' : 'Shape',
                ...(tool === 'section' ? { markdown: 'Section' } : {}),
                ...(tool === 'sticky' ? { width: settings.stickySize, height: settings.stickySize } : {}),
                ...(tool === 'shape' ? { shape: settings.shape } : {}),
            };
            void create(body).then(card => { focusObject(card.id); if (tool === 'section') handle.api.inline.start(card.id); }).catch(fail);
            return;
        }
        // A press selects. Writing starts with a double-click, Enter on a selected object, or the text tool.
        if (id) return;
        focusCanvas();
        if (s.selected.length || s.selectedEdge) s.select([]);
    };
    const draw = (points: Point[]) => {
        if (!points.length) return;
        const start = points[0], state = useBoard.getState();
        const near = state.cards.find(c => c.kind === 'drawing' && start.x >= c.x - DRAWING_REACH && start.x <= c.x + c.width + DRAWING_REACH &&
            start.y >= c.y - DRAWING_REACH && start.y <= c.y + c.height + DRAWING_REACH);
        const ink = extendDrawing(near ?? { x: 0, y: 0, width: 0, height: 0, strokes: [] }, points, crypto.randomUUID(), settings.color);
        if (!near) void create({ kind: 'drawing', title: 'Drawing', ...ink }).catch(fail);
        else { state.edit(near.id, ink); state.select([near.id]); record(); }
    };
    const upload = async (files: FileList, at: Point) => {
        try {
            const ids: string[] = [];
            for (const file of Array.from(files).filter(f => f.type.startsWith('image/'))) {
                const form = new FormData(), offset = ids.length * 24;
                form.append('file', file); form.append('x', String(Math.round(at.x + offset))); form.append('y', String(Math.round(at.y + offset)));
                const { card } = await boardRequest<{ card: Card }>(`${base}/cards`, 'POST', form);
                install({ cards: [card] }); ids.push(card.id);
            }
            if (ids.length && mounted.current) { useBoard.getState().select(ids); record(); focusCanvas(); }
        } catch (error) { fail(error); }
    };
    const paste = (data: DataTransfer, at: Point) => {
        const raw = data.getData(CLIPBOARD_TYPE) || data.getData(CLIPBOARD_WEB), text = data.getData('text/plain');
        let content: Copy | undefined;
        if (raw) {
            try { const parsed = JSON.parse(raw); if (Array.isArray(parsed.cards) && Array.isArray(parsed.edges)) content = parsed; } catch { /* other apps' formats */ }
        } else if (copied?.text && copied.text === text) content = copied.content;
        if (content?.cards.length) {
            const box = bounds(content.cards, content.cards.map(c => c.id));
            if (box) void pasteContent(content, Math.round(at.x - box.x), Math.round(at.y - box.y)).catch(fail);
            return true;
        }
        if (data.files.length) { void upload(data.files, at); return true; }
        if (text.trim()) { createDoc(at, text.slice(0, 100000), false); return true; }
        return false;
    };
    const remove = async (ids: string[]) => {
        try {
            const state = useBoard.getState();
            const focused = document.activeElement?.closest('[data-card]')?.getAttribute('data-id');
            if (ids.length && !ids.includes(focused ?? '')) focusObject(ids[0]);
            for (const id of ids) if (state.drafts[id] && !state.dirty[id]) state.discard(id);
            await flush();
            const s = useBoard.getState(), edges = s.board?.edges ?? [], keys = new Set(ids);
            const cards = Object.values(s.saved);
            const diff = historyDiff({ cards, edges }, { cards: cards.filter(c => !keys.has(c.id)), edges: edges.filter(e => !keys.has(e.source) && !keys.has(e.target)) });
            if (diff.cards.length || diff.edges.length) {
                install(await boardRequest<Mutation>(`${base}/history`, 'POST', diff));
                record();
            }
        } catch (error) { fail(error); }
    };
    async function editWire(method: 'POST' | 'PATCH' | 'DELETE', id?: string, body?: unknown) {
        try {
            await flush();
            const result = await boardRequest<{ edge: Board['edges'][number] | null; board: Board }>(`${base}/edges${id ? `/${id}` : ''}`, method, body);
            install({ cards: [], board: result.board });
            if (mounted.current) useBoard.getState().select([], result.edge?.id);
            record();
        } catch (error) { fail(error); }
    }
    const quickAdd = async (card: Card, side: Port) => {
        try {
            await flush();
            const result = await boardRequest<Mutation>(`${base}/cards/${card.id}/quick-add`, 'POST', { side });
            install(result);
            if (mounted.current) { useBoard.getState().select(result.cards.map(c => c.id)); record(); }
        } catch (error) { fail(error); }
    };
    const arrange = (card: Card, front: boolean) => {
        const s = useBoard.getState(), ids = new Set(scopeCards(card));
        const sorted = s.cards.filter(c => c.kind !== 'section').sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
        const rest = sorted.filter(c => !ids.has(c.id)), group = sorted.filter(c => ids.has(c.id));
        const ordered = front ? [...rest, ...group] : [...group, ...rest];
        s.editMany(Object.fromEntries(ordered.flatMap((c, z) => c.z === z ? [] : [[c.id, { z }]])));
        record();
    };
    const decorate = (next: Partial<ToolSettings>) => {
        const s = useBoard.getState(), ids = scopeCards();
        s.editMany(Object.fromEntries(s.cards.filter(c => ids.includes(c.id) && ['shape', 'section', 'sticky'].includes(c.kind)).map(c => [c.id, {
            ...(next.color ? { color: next.color } : {}),
            ...(c.kind === 'shape' && next.shape ? { shape: next.shape } : {}),
            ...(c.kind === 'sticky' && next.stickySize ? { width: next.stickySize, height: next.stickySize } : {}),
        }])));
        record();
    };
    const revert = async (card: Card, keep: boolean) => {
        try {
            await flush();
            const latest = useBoard.getState().saved[card.id];
            if (!latest) return;
            install({ cards: [(await boardRequest<{ card: Card }>(`${base}/cards/${card.id}/revert`, 'POST', { keep, baseRev: latest.rev })).card] });
            record();
        } catch (error) { fail(error); }
    };
    const elsewhere = async (card: Card, action: CardAction) => {
        try {
            await flush();
            const project = { slug }, label = itemLabel(card);
            const text = card.markdown.trim(), back = `From the canvas “${title}”: [${label}](${canvasPath(project, boardId, card.id)})`;
            if (action === 'session') {
                router.push(`${newChatPath(project)}?${new URLSearchParams({ canvas: boardId, card: card.id })}`);
            } else if (action === 'task') {
                const { task } = await boardRequest<{ task: { title: string } }>('/api/tasks', 'POST', { projectId, title: label.slice(0, 200), body: [text.slice(0, 19000), back].filter(Boolean).join('\n\n') });
                toast('Task created', { description: task.title, action: { label: 'Open tasks', onClick: () => router.push(projectSectionPath(`/${slug}`, 'tasks')) } });
            } else {
                const { note } = await boardRequest<{ note: { id: string; title: string } }>(`/api/projects/${projectId}/notes`, 'POST', { title: label.slice(0, 200), markdown: [text, back].filter(Boolean).join('\n\n') });
                toast('Saved as note', { description: note.title, action: { label: 'Open note', onClick: () => router.push(projectSectionPath(`/${slug}`, 'library', { note: note.id })) } });
            }
        } catch (error) { fail(error); }
    };
    const send = async (scope?: Scope, agent?: AskAgent) => {
        try {
            setAsk(a => ({ ...a, open: false }));
            const live = useBoard.getState();
            if (live.editing) endEdit(live.cards.find(c => c.id === live.editing?.id)!);
            await flush();
            const state = useBoard.getState();
            if (!state.board) return;
            const files = isFocus(scope) ? state.cards.filter(c => scope.focus.includes(c.id) && isVisual(c))
                : attachments(pendingOf(state.board, state.cards, scope).cards, scope).attach;
            for (const card of files) {
                // The server decides which visuals this agent needs. Raw images don't need a flattened copy.
                if (card.kind === 'image' && !card.strokes.length && !card.comments.some(t => t.x !== undefined) && card.mime !== 'image/svg+xml') continue;
                const form = new FormData();
                const blob = card.kind === 'chart' ? await flattenChart(card) : card.kind === 'drawing' ? await flattenDrawing(card) : await flattenImage(card, `${base}/cards/${card.id}/file`);
                form.append('file', blob, 'annotated.png'); form.append('key', visualKey(card));
                await boardRequest(`${base}/cards/${card.id}/annotated`, 'PUT', form);
            }
            const chosen = useBoard.getState().selected;
            const result = await boardRequest<{ sent: boolean; queued: number; held: number; reply?: Card }>(`${base}/send`, 'POST', { scope, agent });
            if (result.reply && mounted.current && useBoard.getState().key === base) {
                // The reply is already in the thread, waiting for its answer. One that hangs under the selection keeps the
                // reply box below it; one that had to start beside the selection is selected, so the next message continues there.
                absorb({ cards: [result.reply] }, true);
                const now = useBoard.getState(), reply = now.cards.find(c => c.id === result.reply!.id);
                if (reply && !reply.below && sameIds(now.selected, chosen)) now.select([reply.id]);
                if (reply) handle.api.viewport.reveal(sidesOf({ ...reply, height: reply.height + 150 }), { padding: 84 });
            } else if (result.queued) toast('Ask queued', { description: 'It will start when an agent is available.' });
            else if (!result.sent) toast('Nothing to send');
            else if (result.held) toast(`${result.held} more visual cards are pending`);
            if (result.sent || result.queued)
                setDismissed(old => new Set([...old, ...members.flatMap(m => m.state === 'done' && m.turn ? [m.turn.id] : [])]));
        } catch (error) { fail(error); }
    };
    const dismiss = (id: string) => setDismissed(old => new Set([...old, id]));
    const undoTurn = async (id: string) => {
        try {
            await flush();
            const result = await boardRequest<Mutation & { skipped: number }>(`${base}/turns/${id}/undo`, 'POST', {});
            absorb(result, true); dismiss(id);
            toast('Turn undone', { description: result.skipped ? `${result.skipped} ${result.skipped === 1 ? 'object was' : 'objects were'} changed later and kept.` : undefined });
        } catch (error) { fail(error); }
    };
    /** Give the keyboard to the ask bar under the selection, or offer the pending changes when nothing is selected. */
    const openAsk = (agent = false) => {
        if (askBox) handle.api.viewport.reveal(sidesOf({ ...askBox, height: askBox.height + 110 }), { padding: 84 });
        if (editing) endEdit(useBoard.getState().cards.find(c => c.id === editing.id)!);
        setAsk(a => ({ open: !useBoard.getState().selected.length, agent, key: a.key + 1 }));
    };
    /** Push the selection to an agent as it stands, or with a question about it. */
    const sendSelection = (prompt?: string, agent?: AskAgent) => {
        const ids = scopeCards();
        if (ids.length) void send({ focus: ids, prompt }, agent);
        else openAsk();
    };
    const getActions = (): ItemActions => ({
        remove: card => void remove(scopeCards(card)), duplicate: card => duplicate(scopeCards(card)), copy: copyMenu, stack: arrange,
        connected: card => {
            const state = useBoard.getState(), ids = new Set(connectedIds(state.board?.edges ?? [], [card.id]));
            state.select(state.cards.filter(c => ids.has(c.id) && selectable(c)).map(c => c.id));
        },
        open: elsewhere, onMention: scope => void send(scope), revert, quickAdd: (card, side) => void quickAdd(card, side), record, endEdit,
        editorKey: (card, command) => {
            if (command === 'stop') { endEdit(card); focusCanvas(); }
            else if (command === 'send') void send();
            else sendSelection();
        },
    });
    const latest = useRef<ItemActions>(getActions());
    useLayoutEffect(() => { latest.current = getActions(); });
    const [actions] = useState<ItemActions>(() => ({
        remove: c => latest.current.remove(c), duplicate: c => latest.current.duplicate(c), copy: c => latest.current.copy(c),
        stack: (c, f) => latest.current.stack(c, f), connected: c => latest.current.connected(c), open: (c, a) => latest.current.open(c, a),
        onMention: s => latest.current.onMention(s), revert: (c, k) => latest.current.revert(c, k), quickAdd: (c, s) => latest.current.quickAdd(c, s),
        record: () => latest.current.record(), endEdit: c => latest.current.endEdit(c), editorKey: (c, key) => latest.current.editorKey(c, key),
    }));
    const fit = (selected: boolean) => {
        const area = selected ? box : bounds(cards, cards.map(c => c.id));
        if (area) handle.api.viewport.fit(sidesOf(area), { padding: 84, maxZoom: selected ? 2 : 1.25 });
    };
    const pending = board ? pendingOf(board, cards).cards.length + board.tombstones.length : 0;
    const error = useBoard(s => s.error);
    useEffect(() => {
        if (!error) return;
        fail(error); useBoard.setState({ error: null });
    }, [error]);

    return <div ref={frame} data-board-frame className="board-frame">
        <BoardSurface base={base} handle={handle} tool={tool} choose={choose} space={space} drawingColor={settings.color} actions={actions}
            selection={selection} sectionCounts={sectionCounts} commenting={commenting} members={presence.members} playback={presence.playback}
            turns={turns} dismissed={dismissed} dismiss={dismiss} undoTurn={id => void undoTurn(id)} following={following} animated={animated}
            fit={fit} ask={() => openAsk()} push={() => sendSelection()} send={() => void send()} undo={direction => void history.step(direction)}
            remove={() => {
                const s = useBoard.getState();
                if (s.selectedEdge) void editWire('DELETE', s.selectedEdge);
                else void remove(scopeCards());
            }}
            removeEdge={id => void editWire('DELETE', id)} duplicate={() => duplicate(scopeCards())} copy={copyNative} paste={paste}
            upload={(files, at) => void upload(files, at)} draw={draw}>
            {askBox && selection.length
                ? <BoardAsk anchor={askBox} ids={selection} subject={subject} agents={agents} models={models} defaultModel={model} thread={thread.some(c => c.reply)} threadAgent={threadAgent}
                    onExport={() => setExportScope({ ids: selection, whole: false })} focus={ask} quiet={!!editing} send={sendSelection} leave={focusCanvas}/>
                : <BoardPending open={ask.open} onOpen={open => setAsk(a => ({ ...a, open }))} pending={pending} send={() => void send()}/>}
        </BoardSurface>
        <div className="board-panel board-title">
            <LayoutDashboardIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true"/>
            {inline === CANVAS_TITLE
                ? <BoardTitleInput handle={handle}/>
                : <h1><button type="button" className="truncate outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Rename canvas"
                    onClick={() => handle.api.inline.start(CANVAS_TITLE)} onKeyDown={e => {
                        if (e.key === 'F2') { e.preventDefault(); handle.api.inline.start(CANVAS_TITLE); }
                    }}>{title}</button></h1>}
            <BoardButton size="xs" variant="ghost" disabled={!cards.length} onClick={() => setExportScope({ ids: selection, whole: !selection.length })}>Export…</BoardButton>
            <ShareCanvas projectId={projectId} boardId={boardId} title={title}/>
            <BoardPopover title="Canvas settings" align="start" className="w-64" trigger={<BoardButton size="icon-xs" variant="ghost" aria-label="Canvas settings"><EllipsisIcon/></BoardButton>}>
                <BoardButton size="sm" variant="ghost" onClick={() => setCreating(true)}><PlusIcon/>New canvas</BoardButton>
                <div className="mt-2 flex items-center justify-between gap-2 border-t pt-3 text-xs">
                    <span>Default model</span><ModelSelect models={models} value={model} onValueChange={next => {
                        void boardRequest(base, 'PATCH', { model: next }).then(() => setModel(next)).catch(fail);
                    }}/>
                </div>
            </BoardPopover>
        </div>
        <BoardRoster members={members} agents={agents} turns={turns} cards={cards} queued={presence.queued} reports={reports}
            following={following} follow={follow} stop={id => { void api.control(id, { action: 'close' }).catch(fail); }}
            undo={id => void undoTurn(id)} canStart={selection.length > 0} start={() => openAsk(true)}/>
        <BoardDock tool={tool} choose={choose} pending={pending} selected={selection.length} ask={() => openAsk()} settings={settings} setSettings={setSettings}
            decorate={decorate} canDecorate={cards.some(c => selection.includes(c.id) && ['sticky', 'shape', 'section'].includes(c.kind))}/>
        <BoardUndo undo={history.undo} redo={history.redo} step={direction => void history.step(direction)}/>
        <BoardZoom handle={handle} fit={fit}/>
        <input ref={imageInput} className="sr-only" tabIndex={-1} aria-hidden="true" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple onChange={e => {
            if (e.target.files) void upload(e.target.files, imagePoint.current ?? center());
            e.target.value = '';
        }}/>
        {exportScope && <CanvasExport repos={repos} projectId={projectId} boardId={boardId} title={title} cards={cards} edges={board?.edges ?? []} focus={exportScope.ids} initialWhole={exportScope.whole} close={() => setExportScope(undefined)}/>}
        <NewCanvasDialog open={creating} onOpenChange={setCreating} project={{ id: projectId, slug }} beforeLeave={flush}/>
    </div>;
}

function BoardTitleInput({ handle }: { handle: ReturnType<typeof useBoardPrimitive> }) {
    return <BoardInlineInput handle={handle} className="board-title-input" aria-label="Canvas name" maxLength={200}/>;
}
