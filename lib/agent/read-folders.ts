import "server-only";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { integrationsFile } from "@/lib/integrations/config";

function insideReadFolder(folder: string, file: string) {
  const relative = path.relative(folder, file);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function matchesReadFolder(folder: string, target: { folder: string; file: string }) {
  return insideReadFolder(folder, target.file) && (folder === target.folder || insideReadFolder(folder, target.folder));
}

/** Offer the actual parent directory and check the target too, so links cannot extend an approval. */
export async function readFolderTarget(input: Record<string, unknown>) {
  const file = input.file_path;
  if (typeof file !== "string" || !path.isAbsolute(file) || file.split(path.sep).includes("..")) return null;
  try {
    const [folder, target, credentials] = await Promise.all([
      realpath(path.dirname(file)),
      realpath(file),
      realpath(integrationsFile()).catch(() => null),
    ]);
    if (target === credentials) return null;
    if (folder === path.parse(folder).root || /[\p{Cc}\p{Cf}]/u.test(folder) || !insideReadFolder(folder, target)) return null;
    return (await stat(target)).isFile() ? { folder, file: target } : null;
  } catch {
    return null;
  }
}
