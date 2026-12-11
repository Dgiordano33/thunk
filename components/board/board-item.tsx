'use client';
import { memo, useEffect, useRef, useState } from 'react';
import { RichPreview } from '@/components/editor/rich-preview';
import { CornerDownRightIcon, CopyIcon, FilesIcon, GripVerticalIcon, Link2Icon, PlusIcon, SparklesIcon, ListTodoIcon, MessageSquareTextIcon, NotebookPenIcon, RefreshCwIcon, TableIcon, MessageSquarePlusIcon, PencilIcon, MapPinIcon, Trash2Icon } from 'lucide-react';
import { Composer } from '@/components/comments/composer';
import { DiffView } from '@/components/document/diff-view';
import { cn } from '@/lib/utils';
import { useBoard } from '@/lib/store/board-store';
import { BoardDocEditor } from './board-doc-editor';
import { BoardChart, type ChartPin } from './board-chart';
import { boardRequest } from '@/lib/store/board-store';
import { anchorRow, type ChartAnchor } from '@/lib/board/chart';
import { MENTION, mentions } from '@/lib/board/agent-mention';
import type { MentionScope } from '@/lib/board/pending';
import type { BoardColor, Card } from '@/lib/board/types';
import { fitsWidth, resizable } from '@/lib/board/interaction';
import { PORTS, portKey, type Port } from '@/lib/board/connector';
import { BoardSticky } from './board-sticky';
import { BoardShape } from './board-shape';
import { BoardSection } from './board-section';
import type { EditorKey, ResizeHandle, Tool } from './board-primitive';
import { BoardCard, BoardGrip, BoardHandle, BoardPort } from './use-board-primitive';
import { BoardButton, BoardMenu, BoardToggle, BoardToolbar, BoardToolbarButton, Confirm, Hint } from './board-ui';

