import type { HistoryRow as Capture } from "@/lib/efforts/history";
import { lastReport } from "@/lib/capture/thread";

export type Output = { label: string; href: string };
export type Effort = {
  id: string;
  title: string;
  state: "active" | "completed" | "archived";
  notes: string;
  revision: number;
  checklist: { id: string; text: string; done: boolean }[];
  pins: Output[];
  relays: string[];
  hidden: string[];
  conversation: {
    id: string;
    question: string;
    answer: string;
    proposals?: string[];
    sources: Output[];
    at: string;
  }[];
};
export const effortPath = "/inbox/efforts";
export const relayPath = "/inbox/relays";
export function safeLink(value: string) {
  try {
    const url = new URL(value, "https://thunk.invalid");
    return (
      !/[\\\s]/.test(value) &&
      ((value.startsWith("/") &&
        !value.startsWith("//") &&
        url.origin === "https://thunk.invalid" &&
        !url.pathname.startsWith("/api/")) ||
        /^https?:\/\//i.test(value))
    );
  } catch {
    return false;
  }
}

export function belongs(e: Effort, r: Capture) {
  return (
    (e.id === r.effort_id || e.relays.includes(r.id)) &&
    !e.hidden.includes(r.id)
  );
}
export function linked(e: Effort, rows: Capture[]) {
  return rows
    .filter((r) => belongs(e, r))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
export function evidence(e: Effort, rows: Capture[]) {
  return linked(e, rows)
    .filter((r) => r.status !== "discarded")
    .slice(0, 12)
    .map((r, i) => ({
      source: i + 1,
      href: relayPath + "/" + r.id,
      label: (r.title || r.text).slice(0, 180),
      state: r.noteDispatch ?? r.status,
      updated: r.updated_at,
      pending: r.decisions?.map((d) => d.label),
      outcome: lastReport(r.summary)?.slice(0, 1500),
      held: r.status === "ready" ? r.next_step : null,
      outputs: r.outputs?.slice(0, 8).map((o) => o.label),
    }));
}

/** A factual update even when no provider is connected. Prefer an outstanding
 * decision and a separate recent result, without counting filed approvals. */
export function overview(rows: Capture[]) {
  const current = rows.filter((r) => r.status !== "discarded");
  const decisions = current.flatMap((row) => {
    const reason =
      row.decisions?.[0]?.label ||
      (row.status === "failed"
        ? row.error || "Request interrupted"
        : row.status === "ready" &&
          (row.next_step ||
            (lastReport(row.summary)?.startsWith("Blocked:") &&
              lastReport(row.summary))));
    return reason ? [{ id: row.id, reason }] : [];
  });
  const running = current.filter(
    (r) =>
      ["queued", "working", "routing"].includes(r.status) &&
      !r.decisions?.length,
  );
  const last =
    current.find((r) => r.id !== decisions[0]?.id && lastReport(r.summary)) ??
    current.find((r) => lastReport(r.summary));
  const update = last
    ? { id: last.id, text: lastReport(last.summary)! }
    : running[0]
      ? { id: running[0].id, text: running[0].title || running[0].text }
      : null;
  return { decisions, running: running.length, update };
}

// Only suggest standalone requests with distinctive terms in common. A
// rejected link cannot reappear unless the user explicitly links it again.
export function suggestions(e: Effort, rows: Capture[]) {
  const words = (s: string) =>
    new Set(s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  const terms = words(e.title);
  return rows
    .filter(
      (r) =>
        !r.effort_id &&
        !e.relays.includes(r.id) &&
        !e.hidden.includes(r.id) &&
        r.status !== "discarded",
    )
    .filter((r) => {
      const tokens = words((r.title ?? "") + " " + r.text);
      return [...terms].filter((t) => tokens.has(t)).length >= 2;
    })
    .slice(0, 3);
}
