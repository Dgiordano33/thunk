'use client';
import type { Card } from '@/lib/board/types';
import { BoardInlineTextarea } from './use-board-primitive';

export function BoardShape({ card, editing }: { card: Card; editing: boolean }) {
    const shape = card.shape ?? 'rect';
    return <div className="board-shape" data-shape={shape}>
        {shape === 'diamond' && <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M50 1 99 50 50 99 1 50Z" vectorEffect="non-scaling-stroke"/></svg>}
        {editing ? <BoardInlineTextarea aria-label="Shape text" maxLength={4000}/> : <span>{card.markdown}</span>}
    </div>;
}
