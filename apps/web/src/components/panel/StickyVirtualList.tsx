import { useVirtualizer } from "@tanstack/react-virtual";
import { forwardRef, type ReactNode, useCallback, useImperativeHandle, useMemo } from "react";

const keepSharedOffset = () => false;

type ScrollToIndexOptions = {
  align?: "auto" | "center" | "end" | "start";
  behavior?: ScrollBehavior;
};

const findGroupSectionIndex = (groupIndexes: number[], itemIndex: number) => {
  let low = 0;
  let high = groupIndexes.length - 1;
  let matchedIndex = -1;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const val = groupIndexes[middle];
    if (val !== undefined && val <= itemIndex) {
      matchedIndex = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return matchedIndex;
};

export interface StickyVirtualListHandle {
  scrollToIndex: (index: number, options?: ScrollToIndexOptions) => void;
}

export interface StickyVirtualListProps<TItem> {
  className?: string;
  stickyClassName?: string;
  initialOffset?: number;
  sharedScroll?: boolean;
  scroller: HTMLDivElement;
  items: TItem[];
  isGroupItem: (item: TItem, index: number) => boolean;
  getItemKey: (item: TItem, index: number) => React.Key;
  estimateGroupItemHeight: number;
  estimateItemHeight: number;
  renderGroupItem: (item: TItem, index: number, stickyed: boolean) => ReactNode;
  renderItem: (item: TItem, index: number) => ReactNode;
  overscan?: number;
}

export const StickyVirtualList = forwardRef(function StickyVirtualListInner<TItem>(
  props: StickyVirtualListProps<TItem>,
  ref: React.ForwardedRef<StickyVirtualListHandle>,
) {
  const {
    initialOffset = 0,
    sharedScroll = false,
    items,
    isGroupItem,
    getItemKey,
    estimateGroupItemHeight,
    estimateItemHeight,
    renderGroupItem,
    renderItem,
    scroller,
    overscan = 8,
  } = props;
  const getEstimatedItemHeight = useCallback(
    (index: number) => {
      const item = items[index];
      return item !== undefined && isGroupItem(item, index)
        ? estimateGroupItemHeight
        : estimateItemHeight;
    },
    [estimateGroupItemHeight, estimateItemHeight, isGroupItem, items],
  );

  const groupIndexes = useMemo(
    () =>
      items.reduce<number[]>((indexes, item, index) => {
        if (isGroupItem(item, index)) indexes.push(index);
        return indexes;
      }, []),
    [isGroupItem, items],
  );

  const groupSections = useMemo(
    () =>
      groupIndexes.map((groupIndex, index) => ({
        groupIndex,
        nextGroupIndex: groupIndexes[index + 1] ?? items.length,
      })),
    [groupIndexes, items.length],
  );

  const rowVirtualizer = useVirtualizer({
    initialOffset,
    count: items.length,
    estimateSize: getEstimatedItemHeight,
    getItemKey: (index) => {
      const item = items[index];
      return item !== undefined ? getItemKey(item, index) : index;
    },
    getScrollElement: () => scroller,
    overscan,
  });

  // Two independent lanes measure different rows in the same scroll container.
  // Their resize compensations otherwise race the explicit navigation target.
  rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = sharedScroll
    ? keepSharedOffset
    : undefined;

  const virtualItems = rowVirtualizer.getVirtualItems();
  const totalHeight = rowVirtualizer.getTotalSize();
  const rowStart = (index: number) => rowVirtualizer.measurementsCache[index]?.start ?? totalHeight;
  const firstVirtualIndex = virtualItems[0]?.index ?? -1;
  const lastVirtualIndex = virtualItems[virtualItems.length - 1]?.index ?? -1;

  const visibleGroupSections = useMemo(() => {
    if (firstVirtualIndex < 0 || lastVirtualIndex < 0 || !groupSections.length) return [];

    const matchedFirstSectionIndex = findGroupSectionIndex(groupIndexes, firstVirtualIndex);
    const lastSectionIndex = findGroupSectionIndex(groupIndexes, lastVirtualIndex);

    if (lastSectionIndex < 0) return [];

    const firstSectionIndex = Math.max(matchedFirstSectionIndex, 0);

    return groupSections.slice(
      firstSectionIndex,
      Math.min(lastSectionIndex + 2, groupSections.length),
    );
  }, [groupIndexes, groupSections, firstVirtualIndex, lastVirtualIndex]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToIndex: (index, options) => {
        rowVirtualizer.scrollToIndex(index, options);
      },
    }),
    [rowVirtualizer],
  );

  const firstVisible = virtualItems[0]?.index ?? 0;
  const visibleEnd = firstVisible + virtualItems.length;
  const firstVisibleGroup = visibleGroupSections[0];
  return (
    <div
      className={props.className}
      style={{
        height: totalHeight,
        paddingBlockStart: firstVisibleGroup ? rowStart(firstVisibleGroup.groupIndex) : 0,
      }}
    >
      {visibleGroupSections.map(({ groupIndex, nextGroupIndex }) => {
        const group = items[groupIndex];
        if (group === undefined) return null;
        const bodyStart = groupIndex + 1;
        const from = Math.min(nextGroupIndex, Math.max(bodyStart, firstVisible));
        const to = Math.min(nextGroupIndex, Math.max(from, visibleEnd));
        return (
          <div key={getItemKey(group, groupIndex)}>
            <div
              className={props.stickyClassName}
              data-index={groupIndex}
              ref={rowVirtualizer.measureElement}
            >
              {renderGroupItem(
                group,
                groupIndex,
                (rowVirtualizer.scrollOffset ?? 0) > rowStart(groupIndex) + 1,
              )}
            </div>
            {bodyStart < nextGroupIndex && (
              <div
                style={{
                  paddingBlockStart: rowStart(from) - rowStart(bodyStart),
                  paddingBlockEnd: rowStart(nextGroupIndex) - rowStart(to),
                }}
              >
                {items.slice(from, to).map((item, offset) => {
                  const index = from + offset;
                  return (
                    <div
                      key={getItemKey(item, index)}
                      data-index={index}
                      ref={rowVirtualizer.measureElement}
                    >
                      {renderItem(item, index)}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}) as <TItem>(
  props: StickyVirtualListProps<TItem> & {
    ref?: React.Ref<StickyVirtualListHandle>;
  },
) => React.ReactElement;
