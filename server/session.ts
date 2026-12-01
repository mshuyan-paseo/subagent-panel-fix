import { DatabaseSync } from "node:sqlite";
import { createReadStream } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Transform } from "node:stream";
import { createZstdDecompress, zstdDecompressSync } from "node:zlib";
import { join, resolve } from "node:path";
import { isContainedPath, latestStateDatabase } from "./codex-sqlite";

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
    // Last event wins: a completed task may rerun, and an aborted turn is canceled.
    if (status) state = { status, timestamp: r.timestamp };
  }
  return state;
}

export const MAX_EVIDENCE_BYTES = 32 * 1024 * 1024;
export const MAX_STATE_IDS = 2000;
export const STATE_CACHE_ENTRIES = 2048;
const INDEX_TTL_MS = 30_000;

export interface SessionReaderOptions {
  maxFileBytes?: number;
  cacheEntries?: number;
  maxIds?: number;
  indexTtlMs?: number;
  /** Test hook: called once per actual evidence read (cache misses only). */
  onEvidenceRead?: (file: string) => void;
}

/** `size:mtimeMs:ctimeMs` signature; null when the file cannot be statted. */
export async function fileSignature(file: string): Promise<string | null> {
  try {
    const info = await stat(file);
    return info.isFile() ? `${info.size}:${info.mtimeMs}:${info.ctimeMs}` : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a rollout path recorded in the native database to a readable file that
 * stays inside codexHome. Archived rollouts may be zstd-compressed on disk while
 * the database still records the plain path, so `path + ".zst"` is tried too.
 * Symlinks may not escape the Codex home.
 */
export async function resolveRolloutFile(
  codexHome: string,
  rolloutPath: string,
): Promise<string | null> {
  if (typeof rolloutPath !== "string" || rolloutPath.length === 0) return null;
  if (!isContainedPath(codexHome, rolloutPath)) return null;
  const realRoot = await realpath(codexHome).catch(() => resolve(codexHome));
  const candidates = rolloutPath.endsWith(".zst")
    ? [rolloutPath]
    : [rolloutPath, rolloutPath + ".zst"];
  for (const candidate of candidates) {
    if (!isContainedPath(codexHome, candidate)) continue;
    try {
      const info = await stat(candidate);
      if (!info.isFile()) continue;
      const realFile = await realpath(candidate);
      if (!isContainedPath(realRoot, realFile)) continue;
      return candidate;
    } catch {
      /* Missing or unreadable candidate: try the compressed variant. */
    }
  }
  return null;
}

/** Upper bound for a streamed parent rollout transcript (decompressed bytes). */
export const MAX_PARENT_STREAM_BYTES = 128 * 1024 * 1024;

/**
 * Stream rollout lines; `.zst` files are decompressed on the fly. Read and
 * decompression failures propagate as catchable iterator errors, never as
 * uncaught stream `error` events, and every stream is cleaned up on exit.
 */
export async function* rolloutLines(file: string): AsyncGenerator<string> {
  const stream = createReadStream(file);
  let decomp: ReturnType<typeof createZstdDecompress> | undefined;
  let limiter: Transform | undefined;
  let input: NodeJS.ReadableStream = stream;
  if (file.endsWith(".zst")) {
    decomp = createZstdDecompress({ maxOutputLength: MAX_PARENT_STREAM_BYTES });
    stream.on("error", (err) => decomp!.destroy(err));
    // Node's streaming zstd ignores maxOutputLength, so the cap is also
    // enforced explicitly on the decompressed byte count.
    let total = 0;
    limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        total += chunk.length;
        if (total > MAX_PARENT_STREAM_BYTES)
          callback(new Error("Codex parent rollout exceeds the stream limit"));
        else callback(null, chunk);
      },
    });
    decomp.on("error", (err) => limiter!.destroy(err));
    input = stream.pipe(decomp).pipe(limiter);
  }
  const reader = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of reader) yield line;
  } finally {
    reader.close();
    limiter?.destroy();
    decomp?.destroy();
    stream.destroy();
  }
}

interface Evidence {
  signature: string;
  state: TaskState | null;
}

function isoTimestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Codex stores 10-digit Unix seconds; 13-digit millisecond values also occur.
    const ms = value < 1e11 ? value * 1000 : value;
    if (ms <= 8_640_000_000_000_000) return new Date(ms).toISOString();
    return null;
  }
  if (typeof value === "string" && Number.isFinite(Date.parse(value)))
    return new Date(value).toISOString();
  return null;
}

/**
 * Codex child task evidence reader.
 *
 * The latest `state_N.sqlite` `threads.rollout_path` locates each child rollout
 * directly, covering both `sessions/` and `archived_sessions/` (including
 * zstd-compressed archives). Only when the database is unavailable does the
 * reader fall back to scanning both directories. Archived children without an
 * explicit terminal event normalize to `canceled`, matching the daemon's
 * archive semantics; a live `task_started` without archive is never guessed.
 */
