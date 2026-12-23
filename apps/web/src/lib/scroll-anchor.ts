export const SCROLL_EDGE_THRESHOLD = 24;

export type ScrollMetrics = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
};

export type VirtualSlot = {
  index: number;
  start: number;
  size: number;
};

export type ScrollAnchor<TId extends string | number = string | number> =
  | { kind: "start" }
  | { kind: "end" }
  | { kind: "item"; id: TId; fallbackIndex: number };

export type VisibleAnchor<TId extends string | number = string | number> = {
  id: TId;
  offsetInItem: number;
};

/** Captures the exact visible item and intra-row offset for compensating prepended rows. */
export function captureVisibleAnchor<TId extends string | number>({
  scrollTop,
  getId,
  itemAtOffset,
}: {
  scrollTop: number;
  getId: (index: number) => TId | undefined;
  itemAtOffset: (offset: number) => VirtualSlot | undefined;
}): VisibleAnchor<TId> | null {
  const slot = itemAtOffset(scrollTop);
  if (!slot) return null;
  const id = getId(slot.index);
  if (id === undefined) return null;
  return { id, offsetInItem: Math.max(0, scrollTop - slot.start) };
}

/** Returns whether the viewport is within the active edge threshold. */
export function isAtScrollEdge(metrics: ScrollMetrics, endEdge: boolean): boolean {
  return endEdge
    ? metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= SCROLL_EDGE_THRESHOLD
    : metrics.scrollTop <= SCROLL_EDGE_THRESHOLD;
}

/** Captures a logical scroll anchor before switching list/card/table layout density. */
export function captureScrollAnchor<TId extends string | number>({
  metrics,
  endEdge = false,
  followingEnd = false,
  count,
  getId,
  itemAtOffset,
}: {
  metrics: ScrollMetrics;
  endEdge?: boolean;
  followingEnd?: boolean;
  count: number;
  getId: (index: number) => TId | undefined;
  itemAtOffset: (offset: number) => VirtualSlot | undefined;
}): ScrollAnchor<TId> | null {
  if (count <= 0) return null;

  const maxScroll = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const atBottom = maxScroll - metrics.scrollTop <= SCROLL_EDGE_THRESHOLD;
  const atTop = metrics.scrollTop <= 1;

  if (endEdge && (followingEnd || (maxScroll > 0 && atBottom))) {
    return { kind: "end" };
  }
  if (atTop || (!endEdge && metrics.scrollTop <= SCROLL_EDGE_THRESHOLD)) {
    return { kind: "start" };
  }
  if (maxScroll > 0 && atBottom) {
    return { kind: "end" };
  }

  const slot = itemAtOffset(metrics.scrollTop);
  if (!slot) {
    return endEdge ? { kind: "end" } : { kind: "start" };
  }

  // Prefer the next row if more than half of the top row has already scrolled past the fold.
  const pastHalf = slot.size > 0 && metrics.scrollTop - slot.start > slot.size / 2;
  const anchorIndex = pastHalf && slot.index + 1 < count ? slot.index + 1 : slot.index;
  const targetId = getId(anchorIndex);
  if (targetId === undefined) {
    return endEdge ? { kind: "end" } : { kind: "start" };
  }

  return { kind: "item", id: targetId, fallbackIndex: anchorIndex };
}

/** Resolves a captured item anchor back to an index in the current dataset. */
export function resolveScrollAnchorIndex<TId extends string | number>(
  anchor: Extract<ScrollAnchor<TId>, { kind: "item" }>,
  count: number,
  findIndexById: (id: TId) => number,
): number {
  if (count <= 0) return -1;
  const matchIndex = findIndexById(anchor.id);
  if (matchIndex >= 0) return matchIndex;
  return Math.max(0, Math.min(anchor.fallbackIndex, count - 1));
}
