import { z } from 'zod';
import { handle, parseBody } from '@/lib/api/http';
import { boardFor } from '@/lib/board/service';
import { manage } from '@/lib/board/sharing';

type Context = { params: Promise<{ id: string; boardId: string }> };
export const GET = handle(async (_: Request, ctx: Context) => {
    const { id, boardId } = await ctx.params;
    await boardFor(id, boardId);
    return Response.json(await manage(id, boardId));
});
export const POST = handle(async (req: Request, ctx: Context) => {
    const { id, boardId } = await ctx.params;
    await boardFor(id, boardId);
    const { login } = await parseBody(req, z.object({ login: z.string().trim().toLowerCase().regex(/^[^\s@]+@[^\s@]+$/).max(254).nullable() }));
    return Response.json(await manage(id, boardId, login));
});
