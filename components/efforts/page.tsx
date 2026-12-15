import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { history } from "@/lib/efforts/history";
import { listProjects } from "@/lib/db/repo/projects";
import { listEfforts } from "@/lib/efforts/store";
import { linked } from "@/lib/efforts/types";
import { readWork } from "@/lib/efforts/read";
import { WorkView } from "./work-view";

export async function WorkPage({
  params,
  relays = false,
}: {
  params: Promise<{ path?: string[] }>;
  relays?: boolean;
}) {
  const { path = [] } = await params;
  if (path.length > 1) notFound();
  const [id] = path;
  const [efforts, rows, projects] = await Promise.all([
    listEfforts(),
    history(),
    listProjects(),
  ]);
  const current = efforts.find((e) => e.id === id);
  const relay = rows.find((r) => r.id === id);
  if (id && !(relays ? relay : current)) notFound();
  const work = await readWork(
    relay ? [relay] : current ? linked(current, rows) : [],
  );
  return (
    <WorkView
      key={id ?? String(relays)}
      startHere={(await cookies()).get("thunk.start")?.value === "efforts"}
      id={id}
      relays={relays}
      efforts={efforts.map((e) =>
        e === current
          ? e
          : { ...e, notes: "", checklist: [], conversation: [], pins: [] },
      )}
      rows={(relay ? [relay] : rows).map((r) => ({
        ...r,
        effort_context: null,
      }))}
      work={work}
      names={Object.fromEntries(projects.map((p) => [p.id, p.name]))}
    />
  );
}
