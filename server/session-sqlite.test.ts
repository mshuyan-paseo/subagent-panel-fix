import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, writeFile, rm, utimes, stat } from "node:fs/promises";
import { join, resolve, toNamespacedPath } from "node:path";
import { tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import {
  createSessionReader,
  resolveRolloutFile,
  rolloutLines,
  MAX_EVIDENCE_BYTES,
  MAX_STATE_IDS,
} from "./session";

const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const event = (type: string, timestamp = "2026-10-26T01:00:00Z") =>
  JSON.stringify({ type: "event_msg", timestamp, payload: { type } });
const transcript = (...types: string[]) => types.map((type) => event(type)).join("\n") + "\n";
const ARCHIVED_AT = Date.parse("2026-10-26T02:00:00Z");

interface Fixture {
  home: string;
  db: DatabaseSync;
  insert: (row: {
    id: string;
    rolloutPath: string | null;
    archived?: number;
    archivedAt?: number | null;
    updatedAt?: number | null;
  }) => void;
}
async function fixture(): Promise<Fixture> {
  const home = await mkdtemp(join(tmpdir(), "codex-session-"));
  await mkdir(join(home, "sessions", "2026", "10", "26"), { recursive: true });
  await mkdir(join(home, "archived_sessions"), { recursive: true });
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INTEGER DEFAULT 0, archived_at INTEGER, updated_at INTEGER, source TEXT)",
  );
  const statement = db.prepare(
    "INSERT INTO threads(id, rollout_path, archived, archived_at, updated_at) VALUES(?,?,?,?,?)",
  );
  return {
    home,
    db,
    insert: (row) =>
      statement.run(
        row.id,
        row.rolloutPath,
        row.archived ?? 0,
        row.archivedAt ?? null,
        row.updatedAt ?? ARCHIVED_AT,
      ),
  };
}
async function cleanup(f: Fixture) {
  f.db.close();
  await rm(f.home, { recursive: true, force: true });
}
const liveFile = (home: string, threadId: string) =>
  join(home, "sessions", "2026", "10", "26", `${threadId}.jsonl`);
const archivedFile = (home: string, threadId: string) =>
  join(home, "archived_sessions", `${threadId}.jsonl`);

test("rollout_path locates children in sessions/ and archived_sessions/, including zstd archives", async () => {
  const f = await fixture();
  try {
    const [a, b, c] = [id(1), id(2), id(3)];
    await writeFile(liveFile(f.home, a), transcript("task_started", "task_complete"));
    // The database records the plain path; only the compressed archive exists on disk.
    await writeFile(archivedFile(f.home, b) + ".zst", zstdCompressSync(transcript("task_started", "task_complete")));
    await writeFile(archivedFile(f.home, c) + ".zst", zstdCompressSync(transcript("task_started")));
    f.insert({ id: a, rolloutPath: liveFile(f.home, a) });
    f.insert({ id: b, rolloutPath: archivedFile(f.home, b), archived: 1, archivedAt: ARCHIVED_AT });
    f.insert({ id: c, rolloutPath: archivedFile(f.home, c), archived: 1, archivedAt: ARCHIVED_AT });
    const read = createSessionReader(f.home);
    const states = await read([a, b, c]);
    expect(states.map((s) => [s.id, s.status])).toEqual([
      [a, "completed"],
      [b, "completed"],
      [c, "canceled"],
    ]);
    expect(states[2].timestamp).toBe(new Date(ARCHIVED_AT).toISOString());
  } finally {
    await cleanup(f);
  }
});

test("the newest state_N.sqlite wins over older databases", async () => {
  const f = await fixture();
  try {
    const child = id(4);
    await writeFile(liveFile(f.home, child), transcript("task_started", "task_complete"));
    f.insert({ id: child, rolloutPath: liveFile(f.home, child) });
    const old = new DatabaseSync(join(f.home, "state_4.sqlite"));
    old.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INTEGER DEFAULT 0, archived_at INTEGER, updated_at INTEGER, source TEXT)");
    old.prepare("INSERT INTO threads(id, rollout_path) VALUES(?,?)").run(child, join(f.home, "missing.jsonl"));
    old.close();
    const states = await createSessionReader(f.home)([child]);
    expect(states).toMatchObject([{ id: child, status: "completed" }]);
  } finally {
    await cleanup(f);
  }
});

