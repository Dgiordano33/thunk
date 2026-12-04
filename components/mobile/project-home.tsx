"use client";
import Link from "next/link";
import { ChiefPanel } from "@/components/project/chief-panel";
import { NewWorkspaceButton } from "@/components/project/new-workspace-button";
import { WorkspaceMenu } from "@/components/workspace/workspace-menu";
import { workspaceLabel } from "@/components/session/labels";
import type { Project, WorkspaceSummary } from "@/lib/projects/types";
import { newChatPath, projectSectionPath } from "@/lib/routes";
import { useAmbient } from "@/lib/store/ambient-store";

export function ProjectHome({ project, workspaces, closeHref, counts }: {
  project: Project;
  workspaces: WorkspaceSummary[];
  closeHref: string;
  counts: Record<string, number | undefined>;
}) {
  const sessions = useAmbient(s => s.sessions);
  return (
    <main className="h-dvh overflow-y-auto px-4 pt-[calc(5rem+env(safe-area-inset-top))] pb-[calc(6rem+env(safe-area-inset-bottom))]">
      <h1 className="mb-4 break-words text-xl">{project.name}</h1>
      <section className="mb-4 rounded-lg border p-4"><ChiefPanel projectId={project.id} /></section>
      <Link href={newChatPath(project)} className="mb-3 block rounded-md border px-4 py-2 text-sm">New chat</Link>
      <NewWorkspaceButton projectId={project.id} projectSlug={project.slug} projectName={project.name} repos={project.repos} />
      <h2 className="my-4 font-medium">Workspaces</h2>
      <div className="space-y-3">
        {workspaces.map(w => {
          const activity = sessions.filter(s => s.workspaceId === w.id);
          const waiting = activity.some(s => s.pending > 0);
          const running = activity.some(s => s.status === "running");
          return (
            <div className="flex items-start gap-2 rounded-lg border bg-background p-4" key={w.id}>
              <Link className="min-w-0 flex-1" href={`${closeHref}?ws=${w.id}`}>
                <strong>{workspaceLabel(w)}</strong>
                <p className="break-words text-sm">{[w.branch, `${w.sessionCount} ${Number(w.sessionCount) === 1 ? "session" : "sessions"}`].filter(Boolean).join(" · ")}</p>
                <p className="mt-1 text-sm"><span className={waiting ? "text-amber-600" : running ? "text-emerald-600" : "text-muted-foreground"}>●</span> {waiting ? "Waiting" : running ? "Running" : "Idle"}</p>
              </Link>
              <WorkspaceMenu project={project} workspace={w} label={workspaceLabel(w)} className="min-h-11 min-w-11" />
            </div>
          );
        })}
      </div>
      <div className="mt-4 divide-y">
        {([['library', 'Notes'], ['tasks', 'Tasks'], ['workshop', 'Routines'], ['vault', 'Vault'], ['center', 'Overview and settings']] as const).map(([key, label]) => (
          <Link key={key} className="block py-4" href={projectSectionPath(closeHref, key)}>{label} {counts[key] ?? ""} →</Link>
        ))}
        <p className="py-4 text-muted-foreground">Canvas · Desktop only</p>
      </div>
    </main>
  );
}
