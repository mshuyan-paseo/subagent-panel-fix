import { expect, test } from "vitest";
import { appendNativePolicy, nativeProviderIds } from "./native-policy";
test("targets both native providers and their exact aliases without changing others", () => {
  expect(
    nativeProviderIds({
      codex: {},
      opencode: {},
      "codex-review": { extends: "codex" },
      "oc-review": { extends: "opencode" },
      nested: { extends: "oc-review" },
      claude: {},
      cycle: { extends: "cycle" },
    }),
  ).toEqual(["codex", "opencode", "codex-review", "oc-review", "nested"]);
});
test("adds an idempotent provider-specific instruction, preserving the original prompt", () => {
  const a = appendNativePolicy("codex", "keep original");
  expect(a).toContain("keep original");
  expect(a).toContain("spawn_agent");
  expect(a).toContain("create_agent");
  expect(appendNativePolicy("codex", a)).toBe(a);
  const b = appendNativePolicy("opencode", "existing");
  expect(b).toContain("subagent");
  expect(b).toContain("task");
  expect(appendNativePolicy("claude", "existing")).toBe("existing");
});
