import { getTask } from "@/lib/db/repo/tasks";
import { z } from "zod";

import { TasksOverview } from "@/components/tasks/tasks-overview";
import { listProjects } from "@/lib/db/repo/projects";

export const metadata = { title: "Tasks · Thunk" };
export const dynamic = "force-dynamic";

export default async function TasksPage({ searchParams }: PageProps<"/tasks">) {
  const id = z.uuid().safeParse((await searchParams).taskId);
  const task = id.success ? await getTask(id.data) : null;
  const projects = await listProjects();
  return (
    <TasksOverview
      key={task?.id}
      initialTask={task ?? undefined}
      projects={projects.map(({ id, name }) => ({ id, name }))}
    />
  );
}
