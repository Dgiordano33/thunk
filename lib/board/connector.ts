import type { Rect } from './focus';

export const PORTS = ['n', 'e', 's', 'w'] as const;
export type Port = typeof PORTS[number];
const vectors = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };
export const opposite: Record<Port, Port> = { n: 's', e: 'w', s: 'n', w: 'e' };
export function portAt(box: Rect, side: Port) {
    const [dx, dy] = vectors[side];
    return { x: box.x + box.width * (1 + dx) / 2, y: box.y + box.height * (1 + dy) / 2 };
}

export function routeConnector(source: Rect, target: Rect) {
    const a = portAt(source, 'n'), b = portAt(target, 'n');
    const dx = b.x - a.x, dy = b.y + target.height / 2 - a.y - source.height / 2;
    const hor = Math.abs(dx) - (source.width + target.width) / 2;
    const vert = Math.abs(dy) - (source.height + target.height) / 2;
    const from: Port = hor >= vert ? (dx < 0 ? 'w' : 'e') : (dy < 0 ? 'n' : 's');
    const to = opposite[from];
    return { from, to, ...curve(portAt(source, from), portAt(target, to), from, to) };
}

export function curve(a: { x: number; y: number }, b: { x: number; y: number }, from: Port, to = opposite[from]) {
    const bend = Math.max(24, Math.min(180, Math.hypot(b.x - a.x, b.y - a.y) * .45));
    const [ax, ay] = vectors[from], [bx, by] = vectors[to];
    const p = { x: a.x + ax * bend, y: a.y + ay * bend }, q = { x: b.x + bx * bend, y: b.y + by * bend };
    return {
        path: `M ${a.x} ${a.y} C ${p.x} ${p.y}, ${q.x} ${q.y}, ${b.x} ${b.y}`,
        label: { x: (a.x + 3 * p.x + 3 * q.x + b.x) / 8, y: (a.y + 3 * p.y + 3 * q.y + b.y) / 8 },
    };
}

export const portKey = (id: string, side: Port) => `${id}:${side}`;
export const portOwner = (key: string) => key.slice(0, -2);
export const portSide = (key: string) => key.slice(-1) as Port;
