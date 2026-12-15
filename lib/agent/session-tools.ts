import "server-only";
import { chiefTools } from "@/lib/workers/tools";
import { boardTools, canvasTools } from "@/lib/board/tools";
import { routeReportTool, topChiefTools } from "@/lib/home/tools";
import { notificationTools } from "@/lib/notifications/tools";
import { memoryTools } from "@/lib/memory/tools";
import { tasksTools } from "@/lib/tasks/tools";
import { vaultTools } from "@/lib/vault/tools";
import type { z } from "zod";
import { vaultReadRecorder } from "./options";
import { emit, type LiveSession } from "./session-registry";

export type SessionTool = {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  handler: (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;
};

/**
 * Thunk's own tools for a session on a runtime without the Agent SDK's in-process MCP server
 * (Codex dynamic tools, OpenCode over MCP). One list so the runtimes cannot drift.
 */
export function sessionTools(live: LiveSession): SessionTool[] {
  const { project, workspace } = live.ctx;
  const ids = { projectId: project.id, workspaceId: workspace.id, sessionId: live.id };
  return [
    ...boardTools(live, emit),
    ...canvasTools(live),
    ...chiefTools(live),
    ...routeReportTool(live),
    ...topChiefTools(live),
    ...notificationTools(ids, live),
    ...memoryTools({ ...ids, origin: live.meta.origin }),
    ...tasksTools({ ...ids, routine: live.meta.origin?.kind === "routine", projectScope: workspace.visibility === "project" || workspace.slug === "main" }, live),
    ...vaultTools({ projectId: project.id, onRead: vaultReadRecorder(live.id) }),
  ] as SessionTool[];
}
