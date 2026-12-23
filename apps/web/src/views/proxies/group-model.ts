import type { Provider } from "@/lib/queries/core";
import { compareByDelay, type Latency } from "../../lib/delay.ts";
import type { Node } from "./members";
import type { SearchOptions } from "./search";

export type GroupHead = {
  open: boolean;
  showType: boolean;
  sort: "original" | "delay" | "name";
  input: "filter" | "url" | null;
  filter: string;
  flags: SearchOptions;
};
export const defaultHead: GroupHead = {
  open: false,
  showType: true,
  sort: "original",
  input: null,
  filter: "",
  flags: {},
};
export const fixedColumnCounts = [1, 2, 3, 4, 5] as const;
export const fixedColumnCount = (configured: unknown) =>
  fixedColumnCounts.find((count) => count === configured);
export const maxColumnsFor = (width: number) =>
  width < 480 ? 1 : Math.max(2, Math.floor(width / 150));
export const columnsFor = (width: number, configured: unknown) => {
  const fixed = fixedColumnCount(configured);
  if (fixed !== undefined) return Math.min(fixed, maxColumnsFor(width));
  return width >= 1920 ? 5 : width >= 1450 ? 4 : width >= 660 ? 3 : width >= 480 ? 2 : 1;
};
export const canSelect = (group: Node, kind?: string) =>
  kind === "honk"
    ? group.type === "selector"
    : ["Selector", "URLTest", "Fallback"].includes(group.type);
export const memberRowHeight = (columns: number) => (columns === 1 ? 48 : 64);
export const compactGroupCards = { height: 88, gap: 12, inset: 8 } as const;
export function orderedGroups(
  nodes: Record<string, Node>,
  defaultProvider: Provider | undefined,
  mode: string,
) {
  if (mode === "direct") return [];
  const global = nodes.GLOBAL;
  const result: Node[] = mode === "global" && Array.isArray(global?.all) ? [global] : [];
  const remaining = new Set(
    Object.keys(nodes).filter((name) => name !== "GLOBAL" && Array.isArray(nodes[name]?.all)),
  );
  function append(name: string) {
    const node = nodes[name];
    if (remaining.delete(name) && node) result.push(node);
  }
  if (defaultProvider?.vehicleType?.toLowerCase() === "compatible") {
    for (const { name } of defaultProvider.proxies ?? []) append(name);
  }
  for (const name of global?.all ?? []) append(name);
  for (const name of [...remaining].sort()) {
    const node = nodes[name];
    if (node) result.push(node);
  }
  return result;
}
const nameCollator = new Intl.Collator(undefined, { numeric: false });
export function sortedMembers(
  names: string[],
  sort: GroupHead["sort"],
  delay: (name: string) => Latency,
) {
  if (sort === "name") names.sort((left, right) => nameCollator.compare(left, right));
  if (sort === "delay") names.sort((left, right) => compareByDelay(delay(left), delay(right)));
  return names;
}
export const validTestURL = (value: string) => {
  if (!value.trim()) return true;
  try {
    const address = new URL(value);
    return ["http:", "https:"].includes(address.protocol) && !address.username && !address.password;
  } catch {
    return false;
  }
};
