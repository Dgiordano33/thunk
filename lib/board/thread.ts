import { bounds, overlaps, type Rect } from './focus';
import { GAP, placement } from './placement';
import type { Card } from './types';

type Item = Pick<Card, 'id' | 'x' | 'y' | 'width' | 'height' | 'below' | 'kind' | 'reply' | 'prompt'>;
const MIN_WIDTH = 420, MAX_WIDTH = 720, DEFAULT_WIDTH = 560;
/** Room a first reply needs under a card before it is put beside the selection instead. */
const ROOM = 160;

/**
 * A thread is one stack: a card, the replies hanging under it, and the replies under those. Returns every card in
 * the stack that holds `id`, top first.
 */
export function threadOf<T extends Item>(cards: T[], id: string): T[] {
    const byId = new Map(cards.map(c => [c.id, c]));
    let root = byId.get(id);
    if (!root) return [];
    for (const seen = new Set([root.id]); root.below && byId.has(root.below) && !seen.has(root.below); seen.add(root.id))
        root = byId.get(root.below)!;
    const thread = [root], seen = new Set([root.id]);
    for (const card of thread)
        for (const next of cards)
            if (next.below === card.id && !seen.has(next.id)) { seen.add(next.id); thread.push(next); }
    return thread.sort((a, b) => a.y - b.y);
}

export type ReplySpot = {
    x: number; y: number; width: number;
    /** The card the reply hangs under. Unset when the reply starts its own stack beside the selection. */
    below?: string;
    /** The canvas agent that wrote the thread so far; a follow-up goes back to it. */
    agentId?: string;
    /** Every card of the thread the selection belongs to, so a follow-up carries the conversation. */
    thread: string[];
};

/**
 * Where the reply to an ask lands. Asking about one card, or about a thread, continues the stack under it, so a
 * conversation reads top to bottom in one column. Anything else gets a reply under the selection, or beside it
 * when that space is taken.
 */
export function replySpot(cards: Item[], focus: string[]): ReplySpot | null {
    const ids = new Set(focus), group = cards.filter(c => ids.has(c.id) && !c.prompt);
    if (!group.length) return null;
    const solid = cards.filter(c => c.kind !== 'section');
    const thread = threadOf(cards, group[0].id), members = new Set(thread.map(c => c.id));
    const single = group.every(c => members.has(c.id)) && group[0].kind !== 'section';
    const clear = (rect: Rect, own: Set<string>) => !solid.some(c => !own.has(c.id) && overlaps(rect, c, GAP / 2));
    if (single) {
        const tail = thread.at(-1)!;
        const width = tail.reply ? tail.width : Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, tail.width));
        const at = { x: tail.x, y: tail.y + tail.height + GAP };
        const agentId = thread.findLast(c => c.reply?.agentId)?.reply?.agentId;
        if (tail.reply || clear({ ...at, width, height: ROOM }, members))
            return { ...at, width, below: tail.id, agentId, thread: [...members] };
        const box = bounds(thread, [...members])!;
        return { ...placement(solid, box, width, 'right', ROOM), width, agentId, thread: [...members] };
    }
    const box = bounds(group, group.map(c => c.id))!, own = new Set(group.map(c => c.id));
    const under = { x: box.x, y: box.y + box.height + GAP, width: DEFAULT_WIDTH, height: ROOM };
    const at = clear(under, own) ? under : placement(solid, box, DEFAULT_WIDTH, 'right', ROOM);
    return { x: at.x, y: at.y, width: DEFAULT_WIDTH, thread: [] };
}