/** Accessible name for an item: the first line of its text, falling back to the stored title. */
export const itemLabel = (c: Card) => (['doc', 'sticky', 'shape', 'section'].includes(c.kind) && !c.markdown.includes('thunk-block-v1')
    ? c.markdown.split('\n').map(line => line.replace(/^[#>\-*\s\d.[\]x]+/, '').trim()).find(Boolean)?.slice(0, 80)
    : undefined) || c.title || { doc: 'Text', sticky: 'Sticky note', shape: 'Shape', section: 'Section', drawing: 'Drawing', image: 'Image', chart: 'Chart' }[c.kind];

export type CardAction = 'task' | 'note' | 'session';
export type ItemActions = {
    remove: (card: Card) => void;
    copy: (card: Card) => void;
    duplicate: (card: Card) => void;
    connected: (card: Card) => void;
    stack: (card: Card, front: boolean) => void;
    onMention: (scope: MentionScope) => void;
    revert: (card: Card, keep: boolean) => Promise<void>;
    open: (card: Card, action: CardAction) => Promise<void>;
    quickAdd: (card: Card, side: Port) => void;
    record: () => void;
    endEdit: (card: Card) => void;
    editorKey: (card: Card, command: EditorKey) => void;
};
const handles: ResizeHandle[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const markerInk = (color?: BoardColor) => color ? `var(--board-${color}-ink)` : 'currentColor';

type Thread = { quote: string; id?: string; x?: number; y?: number; anchor?: ChartAnchor };

export const BoardItem = memo(function BoardItem({ card: c, base, visible, selected, active, writing, inline, commenting, actions, tool: boardTool, order, sectionCount, agentColor, answering, animated }: {
    card: Card;
    base: string;
    visible: boolean;
    selected: boolean;
    active: boolean;
    writing?: { x?: number; y?: number };
    inline: boolean;
    commenting?: { id: string };
    actions: ItemActions;
    tool: Tool;
    order: number;
    sectionCount: number;
    agentColor?: number;
    /** Who is writing this reply and what they are doing, while its turn runs. */
    answering?: string;
    animated: boolean;
}) {
    const ref = useRef<HTMLElement>(null);
    const [closedComment, setClosedComment] = useState<typeof commenting>();
    const [thread, setThread] = useState<Thread | null>(null), [review, setReview] = useState(false), [tool, setTool] = useState<'none' | 'pin' | 'draw'>('none'), [showData, setShowData] = useState(false);
    // Refresh: `confirming` shows the command before its first run; `refreshing` covers the run itself.
    const [confirming, setConfirming] = useState(false), [refreshing, setRefreshing] = useState(false);
    const drawing = useRef<{ x: number; y: number }[] | null>(null);
    const edit = (p: Partial<Card>) => useBoard.getState().edit(c.id, p);
    const latest = () => useBoard.getState().cards.find(x => x.id === c.id) ?? c;
    const label = itemLabel(c);

    // Only the content box contributes to board geometry.
    const fitted = fitsWidth(c);
    useEffect(() => {
        const el = ref.current;
        if (!el || !['doc', 'image', 'chart'].includes(c.kind)) return;
        const observer = new ResizeObserver(() => {
            if (el.hasAttribute('data-resizing') || el.offsetHeight <= 0) return;
            useBoard.getState().measure(c.id, { height: el.offsetHeight, ...(fitted ? { width: el.offsetWidth } : {}) });
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [c.id, c.kind, fitted, writing]);
    const draftThread = commenting?.id === c.id && commenting !== closedComment && !thread ? { quote: '' } as Thread : null;
    const activeThread = thread ?? draftThread;

    const addComment = (body: string) => {
        if (!activeThread) return;
        const current = latest(), id = activeThread.id ?? crypto.randomUUID();
        edit({ comments: [...current.comments, { id, body, quote: activeThread.quote, x: activeThread.x, y: activeThread.y, ...(activeThread.anchor ? { anchor: activeThread.anchor } : {}), author: 'user', sentAt: null, resolved: false, replies: [] }] });
        setThread(null);
        setClosedComment(commenting);
        actions.record();
        if (mentions(body)) actions.onMention({ cardId: c.id, targetId: id });
    };
    const point = (e: React.PointerEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
    const side = !!(c.agentEdit || activeThread || c.comments.length);
    const plotted = c.kind === 'chart' && !!c.chart && c.chart.type !== 'stat';
    const pins: ChartPin[] = c.comments.filter(t => t.anchor).map((t, i) => ({ id: t.id, anchor: t.anchor!, n: i + 1 }));
    const refresh = async () => {
        const command = latest().chartSource?.command;
        if (!command) return;
        setConfirming(false);
        setRefreshing(true);
        try {
            useBoard.getState().install({ cards: [(await boardRequest<{ card: Card }>(`${base}/cards/${c.id}/refresh`, 'POST', { command })).card] });
            actions.record();
        }
        catch (e) {
            useBoard.setState({ error: e instanceof Error ? e.message : String(e) });
        }
        finally {
            setRefreshing(false);
        }
    };
    const chrome = 'board-object-control';
    const quick = active && boardTool === 'write' && !writing && !inline && ['doc', 'sticky', 'shape'].includes(c.kind);
    const article = <BoardCard value={c.id} x={c.x} y={c.y} ref={ref} data-card data-id={c.id} data-kind={c.kind}
        data-fitted={fitted ? '' : undefined} data-attributed={agentColor ? '' : undefined} data-chosen={selected ? '' : undefined} data-lift={selected || activeThread ? 'open' : side && visible ? 'panel' : undefined} data-active={active ? '' : undefined} data-writing={writing || inline ? '' : undefined} data-animated={animated ? '' : undefined}
        data-tinted={c.color ? '' : undefined} data-connect-tool={boardTool === 'connector' ? '' : undefined} data-color={c.color ?? (c.kind === 'sticky' ? 'yellow' : 'gray')}
        aria-label={label} tabIndex={c.prompt ? -1 : 0} className="board-object group"
        style={{
            '--object-x': `${c.x}px`, '--object-y': `${c.y}px`, '--object-width': fitted ? 'max-content' : `${c.width}px`,
            '--object-height': ['section', 'shape', 'sticky', 'drawing'].includes(c.kind) ? `${c.height}px` : undefined,
            '--author-color': agentColor ? `var(--agent-${agentColor})` : undefined, '--object-z': order,
        } as React.CSSProperties}
        onFocus={e => { if (e.target === e.currentTarget && !selected && !c.prompt) useBoard.getState().select([c.id]); }}
        onClick={e => { if (!writing && (e.target as HTMLElement).closest('[data-doc-preview] a')) e.preventDefault(); }}>
      {!c.prompt && <Hint label="Drag to move · Arrow keys nudge" side="left"><BoardGrip value={c.id} type="button" aria-label={`Move ${label}`} className={cn(chrome, 'board-grip')}><GripVerticalIcon aria-hidden="true"/></BoardGrip></Hint>}
      {c.by && !writing && <span className="board-object-control board-author" title={`Canvas contribution from ${c.by.name}`}>
          <SparklesIcon aria-hidden="true"/>{c.by.name}
      </span>}
      {!c.prompt && !writing && <BoardToolbar data-board-control aria-label={`${label} actions`} className={cn('absolute -top-8 right-0 z-3 rounded-md border bg-popover p-0.5 shadow-sm', chrome)}>
        {(c.kind === 'image' || plotted) && <>
          <BoardToggle size="xs" pressed={tool === 'pin'} onPressedChange={on => setTool(on ? 'pin' : 'none')}><MapPinIcon aria-hidden="true"/>Pin</BoardToggle>
          <BoardToggle size="xs" pressed={tool === 'draw'} onPressedChange={on => setTool(on ? 'draw' : 'none')}><PencilIcon aria-hidden="true"/>Draw</BoardToggle>
        </>}
        {plotted && <BoardToggle size="xs" pressed={showData} onPressedChange={setShowData}><TableIcon aria-hidden="true"/>Data</BoardToggle>}
        {c.chartSource && <Confirm title="Confirm refresh" hint={`Re-run: ${c.chartSource.command}${c.chartSource.refreshedAt ? `\nLast refreshed ${new Date(c.chartSource.refreshedAt).toLocaleString()}` : ''}`} open={confirming} onOpenChange={(open, details) => {
            // An approved command runs straight away; only a first run asks.
            if (open && c.chartSource?.approved) { details.cancel(); void refresh(); return; }
            setConfirming(open);
        }} trigger={<BoardToolbarButton size="xs" disabled={refreshing} className={confirming ? 'border-(--w-bronze)/40 bg-(--w-parchment) text-(--w-parchment-ink)' : undefined}><RefreshCwIcon aria-hidden="true" className={refreshing ? 'animate-spin' : undefined}/>Refresh</BoardToolbarButton>}>
          <p className="text-muted-foreground">Refresh runs this command in the project workspace and replaces the chart&apos;s data with what it prints:</p>
          <pre className="my-2 max-h-40 overflow-auto rounded bg-muted px-2 py-1.5 font-mono text-[11px] whitespace-pre-wrap break-all">{c.chartSource.command}</pre>
          {c.chartSource.refreshedAt && <p className="mb-2 text-muted-foreground">Last refreshed {new Date(c.chartSource.refreshedAt).toLocaleString()}</p>}
          <div className="flex justify-end gap-1"><BoardButton size="xs" variant="ghost" onClick={() => setConfirming(false)}>Cancel</BoardButton><BoardButton size="xs" onClick={() => void refresh()}>Run</BoardButton></div>
        </Confirm>}
        {!c.prompt && <BoardToolbarButton size="xs" onClick={() => setThread({ quote: '' })}><MessageSquarePlusIcon aria-hidden="true"/>Comment</BoardToolbarButton>}
        {!c.prompt && <Hint label="Delete" shortcut="delete"><BoardToolbarButton size="xs" aria-label={`Delete ${label}`} onClick={() => actions.remove(c)}><Trash2Icon aria-hidden="true"/></BoardToolbarButton></Hint>}
      </BoardToolbar>}

      {active && !writing && !inline && resizable(c) && (c.kind === 'doc' || c.kind === 'chart' ? ['e' as const] : handles).map(h =>
          <BoardHandle key={h} box={c.id} handle={h} type="button" aria-label={`Resize ${label} ${h}`} data-side={h} className="board-resize"/>)}
      {!c.prompt && PORTS.map(port => <BoardPort key={port} value={portKey(c.id, port)} data-side={port} type="button" aria-label={`Connect ${label} from the ${{ n: 'top', e: 'right', s: 'bottom', w: 'left' }[port]}`} className="board-port"/>)}
      {quick && PORTS.map(port => <button key={port} data-side={port} type="button" aria-label={`Add connected copy to the ${{ n: 'top', e: 'right', s: 'bottom', w: 'left' }[port]}`} className="board-quick" onClick={() => actions.quickAdd(c, port)}><PlusIcon aria-hidden="true"/></button>)}
      {c.kind === 'sticky' && <BoardSticky card={c} editing={inline}/>}
      {c.kind === 'shape' && <BoardShape card={c} editing={inline}/>}
      {c.kind === 'section' && <BoardSection card={c} count={sectionCount} editing={inline}/>}

      {c.prompt && <div className="inline-flex max-w-full cursor-default items-start gap-2 rounded-2xl border bg-background py-1.5 pr-3.5 pl-2.5 text-sm shadow-xs"><CornerDownRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true"/><span className="min-w-0 whitespace-pre-wrap break-words">{c.markdown}</span></div>}

      {c.reply?.ask && <p className="board-reply-ask"><CornerDownRightIcon aria-hidden="true"/><span className="sr-only">You asked: </span><span>{c.reply.ask}</span></p>}
      {c.reply && !c.markdown.trim() && !writing && <p className="board-reply-wait" data-working={answering ? '' : undefined} role="status">
        {answering ?? (c.turn ? 'No reply' : 'Queued')}</p>}
      {c.kind === 'doc' && !c.prompt && (writing
        ? <BoardDocEditor card={c} label={label} at={writing.x !== undefined && writing.y !== undefined ? writing as { x: number; y: number } : undefined}
            onBoardKey={key => actions.editorKey(latest(), key)} onChange={edit} onComment={(quote, id) => setThread({ quote, id })}
            onBlur={() => setTimeout(() => {
                const element = document.activeElement;
                if (document.hasFocus() && !element?.closest('[data-editor-control],[role=menu],[role=dialog]') && !ref.current?.contains(element)) actions.endEdit(latest());
            }, 0)}
            onMention={(quote, id) => {
                edit({ comments: [...latest().comments, { id, quote, body: quote, author: 'user', sentAt: null, resolved: false, replies: [] }] });
                setTimeout(() => actions.onMention({ cardId: c.id, targetId: id }), 0);
            }}/>
        : <div className="doc-prose board-doc-preview" data-doc-preview><RichPreview markdown={c.markdown}/></div>)}

      {c.kind === 'image' && <div className="relative">
        <span id={`image-help-${c.id}`} className="sr-only">Choose Pin or Draw, then click the image. Press Enter to pin the center.</span>
        {/* Uploaded raster assets are served by the project-scoped file route. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${base}/cards/${c.id}/file`} alt={label} className="block w-full rounded-md" style={{ height: "var(--resize-height, auto)" }} draggable={false}/>
        <svg className={cn('absolute inset-0 h-full w-full touch-none', tool === 'none' ? 'pointer-events-none' : 'cursor-crosshair')} viewBox="0 0 1 1" preserveAspectRatio="none" role="button" tabIndex={0} aria-label="Add image pin at center; press Enter" aria-describedby={`image-help-${c.id}`}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setThread({ quote: '', x: .5, y: .5 }); } }}
          onPointerDown={e => { const p = point(e); e.stopPropagation(); if (tool === 'pin') setThread({ quote: '', ...p }); else if (tool === 'draw') { drawing.current = [p]; e.currentTarget.setPointerCapture(e.pointerId); } }}
          onPointerMove={e => { drawing.current?.push(point(e)); }}
          onPointerUp={() => { if (drawing.current) { edit({ strokes: [...latest().strokes, { id: crypto.randomUUID(), points: drawing.current, sentAt: null }] }); actions.record(); drawing.current = null; } }}>
          {c.strokes.map(s => <polyline key={s.id} points={s.points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#e44848" strokeWidth=".005"/>)}
          {c.comments.filter(t => t.x !== undefined).map((t, i) => <g key={t.id}><circle cx={t.x} cy={t.y} r=".025" fill="#e44848"/><text x={t.x} y={t.y} fontSize=".035" textAnchor="middle" dominantBaseline="central" fill="white">{i + 1}</text></g>)}
        </svg>
      </div>}

      {c.kind === 'chart' && c.chart && <BoardChart spec={c.chart} title={label} width={c.width} showData={showData} tool={plotted ? tool : 'none'} strokes={c.strokes} pins={pins}
        onPin={(anchor, quote) => { setThread({ quote, anchor }); setTool('none'); }}
        onStroke={points => { edit({ strokes: [...latest().strokes, { id: crypto.randomUUID(), points, sentAt: null }] }); actions.record(); }}
        onEdit={chart => { edit({ chart }); actions.record(); }}/>}

      {c.kind === 'drawing' && <svg className="block overflow-visible text-foreground" width={c.width} height={c.height} viewBox={`0 0 ${c.width} ${c.height}`} role="img" aria-label={label}>
        {c.strokes.map(s => s.points.length === 1
          ? <circle key={s.id} cx={s.points[0].x * c.width} cy={s.points[0].y * c.height} r={1.5} fill={markerInk(s.color)}/>
          : <polyline key={s.id} points={s.points.map(p => `${p.x * c.width},${p.y * c.height}`).join(' ')} fill="none" stroke={markerInk(s.color)} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round"/>)}
      </svg>}

      {side && (visible || selected || activeThread) && <aside data-scroll data-board-control className="absolute top-0 left-[calc(100%+24px)] flex max-h-[80vh] w-80 flex-col gap-2 overflow-auto text-sm">
        {c.agentEdit && <div className="rounded-md border bg-background p-2 text-xs">Edited by agent <BoardButton size="xs" variant="outline" onClick={() => setReview(r => !r)}>Review</BoardButton>
          {review && <><DiffView before={c.agentEdit.markdown} after={c.markdown}/>{!c.turn && <BoardButton size="xs" onClick={() => actions.revert(c, false).then(() => setReview(false))}>Revert text</BoardButton>}</>}</div>}
        {activeThread && <div className="rounded-md border bg-background p-2">{activeThread.quote && <blockquote className="mb-2 border-l-2 pl-2 text-muted-foreground">{activeThread.quote}</blockquote>}<Composer autoFocus placeholder={`Ask a question; ${MENTION} sends immediately`} onSubmit={addComment} onCancel={() => { setThread(null); setClosedComment(commenting); const s = useBoard.getState(), card = latest(); if (s.drafts[c.id] && !card.markdown.trim() && !card.comments.length) s.discard(c.id); }}/></div>}
        {c.comments.map(t => <details key={t.id} open={!t.resolved} className="rounded-md border bg-background p-2">
          <summary>{t.anchor && <span className="mr-1.5 inline-flex size-4 items-center justify-center rounded-full bg-[#e44848] text-[10px] font-semibold text-white">{pins.find(p => p.id === t.id)?.n}</span>}{t.resolved ? 'Resolved · ' : ''}{t.body}{t.detached || t.anchor && c.chart && anchorRow(c.chart, t.anchor) < 0 ? ' (detached)' : ''}</summary>
          {t.quote && <blockquote className="my-2 border-l-2 pl-2 text-muted-foreground">{t.quote}</blockquote>}
          {t.replies.map(r => <p className="my-2" key={r.id}><b>{r.author}: </b>{r.body}</p>)}
          <Composer submitLabel="Reply" onSubmit={body => { edit({ comments: latest().comments.map(x => x.id === t.id ? { ...x, replies: [...x.replies, { id: crypto.randomUUID(), body, author: 'user', sentAt: null }] } : x) }); actions.record(); if (mentions(body)) actions.onMention({ cardId: c.id, targetId: t.id }); }}/>
          <BoardButton size="xs" variant="ghost" onClick={() => { edit({ comments: latest().comments.map(x => x.id === t.id ? { ...x, resolved: !x.resolved } : x) }); actions.record(); }}>{t.resolved ? 'Reopen' : 'Resolve'}</BoardButton>
        </details>)}
      </aside>}
    </BoardCard>;
    if (c.prompt) return article;
    return <BoardMenu context trigger={article} onOpenChange={open => {
        if (open && !useBoard.getState().selected.includes(c.id)) useBoard.getState().select([c.id]);
    }} items={[
        { value: 'duplicate', label: <><FilesIcon/>Duplicate</>, onSelect: () => actions.duplicate(c) },
        { value: 'copy', label: <><CopyIcon/>Copy</>, onSelect: () => actions.copy(c) },
        { value: 'connected', label: <><Link2Icon/>Select connected</>, onSelect: () => actions.connected(c) },
        { value: 'front', label: 'Bring to front', onSelect: () => actions.stack(c, true) },
        { value: 'back', label: 'Send to back', onSelect: () => actions.stack(c, false) },
        { value: 'task', label: <><ListTodoIcon/>Create task</>, onSelect: () => actions.open(latest(), 'task') },
        { value: 'note', label: <><NotebookPenIcon/>Save as note</>, onSelect: () => actions.open(latest(), 'note') },
        { value: 'session', label: <><MessageSquareTextIcon/>Start session from card</>, onSelect: () => actions.open(latest(), 'session') },
        { value: 'delete', label: <><Trash2Icon/>Delete</>, onSelect: () => actions.remove(c) },
    ]}/>;
});
