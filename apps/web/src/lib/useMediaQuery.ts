import { useMemo, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  const store = useMemo(() => {
    const media = typeof window === "undefined" ? undefined : window.matchMedia?.(query);
    return {
      subscribe(listener: () => void) {
        media?.addEventListener("change", listener);
        return () => media?.removeEventListener("change", listener);
      },
      getSnapshot: () => media?.matches ?? false,
    };
  }, [query]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => false);
}
