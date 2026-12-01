import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, writeFile, readFile, rm, utimes, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import {
  aggregateCallStates,
  createHistoryStateReader,
  spawnEvidenceFromRecords,
} from "./history-state";

const id = (n: number) => `${String(n).padStart(8, "0")}-2222-4222-8222-222222222222`;
const PARENT = id(1);
const event = (type: string, timestamp = "2026-10-26T01:00:00Z") =>
  JSON.stringify({ type: "event_msg", timestamp, payload: { type } });
const transcript = (...types: string[]) => types.map((type) => event(type)).join("\n") + "\n";
const spawnCall = (callId: string) => ({
  type: "response_item",
  timestamp: "2026-10-26T01:00:00Z",
  payload: {
    type: "function_call",
    name: "spawn_agent",
    call_id: callId,
    arguments: JSON.stringify({ task_name: "synthetic", message: "never read into evidence" }),
  },
});
const activity = (kind: string, activityId: string, threadId: string) => ({
  type: "event_msg",
  timestamp: "2026-10-26T01:00:00Z",
  payload: {
    type: "item_completed",
    item: { type: "SubAgentActivity", kind, id: activityId, agent_thread_id: threadId, agent_path: "/root/synthetic" },
  },
});
const meta = (threadId: string, forkedFrom?: string) =>
  JSON.stringify({
    type: "session_meta",
    timestamp: "2026-10-26T00:00:00Z",
    payload: { id: threadId, ...(forkedFrom ? { forked_from_id: forkedFrom } : {}) },
  });
const source = (parent: string) => JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: parent } } });

test("structured spawn evidence maps call ids to receiver threads without touching prompts", () => {
  const [t1, t2, t3] = [id(2), id(3), id(4)];
  const receivers = spawnEvidenceFromRecords([
    spawnCall("call_a"),
    activity("started", "call_a", t1),
    activity("completed", "subagent-completed-1", t1),
    activity("interacted", "subagent-interacted-1", t1),
    spawnCall("call_b"),
    {
      type: "response_item",
      payload: {
        type: "function_call_output",
        call_id: "call_b",
        output: JSON.stringify({ agents: [{ agent_name: "/root", agent_status: "running", agent_id: t2 }] }),
      },
    },
    { type: "event_msg", payload: { type: "collab_agent_tool_call", call_id: "call_c", receiver_thread_ids: [t3] } },
    { type: "response_item", payload: { type: "function_call", name: "wait", call_id: "call_wait" } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "call_wait", output: JSON.stringify({ agents: [{ agent_id: t1 }] }) } },
    activity("started", "call_bad", "not-a-uuid"),
    { type: "event_msg", payload: { type: "item_completed", item: { type: "SubAgentActivity", kind: "started", id: 42, agent_thread_id: t1 } } },
  ]);
  expect([...receivers.entries()]).toEqual([
    ["call_a", [t1]],
    ["call_b", [t2]],
    ["call_c", [t3]],
  ]);
});

test("daemon aggregation: any failed fails, any canceled cancels, only all-completed completes", () => {
  const [t1, t2, t3, t4] = [id(2), id(3), id(4), id(5)];
  const receivers = new Map([
    ["failed-wins", [t1, t2]],
    ["canceled-wins", [t1, t3]],
    ["all-completed", [t1, t1]],
    ["running-unknown", [t1, t4]],
    ["missing-evidence", [t1, id(99)]],
    ["empty", []],
  ]);
  const states = new Map<string, "running" | "completed" | "canceled" | "failed">([
    [t1, "completed"],
    [t2, "failed"],
    [t3, "canceled"],
    [t4, "running"],
  ]);
  expect(aggregateCallStates(receivers, states)).toEqual([
    { callId: "failed-wins", status: "failed", receiverThreadIds: [t1, t2] },
    { callId: "canceled-wins", status: "canceled", receiverThreadIds: [t1, t3] },
    { callId: "all-completed", status: "completed", receiverThreadIds: [t1, t1] },
  ]);
  const running = new Map<string, "running" | "completed" | "canceled" | "failed">([[t1, "running"]]);
  expect(aggregateCallStates(new Map([["live", [t1]]]), running)).toEqual([]);
});

