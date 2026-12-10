import { handle } from "@/lib/api/http";
import { listLiveSessions } from "@/lib/agent/session-registry";
import { runtimeActivity } from "@/lib/projects/runtime";
import { routinesState } from "@/lib/routines/state";
import { summarizeActivity } from "@/lib/server/activity";
import { boardHasBackgroundTasks } from "@/lib/board/presence";

export const dynamic = "force-dynamic";

/** Whether a restart would cut off work. `thunk autoupdate` waits for `busy: false` (docs/server.md). */
export const GET = handle(async () => {
  const { processes, locks } = runtimeActivity();
  return Response.json(summarizeActivity({
    sessions: listLiveSessions().map(({ id, meta }) => ({
      status: meta.status,
      background: meta.origin?.kind === "board" &&
        boardHasBackgroundTasks({ projectId: meta.projectId, boardId: meta.origin.boardId ?? "main" }, id),
    })),
    routineRuns: routinesState.active.size,
    processes,
    workspaceLocks: locks,
  }));
});
