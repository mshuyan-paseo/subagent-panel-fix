import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TaskState } from "./session";

function isTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
  );
}

/** Read native OpenCode v2 child state; unavailable or ambiguous state is omitted. */
export function createOpenCodeSessionReader(
  databasePath = join(homedir(), ".local", "share", "opencode", "opencode.db"),
): (ids: string[]) => Promise<Array<TaskState & { id: string }>> {
  return async (ids) => {
    if (ids.length === 0) return [];
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(databasePath, { readOnly: true });
      // One SELECT gives each child and its pending work a consistent snapshot.
      // Select metadata only: never read pending.data or any messages/credentials.
      const query = db.prepare(`
        SELECT s.id, s.parent_id, s.time_updated, s.time_idle,
               s.idle_outcome, s.time_suspended,
               EXISTS(SELECT 1 FROM session_pending p WHERE p.session_id = s.id) AS has_pending,
               (SELECT MAX(p.time_created) FROM session_pending p WHERE p.session_id = s.id) AS pending_time
        FROM session_v2 s WHERE s.id = ?
      `);
      const result: Array<TaskState & { id: string }> = [];
      for (const id of new Set(ids)) {
        const row = query.get(id);
        if (
          !row ||
          row.id !== id ||
          typeof row.parent_id !== "string" ||
          row.parent_id.trim() === "" ||
          !isTimestamp(row.time_updated)
        )
          continue;
        if (row.time_idle !== null && !isTimestamp(row.time_idle)) continue;
        if (row.time_suspended !== null && !isTimestamp(row.time_suspended)) continue;
        const outcome = row.idle_outcome;
        if (
          outcome !== null &&
          outcome !== "succeeded" &&
          outcome !== "failed" &&
          outcome !== "interrupted"
        )
          continue;
        const pendingTime = row.has_pending === 1 ? row.pending_time : 0;
        if (!isTimestamp(pendingTime)) continue;

        let status: TaskState["status"], timestamp: number;
        // In OpenCode 2.1.3 claim() sets time_suspended on execution start.
        // Normal settlement releases it; shutdown deliberately retains the claim
        // and does not project an idle outcome. It proves only unsettled work.
        if (row.time_suspended !== null || row.has_pending === 1) {
          status = "running";
          timestamp = Math.max(row.time_updated, row.time_suspended ?? 0, pendingTime);
        } else if (row.time_idle === null) {
          if (outcome !== null) continue;
          status = "running";
          timestamp = row.time_updated;
        } else {
          // The native lifecycle projector keeps the last idle event across runs.
          // A later update can be activity OR metadata: neither establishes a
          // current terminal state without another native idle event.
          if (row.time_updated > row.time_idle || outcome === null) continue;
          status =
            outcome === "succeeded" ? "completed" : outcome === "failed" ? "failed" : "canceled";
          timestamp = row.time_idle;
        }
        result.push({ id, status, timestamp: new Date(timestamp).toISOString() });
      }
      return result;
    } catch {
      // Missing DB/schema, locks, or unreadable values establish no state.
      return [];
    } finally {
      db?.close();
    }
  };
}
