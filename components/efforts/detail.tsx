"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import type { HistoryRow as Capture } from "@/lib/efforts/history";

import type { Work } from "@/lib/efforts/read";
import {
  linked,
  overview,
  suggestions,
  relayPath,
  type Effort,
  type Output,
} from "@/lib/efforts/types";
import {
  action,
  field,
  primary,
  subtle,
  OutputLink,
  RelayList,
  Results,
  type Mutate,
} from "./shared";

type Props = {
  effort: Effort;
  rows: Capture[];
  names: Record<string, string>;
  work: Work[];
  mutate: Mutate;
};
export function EffortDetail({ effort, rows, names, work, mutate }: Props) {
  const [draft, setDraft] = useState<Effort | null>(null);
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState("ask");
  const [include, setInclude] = useState(false);
  const request = useRef<{ key: string; id: string } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const current = draft ?? effort;
  const active = effort.state === "active";
  const requests = linked(effort, rows);
  const { update, decisions } = overview(requests);
  const related = suggestions(effort, rows);
  const change = (body: Record<string, unknown>) =>
    mutate({ ...body, id: effort.id });
  const edit = (patch: Partial<Effort>) => setDraft({ ...current, ...patch });
  const pin = (output: Output) => change({ action: "pin", output });
  const prepare = (text: string) => {
    if (message.trim() && !window.confirm("Replace your current draft?"))
      return;
    setMode("send");
    setMessage(text);
    input.current?.focus();
  };
  const send = async () => {
    const text = message.trim();
    if (!text) return;
    const key = JSON.stringify([mode, text, include]);
    if (request.current?.key !== key)
      request.current = { key, id: crypto.randomUUID() };
    const id = request.current.id;
    const ok =
      mode === "ask"
        ? await change({ action: "ask", question: text, turnId: id })
        : await mutate({
            send: true,
            effortId: effort.id,
            text,
            includeContext: include,
            requestId: id,
          });
    if (ok) {
      setMessage("");
      request.current = null;
    }
  };
  return (
    <>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="flex-1">{effort.title}</h1>
          <select
            className={field}
            aria-label="Effort status"
            disabled={!!draft}
            value={effort.state}
            onChange={(e) =>
              void change({ action: "state", state: e.target.value })
            }
          >
            <option value="active">Active</option>
            <option value="completed">Completed</option>
            <option value="archived">Archived</option>
          </select>
        </div>
        {update && !decisions.some((d) => d.id === update.id) && (
          <Link
            className="block text-muted-foreground hover:underline line-clamp-3"
            href={relayPath + "/" + update.id}
          >
            {update.text}
          </Link>
        )}
        {decisions.map((d) => (
          <Link
            key={d.id}
            className="block underline"
            href={relayPath + "/" + d.id}
          >
            Needs you · {d.reason}
          </Link>
        ))}
        {!active && (
          <p>
            Set to Active to make changes. Existing Relays continue
            independently.
          </p>
        )}
      </div>
      <section className="space-y-3 border-t pt-5">
        <div className="flex gap-3 items-center">
          <h2 className="flex-1">My notes</h2>
          {active && !draft && (
            <button className={action} onClick={() => setDraft(effort)}>
              Edit
            </button>
          )}
        </div>
        {draft ? (
          <>
            <input
              aria-label="Effort title"
              className={field + " w-full"}
              value={draft.title}
              maxLength={200}
              onChange={(e) => edit({ title: e.target.value })}
            />
            <textarea
              className={field + " w-full"}
              rows={5}
              aria-label="Personal notes"
              value={draft.notes}
              placeholder="What would you like to remember?"
              onChange={(e) => edit({ notes: e.target.value })}
            />
          </>
        ) : (
          <p className="whitespace-pre-wrap">
            {effort.notes || (
              <span className="text-muted-foreground">
                Keep your own notes and checklist here.
              </span>
            )}
          </p>
        )}
        {current.checklist.map((item, i) => (
          <div key={item.id} className="flex gap-3 items-center">
            <input
              aria-label={item.text || "Checklist item"}
              type="checkbox"
              checked={item.done}
              disabled={!active}
              onChange={() => {
                const checklist = current.checklist.map((c) =>
                  c.id === item.id ? { ...c, done: !c.done } : c,
                );
                if (draft) edit({ checklist });
                else
                  void change({
                    action: "edit",
                    title: effort.title,
                    notes: effort.notes,
                    revision: effort.revision,
                    checklist,
                  });
              }}
            />
            {draft ? (
              <>
                <input
                  aria-label={"Item " + (i + 1)}
                  className={field + " flex-1"}
                  value={item.text}
                  onChange={(e) =>
                    edit({
                      checklist: current.checklist.map((c) =>
                        c.id === item.id ? { ...c, text: e.target.value } : c,
                      ),
                    })
                  }
                />
                <button
                  onClick={() =>
                    edit({
                      checklist: current.checklist.filter(
                        (c) => c.id !== item.id,
                      ),
                    })
                  }
                >
                  Remove
                </button>
              </>
            ) : (
              <>
                <span
                  className={
                    "flex-1 " +
                    (item.done ? "line-through text-muted-foreground" : "")
                  }
                >
                  {item.text}
                </span>
                {active && (
                  <button className={subtle} onClick={() => prepare(item.text)}>
                    Relay ↗
                  </button>
                )}
              </>
            )}
          </div>
        ))}
        {draft && (
          <div className="flex gap-3 items-center flex-wrap">
            <button
              className={action + " mr-auto"}
              onClick={() =>
                edit({
                  checklist: [
                    ...current.checklist,
                    { id: crypto.randomUUID(), text: "", done: false },
                  ],
                })
              }
            >
              + Checklist item
            </button>
            <button onClick={() => setDraft(null)}>Cancel</button>
            <button
              className={primary}
              disabled={
                !draft.title.trim() ||
                draft.checklist.some((c) => !c.text.trim())
              }
              onClick={async () => {
                if (
                  await change({
                    action: "edit",
                    title: draft.title,
                    notes: draft.notes,
                    revision: draft.revision,
                    checklist: draft.checklist,
                  })
                )
                  setDraft(null);
              }}
            >
              Save changes
            </button>
          </div>
        )}
      </section>
      <section className="border-t pt-5 space-y-3">
        <h2>Effort chief</h2>
        {effort.conversation.map((turn, i) => (
          <details
            key={turn.id}
            open={i === effort.conversation.length - 1}
            className="space-y-2"
          >
            <summary>{turn.question}</summary>
            <p className="whitespace-pre-wrap">{turn.answer}</p>
            <div className="flex gap-2 flex-wrap text-xs">
              {turn.sources.map((o, j) => (
                <span key={o.href}>
                  [{j + 1}] <OutputLink output={o} />
                </span>
              ))}
            </div>
            {active &&
              turn.proposals?.map((proposal, i) => (
                <div className="border-l-2 pl-3" key={i}>
                  <p>{proposal}</p>
                  <button
                    className={action + " mt-2"}
                    onClick={() => prepare(proposal)}
                  >
                    Review Relay draft
                  </button>
                </div>
              ))}
            {active && !turn.proposals?.length && (
              <button className={action} onClick={() => prepare(turn.answer)}>
                Use as Relay draft
              </button>
            )}
          </details>
        ))}
        {active && (
          <form
            className="space-y-2 rounded-lg border p-3 focus-within:border-ring"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              ref={input}
              className="w-full resize-y outline-none"
              rows={3}
              aria-label="Effort message"
              maxLength={mode === "ask" ? 5000 : 10000}
              placeholder={
                mode === "ask"
                  ? "Ask where things stand or think through a decision…"
                  : "What should Thunk work on?"
              }
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <div className="flex items-center flex-wrap gap-2">
              <select
                aria-label="Message type"
                className={field + " mr-auto"}
                value={mode}
                onChange={(e) => setMode(e.target.value)}
              >
                <option value="ask">Discuss with chief</option>
                <option value="send">New Relay</option>
              </select>
              <button disabled={!message.trim() || !!draft} className={primary}>
                {mode === "ask" ? "Ask chief" : "Send Relay"}
              </button>
            </div>
            {draft ? (
              <p className={subtle}>Save or cancel your edits first.</p>
            ) : mode === "ask" ? (
              <p className={subtle}>
                Uses your notes, checklist, pin titles and recent Relay answers.
                Discussion only.
              </p>
            ) : (
              <label className={subtle}>
                <input
                  type="checkbox"
                  checked={include}
                  onChange={(e) => setInclude(e.target.checked)}
                />{" "}
                Include the Effort title, first 4,000 characters of notes and up
                to three recent report excerpts
              </label>
            )}
          </form>
        )}
      </section>
      <section className="space-y-3 border-t pt-5">
        <div className="flex items-center justify-between gap-2">
          <h2>Relays · {requests.length}</h2>
          {active && (
            <button
              className={action}
              onClick={() => {
                setMode("send");
                input.current?.focus();
              }}
            >
              New Relay
            </button>
          )}
        </div>
        {active && related.length > 0 && (
          <div className="space-y-2 bg-muted/50 rounded p-3">
            <h3>Possibly related</h3>
            {related.map((r) => (
              <div className="flex items-center gap-2" key={r.id}>
                <Link
                  href={relayPath + "/" + r.id}
                  className="flex-1 truncate hover:underline"
                >
                  {r.title || r.text}
                </Link>
                <button
                  className={action}
                  onClick={() => void change({ action: "link", relay: r.id })}
                >
                  Link
                </button>
                <button
                  className={subtle}
                  onClick={() =>
                    void change({ action: "link", relay: r.id, remove: true })
                  }
                >
                  Dismiss
                </button>
              </div>
            ))}
          </div>
        )}
        <RelayList
          rows={requests}
          names={names}
          remove={
            active
              ? (id) => void change({ action: "link", relay: id, remove: true })
              : undefined
          }
        />
        {active && (
          <select
            className={field + " w-full"}
            aria-label="Link existing Relay"
            value=""
            onChange={(e) =>
              void change({ action: "link", relay: e.target.value })
            }
          >
            <option value="" disabled>
              Link an existing Relay…
            </option>
            {rows
              .filter((r) => !requests.includes(r))
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title || r.text.slice(0, 120)}
                </option>
              ))}
          </select>
        )}
      </section>
      <section className="space-y-3 border-t pt-5">
        <h2>Pinned material</h2>
        {effort.pins.map((p) => (
          <div className="flex justify-between gap-2" key={p.href}>
            <OutputLink output={p} />
            {active && (
              <button
                className={subtle}
                onClick={() => void change({ action: "unpin", href: p.href })}
              >
                Unpin
              </button>
            )}
          </div>
        ))}
        {active && <PinForm pin={pin} />}
      </section>
      {!!work.length && (
        <section className="space-y-4 border-t pt-5">
          <h2>Artifacts, tasks and workspaces</h2>
          {work.map((w) => (
            <div className="space-y-2" key={w.id}>
              <Link
                className={subtle + " underline"}
                href={relayPath + "/" + w.id}
              >
                {requests.find((r) => r.id === w.id)?.title || "Open Relay"}
              </Link>
              <Results
                work={w}
                row={requests.find((r) => r.id === w.id)!}
                pin={active ? pin : undefined}
              />
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function PinForm({ pin }: { pin: (o: Output) => Promise<boolean> }) {
  const [results, setResults] = useState<Output[]>([]);
  const [error, setError] = useState("");
  return (
    <details className="space-y-3">
      <summary>Add material</summary>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const q = new FormData(e.currentTarget).get("q");
          setError("");
          try {
            const res = await fetch(
              "/api/ambient/search?q=" + encodeURIComponent(String(q)),
            );
            if (!res.ok) throw Error("Search failed");
            const data = await res.json();
            setResults(data.results);
            if (!data.results.length) setError("No results");
          } catch {
            setError("Search unavailable");
          }
        }}
      >
        <input
          className={field + " flex-1"}
          name="q"
          required
          placeholder="Search Thunk"
          aria-label="Search material"
        />
        <button className={action}>Search</button>
      </form>
      {error && <p role="status">{error}</p>}
      {results.map((o, i) => (
        <button
          className="block text-left hover:underline"
          key={i}
          onClick={async () => {
            if (await pin({ label: o.label.slice(0, 200), href: o.href }))
              setResults([]);
          }}
        >
          + {o.label}
        </button>
      ))}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          if (
            await pin({
              label: String(data.get("label")),
              href: String(data.get("href")),
            })
          )
            form.reset();
        }}
      >
        <input
          className={field + " flex-1"}
          required
          name="label"
          placeholder="Link title"
          aria-label="Link title"
        />
        <input
          className={field + " flex-1"}
          required
          name="href"
          placeholder="URL or Thunk path"
          aria-label="Link address"
        />
        <button className={action}>Pin link</button>
      </form>
    </details>
  );
}
