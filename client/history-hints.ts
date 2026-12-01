/**
 * Pure extraction of `toolCallId -> native thread ids` hints from the host
 * provider-subagent store descriptors. No DOM, no store mutation: the server
 * still verifies every hinted thread against native parentage evidence.
 */
export interface HistoryHintDescriptor {
  id?: unknown;
  parentAgentId?: unknown;
  provider?: unknown;
  toolCallId?: unknown;
  callId?: unknown;
}
export interface HistoryHintStore {
  getState(): { descriptors?: Map<string, HistoryHintDescriptor> } | null | undefined;
}
const MAX_HINT_CALLS = 200;
const MAX_HINT_IDS = 50;
export function collectHistoryHints(
  store: HistoryHintStore | null | undefined,
  hostId: string,
  agentId: string,
): Record<string, string[]> {
  const hints: Record<string, string[]> = {};
  let calls = 0;
  try {
    const descriptors = store?.getState?.()?.descriptors;
    if (!(descriptors instanceof Map)) return hints;
    for (const [key, descriptor] of descriptors) {
      if (typeof key !== "string" || !key.startsWith(hostId + "\0")) continue;
      if (!descriptor || typeof descriptor !== "object") continue;
      if (descriptor.provider !== "codex" || descriptor.parentAgentId !== agentId) continue;
      const callId =
        typeof descriptor.toolCallId === "string" && descriptor.toolCallId.length > 0
          ? descriptor.toolCallId
          : typeof descriptor.callId === "string" && descriptor.callId.length > 0
            ? descriptor.callId
            : null;
      if (!callId || callId.length > 128) continue;
      if (typeof descriptor.id !== "string" || descriptor.id.length === 0) continue;
      let list = hints[callId];
      if (!list) {
        if (calls >= MAX_HINT_CALLS) continue;
        list = hints[callId] = [];
        calls++;
      }
      if (!list.includes(descriptor.id) && list.length < MAX_HINT_IDS) list.push(descriptor.id);
    }
  } catch {
    /* A private store shape change degrades to rollout-only evidence. */
  }
  return hints;
}
