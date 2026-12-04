"use client";

import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/navigation/intent-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { api } from "@/lib/client/api";
import type { Project } from "@/lib/projects/types";
import { projectPath } from "@/lib/routes";

export type ArchivedProject = Pick<Project, "id" | "name" | "slug">;

export function ArchivedProjects({ projects, className }: { projects: ArchivedProject[]; className?: string }) {
  const router = useRouter();
  const [restoring, setRestoring] = useState<string | null>(null);

  const restore = async (project: ArchivedProject) => {
    setRestoring(project.id);
    try {
      await api.setProjectArchived(project.id, false);
      router.refresh();
      toast.success(`Restored “${project.name}”`);
    } catch (error) {
      toast.error("Couldn’t restore the project", { description: (error as Error).message });
    } finally {
      setRestoring(null);
    }
  };

  return <Dialog>
    <DialogTrigger asChild>
      <Button variant="outline" className={className}><ArchiveIcon />Archived projects</Button>
    </DialogTrigger>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Archived projects</DialogTitle>
        <DialogDescription>Restore a project to show it in your project list and navigation.</DialogDescription>
      </DialogHeader>
      {projects.length ? <ul className="max-h-[50dvh] divide-y overflow-y-auto">
        {projects.map((project) => <li key={project.id} className="flex items-center gap-3 py-2">
          <Link href={projectPath(project)} className="min-w-0 flex-1 truncate text-sm hover:underline" title={project.name}>{project.name}</Link>
          <Button variant="outline" size="sm" disabled={restoring !== null} onClick={() => restore(project)} aria-label={`Restore ${project.name}`}>
            <ArchiveRestoreIcon />{restoring === project.id ? "Restoring…" : "Restore"}
          </Button>
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">No archived projects.</p>}
    </DialogContent>
  </Dialog>;
}
