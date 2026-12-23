import { type Latency, settledLatency } from "../../lib/delay.ts";
import { applyDelaySnapshot, type DelaySnapshot, isDelayOrderStale } from "./delay-order.ts";
import { type GroupHead, sortedMembers } from "./group-model.ts";
import type { Node } from "./members.ts";
import { nodeMatcher } from "./search.ts";

type Row = {
  key: string;
  kind: "head" | "members" | "source" | "empty";
  group: Node;
  head: GroupHead;
  names: string[];
  source: string;
  valid: boolean;
  orderStale: boolean;
};

export const isHeader = (row: Row) => row.kind === "head";
export const rowKey = (row: Row) => row.key;

export function groupRows(
  groups: Node[],
  options: {
    head: (name: string) => GroupHead;
    member: (name: string) => { node?: Node; source?: string };
    delay: (name: string, source: { group: string }) => Latency;
    delaySnapshot?: (group: string) => DelaySnapshot | undefined;
    isGroupTesting?: (group: string) => boolean;
    columns: number;
    forceOpen: boolean;
    groupByProvider: boolean;
    hideUnavailable: boolean;
    match?: (name: string) => boolean;
  },
) {
  const rows: Row[] = [];
  for (const group of groups) {
    const saved = options.head(group.name),
      head = options.forceOpen ? { ...saved, open: true } : saved;
    const delay = (name: string) => options.delay(name, { group: group.name });
    const matcher = nodeMatcher(
      head.filter,
      head.flags,
      (name) => options.member(name).node?.type,
      delay,
    );
    const add = (kind: Row["kind"], source = "", names: string[] = [], offset = 0) => {
      const row: Row = {
        kind,
        group,
        head,
        valid: matcher.valid,
        source,
        names,
        orderStale: false,
        key: `${group.name}\0${kind}\0${source}\0${offset}`,
      };
      rows.push(row);
      return row;
    };
    const headRow = add("head");
    if (!head.open) continue;
    const matched = (group.all ?? []).filter(
      (name) =>
        (!options.match || options.match(name)) &&
        matcher.test(name) &&
        (!options.hideUnavailable ||
          (options.member(name).node?.alive !== false &&
            !["error", "timeout"].includes(settledLatency(delay(name)).state))),
    );
    const filtered =
      head.sort === "delay"
        ? applyDelaySnapshot(matched, options.delaySnapshot?.(group.name), delay)
        : sortedMembers(matched, head.sort, delay);
    if (!filtered.length) {
      add("empty");
      continue;
    }
    const sections = new Map<string, string[]>([["", []]]);
    if (!options.groupByProvider) sections.set("", filtered);
    else
      for (const name of filtered) {
        const source = options.member(name).source || "",
          section = sections.get(source);
        if (section) section.push(name);
        else sections.set(source, [name]);
      }
    if (head.sort === "delay" && !options.isGroupTesting?.(group.name)) {
      for (const sectionNames of sections.values()) {
        if (isDelayOrderStale(sectionNames, delay)) {
          headRow.orderStale = true;
          break;
        }
      }
    }
    for (const [source, names] of sections) {
      if (source) add("source", source);
      for (let index = 0; index < names.length; index += options.columns)
        add("members", source, names.slice(index, index + options.columns), index);
    }
  }
  return rows;
}
