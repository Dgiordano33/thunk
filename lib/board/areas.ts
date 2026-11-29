import { contains, overlaps, type Rect } from './focus';
import { GAP } from './placement';

export const AREA_PAD = 36;
const AREA_WIDTH = 1120, AREA_HEIGHT = 740;

/** Prefer right of the selection, then below it. The far side of the obstacles is always free. */
export function reserveArea(occupied: Rect[], selection: Rect | null, size = { width: AREA_WIDTH, height: AREA_HEIGHT }): Rect {
    const near = selection ?? { x: 0, y: 0, width: 0, height: 0 };
    const right = { ...size, x: near.x + near.width + GAP * 2, y: near.y };
    const below = { ...size, x: near.x, y: near.y + near.height + GAP * 2 };
    return [right, below].find(rect => !occupied.some(c => overlaps(rect, c, GAP))) ?? {
        ...right, x: Math.max(right.x, ...occupied.map(c => c.x + c.width + GAP * 2)),
    };
}

/** Pack an output box into the reserved area, growing into clear space if needed. */
export function placeInArea(area: Rect, occupied: Rect[], otherAreas: Rect[], width: number, height: number, prefer?: { x: number; y: number }) {
    const inside = occupied.filter(c => overlaps(c, area));
    const start = { x: area.x + AREA_PAD, y: area.y + AREA_PAD };
    const xs = [start.x, ...inside.map(c => c.x + c.width + GAP)].sort((a, b) => a - b);
    const ys = [start.y, ...inside.map(c => c.y + c.height + GAP)].sort((a, b) => a - b);
    const points = [...(prefer ? [prefer] : []), ...ys.flatMap(y => xs.map(x => ({ x, y })))];
    const clear = (r: Rect) => !occupied.some(c => overlaps(c, r, GAP / 2));
    const fits = (r: Rect) => contains(area, { x: r.x - AREA_PAD, y: r.y - AREA_PAD, width: r.width + AREA_PAD * 2, height: r.height + AREA_PAD * 2 });
    const candidates = points.filter(p => p.x >= start.x && p.y >= start.y).map(p => ({ ...p, width, height })).filter(clear);
    const at = candidates.find(fits);
    if (at) return { at, area };

    const growth = candidates.map(candidate => ({
        at: candidate,
        area: { ...area, width: Math.max(area.width, candidate.x - area.x + width + AREA_PAD), height: Math.max(area.height, candidate.y - area.y + height + AREA_PAD) },
    })).filter(next => ![...otherAreas, ...occupied.filter(c => !contains(area, c))].some(c => overlaps(c, next.area, GAP / 2)));
    return growth.sort((a, b) => a.area.width * a.area.height - b.area.width * b.area.height)[0];
}
