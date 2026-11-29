import type { Card } from './types';
import type { Port } from './connector';
import { overlaps } from './focus';
/** Gap between a card and one placed beside or below it. */
export const GAP = 48;
type Box = Pick<Card, 'x' | 'y' | 'width' | 'height'>;
export type Placement = 'right' | 'below' | 'left' | 'above';
export const placementSide: Record<Port, Placement> = { n: 'above', e: 'right', s: 'below', w: 'left' };
/** Find the first free position on the requested side, stepping past obstacles on that axis. */
export function placement(cards: Box[], source?: Box, width = 900, direction: Placement = 'right', height = 320) {
    const at = {
        x: source ? source.x + (direction === 'right' ? source.width + GAP : direction === 'left' ? -width - GAP : 0) : 40,
        y: source ? source.y + (direction === 'below' ? source.height + GAP : direction === 'above' ? -height - GAP : 0) : 40,
    };
    // The original right-hand placement keeps a column. Quick-add above and left keep their requested side.
    for (;;) {
        const hits = cards.filter(c => overlaps({ ...at, width, height }, c, 24));
        if (!hits.length) return at;
        if (direction === 'above') at.y = Math.min(...hits.map(c => c.y)) - height - GAP;
        else if (direction === 'left') at.x = Math.min(...hits.map(c => c.x)) - width - GAP;
        else at.y = Math.max(...hits.map(c => c.y + c.height)) + GAP;
    }
}

export function estimateWidth(markdown: string) {
    // The client measures the fitted box with the actual font when it renders.
    if (markdown.includes('thunk-block-v1')) return 900;
    return Math.min(900, Math.max(48, ...markdown.split('\n').map(line => line.length * (/^#\s/.test(line) ? 14 : 8.5) + 20)));
}
/** Rough rendered height of markdown at `width`, so cards placed below it start close to their final spot before the browser measures it. */
export function estimateHeight(markdown: string, width = 900) {
    const perLine = Math.max(20, Math.floor(width / 8.5));
    let height = 0, fenced = false;
    for (const line of markdown.split('\n')) {
        if (/^\s*(```|~~~)/.test(line)) {
            fenced = !fenced;
            height += 12;
        }
        else if (fenced)
            height += 22;
        else if (!line.trim())
            height += 10;
        else if (/^#{1,2}\s/.test(line))
            height += 46;
        else if (/^#{3,6}\s/.test(line))
            height += 36;
        else if (/^\s*\|/.test(line))
            height += /^\s*\|[\s:|-]+\|\s*$/.test(line) ? 0 : 38;
        else
            height += Math.ceil(line.length / perLine) * 27;
    }
    return Math.max(28, Math.round(height + 8));
}
