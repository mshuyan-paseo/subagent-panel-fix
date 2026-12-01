import { DatabaseSync } from "node:sqlite";
import { codexHomeDir, latestStateDatabase } from "./codex-sqlite";
import { readCodexParentLineage } from "./native-lineage";
import {
  createSessionReader,
  fileSignature,
  resolveRolloutFile,
  rolloutLines,
  type TaskState,
} from "./session";

const THREAD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SCAN_CACHE_ENTRIES = 64;
const MAX_HINT_CALLS = 200;
const MAX_HINT_IDS = 50;

export type TerminalStatus = "completed" | "canceled" | "failed";
export interface CallState {
  callId: string;
  status: TerminalStatus;
  receiverThreadIds: string[];
}

/**
 * Accumulates structured `spawn_agent` / collab evidence from parent rollout
 * records. Only identifiers are retained: arguments, prompts, message bodies
 * and credentials are never read into the result.
 */
export function createSpawnEvidenceCollector() {
  const callIds = new Set<string>();
  const receivers = new Map<string, string[]>();
  const threadCall = new Map<string, string>();
  function add(callId: string, threadId: string): void {
    if (typeof callId !== "string" || callId.length === 0 || callId.length > 128) return;
    if (typeof threadId !== "string" || !THREAD_ID.test(threadId)) return;
    const list = receivers.get(callId) ?? [];
    if (!list.includes(threadId)) list.push(threadId);
    receivers.set(callId, list);
    threadCall.set(threadId, callId);
  }
  function push(record: unknown): void {
    const r = record as { type?: unknown; payload?: Record<string, any> } | null;
    if (!r || typeof r !== "object") return;
    const p = r.payload;
    if (!p || typeof p !== "object") return;
    if (r.type === "response_item" && p.type === "function_call" && p.name === "spawn_agent") {
      if (typeof p.call_id === "string") callIds.add(p.call_id);
      return;
    }
    if (
      r.type === "response_item" &&
      p.type === "function_call_output" &&
      typeof p.call_id === "string" &&
      callIds.has(p.call_id)
    ) {
      let out: any = p.output;
      if (typeof out === "string") {
        try {
          out = JSON.parse(out);
        } catch {
          return;
        }
      }
      if (!out || typeof out !== "object") return;
      const agents = Array.isArray(out.agents) ? out.agents : [];
      for (const agent of agents) {
        if (!agent || typeof agent !== "object") continue;
        for (const key of ["agent_id", "thread_id", "receiver_thread_id"])
          if (typeof agent[key] === "string") add(p.call_id, agent[key]);
        for (const key of ["receiver_thread_ids", "receiverThreadIds"])
          if (Array.isArray(agent[key]))
            for (const id of agent[key]) if (typeof id === "string") add(p.call_id, id);
      }
      for (const key of ["receiver_thread_ids", "receiverThreadIds"])
        if (Array.isArray(out[key]))
          for (const id of out[key]) if (typeof id === "string") add(p.call_id, id);
      return;
    }
    if (r.type === "event_msg" && p.type === "item_completed" && p.item?.type === "SubAgentActivity") {
      const item = p.item;
      if (typeof item.agent_thread_id !== "string") return;
      if (item.kind === "started" && typeof item.id === "string") add(item.id, item.agent_thread_id);
      else {
        const callId = threadCall.get(item.agent_thread_id);
        if (callId) add(callId, item.agent_thread_id);
      }
      return;
    }
    if (r.type === "event_msg" && typeof p.type === "string" && /collab/i.test(p.type)) {
      const callId =
        typeof p.call_id === "string" ? p.call_id
        : typeof p.callId === "string" ? p.callId
        : typeof p.id === "string" ? p.id
        : null;
      const ids = Array.isArray(p.receiver_thread_ids) ? p.receiver_thread_ids
        : Array.isArray(p.receiverThreadIds) ? p.receiverThreadIds
        : [];
      if (callId) for (const id of ids) if (typeof id === "string") add(callId, id);
    }
  }
  return { push, callIds, receivers: () => receivers };
}

export function spawnEvidenceFromRecords(records: Iterable<unknown>): Map<string, string[]> {
  const collector = createSpawnEvidenceCollector();
  for (const record of records) collector.push(record);
  return collector.receivers();
}

/**
 * Daemon aggregation: any failed receiver fails the call, any canceled receiver
 * cancels it, and only all-completed receivers complete it. Running or missing
 * evidence is never guessed into a terminal state.
 */
export function aggregateCallStates(
  receivers: Map<string, string[]>,
  states: ReadonlyMap<string, TaskState["status"]>,
): CallState[] {
  const result: CallState[] = [];
  for (const [callId, ids] of receivers) {
    if (ids.length === 0) continue;
    const statuses = ids.map((id) => states.get(id));
    if (statuses.some((status) => status === "failed"))
      result.push({ callId, status: "failed", receiverThreadIds: [...ids] });
    else if (statuses.some((status) => status === "canceled"))
      result.push({ callId, status: "canceled", receiverThreadIds: [...ids] });
    else if (statuses.every((status) => status === "completed"))
      result.push({ callId, status: "completed", receiverThreadIds: [...ids] });
  }
  return result;
}

