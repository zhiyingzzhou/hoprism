import pLimit from "p-limit";
import { useRef, useState } from "react";
import { allowFakeIPHost } from "@/components/profiles/SourceNotice";
import { useI18n } from "@/i18n";
import { ApiError, api, type Backend, qc, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import type { NoticeLevel } from "@/lib/queries/context";
import type { Profile } from "@/lib/queries/profiles";
import { dismissNotice } from "@/lib/toast-store";
import { useViewSignal } from "@/lib/useRequestController";
import type { ProfileDialogRequest } from "../ProfileDialog";
import { type ImportDraft, newProfile } from "./profiles-state";
import { useProfileDialogs } from "./useProfileDialogs";

const emptyImport: ImportDraft = { url: "", viaProxy: false };

export function useProfileActions({
  backend,
  docs,
  changed,
  notice,
  closeDialog,
  setDialog,
  setBatch,
  setSelected,
  setRemove,
  canOperate = true,
}: {
  backend: Backend;
  docs: Profile[];
  changed: () => Promise<void>;
  notice: (message: string, level?: NoticeLevel) => void;
  closeDialog: () => void;
  setDialog: (next: ProfileDialogRequest | null) => void;
  setBatch: (batch: boolean) => void;
  setSelected: (next: string[]) => void;
  setRemove: (next: string[]) => void;
  canOperate?: boolean;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(emptyImport);
  const viewSignal = useViewSignal(backend.sourceVersion);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [refreshing, setRefreshing] = useState<Set<string>>(new Set());
  const [error, setError] = useState<Error | null>(null);
  const lock = useRef(false);
  const refreshIds = useRef(new Set<string>());
  const [refreshQueue] = useState(() => pLimit(8));
  const retry = useRef<(() => Promise<unknown>) | null>(null);
  const [hasRetry, setHasRetry] = useState(false);

  function setRetryHandler(next: (() => Promise<unknown>) | null) {
    retry.current = next;
    setHasRetry(Boolean(next));
  }

  async function run(work: () => Promise<unknown>, onRetry?: () => Promise<unknown>) {
    if (lock.current) return;
    const signal = viewSignal();
    lock.current = true;
    setBusy(true);
    setError(null);
    setRetryHandler(null);
    try {
      await work();
    } catch (problem) {
      if (signal.aborted) return;
      dismissNotice();
      setError(problem as Error);
      if (problem instanceof ApiError && problem.source?.reason === "fake_ip")
        setRetryHandler(onRetry ?? null);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function saved(_item?: Profile, message = t("profileView.savedNotApplied")) {
    const signal = viewSignal();
    await changed();
    if (!signal.aborted) notice(message);
  }

  async function quickImport() {
    const signal = viewSignal();
    let parsed: URL;
    try {
      parsed = new URL(draft.url.trim());
      if (!/^https?:$/.test(parsed.protocol)) throw Error();
    } catch {
      throw Error(t("profileView.invalidUrl"));
    }
    const body = { ...newProfile(), url: parsed.toString() };
    if (draft.viaProxy) body.option = { ...body.option, self_proxy: true };
    const submit = (via: "configured" | "core") =>
      value(
        api.POST("/backends/{backend}/profiles", {
          signal,
          params: { ...sourceRequest(backend).params, query: { via } },
          body,
        }),
      );
    setImporting(true);
    try {
      let item: Profile;
      let viaProxy = draft.viaProxy;
      try {
        item = await submit(viaProxy ? "core" : "configured");
      } catch (initial) {
        signal.throwIfAborted();
        if (
          viaProxy ||
          !(initial instanceof ApiError) ||
          !["connect", "timeout"].includes(initial.source?.reason ?? "")
        )
          throw initial;
        notice(t("profileView.retryingWithCoreProxy"), "info");
        try {
          item = await submit("core");
        } catch (next) {
          if (!(next instanceof Error)) throw initial;
          throw new ApiError(
            t("profileView.importViaBothFailed", { direct: initial.message, core: next.message }),
            next instanceof ApiError ? next.source : undefined,
          );
        }
        viaProxy = true;
      }
      setDraft(emptyImport);
      await saved(
        item,
        t(viaProxy ? "profileView.importViaCoreSuccess" : "profileView.importSuccess"),
      );
    } finally {
      setImporting(false);
    }
  }

  const refresh = async (id: string, via: "direct" | "core" | "configured" = "configured") => {
    if (refreshIds.current.has(id)) return;
    refreshIds.current.add(id);
    setRefreshing(new Set(refreshIds.current));
    try {
      await refreshQueue(() =>
        value(
          api.POST("/backends/{backend}/profiles/{id}/refresh", {
            signal: viewSignal(),
            params: { ...sourceRequest(backend, { id }).params, query: { via } },
          }),
        ),
      );
    } finally {
      refreshIds.current.delete(id);
      if (!viewSignal().aborted) setRefreshing(new Set(refreshIds.current));
    }
  };

  const refreshOne = (id: string, via: "direct" | "core" | "configured" = "configured") => {
    if (refreshIds.current.has(id)) return;
    const signal = viewSignal();
    const work = () => refresh(id, via).finally(changed);
    setError(null);
    setRetryHandler(null);
    void work().catch((problem: Error) => {
      if (signal.aborted) return;
      setError(problem);
      if (problem instanceof ApiError && problem.source?.reason === "fake_ip")
        setRetryHandler(work);
    });
  };

  async function refreshAll() {
    const signal = viewSignal();
    const failures: string[] = [];
    const targets = docs.filter((item) => item.remote && !refreshIds.current.has(item.id));
    if (!targets.length) return;
    setError(null);
    setRetryHandler(null);
    await Promise.all(
      targets.map(async (item) => {
        try {
          await refresh(item.id);
        } catch (problem) {
          if (signal.aborted || (problem instanceof Error && problem.name === "AbortError")) return;
          failures.push(
            t("profileView.itemFailure", { name: item.name, message: (problem as Error).message }),
          );
        }
      }),
    );
    if (signal.aborted) return;
    await changed();
    if (signal.aborted) return;
    if (failures.length)
      throw Error(
        t("profileView.refreshPartial", {
          done: targets.length - failures.length,
          total: targets.length,
          failures: failures.join("\n"),
        }),
      );
    notice(t("profileView.refreshAllSuccess", { count: targets.length }));
  }

  async function deleteProfiles(ids: string[], isBatch = false) {
    try {
      if (isBatch)
        await value(
          api.POST("/backends/{backend}/profiles/delete", {
            ...sourceRequest(backend),
            signal: viewSignal(),
            body: ids,
          }),
        );
      else if (ids[0])
        await value(
          api.DELETE("/backends/{backend}/profiles/{id}", {
            ...sourceRequest(backend, { id: ids[0] }),
            signal: viewSignal(),
          }),
        );
      if (isBatch) {
        setSelected([]);
        setBatch(false);
        notice(t("profileView.batchDeleted"));
      }
    } finally {
      setRemove([]);
      await changed();
    }
  }

  async function reorderProfiles(next: Profile[]) {
    await run(async () => {
      const signal = viewSignal();
      const key = sourceQueryKey("profiles", backend);
      const previous = qc.getQueryData<Profile[]>(key);
      qc.setQueryData<Profile[]>(key, next);
      try {
        await value(
          api.PUT("/backends/{backend}/profiles/order", {
            ...sourceRequest(backend),
            signal,
            body: next.map((item) => item.id),
          }),
        );
        await changed();
      } catch (problem) {
        if (previous !== undefined) qc.setQueryData(key, previous);
        throw problem;
      }
    });
  }

  function dropFiles(files: File[]) {
    void run(async () => {
      const failures: string[] = [];
      let first: Profile | undefined;
      for (const file of files) {
        try {
          if (!/\.ya?ml$/i.test(file.name) || file.size > 8 * 1024 * 1024)
            throw Error(t("profileView.yamlTooLarge"));
          const item = await value(
            api.POST("/backends/{backend}/profiles", {
              ...sourceRequest(backend),
              signal: viewSignal(),
              body: {
                ...newProfile(),
                name: file.name,
                content: await file.text(),
              },
            }),
          );
          first ??= item;
        } catch (failure) {
          viewSignal().throwIfAborted();
          failures.push(
            t("profileView.itemFailure", { name: file.name, message: (failure as Error).message }),
          );
        }
      }
      if (first) await saved(first);
      if (failures.length) throw Error(failures.join(t("profileView.listSeparator")));
    });
  }

  const dialogs = useProfileDialogs({
    backend,
    changed,
    closeDialog,
    saved,
    setDialog,
    canOperate,
  });

  return {
    draft,
    busy,
    importing,
    refreshing,
    error,
    setError,
    lock,
    hasRetry,
    allowFakeIPAndRetry: (host: string) => {
      const pendingRetry = retry.current;
      if (!pendingRetry) return;
      void run(async () => {
        await allowFakeIPHost(host, viewSignal());
        await pendingRetry();
      }, pendingRetry);
    },
    run,
    saved,
    importUrl: () => void run(quickImport, quickImport),
    changeImport: (patch: Partial<ImportDraft>) => {
      setDraft((previous) => ({ ...previous, ...patch }));
      setError(null);
      setRetryHandler(null);
    },
    refreshOne,
    refreshAll,
    deleteProfiles,
    reorderProfiles,
    dropFiles,
    ...dialogs,
  };
}
