"use client";

import { confirm } from "@/components/confirm";

export function confirmReadFolder(folder: string) {
  return confirm({
    title: "Always allow reads in this folder?",
    description: <>
      <span className="block break-all font-mono">{folder}</span>
      Claude can read files in this folder and its subfolders across all sessions in this project. Remove this approval in Project Settings → Approved read folders.
    </>,
    action: "Always allow reads",
  });
}
