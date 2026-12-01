import { expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { PluginClientContext } from "@getpaseo/plugin/client";

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Platform: { OS: "web" },
  Text: () => null,
  View: () => null,
}));

import {
  HISTORY_CARD_KIND,
  HISTORY_CARD_VERSION,
  historyCardSchema,
  installHistoryTimeline,
  resolveCardStatus,
  resolveHistoryRefetchInterval,
  transformSubAgentItem,
} from "./history-timeline";
import { collectHistoryHints } from "./history-hints";

const subAgentItem = (overrides: Record<string, unknown> = {}) =>
  ({
    type: "tool_call",
    callId: "call_abc123",
    name: "spawn_agent",
    detail: { type: "sub_agent", subAgentType: "reviewer", description: "审查代码", log: "" },
    status: "running",
    error: null,
    ...overrides,
  }) as any;

test("the transformer never claims non sub_agent tool calls", () => {
  for (const detail of [
    { type: "plain_text", text: "hello" },
    { type: "command", command: "ls" },
    { type: "unknown", input: {}, output: {} },
    undefined,
  ]) {
    expect(transformSubAgentItem({ item: subAgentItem({ detail }), phase: "complete" })).toBeUndefined();
  }
});

test("sub_agent items without a usable callId are left untouched", () => {
  expect(transformSubAgentItem({ item: subAgentItem({ callId: "" }), phase: "complete" })).toBeUndefined();
  expect(transformSubAgentItem({ item: subAgentItem({ callId: undefined }), phase: "complete" })).toBeUndefined();
});

test("only running sub_agent items are claimed; terminal items keep the native card", () => {
  for (const status of ["completed", "failed", "canceled"]) {
    expect(transformSubAgentItem({ item: subAgentItem({ status }), phase: "complete" })).toBeUndefined();
  }
  expect(transformSubAgentItem({ item: subAgentItem({ status: "running" }), phase: "complete" })).toBeDefined();
});

test("a claimed sub_agent item becomes a purely static versioned payload", () => {
  const item = subAgentItem({ status: "running" });
  const result = transformSubAgentItem({ item, phase: "complete" });
  expect(result).toEqual({
    items: [
      {
        type: "plugin",
        kind: HISTORY_CARD_KIND,
        version: HISTORY_CARD_VERSION,
        data: {
          callId: "call_abc123",
          subAgentType: "reviewer",
          description: "审查代码",
          originalStatus: "running",
        },
      },
    ],
  });
  const sparse = transformSubAgentItem({
    item: subAgentItem({ detail: { type: "sub_agent" } }),
    phase: "streaming",
  });
  expect(sparse?.items[0].data).toEqual({
    callId: "call_abc123",
    subAgentType: null,
    description: null,
    originalStatus: "running",
  });
});

test("the transform is deterministic, phase-independent and never mutates its input", () => {
  const item = Object.freeze(subAgentItem());
  const streaming = transformSubAgentItem({ item, phase: "streaming" });
  const complete = transformSubAgentItem({ item, phase: "complete" });
  expect(streaming).toEqual(complete);
  expect(transformSubAgentItem({ item, phase: "complete" })).toEqual(complete);
  expect(item.detail.type).toBe("sub_agent");
  expect(item.status).toBe("running");
});

function fakeClient(overrides: Record<string, unknown> = {}) {
  const registered: Array<[string, any]> = [];
  const removed: string[] = [];
  const client = {
    addTimelineTransformer: (contribution: any) => {
      registered.push(["transformer", contribution]);
      return () => removed.push("transformer");
    },
    addTimelineRenderer: (contribution: any) => {
      registered.push(["renderer", contribution]);
      return () => removed.push("renderer");
    },
    ...overrides,
  };
  return { client: client as unknown as PluginClientContext, registered, removed };
}

test("older clients without the public timeline API degrade to a safe no-op", () => {
  const bare = fakeClient({ addTimelineTransformer: undefined, addTimelineRenderer: undefined });
  expect(() => installHistoryTimeline(bare.client)()).not.toThrow();
  expect(bare.registered).toHaveLength(0);
  const partial = fakeClient({ addTimelineRenderer: undefined });
  installHistoryTimeline(partial.client);
  expect(partial.registered).toHaveLength(0);
});

test("registration wires the tool_call query, the loose schema and a full cleanup", () => {
  const { client, registered, removed } = fakeClient();
  const cleanup = installHistoryTimeline(client);
  expect(registered.map(([kind]) => kind)).toEqual(["transformer", "renderer"]);
  const transformer = registered[0][1];
  expect(transformer.query).toEqual({ itemType: "tool_call" });
  expect(transformer.transform({ item: subAgentItem(), phase: "complete" }).items[0].kind).toBe(HISTORY_CARD_KIND);
  const renderer = registered[1][1];
  expect(renderer.kind).toBe(HISTORY_CARD_KIND);
  expect(renderer.version).toBe(HISTORY_CARD_VERSION);
  expect(renderer.schema.safeParse({ callId: "call_abc123", extra: true }).success).toBe(true);
  expect(typeof renderer.Component).toBe("function");
  cleanup();
  expect(removed).toEqual(["transformer", "renderer"]);
});

test("verified terminal evidence overrides the original status; everything else is preserved", () => {
  expect(resolveCardStatus("running", "completed")).toBe("completed");
  expect(resolveCardStatus("running", "canceled")).toBe("canceled");
  expect(resolveCardStatus("completed", "failed")).toBe("failed");
  expect(resolveCardStatus("running", "running")).toBe("running");
  expect(resolveCardStatus("running", undefined)).toBe("running");
  expect(resolveCardStatus("completed", undefined)).toBe("completed");
  expect(resolveCardStatus("completed", null)).toBe("completed");
  expect(resolveCardStatus(null, null)).toBe("running");
  expect(resolveCardStatus("custom-status", "bogus")).toBe("custom-status");
});

