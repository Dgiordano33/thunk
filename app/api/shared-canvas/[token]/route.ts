import { authorize, changes, sharingLock } from '@/lib/board/sharing';
import { boardFor } from '@/lib/board/service';
import { applyShared, roster, sharedInput, sharedSnapshot, type SharedSnapshot } from '@/lib/board/shared-board';
import { writes } from '@/lib/board/shared-state';
import { assetBytes, readCard } from '@/lib/board/store';
import { HttpError } from '@/lib/api/errors';
type Context = { params: Promise<{ token: string }> };
function failure(error: unknown) {
    return Response.json({ error: error instanceof HttpError ? error.message : 'Canvas request failed' }, { status: error instanceof HttpError ? error.status : 500 });
}
export async function POST(req: Request, ctx: Context) {
    try {
        const { token } = await ctx.params;
        const body = sharedInput.safeParse(await req.json().catch(() => null));
        if (!body.success) throw new HttpError(400, 'Invalid canvas operation');
        return await sharingLock(async () => {
            const grant = await authorize(req.headers, token);
            const { dir } = await boardFor(grant.projectId, grant.boardId);
            return Response.json(await applyShared(dir, grant, body.data));
        });
    } catch (error) { return failure(error); }
}
export async function GET(req: Request, ctx: Context) {
    try {
        const { token } = await ctx.params;
        return await sharingLock(async () => {
            const grant = await authorize(req.headers, token);
            const { dir } = await boardFor(grant.projectId, grant.boardId);
            const image = new URL(req.url).searchParams.get('image');
            if (image) {
                const card = await readCard(dir, image);
                const mime = card.asset?.match(/^[a-zA-Z0-9_-]+\.(png|jpg|gif|webp|svg)$/)?.[1];
                const imageTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
                if (card.kind !== 'image' || !mime) throw new HttpError(404, 'Image missing');
                return new Response(new Uint8Array(await assetBytes(dir, card)), { headers: { 'Content-Type': imageTypes[mime], 'Content-Security-Policy': "sandbox; default-src 'none'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
            }
            let close: (notify?: boolean) => void = () => {};
            const stream = new ReadableStream({
                start(controller) {
                    const encoder = new TextEncoder();
                    let previous: SharedSnapshot | undefined;
                    let closed = false, pending = false, dirty = false;
                    const send = (event: string, value: unknown) => {
                        if (!closed) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`));
                    };
                    const people = () => send('people', roster(dir));
                    const refresh = () => {
                        if (closed) return;
                        if (pending) { dirty = true; return; }
                        pending = true;
                        void sharedSnapshot(dir).then(state => {
                            if (previous?.rev === state.rev) return;
                            if (previous && state.rev === previous.rev + 1) {
                                const oldCards = new Map(previous.cards.map(card => [card.id, card.rev]));
                                const ids = new Set(state.cards.map(card => card.id));
                                send('change', { ...state, base: previous.rev,
                                    cards: state.cards.filter(card => oldCards.get(card.id) !== card.rev),
                                    deleted: previous.cards.filter(card => !ids.has(card.id)).map(card => card.id) });
                            } else send('board', state);
                            previous = state;
                        }).catch(() => close()).finally(() => {
                            pending = false;
                            if (dirty) { dirty = false; refresh(); }
                        });
                    };
                    const timer = setInterval(people, 5000);
                    const abort = () => close();
                    close = (notify = true) => {
                        if (closed) return;
                        if (notify) send('ended', {});
                        closed = true;
                        clearInterval(timer); writes.off(dir, refresh); writes.off(dir + ':people', people);
                        changes.off(token, close); req.signal.removeEventListener('abort', abort);
                        if (notify) controller.close();
                    };
                    writes.on(dir, refresh); writes.on(dir + ':people', people); changes.on(token, close);
                    req.signal.addEventListener('abort', abort);
                    if (req.signal.aborted) close(); else { refresh(); people(); }
                },
                cancel() { close(false); },
            });
            return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
        });
    } catch (error) { return failure(error); }
}
