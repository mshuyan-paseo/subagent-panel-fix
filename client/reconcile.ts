export interface Descriptor {
  id: string;
  parentAgentId: string;
  provider: string;
  status: string;
  updatedAt: string;
  [name: string]: unknown;
}
export interface Correction {
  key: string;
  observed: Descriptor;
  status: string;
}
export function reconcile<T extends Descriptor>(
  current: Map<string, T>,
  corrections: Correction[],
): Map<string, T> {
  let next = current;
  for (const { key, observed, status } of corrections) {
    const live = current.get(key);
    if (live !== observed || live.status === status) continue;
    if (next === current) next = new Map(current);
    next.set(key, { ...live, status });
  }
  return next;
}
