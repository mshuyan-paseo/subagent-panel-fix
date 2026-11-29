import { expect, test } from "vitest";
import { NativePanelSession } from "./native-session";
import type { NativeRow, NativeTrackProps } from "./native-host";
const row = (provider = "codex"): NativeRow => ({
  kind: "provider",
  id: provider + "-child",
  parentAgentId: "parent",
  provider,
  status: "running",
  description: "长标题".repeat(100),
});
const track = (rows: NativeRow[]): NativeTrackProps => ({
  serverId: "host",
  rows,
  onOpenSubagent() {},
  onOpenProviderSubagent() {},
  onArchiveSubagent() {},
});
test("corrects both native providers, retains finished rows, and archives only terminal children", async () => {
  const session = new NativePanelSession(
    { serverId: "host", agentId: "parent" },
    async (input) => ({
      serverId: "host",
      provider: input.provider,
      states: input.ids.map((id) => ({
        id,
        status: "completed",
        timestamp: "2026-10-27T00:00:00Z",
      })),
    }),
    async input=>({serverId:'host',archivedIds:input.ids,errors:[]}),
  );
  session.bind(track([row(), row("opencode")]));
  expect(session.archive("codex-child")).toBe(false);
  await session.refresh();
  expect(session.rows().map((r) => r.status)).toEqual(["completed", "completed"]);
  expect(session.rows()).toHaveLength(2);
  expect(session.archive("codex-child")).toBe(true);
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(session.rows()).toHaveLength(1);
  session.dispose();
});
test("rejects wrong-host evidence and late replies after switching source rows", async () => {
  let finish: (v: any) => void = () => {};
  const session = new NativePanelSession(
    { serverId: "host", agentId: "parent" },
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  session.bind(track([row()]));
  const request = session.refresh();
  session.bind(track([{ ...row(), description: "new task" }]));
  finish({
    serverId: "host",
    provider: "codex",
    states: [{ id: "codex-child", status: "completed" }],
  });
  await request;
  expect(session.rows()[0].status).toBe("running");
  const other = new NativePanelSession({ serverId: "host", agentId: "parent" }, async () => ({
    serverId: "other",
    provider: "codex",
    states: [{ id: "codex-child", status: "completed", timestamp: "" }],
  }));
  other.bind(track([row()]));
  await other.refresh();
  expect(other.rows()[0].status).toBe("running");
  session.dispose();
  other.dispose();
});
test("uses the current host callbacks for opening and managed archiving", () => {
  const calls: string[] = [];
  const session = new NativePanelSession({ serverId: "host", agentId: "parent" }, async () => ({
    serverId: "host",
    provider: "codex",
    states: [],
  }));
  const managed: NativeRow = {
    kind: "paseo",
    id: "managed",
    provider: "codex",
    status: "idle",
    address: { serverId: "host", agentId: "managed" },
    turn: { phase: "closed" },
  };
  session.bind({
    ...track([row(), managed]),
    onOpenProviderSubagent: (parent, id) => calls.push(parent + ":" + id),
    onOpenSubagent: (address) => calls.push(address.serverId + ":" + address.agentId),
    onArchiveSubagent: (address) => calls.push("archive:" + address.serverId + ":" + address.agentId),
  });
  session.open("codex-child");
  session.open("managed");
  session.archive("managed");
  expect(calls).toEqual(["parent:codex-child", "host:managed", "archive:host:managed"]);
  session.dispose();
});
