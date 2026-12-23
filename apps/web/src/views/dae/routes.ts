import { tr } from "../../i18n/messages.ts";
import type { DaeOp } from "./doc-helpers";

export type DaeTab = [op: DaeOp, label: string, resource: string, flag?: string];
type Resources = Record<string, Record<string, unknown>>;

export const nativeList = new Set<DaeOp>([
  "outbounds",
  "groups",
  "nodes",
  "providers",
  "rules",
  "dnsRules",
  "connections",
  "flows",
  "dnsLog",
  "dnsCache",
  "geo",
  "memoryHistory",
]);

export function daeSelection(options: DaeTab[], requested: string | null, caps?: Resources) {
  const tabs = caps
    ? options.filter(
        ([, , resource, flag]) =>
          caps[resource]?.available && (!flag || caps[resource][flag] === true),
      )
    : options;
  return { tabs, active: tabs.find(([op]) => op === requested) ?? tabs[0] };
}

type RouteTabDef = readonly [op: DaeOp, labelKey: DaeRouteTextKey, resource: string, flag?: string];

const routeDefs = {
  "/": [
    "dae.route.overview",
    [
      ["runtime", "dae.tab.runtime", "runtime"],
      ["outbounds", "dae.tab.outbounds", "runtime_outbounds"],
      ["trafficHistory", "dae.tab.trafficHistory", "traffic_history"],
      ["memory", "dae.tab.memory", "runtime_memory"],
      ["memoryHistory", "dae.tab.memoryHistory", "memory_history"],
      ["datapath", "dae.tab.datapath", "datapath"],
      ["runtimeSettings", "dae.tab.runtimeSettings", "runtime_settings"],
      ["geo", "dae.tab.geo", "geodata"],
      ["config", "dae.tab.config", "config"],
      ["events", "dae.tab.events", "events"],
    ],
  ],
  "/proxies": [
    "dae.route.proxies",
    [
      ["groups", "dae.tab.groups", "groups"],
      ["nodes", "dae.tab.nodes", "nodes"],
      ["providers", "dae.tab.providers", "providers"],
    ],
  ],
  "/rules": [
    "dae.route.rules",
    [
      ["rules", "dae.tab.rules", "rules"],
      ["dnsRules", "dae.tab.dnsRules", "dns_rules"],
      ["trace", "dae.tab.trace", "routing_trace"],
    ],
  ],
  "/connections": [
    "dae.route.connections",
    [
      ["connections", "dae.tab.connections", "connections"],
      ["flows", "dae.tab.flows", "flows"],
    ],
  ],
  "/logs": [
    "dae.route.logs",
    [
      ["logs", "dae.tab.logs", "logs"],
      ["dnsLog", "dae.tab.dnsLog", "dns_log"],
      ["dns", "dae.tab.dns", "dns_query"],
      ["dnsCache", "dae.tab.dnsCache", "dns_cache", "read"],
    ],
  ],
} as const;

type RoutePath = keyof typeof routeDefs;
type DaeRouteTextKey =
  | (typeof routeDefs)[RoutePath][0]
  | (typeof routeDefs)[RoutePath][1][number][1];

export function resolveDaeRoute(
  path: string,
  translateFn: (key: DaeRouteTextKey) => string = tr,
): [string, DaeTab[]] | undefined {
  if (!Object.hasOwn(routeDefs, path)) return undefined;
  const [titleKey, tabDefs] = routeDefs[path as RoutePath];
  const tabs: DaeTab[] = (tabDefs as readonly RouteTabDef[]).map(
    ([op, labelKey, resource, flag]) =>
      flag ? [op, translateFn(labelKey), resource, flag] : [op, translateFn(labelKey), resource],
  );
  return [translateFn(titleKey), tabs];
}

export const daeRoutes: Record<string, [string, DaeTab[]]> = {
  get "/"() {
    return resolveDaeRoute("/") as [string, DaeTab[]];
  },
  get "/proxies"() {
    return resolveDaeRoute("/proxies") as [string, DaeTab[]];
  },
  get "/rules"() {
    return resolveDaeRoute("/rules") as [string, DaeTab[]];
  },
  get "/connections"() {
    return resolveDaeRoute("/connections") as [string, DaeTab[]];
  },
  get "/logs"() {
    return resolveDaeRoute("/logs") as [string, DaeTab[]];
  },
};
