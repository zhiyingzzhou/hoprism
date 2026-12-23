import { useVirtualizer } from "@tanstack/react-virtual";
import { X } from "lucide-react";
import { type Ref, type RefObject, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import {
  captureScrollAnchor,
  resolveScrollAnchorIndex,
  SCROLL_EDGE_THRESHOLD,
} from "@/lib/scroll-anchor";
import parseTraffic from "@/lib/traffic-value";
import { useKeyedTasks, useViewSignal } from "@/lib/useRequestController";
import {
  ConnectionListContent,
  ConnectionListRow,
  type ConnectionScrollAnchor,
  type ConnectionScrollHandle,
  ConnectionWindow,
  connectionListRowHeight,
} from "./ConnectionSkeleton";
import { endpointLabel, type Sample } from "./model";
import { RelativeTime } from "./RelativeTime";

export default function ConnectionList({
  samples,
  inspect,
  reverse,
  closed,
  scrollHandleRef,
  pendingAnchorRef,
}: {
  samples: Sample[];
  inspect: (sample: Sample, opener: HTMLElement) => void;
  reverse: boolean;
  closed: boolean;
  scrollHandleRef?: Ref<ConnectionScrollHandle>;
  pendingAnchorRef?: RefObject<ConnectionScrollAnchor | null>;
}) {
  const scroll = useRef<HTMLDivElement>(null),
    samplesRef = useRef(samples),
    pendingEndSize = useRef<number | null>(null);
  samplesRef.current = samples;
  const { t } = useI18n();
  const { backend, notice } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const viewSignal = useViewSignal(backend.sourceVersion);
  const closing = useKeyedTasks();
  const virtual = useVirtualizer({
    count: samples.length,
    getScrollElement: () => scroll.current,
    getItemKey: (index) => samples[index]?.record.id ?? index,
    estimateSize: () => connectionListRowHeight,
    overscan: 8,
  });
  const totalSize = virtual.getTotalSize();
  const clearPendingEnd = () => {
    pendingEndSize.current = null;
  };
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
    if (currentSamples.length === 0) {
      pendingEndSize.current = null;
      return;
    }
    if (anchor.kind === "start") {
      pendingEndSize.current = null;
      virtual.scrollToOffset(0);
      return;
    }
    if (anchor.kind === "end") {
      virtual.scrollToEnd();
      pendingEndSize.current = virtual.getTotalSize();
      return;
    }
    pendingEndSize.current = null;
    const targetIndex = resolveScrollAnchorIndex(anchor, currentSamples.length, (id) =>
      currentSamples.findIndex((sample) => sample.record.id === id),
    );
    if (targetIndex >= 0) {
      virtual.scrollToIndex(targetIndex, { align: "start" });
    }
  }, [pendingAnchorRef, virtual]);
  useLayoutEffect(() => {
    if (pendingEndSize.current !== null && totalSize !== pendingEndSize.current) {
      pendingEndSize.current = totalSize;
      virtual.scrollToEnd();
    }
  }, [totalSize, virtual]);

  return (
    <ConnectionWindow
      view="list"
      scrollRef={scroll}
      onWheel={clearPendingEnd}
      onPointerDown={clearPendingEnd}
      onTouchStart={clearPendingEnd}
      onKeyDown={clearPendingEnd}
      onScroll={(event) => {
        const element = event.currentTarget;
        if (
          element.scrollHeight - element.scrollTop - element.clientHeight >
          SCROLL_EDGE_THRESHOLD
        ) {
          pendingEndSize.current = null;
        }
      }}
    >
      <div style={{ height: totalSize, position: "relative" }}>
        {virtual.getVirtualItems().map((slot) => {
          const sample = samples[slot.index];
          if (!sample) return null;
          const { record } = sample;
          const meta = record.metadata;
          const chain = (reverse ? record.chains : record.chains?.slice().reverse())?.join(" / ");
          const tags = [meta.network, meta.type, meta.process || meta.processPath, chain];
          return (
            <ConnectionListRow
              key={slot.key.toString()}
              ref={virtual.measureElement}
              data-index={slot.index}
              data-connection-id={record.id}
              style={{ transform: `translateY(${slot.start}px)` }}
            >
              <Button
                variant="plain"
                type="button"
                className="connection-row-content"
                onClick={(event) => inspect(sample, event.currentTarget)}
              >
                <ConnectionListContent
                  title={endpointLabel(
                    meta.host || meta.destinationIP || meta.remoteDestination,
                    meta.destinationPort,
                  )}
                  tags={
                    <>
                      {tags.map(
                        (tag, pos) =>
                          tag && (
                            <Tag
                              size="compact"
                              tone="soft"
                              className="truncate"
                              key={`${pos < 2 ? pos : "t"}:${tag}`}
                            >
                              {tag}
                            </Tag>
                          ),
                      )}
                      {record.start && (
                        <Tag size="compact" tone="soft" className="truncate">
                          <RelativeTime start={record.start} />
                        </Tag>
                      )}
                      {(sample.uploadRate >= 100 || sample.downloadRate >= 100) && (
                        <Tag size="compact" tone="soft" className="truncate">
                          {parseTraffic(sample.uploadRate).join(" ")}/s /{" "}
                          {parseTraffic(sample.downloadRate).join(" ")}/s
                        </Tag>
                      )}
                    </>
                  }
                />
              </Button>
              {!closed && canOp && (
                <IconBtn
                  bare
                  label={t("conn.closeConnection")}
                  className="absolute top-1/2 right-2 -translate-y-1/2"
                  disabled={closing.isPending(record.id)}
                  aria-busy={closing.isPending(record.id) || undefined}
                  onClick={() => {
                    const id = record.id;
                    const signal = viewSignal();
                    closing.run(id, async () => {
                      try {
                        await core(backend, "close", { name: id }, signal);
                      } catch (error: unknown) {
                        if (
                          signal.aborted ||
                          (error instanceof Error && error.name === "AbortError")
                        )
                          return;
                        notice(
                          error instanceof Error ? error.message : t("conn.closeConnection"),
                          "error",
                        );
                      }
                    });
                  }}
                >
                  <X />
                </IconBtn>
              )}
            </ConnectionListRow>
          );
        })}
      </div>
    </ConnectionWindow>
  );
}
