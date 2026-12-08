'use client';
import {
    CircleHelpIcon, HandIcon, ImageIcon, LayersIcon, MessageSquarePlusIcon, MinusIcon, MousePointer2Icon, PaletteIcon, PenLineIcon,
    PlusIcon, Redo2Icon, ScanIcon, ShapesIcon, SparklesIcon, SplineIcon, StickyNoteIcon, TypeIcon, Undo2Icon,
} from 'lucide-react';
import { BOARD_COLORS, BOARD_SHAPES, type BoardColor, type BoardShape } from '@/lib/board/types';
import { cn } from '@/lib/utils';
import type { Tool } from './board-primitive';
import { BoardButton, BoardMenu, BoardPopover, BoardShortcutHint, BoardToggle, BoardToolbar, BoardToolbarButton, Hint } from './board-ui';
import { boardShortcuts, useBoardPart, type BoardHandle } from './use-board-primitive';

export const boardTools = [
    { tool: 'write', key: 'v', label: 'Select and write', icon: MousePointer2Icon },
    { tool: 'hand', key: 'h', label: 'Hand', icon: HandIcon },
    { tool: 'text', key: 't', label: 'Text', icon: TypeIcon },
    { tool: 'sticky', key: 's', label: 'Sticky note', icon: StickyNoteIcon },
    { tool: 'shape', key: 'r', label: 'Shape', icon: ShapesIcon },
    { tool: 'connector', key: 'l', label: 'Connector', icon: SplineIcon },
    { tool: 'draw', key: 'd', label: 'Draw', icon: PenLineIcon },
    { tool: 'section', key: 'f', label: 'Section', icon: ScanIcon },
    { tool: 'comment', key: 'c', label: 'Comment', icon: MessageSquarePlusIcon },
    { tool: 'image', key: 'i', label: 'Image', icon: ImageIcon },
] as const;

export type ToolSettings = { color?: BoardColor; shape: BoardShape; stickySize: number };

