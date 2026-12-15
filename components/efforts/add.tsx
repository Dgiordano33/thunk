"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { effortPath, relayPath, type Output } from "@/lib/efforts/types";

export function AddToEffort({
  item,
  close,
}: {
  item: Output;
  close: () => void;
}) {
  const router = useRouter();
  const [options, setOptions] = useState<{ id: string; title: string }[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/efforts", { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(setOptions)
      .catch(() => {
        if (!controller.signal.aborted) setError("Could not load Efforts");
      });
    return () => controller.abort();
  }, []);
  const submit = async (target: { id: string } | { title: string }) => {
    if (busy) return;
    setBusy(true);
    try {
      const source = item.href.startsWith(relayPath + "/")
        ? { relay: item.href.slice(relayPath.length + 1) }
        : { output: { label: item.label.slice(0, 200), href: item.href } };
      const action =
        "title" in target ? "create" : "relay" in source ? "link" : "pin";
      const response = await fetch("/api/efforts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...source, ...target, action }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      window.dispatchEvent(new Event("efforts-changed"));
      close();
      router.push(effortPath + "/" + data.id);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset disabled={busy} className="space-y-3 min-w-0 p-3 text-sm">
      <h2 className="font-semibold">Add to Effort</h2>
      <p className="truncate text-muted-foreground">{item.label}</p>
      {error && <p role="alert">{error}</p>}
      <div className="max-h-60 overflow-auto">
        {options.map((e) => (
          <button
            type="button"
            key={e.id}
            className="block w-full text-left truncate rounded px-2 py-2 hover:bg-accent"
            onClick={() => void submit({ id: e.id })}
          >
            {e.title}
          </button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit({
            title: String(new FormData(e.currentTarget).get("title")),
          });
        }}
      >
        <input
          name="title"
          className="min-w-0 flex-1 border rounded p-2"
          required
          maxLength={200}
          placeholder="New Effort"
          aria-label="New Effort title"
        />
        <button>Create</button>
      </form>
      <button type="button" onClick={close}>
        Cancel
      </button>
    </fieldset>
  );
}
