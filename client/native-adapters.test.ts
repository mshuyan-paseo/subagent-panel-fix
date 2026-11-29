import { expect, test } from "vitest";
import { groupNativeStatusRequests } from "./native-adapters";
const item = (provider: string, id = "same", status = "running") => ({
  id,
  provider,
  status,
  parentAgentId: "parent",
  updatedAt: "now",
});
test("isolates both provider families and hosts, including corrected terminal children", () => {
  const descriptors = new Map([
    ["one\0p\0c", item("codex")],
    ["one\0p\0o", item("opencode")],
    ["two\0p\0o", item("opencode")],
    ["one\0p\0done", item("opencode", "done", "completed")],
    ["one\0p\0other", item("claude")],
  ]);
  const groups = groupNativeStatusRequests(descriptors, new Set(["one\0p\0done"]));
  expect(groups.map((g) => [g.host, g.provider, g.rows.length])).toEqual([
    ["one", "codex", 1],
    ["one", "opencode", 2],
    ["two", "opencode", 1],
  ]);
});
