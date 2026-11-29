import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join } from "node:path";
export interface TaskState {
  status: "running" | "completed" | "canceled" | "failed";
  timestamp: string;
}
export function readTaskState(lines: Iterable<string>): TaskState | null {
  let state: TaskState | null = null;
  for (const line of lines) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      r?.type !== "event_msg" ||
      typeof r.timestamp !== "string" ||
      !Number.isFinite(Date.parse(r.timestamp))
    )
      continue;
    const type = r.payload?.type;
    const status =
      type === "task_started"
        ? "running"
        : type === "task_complete"
          ? "completed"
          : type === "turn_aborted"
            ? "canceled"
            : null;
    if (status) state = { status, timestamp: r.timestamp };
  }
  return state;
}
export function createSessionReader(root: string) {
  let files = new Map<string, string>(),
    indexedAt = 0;
  const cache = new Map<string, { signature: string; state: TaskState | null }>();
  async function index() {
    if (Date.now() - indexedAt < 30_000) return;
    const next = new Map<string, string>();
    async function walk(dir: string): Promise<void> {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) {
          const id = e.name.match(/([a-f0-9-]{36})\.jsonl$/)?.[1];
          if (id) next.set(id, p);
        }
      }
    }
    await walk(root);
    files = next;
    indexedAt = Date.now();
  }
  return async (ids: string[]) => {
    await index();
    const result: Array<TaskState & { id: string }> = [];
    for (const id of ids) {
      const path = files.get(id);
      if (!path) continue;
      try {
        const before = await stat(path),
          signature = `${before.size}:${before.mtimeMs}`;
        let item = cache.get(id);
        if (item?.signature !== signature) {
          const stream = createReadStream(path, { encoding: "utf8" });
          const reader = createInterface({ input: stream, crlfDelay: Infinity });
          let state: TaskState | null = null;
          try {
            for await (const line of reader) {
              const next = readTaskState([line]);
              if (next) state = next;
            }
          } finally {
            reader.close();
            stream.destroy();
          }
          const after = await stat(path);
          if (signature !== `${after.size}:${after.mtimeMs}`) continue;
          item = { signature, state };
          cache.set(id, item);
        }
        if (item?.state) result.push({ id, ...item.state });
      } catch {
        /* An unavailable or changing transcript cannot establish a task state. */
      }
    }
    return result;
  };
}
