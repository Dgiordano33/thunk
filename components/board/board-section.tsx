'use client';
import type { Card } from '@/lib/board/types';
import { BoardInlineInput } from './use-board-primitive';

export function BoardSection({ card, count, editing }: { card: Card; count: number; editing: boolean }) {
    return <div className="board-section">
        <div className="board-section-title">
            {editing ? <BoardInlineInput aria-label="Section title" maxLength={200}/> : <strong>{card.markdown || card.title}</strong>}
            <span>{count} {count === 1 ? 'object' : 'objects'}</span>
        </div>
    </div>;
}
