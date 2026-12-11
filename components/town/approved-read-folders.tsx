"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/client/api";

export function ApprovedReadFolders({ id }: { id: string }) {
  const [folders, setFolders] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.approvedReadFolders(id).then(
      ({ folders }) => { if (!cancelled) setFolders(folders); },
      (err: Error) => { if (!cancelled) setError(err.message); },
    );
    return () => { cancelled = true; };
  }, [id]);

  async function remove(folder: string) {
    setRemoving(folder);
    setError(null);
    try {
      setFolders((await api.revokeReadFolder(id, folder)).folders);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRemoving(null);
    }
  }

  return (
    <section className="flex flex-col gap-2 rounded-md border p-3">
      <h4 className="text-sm font-medium">Approved read folders</h4>
      {folders?.length ? (
        <ul className="flex flex-col gap-2">
          {folders.map((folder) => (
            <li key={folder} className="flex items-center justify-between gap-3">
              <span className="break-all font-mono text-xs">{folder}</span>
              <Button type="button" size="sm" variant="outline" aria-label={`Remove approval for ${folder}`} disabled={removing !== null} onClick={() => void remove(folder)}>
                {removing === folder ? "Removing…" : "Remove"}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        !error && <p className="text-muted-foreground text-xs">
          {folders ? "Choose “Always allow folder reads” on a Claude Read prompt to save an approval for this project." : "Loading…"}
        </p>
      )}
      {error && <p role="alert" className="text-destructive text-xs">{error}</p>}
    </section>
  );
}
