import { expect, test } from "vitest";
import { reconcile } from "./reconcile";
const a = { id: "a", parentAgentId: "p", provider: "codex", status: "running", updatedAt: "v1" };
test("settles only the same host, parent, child and observed revision, retaining rows", () => {
  const descriptors = new Map([
    ["host\0p\0a", a],
    ["other\0p\0a", a],
  ]);
  const result = reconcile(descriptors, [{ key: "host\0p\0a", observed: a, status: "completed" }]);
  expect(result.size).toBe(2);
  expect(result.get("host\0p\0a")?.status).toBe("completed");
  expect(result.get("other\0p\0a")).toBe(a);
  const newer = { ...a, updatedAt: "v2" };
  expect(
    reconcile(new Map([["host\0p\0a", newer]]), [
      { key: "host\0p\0a", observed: a, status: "completed" },
    ]).get("host\0p\0a"),
  ).toBe(newer);
});
test("a later real task start reopens a corrected child", () => {
  const done = { ...a, status: "completed" };
  expect(
    reconcile(new Map([["host\0p\0a", done]]), [
      { key: "host\0p\0a", observed: done, status: "running" },
    ]).get("host\0p\0a")?.status,
  ).toBe("running");
});
