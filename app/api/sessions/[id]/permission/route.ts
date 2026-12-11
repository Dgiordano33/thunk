import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { emit, listLiveSessions, resolvePending, type LiveSession, type PendingRequest } from "@/lib/agent";
import { matchesReadFolder, readFolderTarget } from "@/lib/agent/read-folders";
import { handle, HttpError, parseBody, requireLive } from "@/lib/api/http";
import { approveReadFolder, listApprovedReadFolders } from "@/lib/db/repo/projects";

const Body = z.object({
  requestId: z.string(),
  decision: z.enum(["allow", "allow_always", "allow_read_folder", "deny"]),
  readFolder: z.string().optional(),
  message: z.string().optional(),
  updatedInput: z.record(z.string(), z.unknown()).optional(),
});

function allowRead(live: LiveSession, requestId: string, pending: PendingRequest, file: string) {
  if (live.pending.get(requestId) !== pending) return;
  resolvePending(live, requestId, { behavior: "allow", updatedInput: { ...pending.input, file_path: file } });
  emit(live, { type: "permission_resolved", requestId, decision: "allow" });
}

export const POST = handle(async (req: Request, ctx: RouteContext<"/api/sessions/[id]/permission">) => {
  const { id } = await ctx.params;
  const live = requireLive(id);
  const body = await parseBody(req, Body);
  const pending = live.pending.get(body.requestId);
  if (!pending || pending.kind !== "permission") throw new HttpError(404, "No such pending permission request");

  if (body.decision === "allow_read_folder") {
    const folder = pending.readFolder;
    if (pending.toolName !== "Read" || !folder || body.readFolder !== folder || body.updatedInput !== undefined) {
      throw new HttpError(400, "This request cannot approve a read folder");
    }
    const target = await readFolderTarget(pending.input);
    if (target?.folder !== folder || live.pending.get(body.requestId) !== pending) {
      throw new HttpError(409, "This read request changed. Review the current request before approving.");
    }
    const projectId = live.meta.projectId;
    if (!await approveReadFolder(projectId, folder)) throw new HttpError(404, "Project not found");
    allowRead(live, body.requestId, pending, target.file);

    // The same approval covers matching Reads already waiting in other project sessions.
    const matches = await Promise.all(listLiveSessions().filter((session) => session.meta.projectId === projectId)
      .flatMap((session) => [...session.pending].filter(([, request]) => request.kind === "permission" && request.toolName === "Read" && request.readFolder)
        .map(async ([id, request]) => ({ session, id, request, target: await readFolderTarget(request.input) }))));
    if (matches.length && (await listApprovedReadFolders(projectId).catch(() => undefined))?.includes(folder)) {
      for (const match of matches) {
        if (match.target && matchesReadFolder(folder, match.target)) allowRead(match.session, match.id, match.request, match.target.file);
      }
    }
    return Response.json({ ok: true });
  }

  if (body.decision === "deny") {
    resolvePending(live, body.requestId, {
      behavior: "deny",
      message: body.message?.trim()
        ? `The user denied this tool call and said: ${body.message.trim()}`
        : "The user denied this tool call.",
    });
  } else {
    resolvePending(live, body.requestId, {
      behavior: "allow",
      updatedInput: body.updatedInput ?? pending.input,
      // "Allow for this session": scope every suggestion to the session so nothing is written
      // to the user's or workspace's settings files.
      updatedPermissions:
        body.decision === "allow_always"
          ? (pending.suggestions as PermissionUpdate[] | undefined)?.map((s) => ({ ...s, destination: "session" }))
          : undefined,
    });
  }
  emit(live, {
    type: "permission_resolved",
    requestId: body.requestId,
    decision: body.decision === "deny" ? "deny" : "allow",
  });
  return Response.json({ ok: true });
});
