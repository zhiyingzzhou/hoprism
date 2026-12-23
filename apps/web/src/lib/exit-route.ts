import { type ProxyModeConfig, standardProxyMode } from "./proxy-mode.ts";

export type RouteProxyNode = { name?: string; all?: string[]; now?: string };

const exitIpConfigKeys = ["mode", "port", "mixed-port", "ipv6"] as const;

export function patchAffectsExitIp(body: Record<string, unknown>): boolean {
  return exitIpConfigKeys.some((key) => Object.hasOwn(body, key));
}

export function exitRouteSignature(
  config: ProxyModeConfig | undefined,
  proxies: Record<string, RouteProxyNode> | undefined,
): string | null {
  const mode =
    standardProxyMode(config) ??
    (typeof config?.mode === "string" ? config.mode.trim().toLowerCase() : "");
  if (!mode) return null;
  if (mode === "direct") return JSON.stringify(["direct"]);
  if (!proxies) return null;
  if (mode === "global") {
    const chain: Array<[string, string]> = [];
    const visited = new Set<string>();
    let current: string | undefined = "GLOBAL";
    while (current && !visited.has(current) && Object.hasOwn(proxies, current)) {
      visited.add(current);
      const node: RouteProxyNode | undefined = proxies[current];
      if (!Array.isArray(node?.all)) break;
      const next: string = node.now ?? "";
      chain.push([current, next]);
      if (!next) break;
      current = next;
    }
    return JSON.stringify(["global", chain]);
  }
  const entries = Object.entries(proxies)
    .filter(([name, node]) => name !== "GLOBAL" && Array.isArray(node?.all))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, node]) => [name, node.now ?? ""] as const);
  return JSON.stringify([mode, entries]);
}
