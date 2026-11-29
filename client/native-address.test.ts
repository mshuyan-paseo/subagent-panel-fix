import { expect, test } from "vitest";
import { NativePanelSession } from "./native-session";
import { findNativeTrack, type NativeRow, type NativeTrackProps, type NativeFiber } from "./native-host";

function managed(serverId = "child-host", id = "managed"): NativeRow & { address: { serverId: string; agentId: string } } {
  return { kind: "paseo", id, provider: "codex", status: "idle", turn: { phase: "closed" }, address: { serverId, agentId: id } };
}
function fixture(rows: NativeRow[]) {
  const archived: unknown[] = [], opened: unknown[] = [];
  const accept = (items: unknown[]) => (address: any) => {
    if (!address?.serverId) throw new Error(`Unknown host runtime for serverId ${address?.serverId}`);
    items.push(address);
  };
  const track: NativeTrackProps = { serverId: "parent-host", rows, onOpenSubagent: accept(opened), onArchiveSubagent: accept(archived), onOpenProviderSubagent() {} };
  const session = new NativePanelSession({ serverId: "parent-host", agentId: "parent" }, async () => ({ serverId: "parent-host", provider: "codex", states: [] }));
  session.bind(track);
  return { session, track, archived, opened };
}
test("managed archive and open pass the native child address, not an ID or the parent host", () => {
  const child = managed(); const f = fixture([child]);
  expect(() => f.session.archive(child.id)).not.toThrow();
  f.session.open(child.id);
  expect(f.archived).toEqual([child.address]); expect(f.opened).toEqual([child.address]);
  expect(f.archived[0]).toBe(child.address); f.session.dispose();
});
test("batch fallback archives finished managed children with each child's own host address", () => {
  const a = managed("host-a", "a"), b = managed("host-b", "b");
  const running = { ...managed("host-b", "running"), turn: { phase: "open" } };
  const f = fixture([a, b, running]);
  expect(() => f.session.archiveFinished()).not.toThrow();
  expect(f.archived).toEqual([a.address, b.address]); f.session.dispose();
});
test("native batch callback is retained when every selected managed address is valid", () => {
  const f = fixture([managed()]); let calls = 0;
  f.session.bind({ ...f.track, onArchiveFinished: () => { calls++; } });
  f.session.archiveFinished(); expect(calls).toBe(1); expect(f.archived).toEqual([]); f.session.dispose();
});
test("missing or mismatched native addresses never invoke host callbacks", () => {
  for (const child of [{ ...managed(), address: undefined }, { ...managed(), address: { serverId: "host-b", agentId: "different" } }]) {
    const f = fixture([child as NativeRow]);
    expect(f.session.archive(child.id)).toBe(false); f.session.open(child.id);
    expect(() => f.session.archiveFinished()).not.toThrow();
    expect(f.archived).toEqual([]); expect(f.opened).toEqual([]); f.session.dispose();
  }
});
test("host changes for the same managed ID refresh the actionable row", () => {
  const f = fixture([managed("old-host")]);
  f.session.bind({ ...f.track, rows: [managed("new-host")] });
  expect((f.session.rows()[0] as ReturnType<typeof managed>).address.serverId).toBe("new-host"); f.session.dispose();
});
test("duplicate managed IDs are selected by address and an ambiguous ID is refused", () => {
  const a = managed("host-a"), b = managed("host-b"); const f = fixture([a, b]);
  expect(f.session.archive(b as any)).toBe(true); f.session.open(a as any);
  expect(f.archived).toEqual([b.address]); expect(f.opened).toEqual([a.address]);
  expect(f.session.archive(a.id)).toBe(false); f.session.dispose();
});
test("native tree shape validation rejects managed rows missing a valid routing address", () => {
  const invalid = { ...managed(), address: undefined };
  const f = fixture([invalid]);
  const root: NativeFiber = {}, scope: NativeFiber = { return: root, memoizedProps: { agentId: "parent", serverId: "parent-host" } };
  root.child = scope; scope.child = { return: scope, memoizedProps: f.track as any };
  expect(findNativeTrack({ __internalInstanceHandle: scope }, f.session.scope)).toBeUndefined(); f.session.dispose();
});
