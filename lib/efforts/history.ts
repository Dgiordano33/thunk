import "server-only";
import { listCaptures } from "@/lib/db/repo/captures";
import { listRoutes } from "@/lib/db/repo/routes";
import { notePlans } from "@/lib/db/repo/delegation-plans";
import { getProjectByKey } from "@/lib/db/repo/projects";
import { HOME_DATA_KEY } from "@/lib/home/constants";
import { listNotifications } from "@/lib/db/repo/notifications";
import type { Capture } from "@/lib/capture/types";
import type { Output } from "./types";

export type HistoryRow = Capture & {
  noteDispatch?: string;
  taskIds?: string[];
  decisions?: Output[];
};

// Note approvals keep their own lifecycle. These are read-only projections,
// never sent to the capture reconciler or counted against the open limit.
export async function history(): Promise<HistoryRow[]> {
  const [rows, routes, plans, notifications] = await Promise.all([
    listCaptures(true),
    listRoutes(),
    notePlans(),
    listNotifications({ limit: 500 }),
  ]);
  const home = routes.length ? await getProjectByKey(HOME_DATA_KEY) : null;
  const base = {
    task_id: null,
    session_id: null,
    workspace_id: null,
    assumptions: [],
    next_step: null,
    diff_stat: null,
    cost_usd: 0,
    error: null,
    mode: null,
  };
  const note = (project: string, id: string) => ({
    label: "Source note",
    href: "/notes?scope=p:" + project + "&note=" + encodeURIComponent(id),
  });
  const result: HistoryRow[] = rows.map((r) => ({
    ...r,
    effort_context: null,
    decisions: notifications
      .filter(
        (n) =>
          n.urgency === "action" &&
          n.kind !== "capture_ready" &&
          n.requestKey === "capture:" + r.id,
      )
      .map((n) => ({ label: n.title, href: n.href })),
  }));
  for (const r of routes) {
    result.push({
      ...base,
      id: "route-" + r.ref,
      project_id: r.projectId,
      title: r.title,
      text: r.brief,
      summary: r.summary,
      noteDispatch: "Routed request · " + r.status,
      status:
        r.status === "routed"
          ? "working"
          : r.status === "done"
            ? "ready"
            : "failed",
      created_at: r.createdAt,
      updated_at: r.updatedAt,
      outputs: [
        ...(r.noteId && home ? [note(home.id, r.noteId)] : []),
        ...(r.workspaceId
          ? [{ label: "Target workspace", href: "/w/" + r.workspaceId }]
          : []),
      ],
    });
  }
  for (const p of plans) {
    result.push({
      ...base,
      id: "plan-" + p.id,
      project_id: p.projectId,
      title: p.summary,
      text: p.tasks.map((t) => t.title + "\n" + t.brief).join("\n\n"),
      summary: p.note,
      noteDispatch: "Delegation plan · " + p.status,
      status:
        p.status === "approved"
          ? "kept"
          : p.status === "pending"
            ? "queued"
            : "discarded",
      decisions:
        p.status === "pending"
          ? [{ label: "Review delegation plan", href: "/inbox" }]
          : [],
      taskIds: Object.values(p.taskIds),
      created_at: p.createdAt,
      updated_at: p.decidedAt ?? p.createdAt,
      outputs: [
        note(p.projectId, p.noteId!),
        ...(p.status === "pending"
          ? [{ label: "Review in Inbox", href: "/inbox" }]
          : []),
      ],
    });
  }
  return result.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
