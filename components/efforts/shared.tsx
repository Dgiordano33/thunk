"use client";
import Link from "next/link";
import { useState } from "react";
import { lastReport } from "@/lib/capture/thread";
import type { HistoryRow as Capture } from "@/lib/efforts/history";
import { relayPath, safeLink, type Output } from "@/lib/efforts/types";
import type { Work } from "@/lib/efforts/read";

export const field =
  "rounded-md border bg-background px-3 py-2 text-sm min-w-0";
export const action =
  "rounded-md border bg-background px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50";
export const primary =
  "rounded-md bg-primary px-3 py-2 text-primary-foreground text-sm font-medium disabled:opacity-50";
export const subtle = "text-muted-foreground text-xs";
export const status = {
  routing: "Routing",
  working: "Working",
  queued: "Queued",
  ready: "Answered",
  kept: "Filed",
  discarded: "Discarded",
  failed: "Interrupted",
};
export type Mutate = (body: Record<string, unknown>) => Promise<boolean>;
export function RelayList({
  rows,
  names,
  remove,
}: {
  rows: Capture[];
  names: Record<string, string>;
  remove?: (id: string) => void;
}) {
  return (
    <div className="divide-y">
      {rows.map((row) => (
        <div key={row.id} className="flex items-center gap-2">
          <Link
            href={relayPath + "/" + row.id}
            className="flex-1 min-w-0 py-3 hover:underline"
          >
            <div className="flex flex-wrap gap-2 items-baseline">
              <strong className="font-medium">{row.title || row.text}</strong>
              <span className={subtle}>
                {row.status === "ready" && row.next_step
                  ? "Needs you"
                  : (row.noteDispatch ?? status[row.status])}{" "}
                · {names[row.project_id ?? ""] || "Home"} ·{" "}
                {row.updated_at.slice(0, 10)}
              </span>
            </div>
            <p className="line-clamp-2 text-muted-foreground">
              {row.error ||
                lastReport(row.summary) ||
                row.next_step ||
                row.text}
            </p>
          </Link>
          {remove && (
            <button className={subtle} onClick={() => remove(row.id)}>
              Unlink
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
export function OutputLink({ output }: { output: Output }) {
  return safeLink(output.href) ? (
    <a
      className="underline underline-offset-4"
      href={output.href}
      target={output.href.startsWith("/") ? undefined : "_blank"}
      rel="noreferrer"
    >
      {output.label} ↗
    </a>
  ) : (
    <span>Unavailable</span>
  );
}
export function Results({
  row,
  work,
  pin,
}: {
  row: Capture;
  work: Work;
  pin?: (o: Output) => void;
}) {
  const outputs = Array.from(
    new Map(
      [...(row.outputs ?? []), ...work.documents].map((o) => [o.href, o]),
    ).values(),
  );
  return (
    <div className="space-y-3">
      {row.decisions?.map((o, i) => (
        <div key={i}>
          Needs you · <OutputLink output={o} />
        </div>
      ))}
      {outputs.map((o) => (
        <div className="flex gap-3 items-center" key={o.href}>
          <OutputLink output={o} />
          {pin && (
            <button className={subtle} onClick={() => pin(o)}>
              Pin
            </button>
          )}
        </div>
      ))}
      {work.tasks.map((t) => (
        <div key={t.id}>
          {t.href ? (
            <OutputLink output={{ href: t.href, label: t.title }} />
          ) : (
            t.title
          )}{" "}
          {pin && t.href && (
            <button
              className={subtle + " mx-2"}
              onClick={() =>
                pin({ label: t.title.slice(0, 200), href: t.href! })
              }
            >
              Pin
            </button>
          )}
          <span className={subtle}>{t.status?.replaceAll("_", " ")}</span>
        </div>
      ))}
      {work.workers.map((w) => (
        <div className="space-y-2" key={w.id}>
          {w.name ? (
            <div className="flex flex-wrap gap-3">
              <Link className="underline" href={"/w/" + w.workspaceId}>
                {w.name} {w.archived ? "(archived)" : ""}
              </Link>
              {w.checkoutUnavailable ? (
                <span className={subtle}>
                  Checkout unavailable · saved session and reports remain
                </span>
              ) : (
                <code>{w.branch}</code>
              )}
              <Link
                className="underline"
                href={"/w/" + w.workspaceId + "/s/" + w.id}
              >
                Open worker ↗
              </Link>
            </div>
          ) : (
            <p>Workspace unavailable</p>
          )}
          {w.report && (
            <details>
              <summary>Worker report</summary>
              <p className="whitespace-pre-wrap py-2">{w.report}</p>
            </details>
          )}
        </div>
      ))}
      {!outputs.length && !work.tasks.length && !work.workers.length && (
        <p className={subtle}>
          No separate outputs recorded. Check the conversation for an inline
          answer.
        </p>
      )}
    </div>
  );
}
export function History({
  rows,
  names,
}: {
  rows: Capture[];
  names: Record<string, string>;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [project, setProject] = useState("");
  const visible = rows.filter(
    (r) =>
      (!project || project === r.project_id) &&
      (!filter || r.status === filter) &&
      [r.title, r.text, r.summary, ...(r.outputs ?? []).map((o) => o.label)]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <h1>Relay history</h1>
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          className={field + " flex-1"}
          aria-label="Search history"
          placeholder="Search requests, answers and outputs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          className={field}
          aria-label="Relay status"
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">All states</option>
          {Object.entries(status).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <select
          className={field}
          aria-label="Relay project"
          onChange={(e) => setProject(e.target.value)}
        >
          <option value="">All projects</option>
          {Object.entries(names).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {visible.length ? (
        <RelayList rows={visible} names={names} />
      ) : (
        <p>
          {rows.length
            ? "No matching Relays."
            : "Send a thought through Relay to start a conversation. Filed requests stay here."}
        </p>
      )}
    </>
  );
}
