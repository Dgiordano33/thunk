import {
    announce, bindDrag, createChange, createConnect, createFocusRecovery, createInlineEdit, createLasso, createMove,
    createResize, createSelection, createUndoStack, createViewport, definePrimitive, dragThreshold, live, matchesShortcut, nearestInDirection,
    type ChangeDetails, type ConnectDraft, type LassoDraft, type MoveDraft, type MovePoint,
    type ResizeBox, type ResizeDraft, type ResizeHandle, type Viewport, type ViewportReason,
} from '@ui-sdk/core';
import { MAX_WIDTH, MIN_WIDTH, type Point } from '@/lib/board/interaction';
import { portOwner, portSide } from '@/lib/board/connector';
import { sidesOf } from '@/lib/board/focus';
import type { BoardContent } from '@/lib/board/history';

export type { Viewport, ResizeHandle };
export const MIN_ZOOM = .1, MAX_ZOOM = 4;
export const createBoardHistory = (content: BoardContent) => createUndoStack(content, { limit: 100 });
export type EditorKey = 'stop' | 'ask' | 'send';
/** ProseMirror consumes Escape and Enter before the document's shortcut listener. */
export function editorBoardKey(event: KeyboardEvent): EditorKey | null {
    if (event.isComposing || event.defaultPrevented) return null;
    if (matchesShortcut(event, 'mod+shift+enter')) return 'send';
    if (matchesShortcut(event, 'mod+enter')) return 'ask';
    if (matchesShortcut(event, 'escape')) return 'stop';
    return null;
}
export const announceBoard = (text: string) => announce(text);
const NUDGE = 10, LARGE_NUDGE = 50;

export const TOOLS = {
    v: 'write', h: 'hand', t: 'text', s: 'sticky', r: 'shape',
    l: 'connector', d: 'draw', f: 'section', c: 'comment', i: 'image',
} as const;
export type Tool = typeof TOOLS[keyof typeof TOOLS];
export const arrows: Record<string, [number, number]> = {
    ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
};

export type BoardOptions = {
    defaultViewport?: Viewport;
    onViewportChange?: (value: Viewport, details: ChangeDetails<ViewportReason>) => void;
    positions?: Record<string, MovePoint>;
    onPositionsChange?: (positions: Record<string, MovePoint>, details: { active: string; duplicate: boolean }) => void;
    boxes?: Record<string, ResizeBox>;
    onBoxesChange?: (key: string, box: ResizeBox) => void;
    selected?: string[];
    onSelectedChange?: (ids: string[]) => void;
    group?: (id: string) => string[];
    selectable?: (id: string) => boolean;
    label?: (id: string) => string;
    readText?: (id: string) => string;
    onRename?: (id: string, text: string) => boolean;
    onConnect?: (from: string, to: string) => void;
    onTap?: (point: Point, event: PointerEvent, id?: string) => void;
    onEdit?: (id: string, event?: MouseEvent) => void;
    /** A double-click on empty canvas, which starts a text card there. */
    onCreate?: (point: Point, event: MouseEvent) => void;
    panning?: () => boolean;
    tool?: () => Tool;
    aspect?: (id: string) => number | undefined;
};
export const isBoardInput = (element: Element | null) => !!element?.closest('input,textarea,select,[contenteditable=true]');
const control = (event: Event) => (event.target as Element | null)?.closest?.('button,input,textarea,select,[contenteditable=true],[data-board-control]');
const pressable = (event: PointerEvent) => event.button === 0 && (event.isPrimary || event.pointerType === 'mouse' || !event.pointerType);

