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