interface Fixture {
  home: string;
  db: DatabaseSync;
  thread: (threadId: string, rolloutPath: string | null, opts?: { archived?: number; parent?: string }) => void;
}
async function fixture(): Promise<Fixture> {
  const home = await mkdtemp(join(tmpdir(), "codex-history-"));
  await mkdir(join(home, "sessions"), { recursive: true });
  await mkdir(join(home, "archived_sessions"), { recursive: true });
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INTEGER DEFAULT 0, archived_at INTEGER, updated_at INTEGER, source TEXT)",
  );
  const statement = db.prepare(
    "INSERT INTO threads(id, rollout_path, archived, archived_at, updated_at, source) VALUES(?,?,?,?,?,?)",
  );
  return {
    home,
    db,
    thread: (threadId, rolloutPath, opts = {}) =>
      statement.run(
        threadId,
        rolloutPath,
        opts.archived ?? 0,
        Date.parse("2026-10-26T02:00:00Z"),
        Date.parse("2026-10-26T02:00:00Z"),
        opts.parent ? source(opts.parent) : null,
      ),
  };
}
async function cleanup(f: Fixture) {
  f.db.close();
  await rm(f.home, { recursive: true, force: true });
}
const file = (home: string, threadId: string) => join(home, "sessions", `${threadId}.jsonl`);

async function seedFamily(f: Fixture) {
  const [c1, c2] = [id(2), id(3)];
  await writeFile(file(f.home, PARENT), [
    meta(PARENT),
    JSON.stringify(spawnCall("call_a")),
    JSON.stringify(activity("started", "call_a", c1)),
    JSON.stringify(activity("completed", "subagent-completed-1", c1)),
    JSON.stringify(spawnCall("call_b")),
    JSON.stringify(activity("started", "call_b", c2)),
  ].join("\n") + "\n");
  await writeFile(file(f.home, c1), transcript("task_started", "task_complete"));
  await writeFile(join(f.home, "archived_sessions", `${c2}.jsonl.zst`), zstdCompressSync(transcript("task_started")));
  f.thread(PARENT, file(f.home, PARENT));
  f.thread(c1, file(f.home, c1), { parent: PARENT });
  f.thread(c2, join(f.home, "archived_sessions", `${c2}.jsonl`), { parent: PARENT, archived: 1 });
  return [c1, c2] as const;
}

test("verified history states combine rollout mapping, zst archives and the archived fallback", async () => {
  const f = await fixture();
  try {
    await seedFamily(f);
    const read = createHistoryStateReader(f.home);
    expect(await read({ parentNativeId: PARENT })).toEqual([
      { callId: "call_a", status: "completed", receiverThreadIds: [id(2)] },
      { callId: "call_b", status: "canceled", receiverThreadIds: [id(3)] },
    ]);
  } finally {
    await cleanup(f);
  }
});

test("a compressed archived parent rollout is scanned through its recorded plain path", async () => {
  const f = await fixture();
  try {
    const [c1] = await seedFamily(f);
    const plain = file(f.home, PARENT);
    const content = await readFile(plain);
    await rm(plain);
    await writeFile(plain + ".zst", zstdCompressSync(content));
    const read = createHistoryStateReader(f.home);
    expect(await read({ parentNativeId: PARENT, callIds: ["call_a"] })).toEqual([
      { callId: "call_a", status: "completed", receiverThreadIds: [c1] },
    ]);
  } finally {
    await cleanup(f);
  }
});

