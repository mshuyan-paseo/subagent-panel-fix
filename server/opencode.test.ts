import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { createOpenCodeSessionReader } from "./opencode";

const roots: string[] = [];
const updated = 1_792_800_000_000;
const idle = updated + 100;
const idleTimestamp = "2026-10-24T00:00:00.100Z";
const updatedTimestamp = "2026-10-24T00:00:00.000Z";

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(schema = true) {
  const root = mkdtempSync(join(tmpdir(), "paseo-opencode-reader-"));
  roots.push(root);
  const path = join(root, "opencode.db");
  const db = new DatabaseSync(path);
  if (schema)
    db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, parent_id TEXT, time_updated INTEGER NOT NULL,
      time_idle INTEGER, idle_outcome TEXT, time_suspended INTEGER
    );
    CREATE TABLE session_pending (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
      data TEXT NOT NULL, delivery TEXT, admitted_seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL
    );
  `);
  return { root, path, db };
}

function session(
  db: DatabaseSync,
  id: string,
  options: {
    parent?: string | null;
    updated?: number | string;
    idle?: number | string | null;
    outcome?: string | null;
    suspended?: number | null;
  } = {},
) {
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)").run(
    id,
    options.parent === undefined ? "parent" : options.parent,
    options.updated ?? updated,
    options.idle === undefined ? idle : options.idle,
    options.outcome === undefined ? "succeeded" : options.outcome,
    options.suspended ?? null,
  );
}

test.each([
  ["succeeded", "completed"],
  ["failed", "failed"],
  ["interrupted", "canceled"],
])("maps native idle outcome %s using the idle event timestamp", async (outcome, status) => {
  const { path, db } = fixture();
  try {
    session(db, "child", { outcome });
  } finally {
    db.close();
  }
  expect(await createOpenCodeSessionReader(path)(["child"])).toEqual([
    { id: "child", status, timestamp: idleTimestamp },
  ]);
});

test("an old active child stays running without an age cutoff", async () => {
  const { path, db } = fixture();
  try {
    session(db, "active", { idle: null, outcome: null });
  } finally {
    db.close();
  }
  expect(await createOpenCodeSessionReader(path)(["active"])).toEqual([
    { id: "active", status: "running", timestamp: updatedTimestamp },
  ]);
});

test.each([true, false])(
  "a live or shutdown-retained claim stays unsettled (prior idle: %s)",
  async (priorIdle) => {
    const { path, db } = fixture();
    try {
      session(db, "claimed", {
        suspended: idle + 100,
        idle: priorIdle ? idle : null,
        outcome: priorIdle ? "succeeded" : null,
      });
    } finally {
      db.close();
    }
    expect(await createOpenCodeSessionReader(path)(["claimed"])).toEqual([
      { id: "claimed", status: "running", timestamp: "2026-10-24T00:00:00.200Z" },
    ]);
  },
);

test("pending work keeps a child unsettled, including after an earlier success", async () => {
  const { path, db } = fixture();
  try {
    session(db, "waiting");
    db.prepare("INSERT INTO session_pending VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "input",
      "waiting",
      "user",
      "{}",
      "steer",
      1,
      idle + 200,
    );
  } finally {
    db.close();
  }
  expect(await createOpenCodeSessionReader(path)(["waiting"])).toEqual([
    { id: "waiting", status: "running", timestamp: "2026-10-24T00:00:00.300Z" },
  ]);
});

test("newer updates without a claim or pending work do not establish a current terminal state", async () => {
  const { path, db } = fixture();
  try {
    session(db, "changed", { updated: idle + 1 });
  } finally {
    db.close();
  }
  expect(await createOpenCodeSessionReader(path)(["changed"])).toEqual([]);
});

test("unknown outcomes, incomplete idle evidence, and invalid timestamps yield no evidence", async () => {
  const { path, db } = fixture();
  try {
    session(db, "unknown", { outcome: "future-outcome" });
    session(db, "missing-outcome", { outcome: null });
    session(db, "missing-idle", { idle: null });
    session(db, "bad-idle", { idle: "not-a-time" });
    session(db, "bad-updated", { updated: "not-a-time" });
    session(db, "out-of-range", { idle: 8_640_000_000_000_001 });
    session(db, "negative", { idle: -1 });
    session(db, "healthy");
  } finally {
    db.close();
  }
  expect(
    await createOpenCodeSessionReader(path)([
      "unknown",
      "missing-outcome",
      "missing-idle",
      "bad-idle",
      "bad-updated",
      "out-of-range",
      "negative",
    ]),
  ).toEqual([]);
  expect(await createOpenCodeSessionReader(path)(["unknown", "healthy", "missing-record"])).toEqual(
    [{ id: "healthy", status: "completed", timestamp: idleTimestamp }],
  );
});

test("only requested native children are evidence; missing IDs and root sessions are excluded", async () => {
  const { path, db } = fixture();
  try {
    session(db, "root", { parent: null });
    session(db, "empty-parent", { parent: "" });
    session(db, "unrequested");
  } finally {
    db.close();
  }
  const read = createOpenCodeSessionReader(path);
  expect(await read(["root", "empty-parent", "missing"])).toEqual([]);
  expect(await read([])).toEqual([]);
});

test("IDs are bound as SQLite parameters, including literal SQL-looking IDs", async () => {
  const { path, db } = fixture();
  const literal = "child'); DROP TABLE session_v2; --";
  try {
    session(db, literal);
    session(db, "other");
  } finally {
    db.close();
  }
  const read = createOpenCodeSessionReader(path);
  expect(await read(["' OR 1=1 --"])).toEqual([]);
  expect(await read([literal])).toEqual([
    { id: literal, status: "completed", timestamp: idleTimestamp },
  ]);
  expect(await read(["other"])).toHaveLength(1);
});

test.each(["all", "session_v2", "session_pending", "idle_outcome", "session_id", "time_created"])(
  "missing schema %s yields no evidence",
  async (missing) => {
    const { path, db } = fixture(missing !== "all");
    try {
      if (missing !== "all") session(db, "child");
      if (missing === "session_v2" || missing === "session_pending")
        db.exec(`DROP TABLE ${missing}`);
      if (missing === "idle_outcome") db.exec("ALTER TABLE session_v2 DROP COLUMN idle_outcome");
      if (missing === "session_id") db.exec("ALTER TABLE session_pending DROP COLUMN session_id");
      if (missing === "time_created")
        db.exec("ALTER TABLE session_pending DROP COLUMN time_created");
    } finally {
      db.close();
    }
    expect(await createOpenCodeSessionReader(path)(["child"])).toEqual([]);
  },
);

test("an absent database is not created", async () => {
  const { path, root, db } = fixture();
  db.close();
  const missing = join(root, "missing.db");
  const before = readdirSync(root);
  expect(await createOpenCodeSessionReader(missing)(["child"])).toEqual([]);
  expect(readdirSync(root)).toEqual(before);
  expect(readFileSync(path).length).toBeGreaterThan(0);
});

test("reads preserve database bytes, modification time, and directory contents, and see later native updates", async () => {
  const { path, root, db } = fixture();
  try {
    session(db, "child");
  } finally {
    db.close();
  }
  const before = readFileSync(path);
  const beforeStat = statSync(path);
  const files = readdirSync(root);
  const read = createOpenCodeSessionReader(path);
  expect(await read(["child"])).toEqual([
    { id: "child", status: "completed", timestamp: idleTimestamp },
  ]);
  expect(await read(["unknown"])).toEqual([]);
  expect(readFileSync(path)).toEqual(before);
  expect(statSync(path).mtimeMs).toBe(beforeStat.mtimeMs);
  expect(readdirSync(root)).toEqual(files);
  const writer = new DatabaseSync(path);
  try {
    writer
      .prepare("UPDATE session_v2 SET idle_outcome = ?, time_idle = ? WHERE id = ?")
      .run("failed", idle + 1, "child");
  } finally {
    writer.close();
  }
  expect(await read(["child"])).toEqual([
    { id: "child", status: "failed", timestamp: "2026-10-24T00:00:00.101Z" },
  ]);
});

test("reads committed WAL state while the native connection remains open without rewriting DB or WAL", async () => {
  const { path, root, db } = fixture();
  try {
    db.exec("PRAGMA journal_mode = WAL");
    session(db, "child", { outcome: "interrupted" });
    const before = readFileSync(path);
    const wal = readFileSync(`${path}-wal`);
    const files = readdirSync(root);
    expect(await createOpenCodeSessionReader(path)(["child"])).toEqual([
      { id: "child", status: "canceled", timestamp: idleTimestamp },
    ]);
    expect(readFileSync(path)).toEqual(before);
    expect(readFileSync(`${path}-wal`)).toEqual(wal);
    expect(readdirSync(root)).toEqual(files);
  } finally {
    db.close();
  }
});
