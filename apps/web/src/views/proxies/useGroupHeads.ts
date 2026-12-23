import { useCallback, useEffect, useState } from "react";
import { defaultHead, type GroupHead } from "./group-model";
export function readGroupHeads(
  storage: string,
  backend: string,
  profile: string,
): Record<string, Partial<GroupHead>> {
  try {
    const saved = localStorage.getItem(storage);
    if (saved) return JSON.parse(saved) ?? {};
    const entries = new Map<string, { open: boolean }>();
    for (const [encoded, open] of Object.entries(
      JSON.parse(localStorage.getItem(`hoprism.proxyHeads.${backend}`) ?? "{}"),
    )) {
      const [owner, name] = JSON.parse(encoded);
      if (owner === profile && typeof name === "string" && open === true)
        entries.set(name, { open: true });
    }
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

export function useGroupHeads(
  storage: string,
  initialSort: GroupHead["sort"],
  backend: string,
  profile: string,
  initiallyOpen?: string,
) {
  const [heads, setHeads] = useState(() => readGroupHeads(storage, backend, profile));
  useEffect(() => {
    try {
      localStorage.setItem(storage, JSON.stringify(heads));
    } catch {}
  }, [heads, storage]);
  const head = useCallback(
    (group: string): GroupHead => ({
      ...defaultHead,
      open: group === initiallyOpen,
      sort: initialSort,
      ...(Object.hasOwn(heads, group) ? heads[group] : {}),
    }),
    [heads, initialSort, initiallyOpen],
  );
  const patch = (group: string, changes: Partial<GroupHead>) =>
    setHeads((previous) => ({
      ...previous,
      [group]: {
        ...(Object.hasOwn(previous, group) ? previous[group] : {}),
        ...changes,
      },
    }));
  return { head, patch };
}