test("Windows namespaced rollout_path records resolve like plain paths", async () => {
  const f = await fixture();
  try {
    const child = id(25);
    const file = liveFile(f.home, child);
    await writeFile(file, transcript("task_started", "task_complete"));
    f.insert({ id: child, rolloutPath: toNamespacedPath(file) });
    expect(await createSessionReader(f.home)([child])).toMatchObject([
      { id: child, status: "completed" },
    ]);
    expect(await resolveRolloutFile(f.home, toNamespacedPath(file))).toBe(toNamespacedPath(file));
    // Namespacing must not smuggle an escaping path past containment.
    expect(await resolveRolloutFile(f.home, toNamespacedPath(resolve(f.home, "..", "outside.jsonl")))).toBeNull();
  } finally {
    await cleanup(f);
  }
});

test("a rollout_path escaping codexHome is rejected even when the thread is archived", async () => {
  const f = await fixture();
  try {
    const child = id(5);
    f.insert({
      id: child,
      rolloutPath: resolve(f.home, "..", "outside-evidence.jsonl"),
      archived: 1,
      archivedAt: ARCHIVED_AT,
    });
    expect(await createSessionReader(f.home)([child])).toEqual([]);
    expect(await resolveRolloutFile(f.home, resolve(f.home, "..", "outside-evidence.jsonl"))).toBeNull();
    expect(await resolveRolloutFile(f.home, join(f.home, "sessions", "..", "..", "etc", "passwd"))).toBeNull();
  } finally {
    await cleanup(f);
  }
});

test("the default single-file limit is 32MB and oversized evidence establishes nothing", async () => {
  const f = await fixture();
  try {
    const child = id(6);
    const file = liveFile(f.home, child);
    await writeFile(file, event("task_complete") + "\n" + " ".repeat(MAX_EVIDENCE_BYTES));
    expect((await stat(file)).size).toBeGreaterThan(MAX_EVIDENCE_BYTES);
    f.insert({ id: child, rolloutPath: file });
    expect(await createSessionReader(f.home)([child])).toEqual([]);
    // An archived child whose evidence is oversized still normalizes to canceled.
    f.db.prepare("UPDATE threads SET archived=1, archived_at=? WHERE id=?").run(ARCHIVED_AT, child);
    expect(await createSessionReader(f.home)([child])).toMatchObject([
      { id: child, status: "canceled" },
    ]);
  } finally {
    await cleanup(f);
  }
});

test("injected byte limits bound both plain and decompressed evidence", async () => {
  const f = await fixture();
  try {
    const [plain, bomb] = [id(7), id(8)];
    // The plain transcript is padded past the injected 1024-byte limit.
    await writeFile(liveFile(f.home, plain), transcript("task_started", "task_complete") + " ".repeat(2048));
    // A small compressed file whose decompressed transcript exceeds the limit.
    await writeFile(
      archivedFile(f.home, bomb) + ".zst",
      zstdCompressSync(" ".repeat(4096) + "\n" + event("task_complete")),
    );
    f.insert({ id: plain, rolloutPath: liveFile(f.home, plain) });
    f.insert({ id: bomb, rolloutPath: archivedFile(f.home, bomb) });
    const read = createSessionReader(f.home, { maxFileBytes: 1024 });
    expect(await read([plain, bomb])).toEqual([]);
    const generous = createSessionReader(f.home, { maxFileBytes: 8192 });
    expect(await generous([plain, bomb])).toMatchObject([
      { id: plain, status: "completed" },
      { id: bomb, status: "completed" },
    ]);
  } finally {
    await cleanup(f);
  }
});