export function createSessionReader(
  codexHome: string,
  options: SessionReaderOptions = {},
): (ids: string[]) => Promise<Array<TaskState & { id: string }>> {
  const maxFileBytes = options.maxFileBytes ?? MAX_EVIDENCE_BYTES;
  const cacheEntries = options.cacheEntries ?? STATE_CACHE_ENTRIES;
  const maxIds = options.maxIds ?? MAX_STATE_IDS;
  const indexTtlMs = options.indexTtlMs ?? INDEX_TTL_MS;
  const cache = new Map<string, Evidence>();

  function cacheGet(file: string): Evidence | undefined {
    const hit = cache.get(file);
    if (hit) {
      cache.delete(file);
      cache.set(file, hit);
    }
    return hit;
  }
  function cacheSet(file: string, evidence: Evidence): void {
    cache.delete(file);
    cache.set(file, evidence);
    while (cache.size > cacheEntries) cache.delete(cache.keys().next().value!);
  }

  async function readEvidence(file: string): Promise<Evidence | null> {
    const before = await stat(file);
    if (!before.isFile() || before.size > maxFileBytes) return null;
    const signature = `${before.size}:${before.mtimeMs}:${before.ctimeMs}`;
    let state: TaskState | null;
    if (file.endsWith(".zst")) {
      const compressed = await readFile(file);
      // The decompressed transcript is bounded by the same single-file limit.
      const text = zstdDecompressSync(compressed, { maxOutputLength: maxFileBytes + 1 }).toString("utf8");
      state = readTaskState(text.split("\n"));
    } else {
      const stream = createReadStream(file, { encoding: "utf8" });
      const reader = createInterface({ input: stream, crlfDelay: Infinity });
      let current: TaskState | null = null;
      try {
        for await (const line of reader) {
          const next = readTaskState([line]);
          if (next) current = next;
        }
      } finally {
        reader.close();
        stream.destroy();
      }
      state = current;
    }
    const after = await stat(file);
    if (signature !== `${after.size}:${after.mtimeMs}:${after.ctimeMs}`) return null;
    return { signature, state };
  }

  async function evidenceFor(file: string): Promise<Evidence | null> {
    const signature = await fileSignature(file);
    if (!signature) return null;
    const cached = cacheGet(file);
    if (cached?.signature === signature) return cached;
    options.onEvidenceRead?.(file);
    try {
      const evidence = await readEvidence(file);
      if (evidence) cacheSet(file, evidence);
      return evidence;
    } catch {
      /* Missing, changing, oversized or corrupt evidence establishes no state. */
      return null;
    }
  }

  function normalize(
    state: TaskState | null,
    archived: boolean,
    fallbackTimestamp: string | null,
  ): TaskState | null {
    if (state && state.status !== "running") return state;
    if (archived && fallbackTimestamp) return { status: "canceled", timestamp: fallbackTimestamp };
    return state;
  }

  async function readViaDatabase(
    dbPath: string,
    ids: string[],
  ): Promise<Array<TaskState & { id: string }>> {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      let query;
      try {
        query = db.prepare(
          "SELECT rollout_path, archived, archived_at, updated_at FROM threads WHERE id = ?",
        );
      } catch {
        // Older schemas may lack the timestamp columns; the state columns suffice.
        query = db.prepare("SELECT rollout_path, archived FROM threads WHERE id = ?");
      }
      const result: Array<TaskState & { id: string }> = [];
      for (const id of ids) {
        try {
          const row = query.get(id) as Record<string, unknown> | undefined;
          if (!row) continue;
          const recorded = typeof row.rollout_path === "string" ? row.rollout_path : null;
          // A recorded path escaping codexHome is tampered evidence: skip the id entirely.
          if (recorded && !isContainedPath(codexHome, recorded)) continue;
          const archived = row.archived != null && Number(row.archived) !== 0;
          const file = recorded ? await resolveRolloutFile(codexHome, recorded) : null;
          const evidence = file ? await evidenceFor(file) : null;
          let fallbackTimestamp = isoTimestamp(row.archived_at) ?? isoTimestamp(row.updated_at);
          if (!fallbackTimestamp && file) {
            const info = await stat(file).catch(() => null);
            fallbackTimestamp = info ? info.mtime.toISOString() : null;
          }
          const state = normalize(evidence?.state ?? null, archived, fallbackTimestamp);
          if (state) result.push({ id, ...state });
        } catch {
          /* One unavailable child cannot establish a state for the others. */
        }
      }
      return result;
    } finally {
      db.close();
    }
  }

  let files = new Map<string, { file: string; archived: boolean }>();
  let indexedAt = 0;
  async function index(): Promise<void> {
    if (Date.now() - indexedAt < indexTtlMs) return;
    const next = new Map<string, { file: string; archived: boolean }>();
    async function walk(dir: string, archived: boolean): Promise<void> {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path, archived);
        else if (entry.isFile()) {
          const id = entry.name.match(/([a-f0-9-]{36})\.jsonl(?:\.zst)?$/i)?.[1];
          if (id) next.set(id, { file: path, archived });
        }
      }
    }
    // The live directory wins when a thread exists in both locations.
    await walk(join(codexHome, "archived_sessions"), true).catch(() => {});
    await walk(join(codexHome, "sessions"), false).catch(() => {});
    files = next;
    indexedAt = Date.now();
  }

  async function readViaScan(ids: string[]): Promise<Array<TaskState & { id: string }>> {
    await index();
    const result: Array<TaskState & { id: string }> = [];
    for (const id of ids) {
      const entry = files.get(id);
      if (!entry || !isContainedPath(codexHome, entry.file)) continue;
      try {
        const evidence = await evidenceFor(entry.file);
        let fallbackTimestamp: string | null = null;
        if (entry.archived) {
          const info = await stat(entry.file).catch(() => null);
          fallbackTimestamp = info ? info.mtime.toISOString() : null;
        }
        const state = normalize(evidence?.state ?? null, entry.archived, fallbackTimestamp);
        if (state) result.push({ id, ...state });
      } catch {
        /* An unavailable or changing transcript cannot establish a task state. */
      }
    }
    return result;
  }

  return async (ids: string[]) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0 || unique.length > maxIds) return [];
    const dbPath = await latestStateDatabase(codexHome);
    if (dbPath) {
      try {
        return await readViaDatabase(dbPath, unique);
      } catch {
        /* SQLite unavailable: fall back to the directory scan. */
      }
    }
    return readViaScan(unique);
  };
}
