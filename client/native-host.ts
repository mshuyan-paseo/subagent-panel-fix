/** Structural adapter for the existing RN host tree; no Metro module IDs are assumed. */
export interface NativeFiber {
  return?: NativeFiber;
  child?: NativeFiber;
  sibling?: NativeFiber;
  memoizedProps?: Record<string, any>;
  stateNode?: any;
}
export interface NativeAgentAddress {
  serverId: string;
  agentId: string;
}
export interface NativeRow {
  kind: "paseo" | "provider";
  id: string;
  provider: string;
  status: string;
  address?: NativeAgentAddress;
  parentAgentId?: string;
  title?: string | null;
  description?: string | null;
  subtitle?: string | null;
  turn?: { phase: string };
  createdAt?: Date | string;
}
export interface NativeTrackProps {
  serverId: string;
  rows: NativeRow[];
  onOpenSubagent(address: NativeAgentAddress): void;
  onOpenProviderSubagent(parentAgentId: string, id: string): void;
  onArchiveSubagent(address: NativeAgentAddress): void;
  onArchiveFinished?: () => void;
}
export function nativeManagedAddress(row: NativeRow): NativeAgentAddress | undefined {
  const address = row.address;
  return row.kind === "paseo" && address &&
    typeof address.serverId === "string" && address.serverId.trim().length > 0 &&
    typeof address.agentId === "string" && address.agentId === row.id
    ? address : undefined;
}
export function nativeRowKey(row: NativeRow): string {
  return JSON.stringify([row.kind, row.provider, row.address?.serverId ?? "", row.parentAgentId ?? "", row.id]);
}
export function walkNative(root: NativeFiber): NativeFiber[] {
  const result: NativeFiber[] = [],
    stack = [root],
    seen = new Set<NativeFiber>();
  while (stack.length && result.length < 20000) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    result.push(f);
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return result;
}
export function nativeInstance(f: NativeFiber): any {
  return (
    f.stateNode?.canonical?.publicInstance ??
    (typeof f.stateNode?.setNativeProps === "function" ? f.stateNode : undefined)
  );
}
export function nativeRoot(instance: any): NativeFiber | undefined {
  let f: NativeFiber | undefined =
    instance?.__internalInstanceHandle ??
    instance?._internalInstanceHandle ??
    instance?._internalFiberInstanceHandleDEV ??
    instance?._reactInternals;
  if (!f) return;
  let depth = 0;
  while (f.return && depth++ < 200) f = f.return;
  return f.stateNode?.current ?? f;
}
export function fiberScope(f: NativeFiber): {
  serverId?: string;
  agentId?: string;
  workspaceId?: string;
} {
  const result: Record<string, string> = {};
  let depth = 0;
  for (let node: NativeFiber | undefined = f; node && depth++ < 160; node = node.return)
    for (const key of ["serverId", "agentId", "workspaceId"])
      if (!result[key] && typeof node.memoizedProps?.[key] === "string")
        result[key] = node.memoizedProps[key];
  return result;
}
export function findNativeTrack(
  probe: any,
  expected: { serverId: string; agentId: string },
): { fiber: NativeFiber; props: NativeTrackProps; header?: NativeFiber } | undefined {
  const root = nativeRoot(probe);
  if (!root) return;
  const candidates: Array<{ fiber: NativeFiber; props: NativeTrackProps; header?: NativeFiber }> =
    [];
  for (const f of walkNative(root)) {
    const p = f.memoizedProps,
      scope = fiberScope(f);
    if (
      p?.serverId !== expected.serverId ||
      scope.agentId !== expected.agentId ||
      !Array.isArray(p.rows) ||
      typeof p.onOpenSubagent !== "function" ||
      typeof p.onOpenProviderSubagent !== "function" ||
      typeof p.onArchiveSubagent !== "function"
    )
      continue;
    if (
      !p.rows.every(
        (r: any) =>
          r &&
          typeof r.id === "string" &&
          typeof r.provider === "string" &&
          typeof r.status === "string" &&
          (r.kind === "provider" || (r.kind === "paseo" && nativeManagedAddress(r))),
      )
    )
      continue;
    if (candidates.some((c) => c.props === p)) continue;
    candidates.push({
      fiber: f,
      props: p as NativeTrackProps,
      header: walkNative(f.child ?? {}).find(
        (n) => n.memoizedProps?.testID === "subagents-track-header" && nativeInstance(n),
      ),
    });
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}
function display(style: any): string | undefined {
  if (Array.isArray(style)) {
    for (let i = style.length - 1; i >= 0; i--) {
      const value = display(style[i]);
      if (value !== undefined) return value;
    }
  } else if (style && typeof style === "object" && typeof style.display === "string")
    return style.display;
}
export function setNativeDisplay(f: NativeFiber, visible: boolean): (() => void) | undefined {
  const instance = nativeInstance(f);
  if (typeof instance?.setNativeProps !== "function") return;
  const original = display(f.memoizedProps?.style) ?? "flex";
  try {
    instance.setNativeProps({ style: { display: visible ? original : "none" } });
  } catch {
    return;
  }
  return () => {
    try {
      instance.setNativeProps({ style: { display: original } });
    } catch {}
  };
}
export function findNativeButton(probe: any, label: string): NativeFiber | undefined {
  let f: NativeFiber | undefined =
    probe?.__internalInstanceHandle ?? probe?._internalInstanceHandle ?? probe?._reactInternals;
  let depth = 0;
  for (; f && depth++ < 160; f = f.return)
    if (
      f.memoizedProps?.accessibilityRole === "button" &&
      f.memoizedProps?.accessibilityLabel === label &&
      nativeInstance(f)
    )
      return f;
}
export function nativeRowStatus(row: NativeRow): string {
  if (row.kind === "provider") return row.status;
  return row.turn?.phase === "open" ? "running" : row.status === "running" ? "idle" : row.status;
}
export function isNativeRowFinished(row: NativeRow): boolean {
  return row.kind === "provider"
    ? ["completed", "failed", "canceled"].includes(row.status)
    : row.turn?.phase !== "open" && ["idle", "error", "closed"].includes(nativeRowStatus(row));
}
