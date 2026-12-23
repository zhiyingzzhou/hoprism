import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

// Tracks whether the component is currently mounted across React StrictMode cycles.
export function useMountedRef() {
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

// Tracks keyed async operations so duplicate triggers are suppressed and pending
// UI state always clears in finally as long as the component remains mounted.
export function useKeyedTasks() {
  const mounted = useMountedRef();
  const pendingRef = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const run = useCallback(
    (key: string, work: () => Promise<void>) => {
      if (pendingRef.current.has(key)) return false;
      pendingRef.current.add(key);
      setPending(new Set(pendingRef.current));
      void work().finally(() => {
        pendingRef.current.delete(key);
        if (mounted.current) setPending(new Set(pendingRef.current));
      });
      return true;
    },
    [mounted],
  );
  const isPending = useCallback((key: string) => pending.has(key), [pending]);
  return { pending, isPending, run };
}

// A request belongs to one mounted view and one source. Replacing it also
// invalidates callbacks from clients that finish after cancellation.
export function useRequestController(source = "") {
  const active = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
  }, []);
  useLayoutEffect(() => {
    void source;
    return cancel;
  }, [source, cancel]);
  const begin = useCallback(() => {
    cancel();
    const controller = new AbortController();
    active.current = controller;
    return controller.signal;
  }, [cancel]);
  return { begin, cancel };
}

// Independent actions may run concurrently within the same mounted view.
export function useViewSignal(source = "") {
  const lifetime = useMemo(() => ({ source, controller: new AbortController() }), [source]);
  useLayoutEffect(() => {
    if (lifetime.controller.signal.aborted) lifetime.controller = new AbortController();
    return () => lifetime.controller.abort();
  }, [lifetime]);
  return useCallback(() => lifetime.controller.signal, [lifetime]);
}
