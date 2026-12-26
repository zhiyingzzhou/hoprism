import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { ApiError, type Backend, type Models, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import type { NoticeLevel } from "@/lib/queries/context";
import {
  activateProfile,
  type Profile,
  previewProfileActivation,
  reactivateProfile,
} from "@/lib/queries/profiles";
import { useMountedRef } from "@/lib/useRequestController";

type BaselineRequest =
  | { mode: "preview"; item: Profile; keepChain: boolean }
  | { mode: "activate"; id: string; force: boolean }
  | { mode: "update" };

export type DiffPreviewTarget = {
  profileId: string;
  profileName: string;
  keepChain: boolean;
  loading: boolean;
  fullYamlLoading?: boolean;
  preview: Models["PublicationPreview"] | null;
  error: Error | null;
};

export function useProfileActivation({
  backend,
  current,
  stateRefetch,
  pendingChanges,
  changed,
  run,
  notice,
  setError,
  lock,
}: {
  backend: Backend;
  current?: string;
  stateRefetch: () => Promise<unknown>;
  pendingChanges?: boolean;
  changed: () => Promise<void>;
  run: (work: () => Promise<unknown>, onRetry?: () => Promise<unknown>) => Promise<void>;
  notice: (message: string, level?: NoticeLevel) => void;
  setError: (error: Error | null) => void;
  lock: React.RefObject<boolean>;
}) {
  const { t } = useI18n();
  const mounted = useMountedRef();
  const [baseline, setBaseline] = useState<BaselineRequest | null>(null);
  const [activating, setActivating] = useState("");
  const [visibleSwitch, setVisibleSwitch] = useState("");
  const [diffTarget, setDiffTarget] = useState<DiffPreviewTarget | null>(null);
  const diffAbort = useRef<AbortController | null>(null);
  const switchTarget = useRef("");
  const queued = useRef<{ id: string; force: boolean } | null>(null);

  useEffect(
    () => () => {
      queued.current = null;
      diffAbort.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!activating) return;
    const timer = window.setTimeout(() => setVisibleSwitch(activating), 400);
    return () => window.clearTimeout(timer);
  }, [activating]);

  const activeState = () => qc.getQueryData<Models["State"]>(sourceQueryKey("state", backend));

  function openActivationPreview(item: Profile, keepChain: boolean) {
    if (lock.current) return;
    diffAbort.current?.abort();
    const controller = new AbortController();
    diffAbort.current = controller;
    const live = activeState();
    const target = {
      profileId: item.id,
      profileName: item.name,
      keepChain,
      loading: true,
      preview: null,
      error: null,
    };
    const load = async () => {
      try {
        const preview = await previewProfileActivation(
          backend,
          live,
          item.id,
          keepChain,
          controller.signal,
          true,
        );
        if (!controller.signal.aborted) {
          setDiffTarget({ ...target, loading: false, preview });
        }
      } catch (problem) {
        if (controller.signal.aborted) return;
        if (problem instanceof ApiError && problem.code === "BASELINE_REQUIRED") {
          setDiffTarget(null);
          setBaseline({ mode: "preview", item, keepChain });
          return;
        }
        setDiffTarget({ ...target, loading: false, error: problem as Error });
      }
    };
    // Without a baseline the server decides whether to show registration or the diff.
    if (!live?.hasBaseline) return void run(load);
    setDiffTarget(target);
    void load();
  }

  function loadActivationFullYaml() {
    const currentTarget = diffTarget;
    if (!currentTarget || currentTarget.fullYamlLoading || !currentTarget.preview) return;
    if (currentTarget.preview.candidateYaml || currentTarget.preview.currentYaml) return;
    const controller = diffAbort.current ?? new AbortController();
    diffAbort.current = controller;
    setDiffTarget((prev) => (prev ? { ...prev, fullYamlLoading: true } : prev));
    void (async () => {
      try {
        const live = activeState();
        const full = await previewProfileActivation(
          backend,
          live,
          currentTarget.profileId,
          currentTarget.keepChain,
          controller.signal,
          false,
        );
        if (!controller.signal.aborted) {
          setDiffTarget((prev) =>
            prev && prev.profileId === currentTarget.profileId
              ? {
                  ...prev,
                  fullYamlLoading: false,
                  preview: prev.preview
                    ? {
                        ...prev.preview,
                        candidateYaml: full.candidateYaml,
                        currentYaml: full.currentYaml,
                      }
                    : full,
                }
              : prev,
          );
        }
      } catch (problem) {
        if (!controller.signal.aborted) {
          setDiffTarget((prev) =>
            prev ? { ...prev, fullYamlLoading: false, error: problem as Error } : prev,
          );
        }
      }
    })();
  }

  function reapply() {
    void run(async () => {
      try {
        await reactivateProfile(backend, activeState());
        await changed();
        notice(t("console.profileActivated"));
      } catch (problem) {
        await stateRefetch();
        throw problem;
      }
    });
  }

  function choose(id: string, force = false) {
    if (!backend.managed) {
      setError(Error(t("profileView.unsupportedPublish")));
      return;
    }
    const running = !!switchTarget.current;
    if (lock.current && !running) return;
    if (!running && !force && id === current && !pendingChanges) return;
    if (id === switchTarget.current) return;
    switchTarget.current = id;
    queued.current = { id, force };
    setVisibleSwitch("");
    setActivating(id);
    if (running) return;
    void run(async () => {
      try {
        while (queued.current) {
          const request = queued.current;
          queued.current = null;
          try {
            const live = activeState();
            await activateProfile(
              backend,
              live,
              request.id,
              request.force || request.id === live?.profile,
            );
            await changed();
            if (!queued.current) notice(t("profileView.switched"));
          } catch (problem) {
            queued.current = null;
            if (problem instanceof ApiError && problem.code === "BASELINE_REQUIRED") {
              setBaseline({ mode: "activate", ...request });
              return;
            }
            await stateRefetch();
            throw problem;
          }
        }
      } finally {
        switchTarget.current = "";
        setActivating("");
        setVisibleSwitch("");
      }
    });
  }

  function resumeAfterBaseline() {
    if (!mounted.current) return;
    if (baseline?.mode === "preview") openActivationPreview(baseline.item, baseline.keepChain);
    if (baseline?.mode === "activate") choose(baseline.id, baseline.force);
  }

  return {
    baseline,
    setBaseline,
    resumeAfterBaseline,
    activating,
    visibleSwitch,
    diffTarget,
    setDiffTarget,
    diffAbort,
    openActivationPreview,
    loadActivationFullYaml,
    reapply,
    choose,
  };
}
