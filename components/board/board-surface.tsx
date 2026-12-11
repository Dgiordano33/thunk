'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useBoard } from '@/lib/store/board-store';
import { bounds, sidesOf} from '@/lib/board/focus';
import { sameIds, visibleIds, type Point } from '@/lib/board/interaction';
import type { BoardColor, Presence, TurnSummary } from '@/lib/board/types';
import type { BoardPlayback } from '@/lib/store/board-presence';
import { BoardItem, type ItemActions } from './board-item';
import { BoardLasso, BoardPane, BoardRoot, BoardWorld, CanvasShortcut, useBoardPart, useCanvasScope, useHoldSpace, type BoardHandle } from './use-board-primitive';
import { arrows, isBoardInput, type Tool } from './board-primitive';
import { boardTools } from './board-dock';
import { BoardConnectors } from './board-connectors';
import { BoardPresence, presenceRect } from './board-presence';

const layer = () => document.querySelector('[role="dialog"]:not([hidden]):not([data-state=closed]):not([data-ending-style]):not([data-canvas-shortcuts]),[role="alertdialog"]:not([hidden]),[role="menu"]:not([hidden]):not([data-state=closed]):not([data-ending-style])');

export function BoardSurface({ base, handle, tool, choose, space, drawingColor, actions, selection, sectionCounts, commenting,
    members, playback, turns, dismissed, dismiss, undoTurn, following, animated, fit, ask, push, send, undo, remove, removeEdge, duplicate, copy, paste, upload, draw, children }: {
    base: string; handle: BoardHandle; tool: Tool; choose: (tool: Tool) => void; space: React.RefObject<boolean>; drawingColor?: BoardColor;
    actions: ItemActions; selection: string[]; sectionCounts: Map<string, number>; commenting?: { id: string };
    members: Record<string, Presence>; playback: BoardPlayback | null; turns: TurnSummary[]; dismissed: Set<string>;
    dismiss: (id: string) => void; undoTurn: (id: string) => void; following: string | null; animated: Set<string>;
    fit: (selected: boolean) => void; ask: () => void; push: () => void; send: () => void; undo: (direction: 'undo' | 'redo') => void;
    remove: () => void; removeEdge: (id: string) => void; duplicate: () => void;
    copy: (event: DataTransfer) => boolean; paste: (data: DataTransfer, at: Point) => boolean;
    upload: (files: FileList, at: Point) => void; draw: (points: Point[]) => void;
    children?: ReactNode;
}) {
    const host = useRef<HTMLDivElement>(null), pointer = useRef<Point>({ x: 40, y: 40 });
    const cards = useBoard(s => s.cards), board = useBoard(s => s.board);
    const editing = useBoard(s => s.editing), selected = useBoard(s => s.selected), edge = useBoard(s => s.selectedEdge);
    const inline = useBoardPart(handle, state => state.editing);
    const active = new Set(selection);
    const outline = selection.length > 1 ? bounds(cards, selection) : null;
    const [shown, setShown] = useState<string[]>([]);
    useCanvasScope();
    useHoldSpace(space);

    const readShown = useRef(() => {});
    useLayoutEffect(() => {
        let frame = 0;
        const read = () => {
            frame = 0;
            const ids = visibleIds(useBoard.getState().cards, handle.api.viewport.visible(), handle.api.viewport.get().zoom);
            setShown(old => sameIds(old, ids) ? old : ids);
        };
        readShown.current = read;
        read();
        const schedule = () => { frame ||= requestAnimationFrame(read); };
        const stop = handle.instance.subscribe(schedule), observer = new ResizeObserver(schedule);
        if (host.current) observer.observe(host.current);
        return () => { stop(); observer.disconnect(); cancelAnimationFrame(frame); };
    }, [handle]);
    useLayoutEffect(() => readShown.current(), [cards]);

    const follow = following ? members[following] : undefined;
    const target = follow && (presenceRect(follow, cards) ?? (follow.state === 'working' ? follow.turn?.area : undefined));
    useEffect(() => {
        if (target) handle.api.viewport.reveal(sidesOf(target), { padding: 96 });
    }, [handle, target]);

    const drawing = useRef<Point[] | null>(null);
    const [stroke, setStroke] = useState<Point[] | null>(null);
    const toWorld = handle.api.viewport.toCanvas;
    const panEvent = (e: React.PointerEvent) => e.button === 1 || space.current;
    const drawDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || panEvent(e)) return;
        e.stopPropagation();
        e.preventDefault();
        host.current?.focus({ preventScroll: true });
        drawing.current = [toWorld(e.clientX, e.clientY)];
        setStroke(drawing.current);
        e.currentTarget.setPointerCapture(e.pointerId);
    };
    const drawMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!drawing.current) return;
        const coalesced = e.nativeEvent.getCoalescedEvents?.();
        const points = coalesced?.length ? coalesced : [e.nativeEvent];
        drawing.current.push(...points.map(p => toWorld(p.clientX, p.clientY)));
        setStroke([...drawing.current]);
    };
    const drawUp = () => {
        if (!drawing.current) return;
        const step = Math.ceil(drawing.current.length / 9999);
        draw(drawing.current.filter((_, i, points) => i % step === 0 || i === points.length - 1));
        drawing.current = null;
        setStroke(null);
    };

    const onCanvas = () => {
        const el = document.activeElement;
        return el === document.body || !!el?.closest('[data-board-frame]');
    };
    const isTyping = () => isBoardInput(document.activeElement);
    const haveCanvas = () => onCanvas() && !layer();
    const commands = () => haveCanvas() && !isTyping();
    const canAsk = () => haveCanvas() && (!isTyping() || !!document.activeElement?.closest('[contenteditable=true]'));
    const toolShortcut = commands;
    const ordered = useMemo(() => cards.slice().sort((a, b) => {
        if (a.kind === 'section' && b.kind === 'section') return b.width * b.height - a.width * a.height;
        if (a.kind === 'section' || b.kind === 'section') return a.kind === 'section' ? -1 : 1;
        return (a.z ?? 0) - (b.z ?? 0);
    }), [cards]);

    // A reply waits in its thread from the moment it is asked for; these are the turns still being answered.
    const answering = new Map(Object.values(members).flatMap(m => m.turn && (m.state === 'working' || m.state === 'waiting')
        ? [[m.turn.id, `${m.actor.name} · ${m.state === 'waiting' ? 'Needs you' : m.doing ?? 'Working'}`]] as const : []));
    const landed = new Map(Object.values(members).flatMap(m => m.turn && m.state === 'done' && !dismissed.has(m.turn.id) &&
        turns.some(t => t.id === m.turn!.id && !t.undone) ? [[m.turn.id, m.color]] as const : []));

    return <BoardRoot handle={handle} ref={host} tabIndex={0} aria-label="Canvas" data-board-surface data-tool={tool} className="board-surface"
        onPointerMove={e => { pointer.current = toWorld(e.clientX, e.clientY); }}
        onCopy={e => { if (!isBoardInput(e.target as HTMLElement) && copy(e.clipboardData)) e.preventDefault(); }}
        onPaste={e => { if (!isBoardInput(e.target as HTMLElement) && paste(e.clipboardData, pointer.current)) e.preventDefault(); }}
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); upload(e.dataTransfer.files, toWorld(e.clientX, e.clientY)); }}>
        {boardTools.map(t => <CanvasShortcut key={t.key} keys={t.key} when={toolShortcut} description={t.label} action={() => choose(t.tool)}/>)}
        <CanvasShortcut keys="space" allowInInput repeat when={() => haveCanvas() && !document.activeElement?.closest('button') &&
            (!isTyping() || !!editing && !cards.find(c => c.id === editing.id)?.markdown.trim())} action={() => { space.current = true; }}/>
        <CanvasShortcut keys="escape" allowInInput when={canAsk} description="Leave editing or clear selection" action={() => {
            if (editing) actions.endEdit(cards.find(c => c.id === editing.id)!);
            else if (tool !== 'write') choose('write');
            else handle.api.clear();
            host.current?.focus({ preventScroll: true });
        }}/>
        <CanvasShortcut keys="mod+enter" when={canAsk} action={push} description="Send selection as the prompt"/>
        <CanvasShortcut keys="/" when={commands} action={ask} description="Ask about selection"/>
        <CanvasShortcut keys="mod+shift+enter" when={canAsk} action={send} description="Send pending changes"/>
        <CanvasShortcut keys="mod+a" when={commands} action={e => handle.api.selection.toggleAll({ reason: 'item-press', event: e })} description="Select all"/>
        <CanvasShortcut keys="mod+d" when={commands} action={duplicate} description="Duplicate"/>
        <CanvasShortcut keys="mod+z" when={commands} action={() => undo('undo')} description="Undo"/>
        <CanvasShortcut keys="mod+shift+z" when={commands} action={() => undo('redo')} description="Redo"/>
        <CanvasShortcut keys="delete" when={commands} action={remove} description="Delete selection"/>
        <CanvasShortcut keys="backspace" when={commands} action={remove}/>
        <CanvasShortcut keys="shift+1" when={commands} action={() => fit(false)} description="Fit everything"/>
        <CanvasShortcut keys="shift+2" when={commands} action={() => fit(true)} description="Fit selection"/>
        <CanvasShortcut keys="mod+0" when={commands} action={() => handle.api.viewport.zoomTo(1)} description="Actual size"/>
        {Object.keys(arrows).flatMap(key => [
            <CanvasShortcut key={key} keys={key} repeat when={commands} action={e => handle.api.nudge(e)} description={key === 'ArrowUp' ? 'Nudge with arrow keys' : undefined}/>,
            <CanvasShortcut key={`shift+${key}`} keys={`shift+${key}`} repeat when={commands} action={e => handle.api.nudge(e)} description={key === 'ArrowUp' ? 'Nudge farther with Shift and arrows' : undefined}/>,
            <CanvasShortcut key={`alt+${key}`} keys={`alt+${key}`} when={commands} action={e => handle.api.findNearest(e)} description={key === 'ArrowUp' ? 'Select nearest with Alt and arrows' : undefined}/>,
        ])}
        <BoardPane className="board-find-pane">
            <BoardWorld className="board-world">
                {outline && <div className="board-outline" style={{
                    left: outline.x - 10, top: outline.y - 10, width: outline.width + 20, height: outline.height + 20,
                }} aria-hidden="true"/>}
                <BoardConnectors handle={handle} cards={cards} edges={board?.edges ?? []} selected={edge} editing={inline}
                    choose={id => useBoard.getState().select([], id)} remove={removeEdge} tool={tool} animated={animated}/>
                {ordered.map((card, i) => <BoardItem key={card.id} card={card} base={base} visible={shown.includes(card.id)}
                    selected={active.has(card.id)} active={selected.length === 1 && selected[0] === card.id} writing={editing?.id === card.id ? editing.at ?? EMPTY_POINT : undefined} inline={inline === card.id}
                    commenting={commenting?.id === card.id ? commenting : undefined} actions={actions} tool={tool}
                    order={card.kind === 'section' ? 1 : 10 + i} sectionCount={sectionCounts.get(card.id) ?? 0}
                    agentColor={card.turn ? landed.get(card.turn) : undefined} answering={card.reply && card.turn ? answering.get(card.turn) : undefined} animated={animated.has(card.id)}/>)}
                <BoardPresence members={members} cards={cards} playback={playback} turns={turns} dismissed={dismissed} dismiss={dismiss} undo={undoTurn}/>
                {stroke && <svg className="board-ink-preview" width="1" height="1" aria-hidden="true">
                    {stroke.length === 1 ? <circle cx={stroke[0].x} cy={stroke[0].y} r="1.5" fill={drawingColor ? `var(--board-${drawingColor}-ink)` : 'currentColor'}/>
                        : <polyline points={stroke.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={drawingColor ? `var(--board-${drawingColor}-ink)` : 'currentColor'} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round"/>}
                </svg>}
                {selected.length > 0 && children}
            </BoardWorld>
        </BoardPane>
        <BoardLasso className="board-lasso"/>
        {tool === 'draw' && <div aria-label="Draw on canvas" className="board-drawing-surface" onPointerDown={drawDown} onPointerMove={drawMove} onPointerUp={drawUp}
            onPointerCancel={() => { drawing.current = null; setStroke(null); }}/>}
        {!selected.length && children}
    </BoardRoot>;
}
const EMPTY_POINT = {};
