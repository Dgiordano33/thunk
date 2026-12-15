import "server-only";
import type { LiveSession } from "@/lib/agent/session-registry";
import type { Output } from "@/lib/efforts/types";
import { relayIdFor } from "./request";

/** Capture attribution before awaiting a tool. A later message may belong to
 * another Relay. Ambiguous batches deliberately produce no link. */
export function outputRecorder(live: Pick<LiveSession, "meta" | "events">) {
  const id = relayIdFor(live.meta.origin, live.events);
  return async (outputs: Output[]) => {
    if (!id || !outputs.length) return;
    try {
      const { withFileLock } = await import("@/lib/notes/file-write");
      const { getCapture, saveCapture } =
        await import("@/lib/db/repo/captures");
      await withFileLock("capture:" + id, async () => {
        const row = await getCapture(id);
        if (!row || row.project_id !== live.meta.projectId) return;
        const merged = new Map(
          [...(row.outputs ?? []), ...outputs].map((o) => [o.href, o]),
        );
        await saveCapture({ ...row, outputs: [...merged.values()] });
      });
    } catch (error) {
      // Never retry a successful write just because its shortcut failed.
      console.error("[thunk] Could not record Relay output", error);
    }
  };
}
