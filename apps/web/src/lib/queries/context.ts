import { isCancelledError, useMutation } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { scopedCaches, sourceKey, sourceQueryKey } from "@/lib/backend-sources";
import { useViewSignal } from "@/lib/useRequestController";
import { type Backend, qc, type SessionUser } from "../api";

export type NoticeLevel = "success" | "error" | "info" | "warning";

export const AppCtx = createContext<{
  backend: Backend;
  user: SessionUser | null;
  notice: (message: string, level?: NoticeLevel) => void;
  selectBackend?: (id: string) => void;
}>({
  backend: {
    id: "primary",
    sourceVersion: "",
    name: "Mihomo",
    kind: "mihomo",
    managed: false,
    removable: false,
  },
  user: null,
  notice: () => {},
});

export const useApp = () => useContext(AppCtx);

export function useAction() {
  const { backend, notice } = useApp();
  const viewSignal = useViewSignal(sourceKey(backend));
  const { mutate, isPending } = useMutation({
    mutationFn: async (job: {
      run: (signal: AbortSignal) => Promise<unknown>;
      success?: string;
      keys?: string[];
    }) => {
      const signal = viewSignal();
      await job.run(signal);
      return signal;
    },
    onMutate: () => ({ signal: viewSignal() }),
    onSuccess: (signal, job) => {
      if (job.success && !signal.aborted) notice(job.success);
      // A committed write still changes shared data after its view closes.
      for (const k of job.keys ?? ["core", "profiles", "state", "revisions"])
        void qc.invalidateQueries({
          queryKey: scopedCaches.has(k) ? sourceQueryKey(k, backend) : [k],
        });
    },
    onError: (error, _job, context) => {
      if (context?.signal.aborted || error.name === "AbortError" || isCancelledError(error)) return;
      notice(
        error.message,
        error instanceof Error && error.name === "ProxyModeCleanupWarning" ? "warning" : "error",
      );
    },
  });
  return { mutate, isPending };
}
