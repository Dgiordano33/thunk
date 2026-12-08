import { HttpError } from '@/lib/api/errors';
import { AsyncLocalStorage } from 'node:async_hooks';
type Participant = { name: string; tab: string; token: string; x?: number; y?: number; seen: number; moved?: number; editing?: string; editRev?: number };
const g = globalThis as typeof globalThis & { __canvasPeople?: Map<string, Participant[]>; __canvasWriter?: AsyncLocalStorage<Participant> };
const people: Map<string, Participant[]> = g.__canvasPeople ??= new Map();
export const writer = g.__canvasWriter ??= new AsyncLocalStorage<Participant>();
export function participants(dir: string) {
    const active = (people.get(dir) ?? []).filter(p => Date.now() - p.seen < 15000);
    if (active.length) people.set(dir, active); else people.delete(dir);
    return active;
}
export function forget(token: string) {
    for (const [dir, list] of people) people.set(dir, list.filter(p => p.token !== token));
}
export function touch(dir: string, token: string, name: string, tab: string) {
    const list = participants(dir);
    let p = list.find(p => p.tab === tab && p.name === name && p.token === token);
    if (!p) { p = { token, name, tab, seen: Date.now() }; list.push(p); people.set(dir, list); }
    p.seen = Date.now();
    return p;
}
export function protect(dir: string, id: string) {
    const holder = participants(dir).find(p => p.editing === id);
    if (holder && holder !== writer.getStore()) throw new HttpError(409, holder.name + ' is editing');
}