export interface HistoryStateInput {
  parentNativeId: string;
  callIds?: string[];
  hints?: Record<string, string[]>;
}
export interface HistoryStateReaderOptions {
  /** Test hook: called once per actual parent rollout scan (cache misses only). */
  onRolloutScan?: (parentNativeId: string) => void;
}

/**
 * Verified historical call states for one Codex parent thread. The parent
 * rollout supplies provider-owned `callId -> receiverThreadIds` evidence;
 * client hints are accepted only for threads whose native `thread_spawn`
 * parent belongs to the verified fork lineage.
 */
export function createHistoryStateReader(
  codexHome = codexHomeDir(),
  options: HistoryStateReaderOptions = {},
): (input: HistoryStateInput) => Promise<CallState[]> {
  const readStates = createSessionReader(codexHome);
  const scanCache = new Map<string, { signature: string; receivers: Map<string, string[]> }>();

  async function parentReceivers(parentNativeId: string): Promise<Map<string, string[]>> {
    const empty = new Map<string, string[]>();
    const dbPath = await latestStateDatabase(codexHome);
    if (!dbPath) return empty;
    let rolloutPath: string | null = null;
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = db.prepare("SELECT rollout_path FROM threads WHERE id = ?").get(parentNativeId) as
          | Record<string, unknown>
          | undefined;
        rolloutPath = typeof row?.rollout_path === "string" ? row.rollout_path : null;
      } finally {
        db.close();
      }
    } catch {
      return empty;
    }
    if (!rolloutPath) return empty;
    const file = await resolveRolloutFile(codexHome, rolloutPath);
    if (!file) return empty;
    const signature = await fileSignature(file);
    if (!signature) return empty;
    const cached = scanCache.get(parentNativeId);
    if (cached?.signature === signature) {
      scanCache.delete(parentNativeId);
      scanCache.set(parentNativeId, cached);
      return cached.receivers;
    }
    options.onRolloutScan?.(parentNativeId);
    const collector = createSpawnEvidenceCollector();
    try {
      for await (const line of rolloutLines(file)) {
        // Cheap structural prefilter; output records are recognized by a known call id.
        let candidate =
          line.includes("spawn_agent") || line.includes("SubAgentActivity") || line.includes("collab");
        if (!candidate)
          for (const callId of collector.callIds)
            if (line.includes(callId)) {
              candidate = true;
              break;
            }
        if (!candidate) continue;
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        collector.push(record);
      }
    } catch {
      /* An unreadable parent rollout establishes no call mapping. */
      return empty;
    }
    const receivers = collector.receivers();
    const after = await fileSignature(file);
    if (after === signature) {
      scanCache.delete(parentNativeId);
      scanCache.set(parentNativeId, { signature, receivers });
      while (scanCache.size > SCAN_CACHE_ENTRIES) scanCache.delete(scanCache.keys().next().value!);
    }
    return receivers;
  }

  async function hintReceivers(
    parentNativeId: string,
    hints: Record<string, string[]>,
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    const dbPath = await latestStateDatabase(codexHome);
    if (!dbPath) return result;
    let roots = new Set([parentNativeId]);
    try {
      roots = new Set(await readCodexParentLineage(parentNativeId, dbPath, codexHome));
    } catch {
      /* Unverifiable ancestry narrows to the direct parent only. */
    }
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const query = db.prepare("SELECT source FROM threads WHERE id = ?");
        for (const [callId, ids] of Object.entries(hints).slice(0, MAX_HINT_CALLS)) {
          if (!Array.isArray(ids)) continue;
          for (const id of ids.slice(0, MAX_HINT_IDS)) {
            if (typeof id !== "string" || !THREAD_ID.test(id) || id === parentNativeId) continue;
            const row = query.get(id) as Record<string, unknown> | undefined;
            if (!row) continue;
            let parent: unknown = null;
            try {
              parent = JSON.parse(String(row.source))?.subagent?.thread_spawn?.parent_thread_id ?? null;
            } catch {
              continue;
            }
            if (typeof parent !== "string" || !roots.has(parent)) continue;
            const list = result.get(callId) ?? [];
            if (!list.includes(id)) list.push(id);
            result.set(callId, list);
          }
        }
      } finally {
        db.close();
      }
    } catch {
      /* Unavailable native metadata verifies nothing. */
    }
    return result;
  }

  return async (input) => {
    // Copy the cached scan result: merging hints must never mutate the cache.
    const receivers = new Map(
      [...(await parentReceivers(input.parentNativeId))].map(([callId, ids]) => [callId, [...ids]]),
    );
    if (input.hints && Object.keys(input.hints).length > 0) {
      for (const [callId, ids] of await hintReceivers(input.parentNativeId, input.hints)) {
        const list = receivers.get(callId) ?? [];
        for (const id of ids) if (!list.includes(id)) list.push(id);
        receivers.set(callId, list);
      }
    }
    const selected = input.callIds
      ? new Map([...receivers].filter(([callId]) => input.callIds!.includes(callId)))
      : receivers;
    const ids = [...new Set([...selected.values()].flat())];
    if (ids.length === 0) return [];
    const states = new Map((await readStates(ids)).map((state) => [state.id, state.status]));
    return aggregateCallStates(selected, states);
  };
}
