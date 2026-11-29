'use client';
import { useMemo } from 'react';
import { fitText } from '@/lib/board/fit-text';
import type { Card } from '@/lib/board/types';
import { BoardInlineTextarea } from './use-board-primitive';

function fontMeasure() {
    const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    const font = context ? getComputedStyle(document.body).fontFamily : '';
    let previous = 0;
    return (text: string, size: number) => {
        if (!context) return text.length * size * .54;
        if (size !== previous) {
            context.font = `520 ${size}px ${font}`;
            previous = size;
        }
        return context.measureText(text).width;
    };
}

export function BoardSticky({ card, editing }: { card: Card; editing: boolean }) {
    const size = useMemo(() => fitText(card.markdown, card.width - 26, card.height - 26, fontMeasure()), [card.markdown, card.width, card.height]);
    return <div className="board-sticky" style={{ fontSize: size }}>
        {editing ? <BoardInlineTextarea aria-label="Sticky text" maxLength={4000}/> : <span>{card.markdown || 'Sticky note'}</span>}
    </div>;
}
