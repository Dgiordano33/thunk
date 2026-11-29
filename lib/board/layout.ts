import { GAP } from './placement';
import type { Card } from './types';
type Item = Pick<Card, 'id' | 'x' | 'y' | 'width' | 'height' | 'below'>;
/**
 * Where every stacked card should sit: directly under the card it is stacked below, GAP apart, following
 * that card's measured height. Returns only the cards that need to move.
 */
export function stack(cards: Item[]): Record<string, { x: number; y: number }> {
    const byId = new Map(cards.map(c => [c.id, c]));
    const placed = new Map<string, { x: number; y: number }>(), moves: Record<string, { x: number; y: number }> = {};
    const resolve = (c: Item, path: Set<string>): { x: number; y: number } => {
        const done = placed.get(c.id);
        if (done)
            return done;
        let at = { x: c.x, y: c.y };
        const source = c.below ? byId.get(c.below) : undefined;
        if (source && !path.has(source.id)) {
            path.add(c.id);
            const s = resolve(source, path);
            at = { x: s.x, y: s.y + source.height + GAP };
        }
        placed.set(c.id, at);
        if (at.x !== c.x || at.y !== c.y)
            moves[c.id] = at;
        return at;
    };
    for (const c of cards)
        resolve(c, new Set());
    return moves;
}

export const SECTION_PAD = 28;

export function gridLayout(sizes: { width: number; height: number }[], columns = 3, padding = SECTION_PAD) {
    const boxes = [];
    let rowY = padding, rowHeight = 0, x = padding, width = 0;
    for (const [i, size] of sizes.entries()) {
        if (i && i % columns === 0) { rowY += rowHeight + padding; rowHeight = 0; x = padding; }
        boxes.push({ ...size, x, y: rowY });
        rowHeight = Math.max(rowHeight, size.height);
        width = Math.max(width, x + size.width);
        x += size.width + padding;
    }
    return { boxes, width: Math.max(180, width + padding), height: Math.max(100, rowY + rowHeight + padding) };
}

/** Place sources first, layer each graph component, and break cycles in input order. */
export function diagramLayout(keys: string[], links: { from: string; to: string }[], direction: 'right' | 'down') {
    const incoming = new Map(keys.map(key => [key, new Set<string>()]));
    for (const { from, to } of links) incoming.get(to)?.add(from);
    const remaining = new Set(keys);
    const layers: string[][] = [];
    while (remaining.size) {
        let layer = [...remaining].filter(key => ![...incoming.get(key)!].some(from => remaining.has(from)));
        if (!layer.length) layer = [[...remaining][0]];
        layers.push(layer);
        for (const key of layer) remaining.delete(key);
    }
    const width = 200, height = 92, run = direction === 'right' ? width : height, lane = direction === 'right' ? height : width;
    const max = Math.max(1, ...layers.map(layer => layer.length));
    const boxes = Object.fromEntries(layers.flatMap((layer, l) => layer.map((key, i) => {
        const across = (i + (max - layer.length) / 2) * (lane + 44), along = l * (run + 96);
        return [key, { x: direction === 'right' ? along : across, y: direction === 'right' ? across : along, width, height }] as const;
    })));
    return {
        boxes,
        width: direction === 'right' ? layers.length * (run + 96) - 96 : max * (lane + 44) - 44,
        height: direction === 'right' ? max * (lane + 44) - 44 : layers.length * (run + 96) - 96,
    };
}
