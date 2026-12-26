import { useMemo } from "react";
import { ApiError } from "@/lib/api";
import { readDeviceSetting, useDeviceSetting } from "@/lib/device-settings";
import { type ProxyModeConfig, standardProxyMode } from "@/lib/proxy-mode";
import { useApp } from "@/lib/queries/context";
import { type Provider, type ProxyNode, useCore } from "@/lib/queries/core";
import { delayTarget, directNodeName } from "./members";
import { resolveLeafNode, runtimeInventory } from "./sources";

const emptyNodes: Record<string, ProxyNode> = {};
const emptyProviders: Record<string, Provider> = {};

export function unsupportedProviders(error: Error | null) {
  const status = error instanceof ApiError ? error.controller?.status : undefined;
  return status === 404 || status === 405 || status === 501;
}

export function useRuntimeSources({
  group,
  overview = false,
  discover,
}: {
  group?: string;
  overview?: boolean;
  discover: boolean;
}) {
  const { backend, notice } = useApp();
  const supported =
    discover &&
    (backend.kind === "mihomo" || backend.kind === "smart" || backend.kind === "refind");
  const config = useCore<ProxyModeConfig>("config", false, overview || supported);
  const proxies = useCore<{ proxies: Record<string, ProxyNode> }>(
    "proxies",
    false,
    overview || supported,
  );
  const collection = useCore<{ providers: Record<string, Provider> }>(
    "providers",
    false,
    supported,
  );
  const groupKey = `hoprism.home.group.${backend.id}`;
  const [preferred, setPreferred] = useDeviceSetting(
    groupKey,
    () => ({ name: (readDeviceSetting(groupKey) as { name?: string } | null)?.name ?? "" }),
    notice,
  );
  const mode = standardProxyMode(config.data) ?? "rule";
  const nodes = proxies.data?.proxies ?? emptyNodes;
  const providers = collection.data?.providers ?? emptyProviders;
  const key = mode === "global" ? "GLOBAL" : preferred.name || group || "";
  const selected = useMemo(
    () =>
      Object.hasOwn(nodes, key) && nodes[key]?.all
        ? nodes[key]
        : Object.values(nodes).find((item) => item.name !== "GLOBAL" && item.all),
    [nodes, key],
  );
  const websiteNode = delayTarget(
    backend.kind,
    mode === "direct" || !selected ? directNodeName(backend.kind) : selected.name,
    nodes,
  );
  const exitLeafNode = resolveLeafNode(websiteNode, nodes);
  const error = supported
    ? (unsupportedProviders(collection.error) ? null : collection.error) ||
      proxies.error ||
      config.error
    : null;
  const leaf =
    !error && standardProxyMode(config.data) && (mode !== "global" || selected?.name === "GLOBAL")
      ? exitLeafNode
      : undefined;
  const inventory = useMemo(
    () =>
      runtimeInventory(
        supported ? providers : emptyProviders,
        supported && (collection.data || unsupportedProviders(collection.error))
          ? nodes
          : emptyNodes,
        leaf,
      ),
    [supported, providers, nodes, leaf, collection.data, collection.error],
  );
  const loading =
    supported &&
    [collection, proxies, config].some(
      (query) => query.isPending && query.fetchStatus !== "paused",
    );
  const offline =
    supported && [collection, proxies, config].some((query) => query.fetchStatus === "paused");
  const retry = () => {
    for (const query of [collection, proxies, config]) {
      if (query.error || query.fetchStatus === "paused") void query.refetch();
    }
  };
  return {
    ...inventory,
    config,
    proxies,
    nodes,
    providers,
    collection,
    selectedGroup: selected,
    setPreferred,
    mode,
    websiteNode,
    exitLeafNode,
    loading,
    offline,
    error,
    retry,
  };
}
export type RuntimeSources = ReturnType<typeof useRuntimeSources>;