test("the size:mtimeMs:ctimeMs signature cache avoids rereads and notices every change", async () => {
  const f = await fixture();
  try {
    const child = id(9);
    const file = liveFile(f.home, child);
    await writeFile(file, transcript("task_started", "task_complete"));
    f.insert({ id: child, rolloutPath: file });
    const reads: string[] = [];
    const read = createSessionReader(f.home, { onEvidenceRead: (path) => reads.push(path) });
    expect(await read([child])).toMatchObject([{ status: "completed" }]);
    expect(reads).toHaveLength(1);
    expect(await read([child])).toMatchObject([{ status: "completed" }]);
    expect(reads).toHaveLength(1);
    // A changed transcript with a new mtime invalidates the cached signature.
    const info = await stat(file);
    await writeFile(file, transcript("task_started", "turn_aborted"));
    await utimes(file, info.atime, new Date(info.mtimeMs + 5000));
    expect(await read([child])).toMatchObject([{ status: "canceled" }]);
    expect(reads).toHaveLength(2);
    // A recreated file with restored mtime still has a new ctime: it must be reread.
    const before = await stat(file);
    await rm(file);
    await writeFile(file, transcript("task_started", "task_complete"));
    await utimes(file, before.atime, before.mtime);
    expect(await read([child])).toMatchObject([{ status: "completed" }]);
    expect(reads).toHaveLength(3);
  } finally {
    await cleanup(f);
  }
});

test("the evidence cache is an LRU bounded by its entry limit", async () => {
  const f = await fixture();
  try {
    const [a, b] = [id(10), id(11)];
    for (const child of [a, b]) {
      await writeFile(liveFile(f.home, child), transcript("task_started", "task_complete"));
      f.insert({ id: child, rolloutPath: liveFile(f.home, child) });
    }
    const reads: string[] = [];
    const read = createSessionReader(f.home, {
      cacheEntries: 1,
      onEvidenceRead: (path) => reads.push(path),
    });
    await read([a]);
    await read([b]);
    await read([a]);
    expect(reads).toHaveLength(3);
    await read([a]);
    expect(reads).toHaveLength(3);
  } finally {
    await cleanup(f);
  }
});

test("reruns and aborts settle by the last lifecycle event", async () => {
  const f = await fixture();
  try {
    const cases: Array<[number, string[], string]> = [
      [12, ["task_complete", "task_started"], "running"],
      [13, ["task_started", "turn_aborted"], "canceled"],
      [14, ["task_complete", "task_started", "task_complete"], "completed"],
      [15, ["task_started", "task_complete", "turn_aborted", "task_started", "task_complete"], "completed"],
    ];
    for (const [n, types] of cases) {
      await writeFile(liveFile(f.home, id(n)), transcript(...types));
      f.insert({ id: id(n), rolloutPath: liveFile(f.home, id(n)) });
    }
    const states = await createSessionReader(f.home)(cases.map(([n]) => id(n)));
    expect(states.map((s) => s.status)).toEqual(cases.map(([, , status]) => status));
  } finally {
    await cleanup(f);
  }
});

test("archived children without terminal evidence normalize to canceled; live children are never guessed", async () => {
  const f = await fixture();
  try {
    const [started, missing, live, settled] = [id(16), id(17), id(18), id(19)];
    await writeFile(liveFile(f.home, started), transcript("task_started"));
    await writeFile(liveFile(f.home, live), transcript("task_started"));
    await writeFile(liveFile(f.home, settled), transcript("task_started", "task_complete"));
    f.insert({ id: started, rolloutPath: liveFile(f.home, started), archived: 1, archivedAt: ARCHIVED_AT });
    f.insert({ id: missing, rolloutPath: archivedFile(f.home, missing), archived: 1, archivedAt: ARCHIVED_AT });
    f.insert({ id: live, rolloutPath: liveFile(f.home, live) });
    f.insert({ id: settled, rolloutPath: liveFile(f.home, settled), archived: 1, archivedAt: ARCHIVED_AT });
    const states = await createSessionReader(f.home)([started, missing, live, settled]);
    expect(states.map((s) => [s.id, s.status])).toEqual([
      [started, "canceled"],
      [missing, "canceled"],
      [live, "running"],
      [settled, "completed"],
    ]);
  } finally {
    await cleanup(f);
  }
});

