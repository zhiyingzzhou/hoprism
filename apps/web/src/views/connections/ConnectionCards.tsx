import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { useI18n } from "@/i18n";
import { formatNumber } from "@/lib/format";
import { captureScrollAnchor, resolveScrollAnchorIndex } from "@/lib/scroll-anchor";
import {
  ConnectionCardContent,
  ConnectionCardTools,
  type ConnectionScrollAnchor,
  type ConnectionScrollHandle,
  ConnectionWindow,
  connectionCardHeight,
  connectionCardLines,
  connectionGroupRowHeight,
} from "./ConnectionSkeleton";
import {
  displayValue,
  type Field,
  type FormatOptions,
  fieldLabel,
  fields,
  type Group,
  groupSamples,
  type Sample,
} from "./model";
import type { Layout } from "./preferences";

type Entry = { kind: "group"; group: Group } | { kind: "connection"; sample: Sample };

function cardRowHeight(row: Entry, cardHeight: number) {
  return row.kind === "group" ? connectionGroupRowHeight : cardHeight;
}

function cardTotalHeight(rows: ReadonlyArray<Entry>, cardHeight: number) {
  let total = 0;
  for (const row of rows) total += cardRowHeight(row, cardHeight);
  return total;
}

function findCardSlotAtOffset(rows: ReadonlyArray<Entry>, cardHeight: number, offset: number) {
  let cursor = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row) continue;
    const size = cardRowHeight(row, cardHeight);
    if (cursor + size > offset || index === rows.length - 1) {
      return { index, start: cursor, size };
    }
    cursor += size;
  }
  return undefined;
}

