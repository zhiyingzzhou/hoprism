import { compareByDelay, type Latency } from "../../lib/delay.ts";
import { sortedMembers } from "./group-model.ts";

export type DelaySnapshot = {
  order: readonly string[];
  rank: ReadonlyMap<string, number>;
  revision: number;
};

export function createDelaySnapshot(
  names: readonly string[],
  delay: (name: string) => Latency,
  revision: number,
): DelaySnapshot {
  const order = sortedMembers([...names], "delay", delay);
  const rank = new Map<string, number>();
  for (let index = 0; index < order.length; index++) {
    const name = order[index];
    if (name !== undefined && !rank.has(name)) rank.set(name, index);
  }
  return { order, rank, revision };
}

export function applyDelaySnapshot(
  names: readonly string[],
  snapshot: DelaySnapshot | undefined,
  delay: (name: string) => Latency,
): string[] {
  if (!snapshot) return sortedMembers([...names], "delay", delay);
  const known: string[] = [];
  const added: string[] = [];
  for (const name of names) {
    if (snapshot.rank.has(name)) known.push(name);
    else added.push(name);
  }
  known.sort((left, right) => (snapshot.rank.get(left) ?? 0) - (snapshot.rank.get(right) ?? 0));
  if (added.length > 1) sortedMembers(added, "delay", delay);
  return [...known, ...added];
}

export function isDelayOrderStale(
  displayed: readonly string[],
  delay: (name: string) => Latency,
): boolean {
  for (let index = 1; index < displayed.length; index++) {
    const previous = displayed[index - 1];
    const current = displayed[index];
    if (previous !== undefined && current !== undefined) {
      if (compareByDelay(delay(previous), delay(current)) > 0) return true;
    }
  }
  return false;
}
