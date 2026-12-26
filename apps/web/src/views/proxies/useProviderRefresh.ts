import pLimit from "p-limit";
import { useRef, useState } from "react";
import { qc } from "@/lib/api";
import { sourceKey, sourceQueryKey } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import { core, invalidateExitIp } from "@/lib/queries/core";
import { useMountedRef, useViewSignal } from "@/lib/useRequestController";
import { tr } from "../../i18n/messages.ts";

export function useProviderRefresh(kind: "proxy" | "rule") {
  const { backend, notice } = useApp();
  const mounted = useMountedRef();
  const viewSignal = useViewSignal(sourceKey(backend));
  const pending = useRef(new Set<string>()),
    [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [limit] = useState(() => pLimit(3));
  async function update(names: string[], operation: "reload" | "update" = "update") {
    const signal = viewSignal();
    const targets = [...new Set(names)].filter((name) => !pending.current.has(name));
    if (!targets.length) return;
    for (const name of targets) pending.current.add(name);
    setBusy(new Set(pending.current));
    const result = await Promise.allSettled(
      targets.map((name) =>
        limit(async () => {
          signal.throwIfAborted();
          await core(
            backend,
            kind === "rule" ? "refreshRuleProvider" : "refreshProvider",
            { name },
            signal,
          );
        }),
      ),
    );
    if (signal.aborted) return;
    const keys = kind === "rule" ? ["rules", "ruleProviders"] : ["proxies", "providers"];
    const refreshed = await Promise.allSettled(
      keys.map((key) =>
        qc.invalidateQueries(
          { queryKey: sourceQueryKey("core", backend, key) },
          { throwOnError: true },
        ),
      ),
    );
    for (const name of targets) pending.current.delete(name);
    if (mounted.current) setBusy(new Set(pending.current));
    if (signal.aborted) return;
    if (result.some((item) => item.status === "fulfilled")) {
      void invalidateExitIp(backend);
    }
    const failures = result.flatMap((item, index) =>
      item.status === "rejected"
        ? [
            tr("proxyView.providerRefreshErrorItem", {
              name: targets[index] ?? "",
              reason:
                item.reason instanceof Error
                  ? item.reason.message
                  : tr("proxyView.providerRefreshFailed"),
            }),
          ]
        : [],
    );
    if (failures.length) notice(failures.join(tr("proxyView.providerRefreshSeparator")), "error");
    else if (refreshed.some((item) => item.status === "rejected"))
      notice(tr("sources.recheck"), "warning");
    else if (operation === "reload") notice(tr("sources.reloaded"));
    else
      notice(
        tr(kind === "rule" ? "proxyView.ruleProvidersUpdated" : "proxyView.proxyProvidersUpdated"),
      );
  }
  return { busy, update };
}
