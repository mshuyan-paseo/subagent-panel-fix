import { DatabaseSync } from "node:sqlite";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, toNamespacedPath } from "node:path";

/** Shared read-only helpers for the Codex native state database. */
export function codexHomeDir(): string {
  return process.env.CODEX_HOME ?? join(homedir(), ".codex");
}

/** Latest state_N.sqlite in the Codex home, or null when it is unavailable. */
export async function latestStateDatabase(codexHome: string): Promise<string | null> {
  try {
    const names = (await readdir(codexHome)).filter((name) => /^state_\d+\.sqlite$/.test(name));
    names.sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]));
    return names[0] ? join(codexHome, names[0]) : null;
  } catch {
    return null;
  }
}

/**
 * Strict lexical containment: the file must stay inside the root on every
 * platform. Both sides are namespaced so Windows `\\?\` paths recorded by
 * newer Codex versions compare correctly against plain paths.
 */
export function isContainedPath(root: string, file: string): boolean {
  const rel = relative(toNamespacedPath(resolve(root)), toNamespacedPath(resolve(file)));
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith("..\\") &&
    !rel.startsWith("../") &&
    !isAbsolute(rel)
  );
}

/** Open a native database read-only and always close it, even when the reader throws. */
export function withReadOnlyDatabase<T>(path: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
