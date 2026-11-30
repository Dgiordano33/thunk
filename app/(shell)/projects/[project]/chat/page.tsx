import { notFound } from "next/navigation";
import { getProjectBySlug } from "@/lib/db/repo/projects";
import { listSessions } from "@/lib/agent";
import { env } from "@/lib/env";
import { cardPrompt } from "@/lib/board/card-prompt";
import { listCanvases } from "@/lib/board/service";
import { NewChat } from "@/components/workspace/new-chat";
import { WorkspaceBaseProvider } from "@/components/workspace/route-context";

export const dynamic = "force-dynamic";

export default async function ProjectChat({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const project = await getProjectBySlug((await params).project);
  if (!project) notFound();
  const { canvas, card } = await searchParams;
  const canvasId = typeof canvas === "string" && typeof card === "string" ? canvas : undefined;
  const [[latest], canvases, prompt] = await Promise.all([
    listSessions({ projectId: project.id, limit: 1 }),
    canvasId ? listCanvases(project.dataKey).catch(() => []) : [],
    canvasId && typeof card === "string" ? cardPrompt(project, canvasId, card) : undefined,
  ]);
  const board = prompt ? canvases.find((c) => c.id === canvasId) : undefined;
  const [latestOnCanvas] = board?.workspaceId
    ? await listSessions({ workspaceId: board.workspaceId, limit: 10_000, includeHidden: true })
    : [];
  return <WorkspaceBaseProvider value={`/${project.slug}`}><NewChat
    key={board ? `${board.id}:${card}` : undefined} initialPrompt={prompt}
    projectId={project.id} canvasId={board?.id} contextProjectId={project.id} workspaceLabel={board?.name ?? project.name} firstSession={!latest}
    defaultModel={latestOnCanvas?.model ?? latest?.model ?? env.DEFAULT_MODEL} defaultMode={latestOnCanvas?.permissionMode ?? latest?.permissionMode ?? "default"}
  /></WorkspaceBaseProvider>;
}
