"use client";
import { useEffect, useState } from "react";
import type { Capture } from "@/lib/capture/types";
export function CaptureInput({
  disabled = false,
  onSent,
  showEfforts = false,
}: {
  showEfforts?: boolean;
  disabled?: boolean;
  onSent?: (row: Capture) => void;
}) {
  const [efforts, setEfforts] = useState<{ id: string; title: string }[]>([]);
  const [effortId, setEffortId] = useState("");
  useEffect(() => {
    if (showEfforts)
      void fetch("/api/efforts")
        .then((r) => (r.ok ? r.json() : []))
        .then(setEfforts)
        .catch(() => {});
  }, [showEfforts]);
  const [text, setText] = useState("");
  useEffect(() => {
    setText(sessionStorage.getItem("capture-draft") || "");
  }, []);
  const change = (value: string) => {
    setText(value);
    sessionStorage.setItem("capture-draft", value);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || disabled || !text.trim()) return;
        setBusy(true);
        setError("");
        try {
          const r = await fetch("/api/captures", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text, effortId: effortId || undefined }),
          });
          const data = await r.json();
          if (!r.ok) throw new Error(data.error);
          change("");
          onSent?.(data);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="flex gap-2">
        <input
          aria-label="Relay a thought"
          autoFocus
          className="w-full rounded border bg-background p-3 text-sm"
          placeholder={disabled ? "Too many open thoughts" : "Relay a thought…"}
          maxLength={10000}
          value={text}
          disabled={disabled || busy}
          onChange={(e) => change(e.target.value)}
        />
        <button
          disabled={disabled || busy || !text.trim()}
          className="rounded border px-3 text-sm"
        >
          {busy ? "Sending…" : "Relay"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      {efforts.length > 0 && (
        <select
          disabled={busy}
          aria-label="Attach to Effort"
          className="mt-2 max-w-full rounded border bg-background p-2 text-sm"
          value={effortId}
          onChange={(e) => setEffortId(e.target.value)}
        >
          <option value="">Standalone Relay</option>
          {efforts.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
            </option>
          ))}
        </select>
      )}
    </form>
  );
}
