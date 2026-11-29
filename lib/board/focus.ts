import type { Card, Edge } from './types';

export type Rect = { x: number; y: number; width: number; height: number };
type Box = Pick<Card, 'id'> & Rect;

export const overlaps = (a: Rect, b: Rect, gap = 0) =>
    a.x < b.x + b.width + gap && b.x < a.x + a.width + gap &&
    a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

export function bounds(cards: Box[], ids: string[]): Rect | null {
    const set = new Set(ids), list = cards.filter(c => set.has(c.id));
    if (!list.length) return null;
    const x = Math.min(...list.map(c => c.x)), y = Math.min(...list.map(c => c.y));
    return { x, y, width: Math.max(...list.map(c => c.x + c.width)) - x, height: Math.max(...list.map(c => c.y + c.height)) - y };
}

export const intersecting = (cards: Box[], rect: Rect) => cards.filter(c => overlaps(c, rect)).map(c => c.id);
export function within(cards: Box[], rect: Rect) {
    return cards.filter(c => {
        const x = c.x + c.width / 2, y = c.y + c.height / 2;
        return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
    }).map(c => c.id);
}
export const inflate = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, width: r.width + 2 * by, height: r.height + 2 * by });
export const sidesOf = (r: Rect) => ({ left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height });
export const contains = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

export function connectedIds(edges: Edge[], start: string[]) {
    const adjacent = new Map<string, string[]>();
    for (const { source, target } of edges) {
        adjacent.set(source, [...(adjacent.get(source) ?? []), target]);
        adjacent.set(target, [...(adjacent.get(target) ?? []), source]);
    }
    const ids = [...start], seen = new Set(ids);
    for (const id of ids)
        for (const next of adjacent.get(id) ?? [])
            if (!seen.has(next)) { seen.add(next); ids.push(next); }
    return ids;
}
