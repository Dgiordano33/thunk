import { VanillaProject } from "@/components/vanilla/project";
import { MapLegend } from "@/components/onboarding/map-legend";
import { ProjectHome } from "@/components/mobile/project-home";
import { MobileSessionRedirect } from "@/components/mobile/session-redirect";
import { ResponsiveView } from "@/components/mobile/viewport";
import { ArchivedHarvestOffer } from "@/components/workspace/harvest-dialog";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TasksPanel } from "@/components/town/tasks-panel";
import { LibraryPanel } from "@/components/town/library-panel";
import { FieldPanel, ProjectPanel, FarmPanel } from "@/components/town/panels";
import { WorkshopPanel } from "@/components/town/workshop-panel";
import { VaultPanel } from "@/components/vault/vault-panel";
import { WindowContextDrop } from "@/components/vault/add-context";
import { vaultDirOf } from "@/lib/vault/dir";
import { listItems } from "@/lib/vault/store";
import { type TownField, type TownSelection, type TownFarmhouse } from "@/components/town/town-view";
import { workspaceLabel } from "@/components/session/labels";
import { listSessions, liveMeta } from "@/lib/agent";
import type { HarnessEvent, SessionMeta } from "@/lib/agent/types";
import type { PersistedDocument } from "@/lib/documents/types";
import { listExternalSessions } from "@/lib/projects";
import { loadDocuments } from "@/lib/db/repo/documents";
import { loadEvents } from "@/lib/db/repo/messages";
import { getProjectBySlug } from "@/lib/db/repo/projects";
import { canvasPath, newChatPath, projectPath, sessionPath, workspacePath } from "@/lib/routes";
import { listCanvasesWithStatus } from "@/lib/board/canvases";
import { getSessionRow, listSessionRows } from "@/lib/db/repo/sessions";
import { listWorkspaces } from "@/lib/db/repo/workspaces";
import { cityHue, cityLevel } from "@/lib/world/cities";
import { cropStage } from "@/lib/world/town";
import { PlanetView, type PlanetMoon, type PlanetSatellite, type PlanetSection } from "@/components/space/planet-view";
import { getLook } from "@/lib/look.server";
import { projectNoteDirs } from "@/lib/notes/resolve";
import { countNotes } from "@/lib/notes/store";
import { listEnabledRoutines } from "@/lib/db/repo/routines";
import { countOpenTasks } from "@/lib/db/repo/tasks";
import { canvasMoonId, layoutPlanet, spendStep } from "@/lib/world/planet";
import { projectSectionPath } from "@/lib/routes";

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const BUILDINGS = ["center", "library", "workshop", "tasks", "vault"] as const;

