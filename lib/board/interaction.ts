import { intersecting, within, type Rect } from './focus';
import type { Card } from './types';

export type Point = { x: number; y: number };
export type Box = Rect;
export type Edges = { left: number; top: number; right: number; bottom: number };
export const LIVE_ZOOM = .4;
export const MIN_WIDTH = 48, MAX_WIDTH = 2000;

export const selectable = (c: Pick<Card, 'prompt'>) => !c.prompt;
export const fitsWidth = (c: Pick<Card, 'kind' | 'fixedWidth' | 'width' | 'prompt'>) =>
    c.kind === 'doc' && !c.prompt && !(c.fixedWidth ?? c.width !== 900);

export function emptyPress(hasSelection: boolean, modified = false) {
    return hasSelection || modified ? 'clear' : 'text';
}

export function positionsOf(cards: (Point & { id: string })[]): Record<string, Point> {
    return Object.fromEntries(cards.map(({ id, x, y }) => [id, { x, y }]));
}

export const resizable = (c: Pick<Card, 'kind' | 'prompt'>) => !c.prompt && !['drawing', 'sticky'].includes(c.kind);
export function boxesOf(cards: Card[]): Record<string, Box> {
    return Object.fromEntries(cards.filter(resizable).map(({ id, x, y, width, height }) => [id, { x, y, width, height }]));
}

/** Existing reply stacks follow their parent, even when a board predates sections. */
export function stackGroup(cards: Pick<Card, 'id' | 'below'>[], id: string): string[] {
    const group = [id], seen = new Set(group);
    for (const key of group)
        for (const c of cards)
            if (c.below === key && !seen.has(c.id)) {
                seen.add(c.id);
                group.push(c.id);
            }
    return group;
}

/** A section owns objects by their center. Only smaller sections can be nested. */
export function sectionContents(cards: Card[], section: Card) {
    return within(cards.filter(c => c.id !== section.id && !c.prompt &&
        (c.kind !== 'section' || c.width * c.height < section.width * section.height)), section);
}

export function sectionOf(cards: Card[], card: Card) {
    return cards.filter(c => c.kind === 'section' && sectionContents([card], c).length)
        .sort((a, b) => a.width * a.height - b.width * b.height)[0];
}

export function selectionContents(cards: Card[], ids: string[]) {
    const keys = [...new Set(ids)], group = new Set(keys), byId = new Map(cards.map(c => [c.id, c]));
    for (const key of keys) {
        const card = byId.get(key);
        if (card?.kind !== 'section') continue;
        for (const id of sectionContents(cards, card)) {
            if (!group.has(id)) { group.add(id); keys.push(id); }
        }
    }
    return cards.filter(c => group.has(c.id) && selectable(c)).map(c => c.id);
}

export function moveGroup(cards: Card[], ids: string[], active: string) {
    return [...new Set(selectionContents(cards, ids.includes(active) ? ids : [active])
        .flatMap(id => stackGroup(cards, id)))];
}

export function movePatches(cards: Pick<Card, 'id' | 'x' | 'y' | 'below'>[], next: Record<string, Point>): Record<string, Partial<Card>> {
    const moving = new Set(cards.filter(c => next[c.id] && (next[c.id].x !== c.x || next[c.id].y !== c.y)).map(c => c.id));
    return Object.fromEntries(cards.filter(c => moving.has(c.id)).map(c => [
        c.id, { ...next[c.id], ...(c.below && !moving.has(c.below) ? { below: null } : {}) },
    ]));
}

export function resizePatch(card: Card, box: Box): Partial<Card> {
    if (card.kind === 'doc' || card.kind === 'chart')
        return { width: Math.round(box.width), ...(card.kind === 'doc' ? { fixedWidth: true } : {}) };
    return { x: box.x, y: box.y, width: Math.round(box.width), height: Math.round(box.height), ...(card.below && box.y !== card.y ? { below: null } : {}) };
}

export function visibleIds(cards: (Rect & { id: string })[], view: Edges, zoom: number) {
    if (zoom < LIVE_ZOOM) return [];
    return intersecting(cards, { x: view.left, y: view.top, width: view.right - view.left, height: view.bottom - view.top });
}

export const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
