import { notFound, redirect } from "next/navigation";
import { workspaceLabel } from "@/components/session/labels";
import { NewChat } from "@/components/workspace/new-chat";
import { listSessions } from "@/lib/agent";
import { env } from "@/lib/env";
import { getWorkspaceContextBySlugs } from "@/lib/projects";
import { newChatPath } from "@/lib/routes";
import { listCanvases } from "@/lib/board/service";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: PageProps<"/[project]/[workspace]/new">) {
  const { project, workspace } = await params;
  const ctx = await getWorkspaceContextBySlugs(project, workspace).catch(() => null);
  return { title: ctx ? `${workspaceLabel(ctx.workspace)} · ${ctx.project.name} · Thunk` : "Thunk" };
}

export default async function NewChatPage({ params, searchParams }: PageProps<"/[project]/[workspace]/new">) {
  const { project, workspace } = await params;
  // Set when switching providers from a running chat's model picker.
  const { model, canvas, card } = await searchParams;
  const ctx = await getWorkspaceContextBySlugs(project, workspace);
  if (!ctx) notFound();
  if (typeof canvas === "string" && typeof card === "string") {
    redirect(`${newChatPath(ctx.project)}?${new URLSearchParams({ canvas, card })}`);
  }
  const id = ctx.workspace.id;
  // Carry over the model and mode from the workspace's latest session.
  const [projectSessions, workspaceSessions, canvases] = await Promise.all([
    listSessions({ projectId: ctx.project.id, limit: 1 }),
    listSessions({ workspaceId: id, limit: 10_000, includeHidden: true }),
    ctx.workspace.visibility === "project" ? listCanvases(ctx.project.dataKey).catch(() => []) : [],
  ]);
  const [latest] = workspaceSessions;
  // Chats in a canvas workspace share it even if its only prior session was a regular chat.
  const standalone = ctx.workspace.visibility === "project" && !canvases.some(c => c.workspaceId === id) && !workspaceSessions.some(s => s.origin?.kind === "board");

  return (
    <NewChat
      key={typeof model === "string" ? model : undefined}
      firstSession={projectSessions.length === 0}
      workspaceId={standalone ? undefined : id}
      projectId={standalone ? ctx.project.id : undefined}
      workspaceLabel={standalone ? ctx.project.name : workspaceLabel(ctx.workspace)}
      defaultModel={(typeof model === "string" && model) || latest?.model || env.DEFAULT_MODEL}
      defaultMode={latest?.permissionMode ?? "default"}
      disabled={ctx.workspace.status === "archived"}
      contextProjectId={ctx.project.id}
    />
  );
}
