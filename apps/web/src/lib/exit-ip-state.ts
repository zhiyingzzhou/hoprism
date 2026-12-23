import { sourceKey } from "./source-identity.ts";

type SourceRef = { id: string; sourceVersion: string };

const states = new Map<string, string | null>();

export function noteExitIpFetchStart(backend: SourceRef, route: string | null): void {
  states.set(sourceKey(backend), route);
}

export function noteExitIpBaselineRoute(backend: SourceRef, route: string): void {
  const key = sourceKey(backend);
  if (states.get(key) == null) states.set(key, route);
}

export function shouldRefetchExitIpForRoute(backend: SourceRef, route: string | null): boolean {
  const attempted = states.get(sourceKey(backend));
  return Boolean(route && attempted && attempted !== route);
}

export function clearExitIpState(id: string, version: string): void {
  states.delete(sourceKey({ id, sourceVersion: version }));
}

export function clearAllExitIpState() {
  states.clear();
}