test("archived_at accepts 10-digit Unix seconds and 13-digit milliseconds", async () => {
  const f = await fixture();
  try {
    const [secs, millis] = [id(27), id(28)];
    const unixSeconds = 1791913089; // 2026-10-13, as stored by the real state_5.sqlite
    await writeFile(liveFile(f.home, secs), transcript("task_started"));
    await writeFile(liveFile(f.home, millis), transcript("task_started"));
    f.insert({ id: secs, rolloutPath: liveFile(f.home, secs), archived: 1, archivedAt: unixSeconds });
    f.insert({ id: millis, rolloutPath: liveFile(f.home, millis), archived: 1, archivedAt: ARCHIVED_AT });
    const states = await createSessionReader(f.home)([secs, millis]);
    expect(states[0]).toMatchObject({
      id: secs,
      status: "canceled",
      timestamp: new Date(unixSeconds * 1000).toISOString(),
    });
    expect(states[0].timestamp.startsWith("2026-")).toBe(true);
    expect(states[1].timestamp).toBe(new Date(ARCHIVED_AT).toISOString());
  } finally {
    await cleanup(f);
  }
});

test("a corrupt compressed rollout degrades safely without uncaught stream errors", async () => {
  const f = await fixture();
  try {
    const child = id(26);
    const corrupt = archivedFile(f.home, child) + ".zst";
    await writeFile(corrupt, Buffer.from("this is not a valid zstd frame"));
    f.insert({ id: child, rolloutPath: archivedFile(f.home, child) });
    expect(await createSessionReader(f.home)([child])).toEqual([]);
    // Direct iteration surfaces a catchable error, never an uncaught 'error' event.
    let caught: unknown = null;
    try {
      for await (const _line of rolloutLines(corrupt)) {
        /* drain */
      }
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeTruthy();
  } finally {
    await cleanup(f);
  }
});

test("older schemas without timestamp columns still read state and use the file mtime fallback", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-session-old-"));
  const db = new DatabaseSync(join(home, "state_1.sqlite"));
  try {
    await mkdir(join(home, "archived_sessions"), { recursive: true });
    db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INTEGER DEFAULT 0)");
    const child = id(20);
    const file = join(home, "archived_sessions", `${child}.jsonl`);
    await writeFile(file, transcript("task_started"));
    db.prepare("INSERT INTO threads(id, rollout_path, archived) VALUES(?,?,1)").run(child, file);
    const states = await createSessionReader(home)([child]);
    expect(states).toMatchObject([{ id: child, status: "canceled" }]);
    expect(states[0].timestamp).toBe((await stat(file)).mtime.toISOString());
  } finally {
    db.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("more than 2000 unique ids establish nothing", async () => {
  const f = await fixture();
  try {
    const read = createSessionReader(f.home);
    const ids = Array.from({ length: MAX_STATE_IDS + 1 }, (_, n) => id(n + 100));
    expect(await read(ids)).toEqual([]);
    expect(await read([])).toEqual([]);
  } finally {
    await cleanup(f);
  }
});

test("without SQLite the directory scan covers sessions/ and archived_sessions/ including zst", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-session-scan-"));
  try {
    await mkdir(join(home, "sessions", "2026", "10", "26"), { recursive: true });
    await mkdir(join(home, "archived_sessions"), { recursive: true });
    const [a, b, c] = [id(21), id(22), id(23)];
    await writeFile(join(home, "sessions", "2026", "10", "26", `${a}.jsonl`), transcript("task_started", "task_complete"));
    await writeFile(join(home, "archived_sessions", `${b}.jsonl.zst`), zstdCompressSync(transcript("task_started")));
    await writeFile(join(home, "archived_sessions", `${c}.jsonl`), transcript("task_started", "task_complete"));
    const states = await createSessionReader(home)([a, b, c]);
    expect(states.map((s) => [s.id, s.status])).toEqual([
      [a, "completed"],
      [b, "canceled"],
      [c, "completed"],
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("the native database is only read, never modified", async () => {
  const f = await fixture();
  try {
    const child = id(24);
    await writeFile(liveFile(f.home, child), transcript("task_started", "task_complete"));
    f.insert({ id: child, rolloutPath: liveFile(f.home, child) });
    const before = f.db.prepare("SELECT * FROM threads").all();
    await createSessionReader(f.home)([child]);
    expect(f.db.prepare("SELECT * FROM threads").all()).toEqual(before);
  } finally {
    await cleanup(f);
  }
});