test("hints are accepted only for threads whose native parentage is verified", async () => {
  const f = await fixture();
  try {
    const [c1] = await seedFamily(f);
    const foreign = id(50);
    await writeFile(file(f.home, foreign), transcript("task_started", "task_complete"));
    f.thread(foreign, file(f.home, foreign), { parent: id(90) });
    const read = createHistoryStateReader(f.home);
    const states = await read({
      parentNativeId: PARENT,
      hints: {
        call_hint: [c1],
        call_foreign: [foreign],
        call_unknown: [id(51)],
        call_self: [PARENT],
      },
    });
    expect(states.map((s) => s.callId).sort()).toEqual(["call_a", "call_b", "call_hint"]);
    expect(states.find((s) => s.callId === "call_hint")).toMatchObject({
      status: "completed",
      receiverThreadIds: [c1],
    });
  } finally {
    await cleanup(f);
  }
});

test("fork ancestry accepts children spawned by a verified ancestor thread", async () => {
  const f = await fixture();
  try {
    const ancestor = id(60);
    const child = id(61);
    await writeFile(file(f.home, ancestor), meta(ancestor) + "\n");
    await writeFile(file(f.home, PARENT), meta(PARENT, ancestor) + "\n");
    await writeFile(file(f.home, child), transcript("task_started", "task_complete"));
    f.thread(ancestor, file(f.home, ancestor));
    f.thread(PARENT, file(f.home, PARENT));
    f.thread(child, file(f.home, child), { parent: ancestor });
    const read = createHistoryStateReader(f.home);
    expect(await read({ parentNativeId: PARENT, hints: { call_fork: [child] } })).toEqual([
      { callId: "call_fork", status: "completed", receiverThreadIds: [child] },
    ]);
  } finally {
    await cleanup(f);
  }
});

test("callIds filter the result and unknown calls are never guessed", async () => {
  const f = await fixture();
  try {
    await seedFamily(f);
    const read = createHistoryStateReader(f.home);
    expect(await read({ parentNativeId: PARENT, callIds: ["call_b"] })).toEqual([
      { callId: "call_b", status: "canceled", receiverThreadIds: [id(3)] },
    ]);
    expect(await read({ parentNativeId: PARENT, callIds: ["call_missing"] })).toEqual([]);
  } finally {
    await cleanup(f);
  }
});

test("merging hints never pollutes the cached parent scan result", async () => {
  const f = await fixture();
  try {
    const [c1] = await seedFamily(f);
    const scans: string[] = [];
    const read = createHistoryStateReader(f.home, { onRolloutScan: (parent) => scans.push(parent) });
    const withHints = await read({ parentNativeId: PARENT, hints: { call_hint: [c1] } });
    expect(withHints.map((s) => s.callId)).toContain("call_hint");
    const withoutHints = await read({ parentNativeId: PARENT });
    expect(scans).toHaveLength(1); // the second call hit the scan cache
    expect(withoutHints.map((s) => s.callId)).toEqual(["call_a", "call_b"]);
    expect(withoutHints.find((s) => s.callId === "call_a")?.receiverThreadIds).toEqual([c1]);
  } finally {
    await cleanup(f);
  }
});

test("the parent rollout scan is cached by signature and invalidated by growth", async () => {
  const f = await fixture();
  try {
    await seedFamily(f);
    const scans: string[] = [];
    const read = createHistoryStateReader(f.home, { onRolloutScan: (parent) => scans.push(parent) });
    await read({ parentNativeId: PARENT });
    await read({ parentNativeId: PARENT });
    expect(scans).toHaveLength(1);
    const parentFile = file(f.home, PARENT);
    const info = await stat(parentFile);
    await utimes(parentFile, info.atime, new Date(info.mtimeMs + 5000));
    await read({ parentNativeId: PARENT });
    expect(scans).toHaveLength(2);
  } finally {
    await cleanup(f);
  }
});

test("missing databases or rollouts establish no history states", async () => {
  const f = await fixture();
  try {
    await seedFamily(f);
    const read = createHistoryStateReader(f.home);
    expect(await read({ parentNativeId: id(70) })).toEqual([]);
    f.db.prepare("UPDATE threads SET rollout_path=NULL WHERE id=?").run(PARENT);
    expect(await read({ parentNativeId: PARENT })).toEqual([]);
  } finally {
    await cleanup(f);
  }
});
