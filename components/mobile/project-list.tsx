"use client";
import { ArchivedProjects, type ArchivedProject } from "@/components/project/archived-projects";
import { ProjectMenu } from "@/components/project/project-menu";
import { Checklist } from "@/components/onboarding/checklist";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { SidebarProject } from "@/components/layout/app-sidebar";
import { useTaskCounts } from "@/components/tasks/use-tasks";
import { api } from "@/lib/client/api";
import { projectPath } from "@/lib/routes";
import { AddProjectForm } from "@/components/home/add-project-form";
import { useAmbient } from "@/lib/store/ambient-store";
import { useNotesFeed } from "@/lib/store/notes-store";

export function ProjectList({ projects, archived }: { projects: SidebarProject[]; archived: ArchivedProject[] }) {
  const sessions = useAmbient(s => s.sessions);
  const tasks = useTaskCounts();
  const rev = useNotesFeed(s => s.rev);
  const [notes, setNotes] = useState<Record<string, number>>({});
  useEffect(() => {
    let active = true;
    api.noteCounts().then(r => { if (active) setNotes(r.counts); }).catch(() => {});
    return () => { active = false; };
  }, [rev]);
  return <main className="h-dvh overflow-y-auto px-4 pt-[calc(5rem+env(safe-area-inset-top))] pb-[calc(6rem+env(safe-area-inset-bottom))]">
    <Checklist projects={projects} />
    {archived.length > 0 && <ArchivedProjects projects={archived} className="mb-3 min-h-11" />}
    <div className="space-y-3">{projects.map(p => {
      const active = sessions.filter(s => s.projectId === p.id);
      const waiting = active.filter(s => s.pending > 0).length;
      const running = active.filter(s => s.status === "running").length;
      const count = tasks[p.id];
      return <div key={p.id} className="flex items-start gap-2 rounded-lg border bg-background p-4">
        <Link href={projectPath(p)} className="block min-w-0 flex-1">
        <h2 className="break-words font-medium">{p.name}</h2>
        <p className="text-sm text-muted-foreground">{p.workspaces.length} {p.workspaces.length === 1 ? "workspace" : "workspaces"} · {count ? count.project + Object.values(count.byWorkspace).reduce((a, b) => a + b, 0) : 0} tasks · {notes[p.id] ?? "…"} notes</p>
        <p className="mt-2 text-sm"><span className="text-emerald-600">●</span> {running} running · <span className="text-amber-600">●</span> {waiting} waiting</p>
        </Link>
        <ProjectMenu project={p} className="min-h-11 min-w-11" />
      </div>;
    })}{!projects.length && <div className="flex flex-col items-start gap-3 rounded-lg border bg-background p-4"><p>Clone a repo, open a folder, or start something new.</p><AddProjectForm /></div>}</div>
  </main>;
}
