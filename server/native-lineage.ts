import { DatabaseSync } from "node:sqlite";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const LIMIT = 100;
const MAX_METADATA_BYTES = 1024 * 1024;

export function forkParentFromMetadata(line: string, expectedId: string): string | null {
  const record = JSON.parse(line.replace(/^\uFEFF/, ""));
  if (record?.type !== "session_meta" || record.payload?.id !== expectedId)
    throw Error("Codex fork metadata does not match the native session");
  const parent = record.payload.forked_from_id;
  if (parent == null) return null;
  if (typeof parent !== "string" || !UUID.test(parent) || parent === expectedId)
    throw Error("Invalid Codex fork ancestor");
  return parent;
}

export async function resolveForkLineage(
  current: string,
  lookup: (id: string) => Promise<string | null>,
): Promise<string[]> {
  const result: string[] = [];
  let id: string | null = current;
  while (id) {
    if (!UUID.test(id) || result.includes(id) || result.length >= LIMIT)
      throw Error("Codex fork lineage is invalid or exceeds its limit");
    result.push(id);
    id = await lookup(id);
  }
  return result;
}

/** Provider-owned metadata proves ancestry; the client cannot supply additional roots. */
export async function readCodexParentLineage(
  current: string,
  databasePath: string,
  codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex"),
): Promise<string[]> {
  const roots = await Promise.all(["sessions", "archived_sessions"].map(async name => {
    const root = join(codexHome, name);
    return realpath(root).catch(() => resolve(root));
  }));
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const query = db.prepare("SELECT id,rollout_path FROM threads WHERE id = ?");
    return await resolveForkLineage(current, async id => {
      const row = query.get(id);
      if (!row || typeof row.rollout_path !== "string")
        throw Error("Codex fork ancestor metadata is unavailable");
      const file = await realpath(row.rollout_path);
      if (!roots.some(root => {
        const child = relative(root, file);
        return child !== "" && !isAbsolute(child) && child !== ".." && !child.startsWith("..\\") && !child.startsWith("../");
      })) throw Error("Codex fork metadata is outside the session directories");
      const handle = await open(file, "r");
      try {
        const buffer = Buffer.alloc(MAX_METADATA_BYTES + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const newline = buffer.indexOf(10, 0);
        const end = newline >= 0 && newline < bytesRead ? newline : bytesRead;
        if (end > MAX_METADATA_BYTES) throw Error("Codex fork metadata exceeds its limit");
        return forkParentFromMetadata(buffer.subarray(0, end).toString("utf8"), id);
      } finally { await handle.close(); }
    });
  } finally { db.close(); }
}
