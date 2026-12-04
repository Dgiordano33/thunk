"use client";

import { ArchiveIcon, EllipsisIcon, InfoIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/navigation/intent-link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api } from "@/lib/client/api";
import type { Project } from "@/lib/projects/types";
import { projectPath, projectSectionPath } from "@/lib/routes";

export function ProjectMenu({ project, className }: { project: Pick<Project, "id" | "name" | "slug">; className?: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const base = projectPath(project);

  const archive = async () => {
    setPending(true);
    try {
      await api.setProjectArchived(project.id, true);
      router.refresh();
      toast.success("Project archived", { description: "Restore it from Archived projects." });
    } catch (error) {
      toast.error("Couldn’t archive the project", { description: (error as Error).message });
    } finally {
      setPending(false);
    }
  };

  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button size="icon-xs" variant="ghost" aria-label={`${project.name} options`} className={className} disabled={pending}>
        <EllipsisIcon />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem asChild>
        <Link href={projectSectionPath(base, "center")} scroll={false}><InfoIcon />Project details</Link>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={archive}><ArchiveIcon />Archive project</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}