export function BoardDock({ tool, choose, pending, selected, ask, settings, setSettings, decorate, canDecorate }: {
    tool: Tool; choose: (tool: Tool) => void; pending: number; selected: number; ask: () => void; settings: ToolSettings;
    setSettings: (s: ToolSettings) => void; decorate: (s: Partial<ToolSettings>) => void; canDecorate: boolean;
}) {
    const styledTool = ['sticky', 'shape', 'section', 'draw'].includes(tool);
    const style = (s: Partial<ToolSettings>) => {
        setSettings({ ...settings, ...s });
        if (canDecorate && !styledTool) decorate(s);
    };
    return <div className="board-panel board-dock">
        <BoardToolbar aria-label="Canvas tools">
            {boardTools.map(({ tool: id, key, label, icon: Icon }) =>
                <Hint key={id} label={label} shortcut={key}>
                    <BoardToggle size="icon-sm" className="board-tool" pressed={tool === id} aria-label={label} onPressedChange={() => choose(id)}><Icon aria-hidden="true"/></BoardToggle>
                </Hint>)}
        </BoardToolbar>
        {(styledTool || canDecorate) && <BoardPopover title="Object appearance" side="top" className="w-62" trigger={
            <BoardButton size="icon-sm" variant="ghost" aria-label="Object appearance"><PaletteIcon/></BoardButton>}>
            <div className="flex gap-1" role="group" aria-label="Color">
                {BOARD_COLORS.map(color => <button key={color} type="button" aria-label={color} aria-pressed={settings.color === color}
                    data-color={color} className="board-swatch" onClick={() => style({ color })}/>)}
            </div>
            {(tool === 'shape' || !styledTool) && <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Shape">
                {BOARD_SHAPES.map(shape => <BoardToggle key={shape} size="xs" pressed={settings.shape === shape} onPressedChange={() => style({ shape })}>
                    {{ rect: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', pill: 'Pill' }[shape]}
                </BoardToggle>)}
            </div>}
            {(tool === 'sticky' || !styledTool) && <div className="mt-2 flex gap-1" role="group" aria-label="Sticky size">
                {[144, 208].map(size => <BoardToggle key={size} size="xs" pressed={settings.stickySize === size} onPressedChange={() => style({ stickySize: size })}>{size === 144 ? 'Small sticky' : 'Large sticky'}</BoardToggle>)}
            </div>}
        </BoardPopover>}
        <span className="board-chrome-rule" aria-hidden="true"/>
        {/* With a selection, Ask sends only those objects, so the board-wide pending count would mislead. */}
        <Hint label={selected ? 'Ask about the selection' : pending ? `Send ${pending} pending ${pending === 1 ? 'change' : 'changes'}` : 'Ask an agent'} shortcut="mod+enter">
            <BoardButton size="sm" variant="default" className="board-ask-button" onClick={ask}>
                <SparklesIcon aria-hidden="true"/>Ask{!selected && !!pending && <span className="board-pending-count" aria-label={`${pending} pending ${pending === 1 ? 'change' : 'changes'}`}>{pending}</span>}
            </BoardButton>
        </Hint>
    </div>;
}

export function BoardZoom({ handle, fit }: { handle: BoardHandle; fit: (selected: boolean) => void }) {
    const zoom = useBoardPart(handle, state => state.viewport.zoom);
    const viewport = handle.api.viewport;
    return <div className="board-panel board-zoom">
        <Hint label="Zoom out"><BoardButton size="icon-xs" variant="ghost" aria-label="Zoom out" onClick={() => viewport.zoomBy(.8)}><MinusIcon/></BoardButton></Hint>
        <BoardMenu hint="Zoom and fit" trigger={<BoardButton variant="ghost" size="xs" aria-label={`Zoom ${Math.round(zoom * 100)} percent`} className="min-w-12 font-mono tabular-nums">{Math.round(zoom * 100)}%</BoardButton>} items={[
            { value: 'all', label: <><ScanIcon/>Fit everything</>, onSelect: () => fit(false) },
            { value: 'selection', label: <><LayersIcon/>Fit selection</>, onSelect: () => fit(true) },
            { value: '100', label: 'Actual size', onSelect: () => { viewport.zoomTo(1); } },
            { value: 'reset', label: 'Reset view', onSelect: () => { viewport.setViewport({ x: 0, y: 0, zoom: 1 }); } },
        ]}/>
        <Hint label="Zoom in"><BoardButton size="icon-xs" variant="ghost" aria-label="Zoom in" onClick={() => viewport.zoomBy(1.25)}><PlusIcon/></BoardButton></Hint>
    </div>;
}

export function BoardUndo({ undo, redo, step }: { undo: boolean; redo: boolean; step: (direction: 'undo' | 'redo') => void }) {
    return <div className="board-panel board-undo">
        <BoardToolbar aria-label="History">
            <Hint label="Undo" shortcut="mod+z"><BoardToolbarButton size="icon-xs" aria-label="Undo" disabled={!undo} onClick={() => step('undo')}><Undo2Icon/></BoardToolbarButton></Hint>
            <Hint label="Redo" shortcut="mod+shift+z"><BoardToolbarButton size="icon-xs" aria-label="Redo" disabled={!redo} onClick={() => step('redo')}><Redo2Icon/></BoardToolbarButton></Hint>
        </BoardToolbar>
        <span className="board-chrome-rule" aria-hidden="true"/>
        <BoardPopover title="Canvas shortcuts" align="start" side="top" className="w-74" trigger={<BoardButton size="icon-xs" variant="ghost" aria-label="Canvas shortcuts"><CircleHelpIcon/></BoardButton>}>
            <strong>Canvas shortcuts</strong>
            <dl className="mt-2">
                <div className="board-shortcut-row"><dt>Pan</dt><dd><kbd className="board-key">Space</kbd> + drag</dd></div>
                <div className="board-shortcut-row"><dt>Copy selected objects</dt><dd><BoardShortcutHint keys="mod+c"/></dd></div>
                <div className="board-shortcut-row"><dt>Paste objects</dt><dd><BoardShortcutHint keys="mod+v"/></dd></div>
                <div className="board-shortcut-row"><dt>Duplicate while moving</dt><dd><kbd className="board-key">Alt</kbd> + drag</dd></div>
                {boardShortcuts().map(({ keys, hint, description }) => <div key={keys} className={cn('board-shortcut-row')}>
                    <dt>{description}</dt><dd><kbd className="board-key">{hint}</kbd></dd>
                </div>)}
            </dl>
        </BoardPopover>
    </div>;
}
