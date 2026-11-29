import { afterEach, expect, test, vi } from "vitest";
import { installPanelFix } from "./web";

afterEach(() => vi.unstubAllGlobals());

test("a renumbered desktop store displays seven completed children instead of 28 running", async () => {
  const descriptors = new Map(Array.from({ length: 28 }, (_, index) => [
    `host\0parent\0child-${index}`,
    { id: `child-${index}`, parentAgentId: "parent", provider: "codex", status: "running", updatedAt: "revision" },
  ]));
  const untouched = { id: "foreign", parentAgentId: "parent", provider: "codex", status: "running", updatedAt: "revision" };
  descriptors.set("other\0parent\0foreign", untouched);
  const state = {
    descriptors,
    hiddenFromTrack: new Set<string>(),
    timelines: new Map(),
    hideFromTrack: vi.fn(),
    applyUpdate: vi.fn((host: string, payload: any) => {
      state.descriptors.set(`${host}\0${payload.subagent.parentAgentId}\0${payload.subagent.id}`, payload.subagent);
    }),
  };
  const store = { getState: () => state, setState: (patch: any) => Object.assign(state, patch), subscribe: () => () => {} };
  const client = {
    invokePluginRpc: vi.fn(async () => ({
      serverId: "host", provider: "codex",
      archivedIds: Array.from({ length: 21 }, (_, index) => `child-${index}`),
      states: Array.from({ length: 7 }, (_, index) => ({ id: `child-${index + 21}`, status: "completed", timestamp: "2026-11-05T07:00:00Z" })),
    })),
  };
  const session = { getState: () => ({ sessions: { host: { client } } }) };
  const modules = '__d(function(g,r,i,a,m,e,d){Object.defineProperty(e,"useProviderSubagentStore",{get(){return store}})},9868,[1]);\n' +
    '__d(function(g,r,i,a,m,e,d){Object.defineProperty(e,"useSessionStore",{get(){return store}})},9402,[1]);\n';
  vi.stubGlobal("__r", (id: number) => id === 9868 ? { useProviderSubagentStore: store } : id === 9402 ? { useSessionStore: session } : {});
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, headers: new Headers(), text: async () => modules })));
  vi.stubGlobal("window", { alert: vi.fn() });
  vi.stubGlobal("document", {
    createElement: () => ({ remove() {} }), head: { appendChild() {} }, body: {},
    location: { href: "paseo://app/h/host/workspace/w", pathname: "/h/host/workspace/w" },
    baseURI: "paseo://app/", visibilityState: "visible",
    querySelectorAll: (selector: string) => selector === "script[src]" ? [{ src: "paseo://app/_expo/static/js/web/index-abcdef.js" }] : [],
    addEventListener() {}, removeEventListener() {},
  });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  const cleanup = installPanelFix({ muted: "#999", foreground: "#fff", hover: "#333", compact: false });
  try {
    await vi.waitFor(() => expect(state.applyUpdate).toHaveBeenCalledTimes(7));
    const visible = [...state.descriptors].filter(([key]) => key.startsWith("host\0parent\0") && !state.hiddenFromTrack.has(key));
    expect(visible).toHaveLength(7);
    expect(visible.every(([, child]) => child.status === "completed")).toBe(true);
    expect(state.hiddenFromTrack.size).toBe(21);
    expect(state.descriptors.get("other\0parent\0foreign")).toBe(untouched);
  } finally { cleanup(); }
});
