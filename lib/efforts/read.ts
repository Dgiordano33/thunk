import "server-only";
import { stat } from "node:fs/promises";
import { listDocumentsForSessions } from "@/lib/db/repo/documents";
import { listAllWorkspaces } from "@/lib/db/repo/workspaces";
import { getTask } from "@/lib/db/repo/tasks";
import { latestWorkerReport } from "@/lib/db/repo/worker-reports";
import { racesForTask, relayTaskIds } from "@/lib/db/repo/worker-state";
import { db } from "@/lib/db/server";
import type { HistoryRow } from "./history";

type Worker = {
  id: string;
  workspaceId: string;
  taskId?: string;
  relayId?: string;
};
type Task = {
  id: string;
  title: string;
  status: string;
  sessionId: string | null;
  workspaceId: string | null;
};

/** Read an Effort in batches. Never expand the shared chief session into
 * documents, since it may also be answering unrelated requests. */
export async function readWork(rows: HistoryRow[]) {
  if (!rows.length) return [];
  const client = db();
  const relayIds = rows.filter((r) => !r.noteDispatch).map((r) => r.id);
  const byRequest = new Map(
    rows.map((r) => [
      r.id,
      new Set([...(r.taskIds ?? []), ...(r.task_id ? [r.task_id] : [])]),
    ]),
  );
  const links = client
    ? await client.query<{ relay_id: string; task_id: string }>(
        "select distinct relay_id,task_id from relay_tasks where relay_id=any($1)",
        [relayIds],
      )
    : (
        await Promise.all(
          relayIds.map(async (id) =>
            (await relayTaskIds(id)).map((task_id) => ({
              relay_id: id,
              task_id,
            })),
          ),
        )
      ).flat();
  for (const link of links) byRequest.get(link.relay_id)?.add(link.task_id);
  const taskIds = [
    ...new Set([...byRequest.values()].flatMap((set) => [...set])),
  ];
  const tasks = client
    ? await client.query<Task>(
        'select id,title,status,session_id as "sessionId",workspace_id as "workspaceId" from tasks where id=any($1)',
        [taskIds],
      )
    : await Promise.all(taskIds.map(getTask));
  const workers = client
    ? await client.query<Worker>(
        `
    select id,workspace_id as "workspaceId",origin->>'taskId' as "taskId",origin->>'relayId' as "relayId"
    from sessions where origin->>'kind'='worker' and
      (origin->>'relayId'=any($1::text[]) or origin->>'taskId'=any($2::text[]))`,
        [relayIds, taskIds],
      )
    : [];
  const races = client
    ? await client.query<{
        taskId: string;
        entries: { sessionId: string; workspaceId: string }[];
      }>(
        'select task_id as "taskId",entries from worker_races where task_id=any($1)',
        [taskIds],
      )
    : (await Promise.all(taskIds.map(racesForTask))).flat();
  const groups = rows.map((row) => {
    const ids = byRequest.get(row.id)!;
    const sessions = new Map<string, string>();
    const items = [...ids].map((id) => {
      const task = tasks.find((t) => t?.id === id);
      if (
        task?.sessionId &&
        task.workspaceId &&
        (row.task_id || task.sessionId !== row.session_id)
      )
        sessions.set(task.sessionId, task.workspaceId);
      return {
        id,
        title: task?.title ?? "Task unavailable",
        status: task?.status,
        href: task ? "/tasks?taskId=" + id : null,
      };
    });
    for (const race of races)
      if (ids.has(race.taskId))
        for (const entry of race.entries)
          sessions.set(entry.sessionId, entry.workspaceId);
    for (const worker of workers) {
      if (
        worker.relayId === row.id ||
        (worker.taskId &&
          ids.has(worker.taskId) &&
          (!worker.relayId || row.noteDispatch))
      )
        sessions.set(worker.id, worker.workspaceId);
      else if (worker.relayId && worker.relayId !== row.id && !row.noteDispatch)
        sessions.delete(worker.id);
    }
    return { id: row.id, tasks: items, sessions };
  });
  const sessionIds = [
    ...new Set(groups.flatMap((g) => [...g.sessions.keys()])),
  ];
  const [spaces, docs, reports] = await Promise.all([
    sessionIds.length ? listAllWorkspaces() : [],
    listDocumentsForSessions(sessionIds),
    client
      ? client.query<{ sessionId: string; content: string }>(
          'select distinct on (session_id) session_id as "sessionId",content from worker_reports where session_id=any($1) order by session_id,seq desc',
          [sessionIds],
        )
      : Promise.all(sessionIds.map(latestWorkerReport)),
  ]);
  const used = new Set(groups.flatMap((g) => [...g.sessions.values()]));
  const unavailable = new Set<string>();
  await Promise.all(
    spaces
      .filter((space) => used.has(space.id))
      .map(async (space) => {
        for (const repo of space.repos) {
          if (
            repo.worktreePath &&
            !(await stat(repo.worktreePath).then(
              (info) => info.isDirectory(),
              () => false,
            ))
          ) {
            unavailable.add(space.id);
            break;
          }
        }
      }),
  );
  const superseded = new Set(docs.map((d) => d.parentDocumentId));
  return groups.map(({ id, tasks, sessions }) => ({
    id,
    tasks,
    documents: docs
      .filter((d) => sessions.has(d.sessionId) && !superseded.has(d.id))
      .map((d) => ({
        label:
          d.markdown
            .trim()
            .split("\n")[0]
            .replace(/^#+\s*/, "")
            .slice(0, 120) || "Untitled document",
        href: `/w/${sessions.get(d.sessionId)}/s/${d.sessionId}#doc-${d.id}`,
      })),
    workers: [...sessions].map(([id, workspaceId]) => {
      const space = spaces.find((w) => w.id === workspaceId);
      return {
        id,
        workspaceId,
        name: space?.name,
        branch: space?.branch,
        checkoutUnavailable: unavailable.has(workspaceId),
        archived: space?.status === "archived",
        report: reports.find((r) => r?.sessionId === id)?.content,
      };
    }),
  }));
}
export type Work = Awaited<ReturnType<typeof readWork>>[number];
