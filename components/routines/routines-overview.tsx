"use client";

import { FloatingWindow, WindowControls, useWindowHandle } from "@/components/world/floating-window";

import { useIsDesktop } from "@/components/mobile/viewport";
import { projectSectionPath } from "@/lib/routes";

import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { relativeTime } from "@/components/session/labels";
import { CivPanel } from "@/components/world/civ-panel";
import { EmptyMark } from "@/components/space/orbit-mark";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/client/api";
import type { RoutineSummary } from "@/lib/routines/types";
import { cn } from "@/lib/utils";
import { RunNowButton } from "./routine-list";
import { RunStatusBadge, triggerSummary, untilTime, useRoutines } from "./shared";
import { usePaths } from "@/components/layout/paths-context";
import { toast } from "sonner";

/** Every project's routines in one table, refreshed every few seconds. */
export function RoutinesOverview({
  initial,
  workspaceLabels,
  firstProjectId,
}: {
  initial: RoutineSummary[];
  workspaceLabels: Record<string, string>;
  firstProjectId: string | null;
}) {
  const desktop = useIsDesktop();
  const { routines, refresh } = useRoutines(undefined, initial);
  const paths = usePaths();
  const handle = useWindowHandle();
  const list = routines ?? [];

  const empty = list.length === 0 && (
    <RoutinesEmpty newRoutineHref={firstProjectId ? projectSectionPath(paths.project(firstProjectId), "workshop", { routine: "new" }) : null} />
  );

  if (!desktop) {
    return (
      <main className="h-dvh overflow-auto px-4 pt-[calc(5rem+env(safe-area-inset-top))] pb-[calc(6rem+env(safe-area-inset-bottom))]">
        <h1 className="mb-4 text-xl">Routines</h1>
        {empty || list.map((r) => (
          <article key={r.id} className="mb-3 rounded-lg border bg-background p-4">
            <Link className="block py-2 font-medium" href={projectSectionPath(paths.project(r.projectId), "workshop", { routine: r.id })}>{r.name}</Link>
            <p>{r.projectName}</p>
            <p className="my-2 text-sm">{triggerSummary(r)}</p>
            <p className="text-sm">Next: {r.enabled && r.nextRunAt ? untilTime(r.nextRunAt) : "—"}</p>
            <div className="mt-3 flex gap-4">
              <RunNowButton routine={r} onStarted={() => void refresh()} />
              <EnabledToggle routine={r} onChange={() => void refresh()} />
            </div>
          </article>
        ))}
      </main>
    );
  }

  const head = "text-muted-foreground px-3 py-2 text-left text-[11px] font-medium";
  return (
    <FloatingWindow className="absolute inset-x-4 top-20 z-10 flex flex-col justify-center" style={{ bottom: process.env.NODE_ENV === "development" ? "4.5rem" : "1rem" }}>
      <CivPanel className="w-full min-h-0 flex-1" bodyClassName="flex h-full min-h-0 flex-col">
        <header {...handle} className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <h1 className="text-lg leading-tight font-medium">Routines</h1>
            {list.length > 0 && (
              <p className="text-muted-foreground text-xs">
                {list.length} {list.length === 1 ? "routine" : "routines"} · {list.filter((r) => r.enabled).length} active
              </p>
            )}
          </div>
          {list.length > 0 && <p className="text-muted-foreground hidden text-[11px] sm:block">Routines fire only while Thunk is running.</p>}
          <WindowControls />
        </header>
        <div className="min-h-0 flex-1 overflow-auto">
          {empty ? <div className="p-4">{empty}</div> : (
            <table className="w-full text-xs">
              <thead className="bg-popover sticky top-0 border-b">
                <tr>
                  <th className={head}>Name</th>
                  <th className={head}>Project</th>
                  <th className={head}>Runs in</th>
                  <th className={head}>Trigger</th>
                  <th className={head}>Last run</th>
                  <th className={head}>Next run</th>
                  <th className={cn(head, "text-right")}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const run = r.activeRun ?? r.lastRun;
                  return (
                    <tr key={r.id} className={cn("hover:bg-muted/50 border-b last:border-b-0", !r.enabled && "opacity-70")}>
                      <td className="max-w-56 px-3 py-2">
                        <Link href={projectSectionPath(paths.project(r.projectId), "workshop", { routine: r.id })} className="block truncate font-medium hover:underline">
                          {r.name}
                        </Link>
                      </td>
                      <td className="px-3 py-2">
                        <Link href={paths.project(r.projectId)} className="text-muted-foreground hover:underline">
                          {r.projectName}
                        </Link>
                      </td>
                      <td className="text-muted-foreground px-3 py-2">
                        {r.targetKind === "ephemeral" ? "Fresh worktree" : (r.targetWorkspaceId && workspaceLabels[r.targetWorkspaceId]) || "Workspace"}
                      </td>
                      <td className="text-muted-foreground max-w-56 truncate px-3 py-2">{triggerSummary(r)}</td>
                      <td className="px-3 py-2">
                        {run ? (
                          <span className="flex items-center gap-2">
                            <RunStatusBadge run={run} />
                            <span className="text-muted-foreground">{relativeTime(run.createdAt)}</span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Never</span>
                        )}
                      </td>
                      <td className="text-muted-foreground px-3 py-2 tabular-nums" title={r.nextRunAt ?? undefined}>
                        {r.enabled && r.nextRunAt ? untilTime(r.nextRunAt) : "—"}
                      </td>
                      <td className="px-3 py-2">
                        <span className="flex items-center justify-end gap-2">
                          <RunNowButton routine={r} onStarted={() => void refresh()} />
                          <EnabledToggle routine={r} onChange={() => void refresh()} />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </CivPanel>
    </FloatingWindow>
  );
}

function RoutinesEmpty({ newRoutineHref }: { newRoutineHref: string | null }) {
  return (
    <section className="@container rounded-lg border bg-muted/25">
      <div className="grid items-center gap-3 p-4 @sm:grid-cols-[auto_minmax(0,1fr)] @xl:grid-cols-[auto_minmax(0,1fr)_auto] @xl:gap-4">
        <EmptyMark name="hourglass" pixelClassName="size-5 text-muted-foreground @sm:mx-2" />
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">No routines yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Run agents on a schedule, in response to events, or on demand.
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {newRoutineHref ? "Routines fire only while Thunk is running." : "Add a project to set up your first routine."}
          </p>
        </div>
        <Button asChild size="lg" className="justify-self-start @sm:col-start-2 @xl:col-start-3">
          <Link href={newRoutineHref ?? "/projects"}>
            <PlusIcon aria-hidden="true" />
            {newRoutineHref ? "New routine" : "Add a project"}
          </Link>
        </Button>
      </div>
    </section>
  );
}

function EnabledToggle({ routine, onChange }: { routine: RoutineSummary; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={routine.enabled}
      aria-label={`${routine.enabled ? "Disable" : "Enable"} ${routine.name}`}
      title={routine.enabled ? "Enabled" : "Disabled"}
      onClick={async () => {
        try {
          await api.updateRoutine(routine.id, { enabled: !routine.enabled });
          onChange();
        } catch (err) {
          toast.error((err as Error).message);
        }
      }}
      className={cn(
        "focus-visible:ring-ring relative h-4 w-7 shrink-0 rounded-full transition-colors outline-none focus-visible:ring-2",
        routine.enabled ? "bg-emerald-500" : "bg-muted-foreground/30",
      )}
    >
      <span className={cn("absolute top-0.5 left-0.5 size-3 rounded-full bg-white shadow transition-transform", routine.enabled && "translate-x-3")} />
    </button>
  );
}
