import { expect, test } from "vitest";
import { findNativeTrack, setNativeDisplay, type NativeFiber } from "./native-host";
const props = {
  serverId: "host",
  rows: [],
  onOpenSubagent() {},
  onOpenProviderSubagent() {},
  onArchiveSubagent() {},
};
function fixture(agent = "agent", trackProps = props) {
  const root: NativeFiber = { memoizedProps: {}, stateNode: {} },
    scope: NativeFiber = {
      return: root,
      memoizedProps: { serverId: "host", agentId: agent, workspaceId: "ws" },
    },
    track: NativeFiber = { return: scope, memoizedProps: trackProps },
    header: NativeFiber = {
      return: track,
      memoizedProps: { testID: "subagents-track-header", style: { display: "flex" } },
      stateNode: { setNativeProps: () => {} },
    };
  root.child = scope;
  scope.child = track;
  track.child = header;
  return { root, scope, track, header, probe: { __internalInstanceHandle: scope } };
}
test("finds only the guarded native track for the exact host and agent", () => {
  const f = fixture();
  expect(findNativeTrack(f.probe, { serverId: "host", agentId: "agent" })).toMatchObject({ props });
  expect(findNativeTrack(f.probe, { serverId: "other", agentId: "agent" })).toBeUndefined();
  expect(findNativeTrack(f.probe, { serverId: "host", agentId: "another" })).toBeUndefined();
});
test("refuses two independent panes with the same agent identity", () => {
  const f = fixture(),
    other: NativeFiber = { return: f.scope, memoizedProps: { ...props, rows: [] } };
  f.track.sibling = other;
  expect(findNativeTrack(f.probe, { serverId: "host", agentId: "agent" })).toBeUndefined();
});
test("finds the Paseo 0.15 track after opensInSheet was replaced by sheetTabFor", () => {
  const currentProps = {
    serverId: "host",
    rows: [],
    onOpenSubagent() {},
    onOpenProviderSubagent() {},
    onArchiveSubagent() {},
    onArchiveFinished() {},
    sheetTabFor() {
      return null;
    },
  };
  const f = fixture("agent", currentProps);
  expect(findNativeTrack(f.probe, { serverId: "host", agentId: "agent" })).toMatchObject({
    props: currentProps,
  });
});
test("restores native styles and ignores unsupported public instances", () => {
  const changes: unknown[] = [];
  const node: NativeFiber = {
    memoizedProps: { style: { display: "flex" } },
    stateNode: { setNativeProps: (p: unknown) => changes.push(p) },
  };
  const restore = setNativeDisplay(node, false);
  expect(changes).toEqual([{ style: { display: "none" } }]);
  restore?.();
  expect(changes.at(-1)).toEqual({ style: { display: "flex" } });
  expect(setNativeDisplay({ memoizedProps: {} }, false)).toBeUndefined();
});
