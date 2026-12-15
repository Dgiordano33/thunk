import { z } from "zod";
import { changeEffort, listEfforts, mutation } from "@/lib/efforts/store";
import { askChief } from "@/lib/efforts/chief";

export async function GET() {
  const efforts = await listEfforts();
  return Response.json(
    efforts
      .filter((e) => e.state === "active")
      .map(({ id, title }) => ({ id, title })),
  );
}
export async function POST(req: Request) {
  try {
    const body = await req.json();
    if (body.action === "ask") {
      const { id, turnId, question } = z
        .object({
          id: z.uuid(),
          turnId: z.uuid(),
          question: z.string().trim().min(1).max(5000),
        })
        .parse(body);
      return Response.json(await askChief(id, turnId, question));
    }
    return Response.json(await changeEffort(mutation.parse(body)));
  } catch (e) {
    return Response.json(
      {
        error:
          e instanceof z.ZodError ? e.issues[0].message : (e as Error).message,
      },
      { status: 400 },
    );
  }
}
