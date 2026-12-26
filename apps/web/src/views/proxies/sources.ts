import type { Provider, ProxyNode } from "@/lib/queries/core";
import { presetNodes, providerEntries } from "./members.ts";

export function resolveLeafNode(start: string | undefined, nodes: Record<string, ProxyNode>) {
  const visited = new Set<string>();
  let name = start;
  while (name && !visited.has(name)) {
    visited.add(name);
    const node = Object.hasOwn(nodes, name) ? nodes[name] : undefined;
    if (!node?.all) return name;
    name = node.now;
  }
  return undefined;
}

export function providerKind(provider: Provider) {
  const kind = provider.vehicleType?.toLowerCase();
  return kind === "file" || kind === "http" || kind === "inline" ? kind : "unknown";
}

export function providerAction(provider: Provider) {
  const kind = providerKind(provider);
  return kind === "file" ? "reload" : kind === "http" ? "update" : undefined;
}

export function providerUsage(
  info: Provider["subscriptionInfo"],
): Record<string, number> | undefined {
  if (!info) return;
  const usage: Record<string, number> = {};
  for (const key of ["Upload", "Download", "Expire", "Total"] as const) {
    const value = info[key];
    if (
      value != null &&
      Number.isFinite(value) &&
      value >= 0 &&
      (value || key === "Upload" || key === "Download")
    )
      usage[key.toLowerCase()] = value;
  }
  // Some controllers fill missing counters with zeros. A positive limit
  // still makes zero usage meaningful.
  if (usage.total || usage.upload || usage.download) return usage;
  return usage.expire ? { expire: usage.expire } : undefined;
}

function hasTraffic(usage?: Record<string, number>) {
  return !!usage?.total || (usage?.upload !== undefined && usage.download !== undefined);
}

export function providerUpdatedAt(provider: Provider) {
  const date = provider.updatedAt;
  return date && Date.parse(date) > 0 ? date : undefined;
}

// Treat node names as annotations only. "Traffic: A | B" doesn't say whether A
// is used or remaining, and a file may contain a much older snapshot.
const trafficLabel =
  /(?:^|[\s_·-])(?:traffic|流量)\s*[:：]\s*(\d{1,12}(?:\.\d{1,6})?\s*[KMGT]?i?B\s*[|/]\s*\d{1,12}(?:\.\d{1,6})?\s*[KMGT]?i?B)$/i;
const namedAmount =
  /(?:^|[\s_·-])((?:已用流量|剩余流量|总流量|used|remaining)\s*[:：]\s*\d{1,12}(?:\.\d{1,6})?\s*[KMGT]?i?B)$/i;
const expiryLabel =
  /(?:^|[\s_·-])(?:expires?|expiry|到期(?:日期|时间)?)\s*[:：]\s*(\d{4}-\d{2}-\d{2})$/i;

export function providerQuota(provider: Provider) {
  const usage = providerUsage(provider.subscriptionInfo);
  const measured = hasTraffic(usage);
  if (measured && usage?.expire) return { usage };
  const traffic = new Set<string>();
  const dates = new Set<string>();
  for (const { name } of provider.proxies ?? []) {
    if (!name || name.length > 256) continue;
    const text = name.trim();
    const amount = !measured && (trafficLabel.exec(text)?.[1] ?? namedAmount.exec(text)?.[1]);
    if (amount) traffic.add(amount);
    const date = !usage?.expire && expiryLabel.exec(text)?.[1];
    if (date && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date))
      dates.add(date);
  }
  // Ignore conflicting labels, including feeds combining several subscriptions.
  const amount = traffic.size === 1 ? traffic.values().next().value : undefined;
  const expires = dates.size === 1 ? dates.values().next().value : undefined;
  return { usage, notes: amount || expires ? { amount, expires } : undefined };
}

// A provider belongs to the running configuration. Never infer a saved profile ID from its name.
export function runtimeInventory(
  providers: Record<string, Provider>,
  nodes: Record<string, ProxyNode>,
  leaf?: string,
) {
  const entries = providerEntries(providers);
  const eligible =
    leaf && !presetNodes.has(leaf) && leaf !== "GLOBAL" && !nodes[leaf]?.all ? leaf : undefined;
  const reported =
    eligible && Object.hasOwn(nodes, eligible) ? nodes[eligible]?.["provider-name"] : undefined;
  const candidates = eligible
    ? entries.filter(([name, provider]) =>
        reported ? name === reported : provider.proxies?.some((node) => node.name === eligible),
      )
    : [];
  const selected = candidates.length === 1 ? candidates[0]?.[0] : undefined;
  const sources = entries.map(([name, provider]) => ({
    name,
    provider,
    selected: name === selected,
    ...providerQuota(provider),
  }));
  // The /proxies response also includes provider members. Only count standalone
  // nodes as a fallback when the controller reports no user-defined collection.
  const standalone = sources.length
    ? []
    : Object.values(nodes).filter(
        (node) =>
          !node.all &&
          !presetNodes.has(node.name) &&
          node.name !== "GLOBAL" &&
          typeof node.name === "string" &&
          typeof node.type === "string" &&
          !["reject", "rejectdrop", "pass", "compatible", "dns"].includes(
            node.type.toLowerCase(),
          ) &&
          (!node["provider-name"] || node["provider-name"] === "default"),
      );
  return { sources, selected: sources.find((source) => source.selected), standalone };
}

export function quotaFallback(
  inventory: ReturnType<typeof runtimeInventory> & { mode: string; offline: boolean },
) {
  if (inventory.offline) return "visual.insights.providersOffline";
  if (!inventory.sources.length && !inventory.standalone.length) return;
  if (inventory.mode === "direct") return "sources.direct";
  if (!inventory.sources.length) return "sources.noQuota";
  if (!inventory.selected) return "sources.unresolved";
  if (inventory.selected.notes?.amount) return;
  if (!hasTraffic(inventory.selected.usage)) return "sources.noQuota";
}

export type RuntimeSource = ReturnType<typeof runtimeInventory>["sources"][number];
