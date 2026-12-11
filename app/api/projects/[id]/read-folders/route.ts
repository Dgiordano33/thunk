import { z } from "zod";
import { handle, HttpError, parseBody } from "@/lib/api/http";
import { getProject, listApprovedReadFolders, revokeReadFolder } from "@/lib/db/repo/projects";

async function projectId(ctx: RouteContext<"/api/projects/[id]/read-folders">) {
  const { id } = await ctx.params;
  if (!await getProject(id)) throw new HttpError(404, "Project not found");
  return id;
}

export const GET = handle(async (_req: Request, ctx: RouteContext<"/api/projects/[id]/read-folders">) =>
  Response.json({ folders: await listApprovedReadFolders(await projectId(ctx)) }));

const Body = z.object({ folder: z.string().min(1) });
export const DELETE = handle(async (req: Request, ctx: RouteContext<"/api/projects/[id]/read-folders">) => {
  const { folder } = await parseBody(req, Body);
  return Response.json({ folders: await revokeReadFolder(await projectId(ctx), folder) });
});
