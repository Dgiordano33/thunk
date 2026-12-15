import { z } from "zod";
import { createCapture, captureLimit } from "@/lib/capture/service";
import { listCaptures } from "@/lib/db/repo/captures";
import { routeTargets } from "@/lib/home/service";
export async function GET() {
  const names = Object.fromEntries(
    (await routeTargets()).map((t) => [t.projectId, t.name]),
  );
  return Response.json({
    captures: (await listCaptures()).map((row) => ({
      ...row,
      effort_context: undefined,
    })),
    limit: await captureLimit(),
    names,
  });
}
export async function POST(req: Request) {
  try {
    const body = await req.json();
    if (typeof body.text !== "string") throw new Error("Text is required");
    const row = await createCapture(
      body.text,
      z.uuid().optional().parse(body.effortId),
      body.includeContext === true,
      z.uuid().optional().parse(body.requestId),
    );
    return Response.json(
      { ...row, effort_context: undefined },
      { status: 201 },
    );
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
