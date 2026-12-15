"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { effortPath } from "@/lib/efforts/types";

export function EffortLinks() {
  const [items, setItems] = useState<{ id: string; title: string }[]>([]);
  const path = usePathname();
  useEffect(() => {
    let controller: AbortController;
    const refresh = () => {
      controller?.abort();
      controller = new AbortController();
      void fetch("/api/efforts", { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : []))
        .then(setItems)
        .catch(() => {});
    };
    refresh();
    window.addEventListener("efforts-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("efforts-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  if (!items.length) return null;
  return (
    <nav
      aria-label="My Efforts"
      className="max-h-[30dvh] overflow-auto border-t px-3 py-3 text-sm"
    >
      <h2 className="text-xs font-medium text-muted-foreground px-1 pb-1">
        My Efforts
      </h2>
      {items.map((e) => (
        <Link
          key={e.id}
          href={effortPath + "/" + e.id}
          aria-current={path === effortPath + "/" + e.id ? "page" : undefined}
          className="block rounded px-1.5 py-1 truncate hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent"
          title={e.title}
        >
          {e.title}
        </Link>
      ))}
    </nav>
  );
}
