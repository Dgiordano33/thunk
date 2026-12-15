"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { StatusBadge } from "@/components/space/status";
import { CivPanel } from "@/components/world/civ-panel";
import {
  FloatingWindow,
  WindowControls,
  useWindowHandle,
} from "@/components/world/floating-window";
import { ThoughtReview } from "@/components/capture/thoughts";
import { subscribeAppEvents } from "@/lib/client/app-events";
import { parseThread } from "@/lib/capture/thread";
import type { HistoryRow as Capture } from "@/lib/efforts/history";
import {
  belongs,
  effortPath,
  linked,
  overview,
  relayPath,
  type Effort,
} from "@/lib/efforts/types";
import type { Work } from "@/lib/efforts/read";
import {
  action,
  field,
  primary,
  subtle,
  status,
  History,
  Results,
  type Mutate,
} from "./shared";
import { EffortDetail } from "./detail";

type Props = {
  startHere: boolean;
  id?: string;
  relays: boolean;
  efforts: Effort[];
  rows: Capture[];
  work: Work[];
  names: Record<string, string>;
};
export function WorkView({
  startHere,
  id,
  relays,
  efforts,
  rows,
  work,
  names,
}: Props) {
  const router = useRouter();
  const handle = useWindowHandle();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const inflight = useRef(false);
  const effort = efforts.find((e) => e.id === id);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const onEvent = () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), 250);
    };
    const captures = subscribeAppEvents("captures", { onEvent });
    const notifications = subscribeAppEvents("notifications", { onEvent });
    const tasks = subscribeAppEvents("tasks", { onEvent });
    return () => {
      captures();
      tasks();
      notifications();
      clearTimeout(timer);
    };
  }, [router]);
  const mutate: Mutate = async (body) => {
    if (inflight.current) return false;
    inflight.current = true;
    setPending(true);
    setError("");
    try {
      const url = body.capture
        ? "/api/captures/" + id + "/" + body.capture
        : body.send
          ? "/api/captures"
          : "/api/efforts";
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      if (body.action) window.dispatchEvent(new Event("efforts-changed"));
      if (body.action === "create") router.push(effortPath + "/" + result.id);
      router.refresh();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setPending(false);
      inflight.current = false;
    }
  };
  return (
    <FloatingWindow className="absolute inset-x-0 top-14 bottom-16 md:inset-x-4 md:top-20 md:bottom-4 z-10 flex flex-col">
      <CivPanel
        className="min-h-0 flex-1"
        bodyClassName="flex h-full min-h-0 flex-col"
      >
        <header
          {...handle}
          className="flex items-center gap-5 border-b px-5 py-3 text-sm"
        >
          <Link
            href={effortPath}
            className={relays ? "text-muted-foreground" : "font-semibold"}
          >
            Efforts
          </Link>
          <Link
            href={relayPath}
            className={relays ? "font-semibold" : "text-muted-foreground"}
          >
            Relay history
          </Link>
          <Link href="/inbox" className="mr-auto text-muted-foreground">
            Inbox
          </Link>
          <WindowControls />
        </header>
        {pending && (
          <div
            className="text-xs text-muted-foreground px-5 py-1"
            role="status"
          >
            Working…
          </div>
        )}
        {error && (
          <p role="alert" className="p-3 text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <fieldset
            disabled={pending}
            className="mx-auto min-w-0 max-w-3xl space-y-6 px-5 py-7 md:px-9 md:py-10 text-sm [overflow-wrap:anywhere] [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:font-semibold [&_summary]:cursor-pointer"
          >
            {relays ? (
              id ? (
                <RelayDetail
                  row={rows[0]}
                  work={work[0]}
                  efforts={efforts}
                  mutate={mutate}
                  names={names}
                />
              ) : (
                <History rows={rows} names={names} />
              )
            ) : effort ? (
              <EffortDetail
                effort={effort}
                work={work}
                rows={rows}
                names={names}
                mutate={mutate}
              />
            ) : (
              <Home
                startHere={startHere}
                efforts={efforts}
                rows={rows}
                mutate={mutate}
              />
            )}
          </fieldset>
        </div>
      </CivPanel>
    </FloatingWindow>
  );
}

function Home({
  startHere,
  efforts,
  rows,
  mutate,
}: {
  efforts: Effort[];
  rows: Capture[];
  mutate: Mutate;
  startHere: boolean;
}) {
  const [filter, setFilter] = useState("active");
  const [start, setStart] = useState(startHere);
  const visible = efforts.filter((e) => e.state === filter);
  return (
    <>
      <div className="flex justify-between items-center gap-2">
        <h1>Efforts</h1>
        <select
          className={field}
          aria-label="Show Efforts"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="active">Active</option>
          <option value="completed">Completed</option>
          <option value="archived">Archived</option>
        </select>
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={start}
          onChange={(event) => {
            const value = event.target.checked;
            document.cookie =
              "thunk.start=" +
              (value ? "efforts" : "projects") +
              "; path=/; max-age=31536000; SameSite=Lax";
            setStart(value);
          }}
        />{" "}
        Open Efforts when Thunk starts
      </label>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void mutate({
            action: "create",
            title: new FormData(e.currentTarget).get("title"),
          });
        }}
      >
        <input
          name="title"
          maxLength={200}
          required
          aria-label="New Effort"
          placeholder="What are you working toward?"
          className={field + " flex-1"}
        />
        <button className={primary}>Add Effort</button>
      </form>
      {!visible.length && (
        <p className="text-muted-foreground">
          {filter === "active"
            ? "Start with a title. You can add notes or send work to Relay when you’re ready."
            : "Nothing here yet."}
        </p>
      )}
      <div className="divide-y">
        {visible.map((e, index) => {
          const requests = linked(e, rows);
          const { running, decisions, update } = overview(requests);
          const waiting = decisions.length;
          return (
            <div key={e.id} className="flex items-center gap-3 py-4">
              <Link
                href={effortPath + "/" + e.id}
                className="min-w-0 flex-1 group"
              >
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <span className="font-medium text-base group-hover:underline">
                    {e.title}
                  </span>
                  {waiting > 0 && <StatusBadge tone="attention" />}
                  {running > 0 && <StatusBadge tone="running" />}
                </div>
                {(update || waiting > 0) && (
                  <p className="line-clamp-2 text-muted-foreground my-1">
                    {decisions[0]?.reason}
                    {update && update.id !== decisions[0]?.id && (
                      <span className="block">{update.text}</span>
                    )}
                  </p>
                )}
                <span className={subtle}>
                  {requests.length} {requests.length === 1 ? "Relay" : "Relays"}{" "}
                  {waiting > 0 &&
                    " · " +
                      waiting +
                      (waiting === 1 ? " decision" : " decisions")}
                  {running > 0 && " · " + running + " running"}
                  {requests[0] && " · " + requests[0].updated_at.slice(0, 10)}
                </span>
              </Link>
              {filter === "active" && (
                <div className="flex gap-1">
                  {(["up", "down"] as const).map((direction, i) => {
                    const Icon = i ? ArrowDownIcon : ArrowUpIcon;
                    return (
                      <button
                        key={direction}
                        aria-label={"Move " + e.title + " " + direction}
                        disabled={index === (i ? visible.length - 1 : 0)}
                        onClick={() =>
                          void mutate({ action: "move", id: e.id, direction })
                        }
                        className="p-2 rounded hover:bg-accent disabled:opacity-25"
                      >
                        <Icon className="size-4" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function RelayDetail({
  row,
  work,
  efforts,
  mutate,
  names,
}: {
  row: Capture;
  work: Work;
  efforts: Effort[];
  mutate: Mutate;
  names: Record<string, string>;
}) {
  const parents = efforts.filter((e) => belongs(e, row));
  const act = (capture: string, text?: string) =>
    void mutate({ capture, text, expectedUpdate: row.updated_at });
  return (
    <>
      <div className="space-y-2">
        {parents.map((e) => (
          <Link
            className="underline mr-3"
            key={e.id}
            href={effortPath + "/" + e.id}
          >
            {e.title}
          </Link>
        ))}
        <h1>{row.title || row.text}</h1>
        <div className={subtle}>
          {row.noteDispatch ?? status[row.status]} ·{" "}
          {names[row.project_id ?? ""] || "Home"} ·{" "}
          {row.updated_at.slice(0, 10)}
        </div>
      </div>
      <section className="space-y-3">
        <h2>Artifacts and workspaces</h2>
        <Results row={row} work={work} />
        {row.session_id && row.workspace_id && (
          <Link
            className="block underline text-xs"
            href={"/w/" + row.workspace_id + "/s/" + row.session_id}
          >
            {row.task_id ? "Open session" : "Open the chief"} ↗
          </Link>
        )}
      </section>
      <section className="space-y-3">
        <h2>Conversation</h2>
        {!row.noteDispatch && row.status === "ready" ? (
          <ThoughtReview
            row={row}
            tab={0}
            onRedirect={(text) => act("redirect", text)}
          />
        ) : (
          <>
            <p className="whitespace-pre-wrap">{row.text}</p>
            {parseThread(row.summary).map((t, i) => (
              <p key={i} className="whitespace-pre-wrap border-l-2 pl-3">
                <span className={subtle + " block"}>
                  {t.who === "you" ? "You" : "Answer"}
                </span>
                {t.text}
              </p>
            ))}
          </>
        )}
        {row.error && <p className="text-destructive">{row.error}</p>}
        <div className="flex gap-2 flex-wrap">
          {!row.noteDispatch && row.status === "kept" && (
            <button className={primary} onClick={() => act("reopen")}>
              Reopen conversation
            </button>
          )}
          {!row.noteDispatch && row.status === "failed" && (
            <button
              className={primary}
              onClick={() => act(row.session_id ? "resume" : "retry")}
            >
              {row.session_id ? "Resume unfinished work" : "Retry"}
            </button>
          )}
          {!row.noteDispatch && row.status === "ready" && (
            <>
              {row.next_step && (
                <button className={primary} onClick={() => act("continue")}>
                  Go ahead with this step
                </button>
              )}
              <button className={action} onClick={() => act("close")}>
                Close conversation
              </button>
            </>
          )}
        </div>
      </section>
      <section className="border-t pt-4 space-y-3">
        <select
          className={field + " max-w-full"}
          aria-label="Add to Effort"
          value=""
          onChange={(e) =>
            void mutate({ id: e.target.value, action: "link", relay: row.id })
          }
        >
          <option value="" disabled>
            Add to Effort…
          </option>
          {efforts
            .filter((e) => e.state === "active" && !parents.includes(e))
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
        </select>
        <details>
          <summary>Create an Effort from this Relay</summary>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void mutate({
                action: "create",
                title: new FormData(e.currentTarget).get("title"),
                relay: row.id,
              });
            }}
          >
            <input
              required
              maxLength={200}
              name="title"
              aria-label="Effort name"
              defaultValue={(row.title || row.text).slice(0, 200)}
              className={field + " flex-1"}
            />
            <button className={primary}>Create Effort</button>
          </form>
        </details>
        <Link href={effortPath} className="underline">
          Manage Efforts
        </Link>
      </section>
    </>
  );
}
