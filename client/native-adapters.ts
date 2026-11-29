import type { Descriptor } from "./reconcile";
export type NativeProvider = "codex" | "opencode";
export interface StatusRequestGroup {
  host: string;
  provider: NativeProvider;
  rows: Array<[string, Descriptor]>;
}
export function groupNativeStatusRequests(
  descriptors: Map<string, Descriptor>,
  corrected: ReadonlySet<string>,
): StatusRequestGroup[] {
  const groups = new Map<string, StatusRequestGroup>();
  for (const [key, d] of descriptors) {
    if (
      (d.provider !== "codex" && d.provider !== "opencode")
    )
      continue;
    const host = key.split("\0")[0],
      groupKey = host + "\0" + d.provider;
    let group = groups.get(groupKey);
    if (!group) {
      group = { host, provider: d.provider, rows: [] };
      groups.set(groupKey, group);
    }
    group.rows.push([key, d]);
  }
  return [...groups.values()];
}
