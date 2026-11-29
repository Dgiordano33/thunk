'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePart, usePrimitive, type PartProps, type PrimitiveHandle } from '@ui-sdk/react/primitive';
import { shortcuts, useShortcut } from '@ui-sdk/react/shortcuts';
import { boardContent, boardRequest, useBoard } from '@/lib/store/board-store';
import { applyBoardDiff, historyDiff, type BoardContent, type BoardDiff } from '@/lib/board/history';
import { board, createBoardHistory, type BoardOptions, type ResizeHandle, type Viewport } from './board-primitive';

export type BoardHandle = PrimitiveHandle<typeof board>;

export function useBoardPrimitive(initial: Viewport, base: string, fail: (error: unknown) => void, options: Omit<BoardOptions, 'defaultViewport' | 'onViewportChange'>) {
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const pending = useRef<Viewport>(undefined);
    const save = (viewport: Viewport) => { void boardRequest(base, 'PATCH', { viewport }).catch(fail); };
    useEffect(() => () => {
        clearTimeout(timer.current);
        if (pending.current) save(pending.current);
        // This board's URL is fixed for its lifetime.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [base]);
    return usePrimitive(board, {
        ...options, defaultViewport: initial,
        onViewportChange: viewport => {
            pending.current = viewport;
            clearTimeout(timer.current);
            timer.current = setTimeout(() => { pending.current = undefined; save(viewport); }, 500);
        },
    });
}

export const useBoardPart = <T,>(handle: BoardHandle, read: (state: ReturnType<BoardHandle['instance']['get']>) => T) =>
    useSyncExternalStore(handle.instance.subscribe, () => read(handle.instance.get()), () => read(handle.instance.get()));

export function useBoardDraft(handle: BoardHandle) {
    const [draft, setDraft] = useState(() => handle.instance.get());
    useEffect(() => {
        let frame = 0;
        const stop = handle.instance.subscribe(() => {
            frame ||= requestAnimationFrame(() => {
                frame = 0;
                const next = handle.instance.get();
                setDraft(old => old.moving === next.moving && old.sizing === next.sizing && old.connecting === next.connecting ? old : next);
            });
        });
        return () => { stop(); cancelAnimationFrame(frame); };
    }, [handle]);
    return draft;
}

export const boardShortcuts = () => shortcuts.list().filter(shortcut => shortcut.scope === 'canvas' && shortcut.description);
export function useCanvasScope() {
    useEffect(() => {
        shortcuts.setScope('canvas', true);
        return () => shortcuts.setScope('canvas', false);
    }, []);
}
export function CanvasShortcut({ keys, action, when, description, repeat, allowInInput }: {
    keys: string; action: (event: KeyboardEvent) => void; when?: () => boolean; description?: string; repeat?: boolean; allowInInput?: boolean;
}) {
    useShortcut(keys, action, { scope: 'canvas', when, description, repeat, allowInInput });
    return null;
}
export function useHoldSpace(space: React.RefObject<boolean>) {
    useEffect(() => {
        const up = (e: KeyboardEvent) => { if (e.code === 'Space') space.current = false; };
        const blur = () => { space.current = false; };
        document.addEventListener('keyup', up);
        window.addEventListener('blur', blur);
        return () => { document.removeEventListener('keyup', up); window.removeEventListener('blur', blur); blur(); };
    }, [space]);
}

export function useBoardHistory(initial: BoardContent, apply: (diff: BoardDiff) => Promise<void>, fail: (error: unknown) => void) {
    const [stack] = useState(() => createBoardHistory(initial));
    const current = useRef(initial), working = useRef(false);
    const [availability, setAvailability] = useState({ undo: false, redo: false });
    const sync = () => setAvailability({ undo: stack.canUndo(), redo: stack.canRedo() });
    // Rendered sizes (and the stacking they shift) are layout, not edits: map them into every step so undo never restores an estimate.
    useEffect(() => useBoard.subscribe((next, prev) => {
        if (next.sizes === prev.sizes || !Object.entries(next.sizes).some(([id, size]) => size !== prev.sizes[id])) return;
        const diff = historyDiff({ cards: prev.cards, edges: [] }, { cards: next.cards, edges: [] });
        if (!diff.cards.length) return;
        const map = (content: BoardContent) => applyBoardDiff(content, diff, false);
        stack.map(map);
        current.current = map(current.current);
    }), [stack]);
    return {
        ...availability,
        record() {
            const next = boardContent(), changes = historyDiff(current.current, next);
            if (!changes.cards.length && !changes.edges.length) return;
            stack.record(next);
            current.current = next;
            sync();
        },
        external(diff: BoardDiff, includeMissing = true) {
            if (!diff.cards.length && !diff.edges.length) return;
            const map = (content: BoardContent) => applyBoardDiff(content, diff, includeMissing);
            stack.map(map);
            current.current = map(current.current);
        },
        async step(direction: 'undo' | 'redo') {
            if (working.current) return;
            working.current = true;
            try {
                const live = boardContent();
                // External writes can leave an old step with no changes to apply.
                for (let next = stack[direction](); next; next = stack[direction]()) {
                    const diff = historyDiff(current.current, next);
                    try {
                        const result = historyDiff(live, applyBoardDiff(live, diff));
                        if (result.cards.length || result.edges.length) {
                            await apply(result);
                            current.current = next;
                            break;
                        }
                        current.current = next;
                    } catch (error) {
                        stack[direction === 'undo' ? 'redo' : 'undo']();
                        throw error;
                    }
                }
            } catch (error) { fail(error); }
            finally { working.current = false; sync(); }
        },
    };
}

export function BoardRoot({ handle, ...props }: { handle: BoardHandle } & PartProps<'div'>) {
    return usePart(handle, 'root', {}, props, 'div');
}
export function BoardPane(props: PartProps<'div'>) {
    return usePart(board, 'pane', {}, props, 'div');
}
export function BoardWorld(props: PartProps<'div'>) {
    return usePart(board, 'world', {}, props, 'div');
}
export function BoardCard({ value, x, y, ...props }: { value: string; x: number; y: number } & PartProps<'article'>) {
    return usePart(board, 'card', { value, x, y }, props, 'article');
}
export function BoardGrip({ value, ...props }: { value: string } & PartProps<'button'>) {
    return usePart(board, 'grip', { value }, props, 'button');
}
export function BoardHandle({ box, handle, ...props }: { box: string; handle: ResizeHandle } & PartProps<'button'>) {
    return usePart(board, 'handle', { value: `${box}:${handle}`, box, handle }, props, 'button');
}
export function BoardPort({ value, ...props }: { value: string } & PartProps<'button'>) {
    return usePart(board, 'port', { value }, props, 'button');
}
export function BoardInlineInput({ handle, ...props }: PartProps<'input'> & { handle?: BoardHandle }) {
    return usePart(handle ?? board, 'inlineInput', {}, props, 'input');
}
export function BoardInlineTextarea(props: PartProps<'textarea'>) {
    return usePart(board, 'inlineInput', {}, props, 'textarea');
}
export function BoardLasso(props: PartProps<'div'>) {
    return usePart(board, 'lasso', {}, props, 'div');
}
