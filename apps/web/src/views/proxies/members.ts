import type { components } from "@hoprism/contract";

type Provider = components["schemas"]["Provider"];
export type Node = components["schemas"]["ProxyNode"];
export const presetNodes = new Set([
  "DIRECT",
  "REJECT",
  "REJECT-DROP",
  "PASS",
  "PASS-RULE",
  "COMPATIBLE",
]);
export function directNodeName(kind: string) {
  return kind === "honk" ? "direct" : "DIRECT";
}

export function delayTarget(kind: string, name: string | undefined, nodes: Record<string, Node>) {
  if (kind !== "honk") return name;
  const target = name === "GLOBAL" ? nodes.GLOBAL?.now : name;
  if (!target || target === "GLOBAL" || !Object.hasOwn(nodes, target)) return;
  return nodes[target]?.type === "Reject" ? undefined : target;
}

export type Candidate = { provider: string; node: Node };
export const providerEntries = (providers: Record<string, Provider>) =>
  Object.entries(providers).filter(
    ([name, collection]) =>
      name.toLowerCase() !== "default" && collection.vehicleType?.toLowerCase() !== "compatible",
  );
export function providerIndex(providers: Record<string, Provider>) {
  const index = new Map<string, Candidate[]>();
  for (const [provider, collection] of providerEntries(providers)) {
    for (const node of collection.proxies ?? []) {
      const candidate = { provider, node },
        existing = index.get(node.name);
      if (existing) existing.push(candidate);
      else index.set(node.name, [candidate]);
    }
  }
  return index;
}
export function resolveMember(
  name: string,
  nodes: Record<string, Node>,
  index: Map<string, Candidate[]>,
) {
  const candidates = index.get(name) ?? [];
  const node = Object.hasOwn(nodes, name) ? nodes[name] : undefined;
  if (node) {
    const first = candidates.length === 1 ? candidates[0] : undefined;
    const source =
      node["provider-name"] ||
      (first && !node.all && !presetNodes.has(name) ? first.provider : undefined);
    return { node, ambiguous: false, ...(source && { source }) };
  }
  const only = candidates.length === 1 ? candidates[0] : undefined;
  return only
    ? {
        node: only.node,
        provider: only.provider,
        source: only.provider,
        ambiguous: false,
      }
    : { ambiguous: candidates.length > 1 };
}
