import "server-only";
import { OPEN_TASK_STATUSES, type Task } from "./types";
import { contextKey, REASONS, type ContextItemDraft, type PromptPart } from "@/lib/context/types";

/** The text a task's change is judged by. */
export const taskSource = (t: Pick<Task, "title" | "status" | "body">) => `${t.title}\n${t.status}\n${t.body ?? ""}`;

/** Index rows per task section; claimed and in-progress tasks come first, the rest are a tasks_list call away. */
export const TASK_INDEX_LIMIT = 40;

export function tasksPrompt(all: Task[], { exclude }: { exclude?: Set<string> } = {}): PromptPart {
  const kept = all.filter((t) => !exclude?.has(contextKey("task", t.id)));
  const items: ContextItemDraft[] = [];
  const lines = [
    "# Thunk tasks",
    "Use tasks_list to refresh tasks, tasks_create to record work, tasks_update to change or claim a task (claim: true), and tasks_complete when done. IDs accept a full UUID or an unambiguous prefix. Tools are scoped to this project; claims are limited to project tasks and this workspace.",
    "When the user asks you to do something that will take more than this turn, or you discover follow-up work, create a task; claim tasks you start; complete them when done.",
    "Current open workspace and project tasks (captured at session start; use tasks_list for current state):",
  ];
  for (const [label, tasks] of [
    ["Workspace tasks", kept.filter((t) => t.workspaceId !== null)],
    ["Project tasks", kept.filter((t) => t.workspaceId === null)],
  ] as const) {
    const open = tasks.filter((t) => OPEN_TASK_STATUSES.some((s) => s === t.status));
    // Stable sort: claimed tasks first, keeping board order within each group.
    const ordered = [...open.filter((t) => t.sessionId), ...open.filter((t) => !t.sessionId)];
    const current = ordered.slice(0, TASK_INDEX_LIMIT);
    const rows = current.map((t) =>
      `- ${t.id.slice(0, 8)} · ${t.status} · ${t.external ? `${t.external.key} ` : ""}${t.title.replace(/\s+/g, " ")} · owner: ${t.sessionId ?? "unclaimed"}`);
    current.forEach((t, i) => items.push({ kind: "task", refId: t.id, title: t.title, mode: "index", chars: rows[i].length, source: taskSource(t) }));
    lines.push("", `## ${label}`, ...rows);
    if (!current.length) lines.push("- (none)");
    for (const t of ordered.slice(TASK_INDEX_LIMIT)) items.push({ kind: "task", refId: t.id, title: t.title, mode: "omitted", chars: 0, reason: REASONS.notListedFirst(TASK_INDEX_LIMIT), source: taskSource(t) });
    const hidden = ordered.length - current.length;
    if (hidden) lines.push(`- …and ${hidden} more open task${hidden === 1 ? "" : "s"}; use tasks_list to see them.`);
  }
  return { text: lines.join("\n"), items };
}