test("polling stops for non-Codex sessions and verified terminal calls, otherwise 5s", () => {
  const terminal = {
    serverId: "host",
    supported: true,
    states: [{ callId: "call_abc123", status: "completed" }],
  };
  expect(resolveHistoryRefetchInterval({ serverId: "host", supported: false, states: [] }, "host", "call_abc123")).toBe(false);
  expect(resolveHistoryRefetchInterval(terminal, "host", "call_abc123")).toBe(false);
  expect(resolveHistoryRefetchInterval({ ...terminal, states: [{ callId: "call_abc123", status: "canceled" }] }, "host", "call_abc123")).toBe(false);
  expect(resolveHistoryRefetchInterval({ ...terminal, states: [{ callId: "call_abc123", status: "failed" }] }, "host", "call_abc123")).toBe(false);
  // Unverified, running, foreign-host or absent evidence keeps the 5s refresh.
  expect(resolveHistoryRefetchInterval({ ...terminal, states: [{ callId: "call_abc123", status: "running" }] }, "host", "call_abc123")).toBe(5000);
  expect(resolveHistoryRefetchInterval({ ...terminal, states: [] }, "host", "call_abc123")).toBe(5000);
  expect(resolveHistoryRefetchInterval(terminal, "other-host", "call_abc123")).toBe(5000);
  expect(resolveHistoryRefetchInterval(undefined, "host", "call_abc123")).toBe(5000);
  // Older servers omit `supported`: treat as supported and keep polling.
  expect(resolveHistoryRefetchInterval({ serverId: "host", states: [] }, "host", "call_abc123")).toBe(5000);
});

test("the renderer schema is loose and versioned so valid cards never render unavailable", () => {
  expect(historyCardSchema.safeParse({ callId: "c" }).success).toBe(true);
  expect(historyCardSchema.safeParse({ callId: "c", subAgentType: null, description: null, originalStatus: null, future: 1 }).success).toBe(true);
  expect(historyCardSchema.safeParse({ callId: "" }).success).toBe(false);
  expect(historyCardSchema.safeParse({}).success).toBe(false);
});

test("hints merge the provider store toolCallId mapping for the exact host and parent only", () => {
  const descriptors = new Map<string, any>([
    ["host\0a", { id: "thread-a", parentAgentId: "parent", provider: "codex", toolCallId: "call_1" }],
    ["host\0b", { id: "thread-b", parentAgentId: "parent", provider: "codex", callId: "call_1" }],
    ["host\0c", { id: "thread-c", parentAgentId: "parent", provider: "codex", toolCallId: "call_2" }],
    ["host\0a2", { id: "thread-a", parentAgentId: "parent", provider: "codex", toolCallId: "call_1" }],
    ["other\0d", { id: "thread-d", parentAgentId: "parent", provider: "codex", toolCallId: "call_3" }],
    ["host\0e", { id: "thread-e", parentAgentId: "another", provider: "codex", toolCallId: "call_4" }],
    ["host\0f", { id: "thread-f", parentAgentId: "parent", provider: "opencode", toolCallId: "call_5" }],
    ["host\0g", { id: "thread-g", parentAgentId: "parent", provider: "codex" }],
  ]);
  const store = { getState: () => ({ descriptors }) };
  expect(collectHistoryHints(store, "host", "parent")).toEqual({
    call_1: ["thread-a", "thread-b"],
    call_2: ["thread-c"],
  });
  expect(collectHistoryHints({ getState: () => { throw new Error("private store changed"); } }, "host", "parent")).toEqual({});
  expect(collectHistoryHints(undefined, "host", "parent")).toEqual({});
});

test("hint extraction stays within the RPC bounds", () => {
  const many = new Map<string, any>();
  for (let n = 0; n < 250; n++)
    many.set(`host\0${n}`, { id: `thread-${n}`, parentAgentId: "parent", provider: "codex", toolCallId: `call_${n}` });
  expect(Object.keys(collectHistoryHints({ getState: () => ({ descriptors: many }) }, "host", "parent"))).toHaveLength(200);
  const crowd = new Map<string, any>();
  for (let n = 0; n < 60; n++)
    crowd.set(`host\0${n}`, { id: `thread-${n}`, parentAgentId: "parent", provider: "codex", toolCallId: "call_shared" });
  expect(collectHistoryHints({ getState: () => ({ descriptors: crowd }) }, "host", "parent").call_shared).toHaveLength(50);
});

test("the history card modules are pure React Native without DOM or HTML", () => {
  for (const name of ["history-timeline.tsx", "history-hints.ts"]) {
    const source = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    expect(source).not.toMatch(/document\./);
    expect(source).not.toMatch(/window\./);
    expect(source).not.toMatch(/localStorage/);
    expect(source).not.toMatch(/navigator\./);
    expect(source).not.toMatch(/className=/);
    expect(source).not.toMatch(/onClick=/);
    expect(source).not.toMatch(/<\/?(div|span|button|a|p|ul|ol|li|input|img|table|tr|td|br|hr|h[1-6]|svg|section|header|footer|label|form|select|textarea|canvas|iframe)[\s>/]/i);
    expect(source).not.toMatch(/from "node:/);
  }
  const card = readFileSync(new URL("./history-timeline.tsx", import.meta.url), "utf8");
  expect(card).toMatch(/from "react-native"/);
  expect(card).toMatch(/theme\.colors\./);
  expect(card).toMatch(/layout\.compact/);
});