// A project up close. In Solar, canvases and workspaces are moons with sessions as satellites.
// Vanilla uses the same data and panels in a conventional project page.
// Section routes supply the building; query parameters retain workspace/session previews.
export async function TownPage({ params, searchParams }: PageProps<"/[project]">) {
  const { project: slug } = await params;
  const query = await searchParams;
  const project = await getProjectBySlug(slug);
  if (!project) notFound();
  const id = project.id;

  const [workspaces, rows, vaultItems, look, canvases] = await Promise.all([
    listWorkspaces(id),
    listSessionRows({ projectId: id, limit: 500 }).catch((err) => {
      console.error("[thunk] list sessions failed", err);
      return [];
    }),
    listItems(vaultDirOf(project)).catch(() => []),
    getLook(),
    listCanvasesWithStatus(project.dataKey, project.id).catch(() => []),
  ]);
  const canvasesWaiting = canvases.some((c) => c.status === "waiting");
  const mapSessions = look === "space" ? await listSessions({ projectId: id, limit: 500, includeHidden: true }, rows) : [];
  const sessions = await listSessions({ projectId: id, limit: 500 }, rows);
  const active = workspaces.filter((w) => w.status === "active");
  const archived = workspaces.filter((w) => w.status === "archived");
  const activeIds = new Set(active.map((w) => w.id));
  const townSessions = sessions.filter((s) => activeIds.has(s.workspaceId) && s.origin?.kind !== "board");
  const cost = new Map(rows.map((r) => [r.id, r.totalCostUsd]));

  const townWorkspaces: TownFarmhouse[] = active.flatMap((w) => {
    return [{
      id: w.id,
      label: workspaceLabel(w),
      branch: w.branch,
      hasGit: w.repos.some((r) => project.repos.some((p) => p.id === r.repoId && p.kind === "repo")),
      hue: cityHue(w.id),
      lastActivityAt: [...rows.filter(r => r.workspaceId === w.id).map(r => r.updatedAt), w.updatedAt].sort().at(-1)!,
      sessionCount: townSessions.filter((s) => s.workspaceId === w.id).length,
      overflow: 0,
      col: 0, row: 0,
    }];
  });
  const fields: TownField[] = townSessions.map((s) => {
    const costUsd = cost.get(s.id) ?? 0;
    return { id: s.id, workspaceId: s.workspaceId, title: s.title ?? null, model: s.model, createdAt: s.createdAt, costUsd, stage: cropStage(costUsd), fallow: s.status === "closed" || s.status === "error", col: 0, row: 0 };
  });

  const selected: TownSelection = {
    session: one(query.session),
    ws: one(query.ws),
    building: BUILDINGS.find((b) => b === one(query.building)),
    note: one(query.note),
  };
  const closeHref = projectPath(project);

  let mobileSessionHref: string | undefined;
  let panel: React.ReactNode = null;
  if (selected.session) {
    const sid = selected.session;
    let meta: SessionMeta | null = liveMeta(sid);
    if (!meta) {
      const row = await getSessionRow(sid).catch(() => null);
      if (row) meta = { ...row, live: false };
    }
    if (meta && meta.projectId === id) {
      // Persisted history first; the SSE stream replays anything newer by seq.
      const [events, documents] = await Promise.all([
        loadEvents(sid).catch((): HarnessEvent[] => []),
        loadDocuments(sid).catch((): PersistedDocument[] => []),
      ]);
      const ws = workspaces.find((w) => w.id === meta.workspaceId);
      if (ws) mobileSessionHref = `${workspacePath(project, ws)}/${sid}`;
      panel = <FieldPanel meta={meta} events={events} documents={documents} workspaceName={ws ? workspaceLabel(ws) : ""} workspaceHref={ws ? workspacePath(project, ws) : `/w/${meta.workspaceId}`} closeHref={closeHref} />;
    }
  } else if (selected.ws) {
    const workspace = active.find((w) => w.id === selected.ws);
    if (workspace) panel = <FarmPanel project={project} workspace={workspace} fields={fields.filter((f) => f.workspaceId === workspace.id).sort((a, b) => Number(a.fallow) - Number(b.fallow) || b.createdAt.localeCompare(a.createdAt))} closeHref={closeHref} />;
  } else if (selected.building === "center") {
    const externalSessions = await listExternalSessions(project, { exclude: sessions.map((s) => s.sdkSessionId) }).catch(() => []);
    panel = <ProjectPanel showSize={look === "space"} project={project} level={cityLevel({ workspaceCount: workspaces.length, sessionCount: sessions.length })} allFarmCount={townSessions.length} totalSpend={rows.reduce((n, r) => n + r.totalCostUsd, 0)} activeCount={active.length} archived={archived} externalSessions={externalSessions} workspaces={workspaces} closeHref={closeHref} />;
  } else if (selected.building === "library") {
    panel = (
      <Suspense>
        <LibraryPanel projectId={id} workspaces={active.map((w) => ({ id: w.id, label: workspaceLabel(w) }))} closeHref={closeHref} />
      </Suspense>
    );
  } else if (selected.building === "tasks") {
    panel = <TasksPanel project={project} workspaces={workspaces} closeHref={closeHref} />;
  } else if (selected.building === "workshop") {
    panel = <WorkshopPanel project={project} workspaces={workspaces} closeHref={closeHref} />;
  } else if (selected.building === "vault") {
    panel = (
      <Suspense>
        <VaultPanel projectId={id} closeHref={closeHref} />
      </Suspense>
    );
  }

  const harvestOffers = archived.filter((w) => w.id === one(query.harvest)).map((w) => <ArchivedHarvestOffer key={w.id} workspaceId={w.id} label={workspaceLabel(w)} />);

  const [noteCount, taskCounts, routines] = await Promise.all([
    countNotes([projectNoteDirs(project)]).catch(() => undefined),
    countOpenTasks().catch(() => ({}) as Awaited<ReturnType<typeof countOpenTasks>>),
    listEnabledRoutines({ projectId: id }).catch(() => []),
  ]);
  const tasks = taskCounts[id];
  const mobile = mobileSessionHref ? <MobileSessionRedirect href={mobileSessionHref} /> : panel ?? <ProjectHome project={project} workspaces={active} closeHref={closeHref} counts={{ library: noteCount, tasks: tasks ? tasks.project + Object.values(tasks.byWorkspace).reduce((a, b) => a + b, 0) : 0, workshop: routines?.length, vault: vaultItems.length }} />;

  if (look === "space") {
    const activeMapSessions = mapSessions.filter((s) => activeIds.has(s.workspaceId));
    const planet = layoutPlanet(active, activeMapSessions.map((s) => ({
      ...s, boardId: s.origin?.kind === "board" ? s.origin.boardId ?? "main" : undefined,
    })), canvases);
    const satellites: PlanetSatellite[] = activeMapSessions.flatMap((s) => {
      const at = planet.satellites[s.id];
      const costUsd = cost.get(s.id) ?? 0;
      return at ? [{ id: s.id, title: s.title ?? null, model: s.model, createdAt: s.createdAt, costUsd, step: spendStep(costUsd), closed: s.status === "closed" || s.status === "error", ...at }] : [];
    });
    const canvasMoons = new Map(canvases.map((c) => [canvasMoonId(c.id), c]));
    const moons = planet.moons.flatMap<PlanetMoon>(({ id, x, y }) => {
      const canvas = canvasMoons.get(id);
      const overflow = planet.overflow[id] ?? 0;
      if (canvas) {
        const sessionCount = satellites.filter((s) => s.moonId === id).length + overflow;
        return [{ id, canvasId: canvas.id, href: canvasPath(project, canvas.id), label: canvas.name, branch: null, sessionCount, overflow, x, y }];
      }
      const ws = townWorkspaces.find((w) => w.id === id);
      const row = active.find((w) => w.id === id);
      if (!ws || !row) return [];
      // The project already has session metadata: avoid a second route request just to redirect.
      // Fall back to the workspace resolver when the project's bounded list omitted its sessions.
      const latest = rows.find(s => s.workspaceId === ws.id && s.origin?.kind !== "board");
      const href = latest ? sessionPath(project, row, latest.id)
        : Number(row.sessionCount) === 0 ? newChatPath(project, row) : workspacePath(project, row);
      return [{ id, href, workspace: { projectSlug: project.slug, row }, label: ws.label, branch: ws.branch, hasGit: ws.hasGit, sessionCount: ws.sessionCount, overflow, x, y }];
    });
    const sections: PlanetSection[] = [
      { key: "notes", label: "Notes", href: projectSectionPath(closeHref, "library"), count: noteCount, selected: selected.building === "library" },
      { key: "tasks", label: "Tasks", href: projectSectionPath(closeHref, "tasks"), count: tasks ? tasks.project + Object.values(tasks.byWorkspace).reduce((a, b) => a + b, 0) : 0, selected: selected.building === "tasks" },
      { key: "routines", label: "Routines", href: projectSectionPath(closeHref, "workshop"), count: routines?.length ?? 0, selected: selected.building === "workshop" },
      { key: "vault", label: "Vault", href: projectSectionPath(closeHref, "vault"), count: vaultItems.length, attention: vaultItems.some((i) => i.status === "failed"), selected: selected.building === "vault" },
      { key: "canvas", label: "Canvas", href: canvasPath(project), count: canvases.length, attention: canvasesWaiting },
    ];
    return (
      <ResponsiveView mobile={mobile}><PlanetView
        projectId={id}
        projectName={project.name}
        level={cityLevel({ workspaceCount: workspaces.length, sessionCount: sessions.length })}
        baseHref={closeHref}
        overviewHref={projectSectionPath(closeHref, "center")}
        layout={planet}
        moons={moons}
        satellites={satellites}
        sections={sections}
        selected={{ session: selected.session, ws: selected.ws, overview: selected.building === "center" }}
        panelOpen={panel !== null}
      >
        {panel}
        {harvestOffers}
        {panel === null && <WindowContextDrop target={{ projectId: id }} projectName={project.name} />}
      <MapLegend /></PlanetView></ResponsiveView>
    );
  }

  return <ResponsiveView mobile={mobile}><VanillaProject
    project={project} workspaces={active} sessions={townSessions}
    panel={panel}
  >
    {harvestOffers}
    {panel === null && <WindowContextDrop target={{ projectId: id }} projectName={project.name} />}
  </VanillaProject></ResponsiveView>;
}
