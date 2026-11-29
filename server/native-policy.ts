type ProviderConfig = { extends?: string };
export type NativeProvider = "codex" | "opencode";
export function nativeProviderFamily(
  id: string,
  providers: Record<string, ProviderConfig> = {},
): NativeProvider | null {
  const visited = new Set<string>();
  let current: string | undefined = id;
  while (current && !visited.has(current)) {
    if (current === "codex" || current === "opencode") return current;
    visited.add(current);
    current = providers[current]?.extends;
  }
  return null;
}
export function nativeProviderIds(providers: Record<string, ProviderConfig>): string[] {
  return Object.keys(providers).filter((id) => nativeProviderFamily(id, providers) !== null);
}
export const NATIVE_POLICY_MARKER = "[native-subagent-policy-v1]";
export function appendNativePolicy(
  provider: string,
  original: string | undefined,
): string | undefined {
  if (provider !== "codex" && provider !== "opencode") return original;
  if (original?.includes(NATIVE_POLICY_MARKER)) return original;
  const mechanism =
    provider === "codex"
      ? "Use Codex native spawn_agent/send_input/wait_agent/close_agent (or the corresponding native tools exposed by this Codex version)."
      : "Use OpenCode native subagent tools and child sessions (OpenCode v2: subagent; v1: task). Retain the returned native child session ID for follow-up work.";
  return [
    original,
    `${NATIVE_POLICY_MARKER}\nWhen delegation is authorized, ${mechanism}\nDo not create Paseo-managed workers through create_agent, paseo run, a nested provider CLI, or a wrapper as a substitute. If the native tools are unavailable, report that limitation instead of silently changing mechanisms. Existing Paseo-managed sessions may still be inspected and archived. Preserve all task, file-ownership, permission and approval constraints when delegating.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
