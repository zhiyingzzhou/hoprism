import { useEffect, useRef } from "react";
import { type Backend, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { shouldRefetchExitIpForRoute } from "@/lib/exit-ip-state";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import {
  cachedExitRouteSignature,
  core,
  invalidateExitIp,
  type ProxyNode,
  refreshRuntime,
  type Snapshot,
} from "@/lib/queries/core";
import { tr } from "../../i18n/messages.ts";
import { closeConnections } from "../connections/actions";
import { canSelect } from "./group-model";

export function useGroupSelection(backend: Backend, scope: string, cleanup: boolean) {
  const { notice } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const work = useRef<{
    scope: string;
    pending: Map<string, { group: ProxyNode; name: string }>;
    processing: boolean;
    controller: AbortController;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    work.current = { scope, pending: new Map(), processing: false, controller };
    return () => {
      controller.abort();
      work.current = null;
    };
  }, [scope]);
  return async (group: ProxyNode, name: string) => {
    if (!canOp) return;
    const queue = work.current;
    if (!queue || queue.scope !== scope || !canSelect(group, backend.kind)) return;
    const {
      pending,
      controller: { signal },
    } = queue;
    pending.set(group.name, { group, name });
    if (queue.processing) return;
    queue.processing = true;
    let changed = false;
    try {
      while (!signal.aborted && pending.size) {
        const nextEntry = pending.entries().next();
        if (nextEntry.done) break;
        const [key, request] = nextEntry.value;
        pending.delete(key);
        const proxiesKey = sourceQueryKey("core", backend, "proxies");
        const previousData = qc.getQueryData<{ proxies: Record<string, ProxyNode> }>(proxiesKey);
        const current = previousData?.proxies[key] ?? request.group;
        if (!canSelect(current, backend.kind) || !current.all?.includes(request.name)) continue;
        const unfix = current.fixed === request.name;
        if (previousData?.proxies[key]) {
          const updatedGroup: ProxyNode = { ...previousData.proxies[key] };
          if (unfix) {
            delete updatedGroup.fixed;
          } else {
            updatedGroup.now = request.name;
            if (current.type === "URLTest" || current.type === "Fallback") {
              updatedGroup.fixed = request.name;
            }
          }
          qc.setQueryData<{ proxies: Record<string, ProxyNode> }>(proxiesKey, {
            ...previousData,
            proxies: { ...previousData.proxies, [key]: updatedGroup },
          });
        }
        try {
          await core(
            backend,
            unfix ? "unfix" : "select",
            {
              name: key,
              ...(!unfix ? { body: { name: request.name } } : {}),
            },
            signal,
          );
          if (signal.aborted) return;
          changed = true;
          await refreshRuntime(backend, "proxies");
        } catch (error) {
          if (signal.aborted) return;
          if (!pending.has(key) && previousData) {
            qc.setQueryData(proxiesKey, previousData);
          }
          notice(
            error instanceof Error ? error.message : tr("proxyView.switchNodeFailed"),
            "error",
          );
          continue;
        }
        if (signal.aborted) return;
        const previousNode = current.now;
        if (cleanup && previousNode && previousNode !== request.name) {
          try {
            const { connections } = await core<Snapshot>(backend, "connections", {}, signal);
            await closeConnections(
              backend,
              (connections ?? [])
                .filter((connection) => connection.chains?.includes(previousNode))
                .map((connection) => connection.id),
              signal,
            );
          } catch {
            if (!signal.aborted) notice(tr("proxyView.cleanupConnectionsFailed"), "warning");
          }
        }
      }
    } finally {
      queue.processing = false;
      if (changed && !signal.aborted) {
        // The home card may have already loaded the new route while connections closed.
        const route = cachedExitRouteSignature(backend);
        if (!route || shouldRefetchExitIpForRoute(backend, route)) void invalidateExitIp(backend);
      }
    }
  };
}