export const board = definePrimitive({
    name: 'board',
    options: {
        defaultViewport: 'value', onViewportChange: 'callback', panning: 'callback', tool: 'callback', label: 'callback',
        positions: 'value', onPositionsChange: 'callback', group: 'callback', boxes: 'value', onBoxesChange: 'callback',
        selected: 'value', onSelectedChange: 'callback', selectable: 'callback', onTap: 'callback', onEdit: 'callback', onCreate: 'callback',
        onRename: 'callback', readText: 'callback', onConnect: 'callback', aspect: 'callback',
    },
    controlled: ['positions', 'selected'],
    state: (options: BoardOptions) => ({
        viewport: options.defaultViewport ?? { x: 0, y: 0, zoom: 1 },
        positions: options.positions ?? {}, moving: null as MoveDraft | null,
        boxes: options.boxes ?? {}, sizing: null as ResizeDraft | null,
        selected: options.selected ?? [], lasso: null as LassoDraft | null,
        connecting: null as ConnectDraft | null, editing: null as string | null,
    }),
    sync: options => ({ ...(options.boxes ? { boxes: options.boxes } : {}), ...(options.selected ? { selected: options.selected } : {}) }),
    live: ['viewport', 'moving', 'sizing', 'lasso', 'connecting'],
    api: context => {
        const change = createChange(context), { store } = context;
        let fed = context.options().positions;
        context.onOptions(options => {
            if (!options.positions || fed === options.positions) return;
            fed = options.positions;
            const { moving, positions } = store.get(), next = { ...fed };
            for (const key of moving?.keys ?? []) if (positions[key] && next[key]) next[key] = positions[key];
            store.set({ positions: next });
        });
        const viewport = createViewport(context, {
            key: 'viewport', surface: () => context.element('root'),
            set: (value, details) => change('viewport', value,
                details.reason === 'focus-in' ? { reason: 'find-in-page', event: details.event } : details),
            minZoom: () => MIN_ZOOM, maxZoom: () => MAX_ZOOM,
        });
        const pan = (event: PointerEvent) => event.button === 1 || !!context.options().panning?.() || context.options().tool?.() === 'hand';
        const label = (id: string) => context.options().label?.(id) || 'Object';
        const selectable = (id: string) => context.options().selectable?.(id) ?? true;
        const selection = createSelection(context, {
            key: 'selected', order: () => Object.keys(store.get().positions), selectable, multiple: () => true,
            set: (keys, details) => change('selected', keys, details),
        });
        const group = (id: string) => context.options().group?.(id) ?? [id];
        let active: string | undefined, duplicating = false;
        const move = createMove(context, {
            key: 'positions', draft: 'moving', label, group, scale: () => viewport.get().zoom,
            set: (value, details) => {
                const current = store.get().positions;
                const patch = Object.fromEntries(Object.entries(value).filter(([id, { x, y }]) => x !== current[id]?.x || y !== current[id]?.y));
                const callback = context.options().onPositionsChange;
                if (!callback) return change('positions', value, details);
                if (!active) return false;
                callback(patch, { active, duplicate: duplicating });
                return true;
            },
        });
        let sized: string | undefined;
        const resize = createResize(context, {
            boxes: state => state.boxes, draft: 'sizing',
            set: value => {
                if (!sized || !value[sized]) return false;
                context.options().onBoxesChange?.(sized, value[sized]);
                return true;
            },
            min: () => ({ width: MIN_WIDTH, height: 32 }), max: () => ({ width: MAX_WIDTH, height: 12000 }),
            aspect: key => context.options().aspect?.(key), scale: () => viewport.get().zoom, label,
        });
        const lasso = createLasso(context, {
            slot: 'card', draft: 'lasso', selectable, selected: () => store.get().selected,
            set: (keys, details) => change('selected', keys, details),
        });
        const connect = createConnect(context, {
            slot: 'port', draft: 'connecting', point: viewport.toCanvas, radius: () => 24,
            canConnect: (a, b) => portOwner(a) !== portOwner(b),
            label: key => `${label(portOwner(key))}, ${{ n: 'top', e: 'right', s: 'bottom', w: 'left' }[portSide(key)]} port`,
            connect: (a, b) => {
                context.options().onConnect?.(portOwner(a), portOwner(b));
                return true;
            },
        });
        const inline = createInlineEdit(context, {
            key: 'editing', value: id => context.options().readText?.(id) ?? '',
            commit: (id, value) => context.options().onRename?.(id, value) ?? false,
        });
        const recovery = createFocusRecovery<{ x: number; y: number }>({
            fallback: lost => {
                const nearest = Object.entries(store.get().positions).filter(([id]) => id !== lost.key && selectable(id)).sort(([, a], [, b]) =>
                    Math.hypot(a.x - lost.props.x, a.y - lost.props.y) - Math.hypot(b.x - lost.props.x, b.y - lost.props.y))[0]?.[0];
                return nearest && context.element('card', nearest) || context.element('root');
            },
        });
        let stopTap: (() => void) | undefined;
        context.onDestroy(() => stopTap?.());
        const watchTap = (event: PointerEvent, el: HTMLElement, tap: (up: PointerEvent) => void) => {
            stopTap?.();
            let moved = false;
            stopTap = bindDrag(el, event, {
                threshold: dragThreshold, onMove: () => { moved = true; },
                onEnd: (up, canceled) => {
                    stopTap = undefined;
                    if (!canceled && !moved && Math.abs(up.clientX - event.clientX) < dragThreshold && Math.abs(up.clientY - event.clientY) < dragThreshold) tap(up);
                },
            });
        };
        const point = (event: PointerEvent) => viewport.toCanvas(event.clientX, event.clientY);
        // React bubbles events from portaled popovers and menus through the component tree; only presses inside the DOM count.
        const outside = (event: PointerEvent, el: HTMLElement) => !(event.target instanceof Node) || !el.contains(event.target);
        const press = (event: PointerEvent, el: HTMLElement, id?: string) => {
            const tool = context.options().tool?.() ?? 'write';
            if (outside(event, el) || pan(event) || !pressable(event) || control(event) || event.defaultPrevented) return;
            if (!id || tool !== 'write') {
                if (tool !== 'draw') watchTap(event, el, up => context.options().onTap?.(point(up), up, id));
                return;
            }
            if (!selectable(id)) return;
            const why = { reason: 'item-press', event };
            if (event.shiftKey || event.metaKey || event.ctrlKey) {
                selection.toggle(id, why);
                event.preventDefault();
                return;
            }
            if (!selection.isSelected(id)) selection.choose(id, why);
            active = id;
            duplicating = event.altKey;
            move.pointerdown(event, id, el);
            watchTap(event, el, up => {
                if (up.altKey) return;
                selection.choose(id, why);
                el.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
                context.options().onTap?.(point(up), up, id);
            });
            event.preventDefault();
        };
        return {
            viewport, selection, move, resize, lasso, connect, inline, recovery,
            press,
            editCard(id: string, event: MouseEvent) { if (selectable(id)) context.options().onEdit?.(id, event); },
            rootDouble(event: MouseEvent, el: HTMLElement) {
                if (event.target !== el && event.target !== context.element('world')) return;
                if ((context.options().tool?.() ?? 'write') !== 'write' || context.options().panning?.()) return;
                context.options().onCreate?.(viewport.toCanvas(event.clientX, event.clientY), event);
            },
            activate(event: KeyboardEvent, id: string) {
                if (event.target !== context.element('card', id) || event.key !== 'Enter' && event.key !== 'F2' || event.ctrlKey || event.metaKey || event.altKey) return;
                event.preventDefault();
                context.options().onEdit?.(id);
            },
            clear() { change('selected', [], { reason: 'imperative' }); },
            findNearest(event: KeyboardEvent) {
                const direction = arrows[event.key];
                if (!direction) return;
                const state = store.get(), selected = state.selected.at(-1);
                const rect = selected && state.boxes[selected];
                const from = rect ? sidesOf(rect) : viewport.visible();
                const nearest = nearestInDirection(from, Object.keys(state.positions).filter(id => id !== selected && selectable(id)).map(key => ({
                    key, rect: sidesOf(state.boxes[key] ?? { ...state.positions[key], width: 1, height: 1 }),
                })), direction);
                if (nearest) {
                    selection.choose(nearest, { reason: 'item-press', event });
                    context.element('card', nearest)?.focus({ preventScroll: true });
                    viewport.reveal(sidesOf(state.boxes[nearest] ?? { ...state.positions[nearest], width: 1, height: 1 }), { padding: 68 });
                }
            },
            nudge(event: KeyboardEvent, id = store.get().selected[0]) {
                const arrow = arrows[event.key];
                if (!id || !arrow || event.altKey || event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                const by = event.shiftKey ? LARGE_NUDGE : NUDGE;
                active = id;
                duplicating = false;
                move.moveBy(group(id), arrow[0] * by, arrow[1] * by, { reason: 'move-key', event });
            },
            grab(event: PointerEvent, id: string, el: HTMLElement) {
                if (pan(event) || !pressable(event) || (context.options().tool?.() ?? 'write') !== 'write') return;
                if (!selection.isSelected(id)) selection.choose(id, { reason: 'item-press', event });
                active = id;
                duplicating = event.altKey;
                move.pointerdown(event, id, el);
                event.preventDefault();
            },
            size(event: PointerEvent, id: string, handle: ResizeHandle, el: HTMLElement) {
                if (pan(event) || !pressable(event) || (context.options().tool?.() ?? 'write') !== 'write') return;
                sized = id;
                resize.pointerdown(event, id, handle, el);
                event.preventDefault();
            },
            sizeKey(event: KeyboardEvent, id: string, handle: ResizeHandle) {
                const arrow = arrows[event.key];
                if (!arrow || event.altKey || event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                event.stopPropagation();
                sized = id;
                const by = event.shiftKey ? LARGE_NUDGE : NUDGE;
                resize.resizeBy(id, handle, arrow[0] * by, arrow[1] * by, { reason: 'resize-key', event });
            },
            rootPress(event: PointerEvent, el: HTMLElement) {
                if (outside(event, el) || (event.target as Element | null)?.closest?.('[data-board-control]')) return;
                if (pan(event)) { viewport.pointerdown(event); return; }
                if (!pressable(event) || event.defaultPrevented || control(event)) return;
                if (event.target !== el && event.target !== context.element('world')) return;
                if ((context.options().tool?.() ?? 'write') === 'write') lasso.pointerdown(event, el);
                press(event, el);
            },
            portPress(event: PointerEvent, id: string, el: HTMLElement) {
                if (!pan(event)) connect.pointerdown(event, id, el);
            },
        };
    },
    slots: slot => ({
        root: slot({
            live: live(state => ({
                style: `--board-grid:${28 * state.viewport.zoom}px;--board-x:${state.viewport.x}px;--board-y:${state.viewport.y}px`,
                'data-moving': state.moving ? '' : undefined, 'data-lassoing': state.lasso ? '' : undefined,
            })),
            on: {
                wheel: (event, { api }) => {
                    if (event.target instanceof Element && event.target.closest('[data-scroll]') && !event.ctrlKey && !event.metaKey) return;
                    api.viewport.wheel(event);
                },
                pointerdown: (event, { el, api }) => { if (el) api.rootPress(event, el); },
                dblclick: (event, { el, api }) => { if (el) api.rootDouble(event, el); },
                keydown: (event, { el, api }) => {
                    if (api.connect.keydown(event)) { event.stopPropagation(); return; }
                    if (event.target === el) api.viewport.keydown(event);
                },
            },
        }),
        pane: slot({ bind: (el, { api }) => api.viewport.bindFindable(el) }),
        world: slot({ live: live((state, { api }) => ({ style: api.viewport.style(state) })) }),
        lasso: slot({ attrs: () => ({ 'aria-hidden': 'true' }), live: live((state, { api }) => ({ style: api.lasso.style(state) })) }),
        card: slot<{ value: string; x: number; y: number }>({
            props: { value: 'string', x: 'number', y: 'number' },
            bind: (el, part) => part.api.recovery.bind(el, part),
            on: {
                pointerdown: (event, { el, api, key }) => { if (el) api.press(event, el, key); },
                dblclick: (event, { api, key }) => {
                    if (!control(event)) api.editCard(key, event);
                },
                keydown: (event, { api, key }) => api.activate(event, key),
            },
            live: live((state, { api, key }) => {
                const moving = api.move.dragging(state, key), at = state.positions[key];
                return {
                    style: [api.move.style(state, key), api.resize.style(state, key), moving && at && `--hold-x:${at.x}px;--hold-y:${at.y}px`].filter(Boolean).join(';') || undefined,
                    'data-dragging': moving ? '' : undefined,
                    'data-resizing': api.resize.dragging(state, key) ? '' : undefined,
                    'data-lassoed': api.lasso.touches(state, key) ? '' : undefined,
                };
            }),
        }),
        handle: slot<{ value: string; box: string; handle: ResizeHandle }>({
            props: { value: 'string', box: 'string', handle: 'string' },
            attrs: (_state, { props, api }) => api.resize.handleAttrs(props.handle),
            on: {
                pointerdown: (event, { el, api, props }) => { if (el) api.size(event, props.box, props.handle, el); },
                keydown: (event, { api, props }) => api.sizeKey(event, props.box, props.handle),
            },
        }),
        grip: slot<{ value: string }>({
            props: { value: 'string' },
            on: {
                pointerdown: (event, { el, api, key }) => { if (el) api.grab(event, key, el); },
                keydown: (event, { api, key }) => { api.nudge(event, key); if (event.defaultPrevented) event.stopPropagation(); },
            },
        }),
        port: slot<{ value: string }>({
            props: { value: 'string' },
            live: live((state, { api, key }) => ({ 'data-connect': api.connect.role(state, key) })),
            on: {
                pointerdown: (event, { el, api, key }) => { if (el) api.portPress(event, key, el); },
                keydown: (event, { api, key }) => {
                    if (event.key !== 'Enter' && event.key !== ' ' || api.connect.active() || event.metaKey || event.ctrlKey || event.altKey) return;
                    event.preventDefault();
                    event.stopPropagation();
                    api.connect.start(key);
                },
            },
        }),
        inlineInput: slot({
            bind: (el, { api }) => api.inline.bindInput(el as HTMLInputElement | HTMLTextAreaElement),
            on: {
                keydown: (event, { api }) => { api.inline.inputKeydown(event); },
                focusout: (event, { api }) => { if (!api.inline.end('focus-out', event)) api.inline.cancel(); },
            },
        }),
    }),
});
