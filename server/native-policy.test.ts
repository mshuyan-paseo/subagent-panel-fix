import { expect, test, vi } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { nativeProviderIds } from "./native-policy";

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

test("contribute never registers an agent.create hook or touches the session system prompt", () => {
  const remove = () => {};
  const handle = vi.fn();
  const addHook = vi.fn(remove);
  const on = vi.fn(remove);
  const before = vi.fn(remove);
  const server = {
    handle,
    addHook,
    on,
    before,
    registerSettings: vi.fn(),
    registerProvider: vi.fn(),
    registerUsageSource: vi.fn(),
    registerWorktreeManager: vi.fn(remove),
  } as unknown as PluginServerContext;

  const cleanup = contribute(server);

  expect(before).not.toHaveBeenCalled();
  expect(addHook).not.toHaveBeenCalledWith("agent.create", expect.anything());
  expect(addHook).not.toHaveBeenCalledWith("agent.create.before", expect.anything());
  expect(handle).toHaveBeenCalled();
  expect(typeof cleanup).toBe("function");
  cleanup();
});