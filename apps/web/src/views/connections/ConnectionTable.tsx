import {
  type ColumnDef,
  type ColumnSizingState,
  functionalUpdate,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button as PanelButton } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { useApp } from "@/lib/queries/context";
import { captureScrollAnchor, resolveScrollAnchorIndex } from "@/lib/scroll-anchor";
import {
  type ConnectionScrollAnchor,
  type ConnectionScrollHandle,
  ConnectionTableFrame,
  connectionColumnSize,
  connectionTableRowHeight,
} from "./ConnectionSkeleton";
import { displayValue, type Field, type FormatOptions, fieldLabel, type Sample } from "./model";
import { type Layout, maxWidth, minWidth } from "./preferences";

type Props = {
  samples: Sample[];
  layout: Layout;
  format: FormatOptions;
  change: (edits: Partial<Layout>) => void;
  inspect: (sample: Sample, opener: HTMLElement) => void;
  scrollHandleRef?: Ref<ConnectionScrollHandle>;
  pendingAnchorRef?: RefObject<ConnectionScrollAnchor | null>;
};
export default function ConnectionTable({
  samples,
  layout,
  format,
  change,
  inspect,
  scrollHandleRef,
  pendingAnchorRef,
}: Props) {
  const { t } = useI18n();
  const { notice } = useApp(),
    scroll = useRef<HTMLDivElement>(null),
    samplesRef = useRef(samples);
  samplesRef.current = samples;
  const virtual = useVirtualizer({
    count: samples.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => connectionTableRowHeight,
    overscan: 8,
    getItemKey: (index) => samples[index]?.record.id ?? index,
  });
  useImperativeHandle(
    scrollHandleRef,
    () => ({
      captureAnchor: () => {
        const element = scroll.current;
        const currentSamples = samplesRef.current;
        if (!element) return null;
        return captureScrollAnchor({
          metrics: {
            scrollTop: element.scrollTop,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
          },
          count: currentSamples.length,
          getId: (index) => currentSamples[index]?.record.id,
          itemAtOffset: (offset) => virtual.getVirtualItemForOffset(offset),
        });
      },
    }),
    [virtual],
  );
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef?.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    const currentSamples = samplesRef.current;
    if (currentSamples.length === 0) return;
    if (anchor.kind === "start") {
      virtual.scrollToOffset(0);
      return;
    }
    if (anchor.kind === "end") {
      virtual.scrollToEnd();
      return;
    }
    const targetIndex = resolveScrollAnchorIndex(anchor, currentSamples.length, (id) =>
      currentSamples.findIndex((sample) => sample.record.id === id),
    );
    if (targetIndex >= 0) {
      virtual.scrollToIndex(targetIndex, { align: "start" });
    }
  }, [pendingAnchorRef, virtual]);
  const visible = virtual.getVirtualItems();
  const firstIdx = visible[0]?.index ?? -1;
  const lastIdx = visible[visible.length - 1]?.index ?? -1;
  const subset = useMemo(
    () => (firstIdx < 0 || lastIdx < firstIdx ? [] : samples.slice(firstIdx, lastIdx + 1)),
    [samples, firstIdx, lastIdx],
  );
  const columns = useMemo<ColumnDef<Sample>[]>(
    () =>
      layout.columns.map((field, index) => ({
        id: field,
        header: fieldLabel(field, t),
        accessorFn: (sample) => displayValue(sample, field, format),
        minSize: minWidth,
        maxSize: maxWidth,
        size: connectionColumnSize(layout, field, index),
      })),
    [layout, format, t],
  );
  const [pendingWidths, setPendingWidths] = useState<ColumnSizingState | null>(null);
  const table = useReactTable({
    data: subset,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (sample) => sample.record.id,
    autoResetPageIndex: false,
    columnResizeMode: "onChange",
    state: { columnSizing: pendingWidths ?? layout.widths },
    onColumnSizingChange: (updater) =>
      setPendingWidths((previous) =>
        Object.fromEntries(
          Object.entries(functionalUpdate(updater, previous ?? layout.widths)).map(
            ([key, width]) => [key, Math.round(Math.max(minWidth, Math.min(maxWidth, width)))],
          ),
        ),
      ),
  });
  const resizing = table.getState().columnSizingInfo.isResizingColumn;
  useEffect(() => {
    if (!resizing && pendingWidths) {
      change({ widths: pendingWidths });
      setPendingWidths(null);
    }
  }, [resizing, pendingWidths, change]);
  const headers = table.getHeaderGroups()[0]?.headers ?? [];
  const gridTemplateColumns = headers.map((header) => `${header.getSize()}px`).join(" ");
  const copy = async (text: string) => {
    try {
      await copyText(text);
      notice(t("conn.copied"));
    } catch {
      notice(t("conn.copyFallback"), "warning");
    }
  };
  return (
    <ConnectionTableFrame
      totalWidth={table.getTotalSize()}
      rowCount={samples.length + 1}
      gridTemplateColumns={gridTemplateColumns}
      scrollRef={scroll}
      header={headers.map((header) => {
        const field = header.id as Field,
          label = fieldLabel(field, t);
        return (
          <th
            scope="col"
            aria-sort={
              layout.sort === field
                ? layout.direction === "asc"
                  ? "ascending"
                  : "descending"
                : undefined
            }
            data-column={field}
            key={field}
          >
            <PanelButton
              variant="plain"
              type="button"
              focus="inset"
              className="column-sort"
              aria-label={t("conn.sortBy", { label })}
              onClick={() =>
                change(
                  layout.sort !== field
                    ? { sort: field, direction: "asc" }
                    : layout.direction === "asc"
                      ? { direction: "desc" }
                      : { sort: "" },
                )
              }
            >
              {label} {layout.sort === field ? (layout.direction === "asc" ? "↑" : "↓") : ""}
            </PanelButton>
            <PanelButton
              variant="plain"
              type="button"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("conn.resizeColumn", { label })}
              aria-valuemin={minWidth}
              aria-valuemax={maxWidth}
              aria-valuenow={header.getSize()}
              data-tooltip-content={t("conn.resizeTooltip")}
              focus="inset"
              className="column-grip"
              onMouseDown={header.getResizeHandler()}
              onTouchStart={header.getResizeHandler()}
              onDoubleClick={() => header.column.resetSize()}
              onKeyDown={(event) => {
                if (event.key === "Home") {
                  event.preventDefault();
                  header.column.resetSize();
                  return;
                }
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const width = header.getSize() + (event.key === "ArrowLeft" ? -8 : 8);
                change({
                  widths: {
                    ...layout.widths,
                    [field]: Math.max(minWidth, Math.min(maxWidth, width)),
                  },
                });
              }}
            />
          </th>
        );
      })}
    >
      <tbody className="block" style={{ height: virtual.getTotalSize(), position: "relative" }}>
        {table.getRowModel().rows.map((row, index) => {
          const slot = visible[index];
          if (!slot) return null;
          return (
            <tr
              key={row.id}
              aria-rowindex={slot.index + 2}
              data-connection-id={row.id}
              className="table-line virtual-row text-left"
              style={{
                gridTemplateColumns,
                transform: `translateY(${slot.start}px)`,
              }}
            >
              {row.getVisibleCells().map((cell, columnIndex) => {
                const value = String(cell.getValue());
                return (
                  <td key={cell.id} data-column={cell.column.id}>
                    <PanelButton
                      type="button"
                      variant="plain"
                      focus="inset"
                      tabIndex={columnIndex === 0 ? 0 : -1}
                      onClick={(event) => inspect(row.original, event.currentTarget)}
                      className="size-full truncate text-inherit"
                      data-tooltip-content={value}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        void copy(value);
                      }}
                    >
                      {value}
                    </PanelButton>
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </ConnectionTableFrame>
  );
}
