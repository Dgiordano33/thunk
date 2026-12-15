import "server-only";
import { z } from "zod";
import { db } from "@/lib/db/server";
import { transaction, lockKey } from "@/lib/db/sql";
import { withFileLock } from "@/lib/notes/file-write";
import { history } from "@/lib/efforts/history";
import { safeLink, type Effort } from "./types";

const globalStore = globalThis as typeof globalThis & { __efforts?: Effort[] };
const memory = (globalStore.__efforts ??= []);
export async function listEfforts(): Promise<Effort[]> {
  const client = db();
  return client
    ? (
        await client.query<{ data: Effort }>(
          "select data from efforts order by position,id",
        )
      ).map((r) => r.data)
    : structuredClone(memory);
}

const title = z.string().trim().min(1).max(200);
const id = z.uuid();
export const outputSchema = z.object({
  label: title,
  href: z
    .string()
    .trim()
    .max(2048)
    .refine(safeLink, "Use a Thunk path or an HTTP link"),
});
const relayKey = z.union([
  id,
  z.string().regex(/^route-[a-f0-9]{8}$/),
  z.string().regex(/^plan-[a-f0-9-]{36}$/),
]);
export const mutation = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    title,
    relay: relayKey.optional(),
    output: outputSchema.optional(),
  }),
  z.object({
    action: z.literal("edit"),
    id,
    title,
    notes: z.string().max(100000),
    revision: z.number().int(),
    checklist: z
      .array(z.object({ id, text: z.string().max(2000), done: z.boolean() }))
      .max(500),
  }),
  z.object({
    action: z.literal("move"),
    id,
    direction: z.enum(["up", "down"]),
  }),
  z.object({
    action: z.literal("state"),
    id,
    state: z.enum(["active", "completed", "archived"]),
  }),
  z.object({ action: z.literal("pin"), id, output: outputSchema }),
  z.object({ action: z.literal("unpin"), id, href: z.string() }),
  z.object({
    action: z.literal("link"),
    id,
    relay: relayKey,
    remove: z.boolean().optional(),
  }),
]);
type Change =
  | z.infer<typeof mutation>
  | { action: "answer"; id: string; turn: Effort["conversation"][number] };
function apply(items: Effort[], change: Change) {
  if (change.action === "create") {
    const item: Effort = {
      id: crypto.randomUUID(),
      title: change.title,
      state: "active",
      notes: "",
      revision: 0,
      checklist: [],
      pins: change.output ? [change.output] : [],
      relays: change.relay ? [change.relay] : [],
      hidden: [],
      conversation: [],
    };
    items.push(item);
    return item;
  }
  const item = items.find((e) => e.id === change.id);
  if (!item) throw Error("Effort not found");
  if (change.action === "state") item.state = change.state;
  else if (item.state !== "active") throw Error("Reopen this Effort first");
  else
    switch (change.action) {
      case "edit":
        if (item.revision !== change.revision)
          throw Error(
            "This page changed elsewhere. Copy your edits before refreshing.",
          );
        item.title = change.title;
        item.notes = change.notes;
        item.checklist = change.checklist;
        item.revision++;
        break;
      case "move": {
        const active = items.filter((e) => e.state === "active");
        const other =
          active[active.indexOf(item) + (change.direction === "up" ? -1 : 1)];
        if (other) {
          const a = items.indexOf(item),
            b = items.indexOf(other);
          items[a] = other;
          items[b] = item;
        }
        break;
      }
      case "pin":
        item.pins = [
          change.output,
          ...item.pins.filter((p) => p.href !== change.output.href),
        ];
        break;
      case "unpin":
        item.pins = item.pins.filter((p) => p.href !== change.href);
        break;
      case "link":
        item.relays = item.relays.filter((r) => r !== change.relay);
        item.hidden = item.hidden.filter((r) => r !== change.relay);
        (change.remove ? item.hidden : item.relays).push(change.relay);
        break;
      case "answer":
        if (!item.conversation.some((t) => t.id === change.turn.id))
          item.conversation.push(change.turn);
    }
  return item;
}
export async function changeEffort(change: Change) {
  if (
    ((change.action === "link" && !change.remove) ||
      (change.action === "create" && change.relay)) &&
    !(await history()).some((r) => r.id === change.relay)
  )
    throw Error("Relay not found");
  const client = db();
  if (!client)
    return withFileLock("efforts", async () =>
      structuredClone(apply(memory, change)),
    );
  return transaction(client, async (tx) => {
    await lockKey(tx, "effort-order");
    const rows = await tx.query<{ data: Effort; position: number }>(
      "select data, position from efforts order by position,id",
    );
    const items = rows.map((r) => r.data);
    const item = apply(items, change);
    if (change.action === "create")
      await tx.query("insert into efforts(id,data) values ($1,$2)", [
        item.id,
        JSON.stringify(item),
      ]);
    else if (change.action === "move") {
      for (const [i, row] of rows.entries())
        if (row.data.id !== items[i].id)
          await tx.query("update efforts set position=$1 where id=$2", [
            row.position,
            items[i].id,
          ]);
    } else
      await tx.query("update efforts set data=$1 where id=$2", [
        JSON.stringify(item),
        item.id,
      ]);
    return item;
  });
}