type Props = {
  samples: Sample[];
  layout: Layout;
  format: FormatOptions;
  change: (edits: Partial<Layout>) => void;
  inspect: (sample: Sample, opener: HTMLElement) => void;
  scrollHandleRef?: Ref<ConnectionScrollHandle>;
  pendingAnchorRef?: RefObject<ConnectionScrollAnchor | null>;
};
export default function ConnectionCards({
  samples,
  layout,
  format,
  change,
  inspect,
  scrollHandleRef,
  pendingAnchorRef,
}: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set()),
    scroll = useRef<HTMLDivElement>(null);
  const groups = useMemo(
    () => groupSamples(samples, layout.group, format),
    [samples, layout.group, format],
  );
  const previousGroup = useRef(layout.group);
  useEffect(() => {
    if (previousGroup.current === layout.group) return;
    previousGroup.current = layout.group;
    setExpanded(new Set());
  }, [layout.group]);
  const anyExpanded = groups.some((group) => expanded.has(group.key));
  const rows = useMemo<Entry[]>(() => {
    if (!layout.group) return samples.map((sample) => ({ kind: "connection", sample }));
    const result: Entry[] = [];
    for (const group of groups) {
      result.push({ kind: "group", group });
      if (expanded.has(group.key))
        for (const sample of group.items) result.push({ kind: "connection", sample });
    }
    return result;
  }, [groups, samples, expanded, layout.group]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const lines = connectionCardLines(layout),
    height = connectionCardHeight(lines.length),
    previousHeight = useRef(height),
    previousRows = useRef(rows),
    heightAnchorRef = useRef<{ anchor: ConnectionScrollAnchor; targetHeight: number } | null>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: (index) => (rows[index]?.kind === "group" ? connectionGroupRowHeight : height),
    getItemKey: (index) => {
      const row = rows[index];
      if (!row) return `empty:${index}`;
      return row.kind === "group" ? `group:${row.group.key}` : `connection:${row.sample.record.id}`;
    },
    overscan: 8,
  });
  const totalSize = virtual.getTotalSize();
  const captureAnchor = useCallback((): ConnectionScrollAnchor | null => {
    const element = scroll.current;
    const currentRows = rowsRef.current;
    if (!element) return null;
    return captureScrollAnchor({
      metrics: {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      },
      count: currentRows.length,
      getId: (index) => {
        const row = currentRows[index];
        if (!row) return undefined;
        return row.kind === "connection" ? row.sample.record.id : row.group.items[0]?.record.id;
      },
      itemAtOffset: (offset) => virtual.getVirtualItemForOffset(offset),
    });
  }, [virtual]);
  const applyAnchor = useCallback(
    (anchor: ConnectionScrollAnchor) => {
      const currentRows = rowsRef.current;
      if (currentRows.length === 0) return;
      if (anchor.kind === "start") {
        virtual.scrollToOffset(0);
        return;
      }
      if (anchor.kind === "end") {
        virtual.scrollToEnd();
        return;
      }
      const targetIndex = resolveScrollAnchorIndex(anchor, currentRows.length, (id) => {
        const exact = currentRows.findIndex(
          (row) => row.kind === "connection" && row.sample.record.id === id,
        );
        if (exact >= 0) return exact;
        return currentRows.findIndex(
          (row) =>
            row.kind === "group" && row.group.items.some((sample) => sample.record.id === id),
        );
      });
      if (targetIndex >= 0) {
        virtual.scrollToIndex(targetIndex, { align: "start" });
      }
    },
    [virtual],
  );
  useImperativeHandle(scrollHandleRef, () => ({ captureAnchor }), [captureAnchor]);
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef?.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    applyAnchor(anchor);
  }, [pendingAnchorRef, applyAnchor]);
  useLayoutEffect(() => {
    const prevHeight = previousHeight.current;
    const prevRows = previousRows.current;
    previousHeight.current = height;
    previousRows.current = rows;
    if (prevHeight === height) return;
    const element = scroll.current;
    const anchor =
      element && prevRows.some((row) => row.kind === "connection")
        ? captureScrollAnchor({
            metrics: {
              scrollTop: element.scrollTop,
              scrollHeight: element.scrollHeight,
              clientHeight: element.clientHeight,
            },
            count: prevRows.length,
            getId: (index) => {
              const row = prevRows[index];
              if (!row) return undefined;
              return row.kind === "connection"
                ? row.sample.record.id
                : row.group.items[0]?.record.id;
            },
            itemAtOffset: (offset) => findCardSlotAtOffset(prevRows, prevHeight, offset),
          })
        : null;
    heightAnchorRef.current = anchor ? { anchor, targetHeight: height } : null;
    virtual.measure();
  }, [height, rows, virtual]);
  useLayoutEffect(() => {
    const pending = heightAnchorRef.current;
    if (!pending) return;
    if (totalSize !== cardTotalHeight(rowsRef.current, pending.targetHeight)) return;
    heightAnchorRef.current = null;
    applyAnchor(pending.anchor);
  }, [totalSize, applyAnchor]);
  function toggle(key: string) {
    setExpanded((old) => {
      const next = new Set(old);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  return (
    <>
      <ConnectionCardTools
        choice={
          <Choice
            aria-label={t("conn.groupCards")}
            value={layout.group}
            onValueChange={(choice) => {
              setExpanded(new Set());
              change({ group: choice as Field | "" });
              scroll.current?.scrollTo(0, 0);
            }}
            options={[
              { value: "", label: t("conn.noGroup") },
              ...fields.map((value) => ({ value, label: fieldLabel(value, t) })),
            ]}
          />
        }
        expand={
          layout.group && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!groups.length}
              onClick={() =>
                setExpanded(anyExpanded ? new Set() : new Set(groups.map((group) => group.key)))
              }
            >
              {anyExpanded ? t("conn.collapseAllGroups") : t("conn.expandAllGroups")}
            </Button>
          )
        }
      />
      <ConnectionWindow view="cards" scrollRef={scroll}>
        <div style={{ position: "relative", height: totalSize }}>
          {virtual.getVirtualItems().map((slot) => {
            const row = rows[slot.index];
            if (!row) return null;
            const style = {
              transform: `translateY(${slot.start}px)`,
              height: slot.size,
            };
            if (row.kind === "group")
              return (
                <Button
                  variant="plain"
                  type="button"
                  className="virtual-row connection-group"
                  aria-expanded={expanded.has(row.group.key)}
                  data-group={row.group.key}
                  style={style}
                  key={slot.key.toString()}
                  onClick={() => toggle(row.group.key)}
                >
                  {expanded.has(row.group.key) ? (
                    <ChevronDown size={16} />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                  <b>{row.group.key}</b>
                  <small>
                    {t("conn.itemCount", { count: formatNumber(row.group.items.length) })}
                  </small>
                </Button>
              );
            const { sample } = row;
            return (
              <Button
                variant="plain"
                type="button"
                className="virtual-row connection-card"
                data-connection-id={sample.record.id}
                key={slot.key.toString()}
                style={style}
                onClick={(event) => inspect(sample, event.currentTarget)}
              >
                <ConnectionCardContent
                  lines={lines}
                  content={(line) =>
                    line.map((field, position) => (
                      <span key={field} data-tooltip-content={fieldLabel(field, t)}>
                        {position > 0 ? " · " : ""}
                        {field === "up" ? "↑ " : field === "down" ? "↓ " : ""}
                        {displayValue(sample, field, format)}
                      </span>
                    ))
                  }
                />
              </Button>
            );
          })}
        </div>
      </ConnectionWindow>
    </>
  );
}
