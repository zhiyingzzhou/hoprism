import { useVirtualizer } from "@tanstack/react-virtual";
import { useMemo, useRef, useState } from "react";
import { Empty } from "@/components/panel/Empty";
import { SearchInput } from "@/components/panel/FilterInput";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { clearBackendLogs } from "@/lib/log-store";
import { usePermissions } from "@/lib/permissions";
import { logEntryLimit } from "@/lib/preferences";
import { useApp } from "@/lib/queries/context";
import { useStream } from "@/lib/queries/core";
import { useSettings } from "@/lib/queries/settings";
import { useMountedRef } from "@/lib/useRequestController";
import { LogLevelTag } from "../logs/LogLevelTag";
import type { NativeDoc } from "./Controls";
import { DaeEventsSkeleton } from "./DaeSkeletons";
import { asDoc, asStr } from "./doc-helpers";

export function DaeLog({ topic }: { topic: "logs" | "events" }) {
  return <TopicLog key={topic} topic={topic} />;
}
function TopicLog({ topic }: { topic: "logs" | "events" }) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const mounted = useMountedRef();
  const prefs = useSettings();
  const cap = logEntryLimit(prefs.data?.logLimit);
  const [paused, setPaused] = useState<NativeDoc[] | null>(null);
  const feed = useStream<NativeDoc[], NativeDoc>(
    backend,
    topic,
    [],
    (old) => old,
    true,
    (old, frames) => {
      const incoming: NativeDoc[] = frames
        .filter((frame) => frame && typeof frame === "object" && !Array.isArray(frame))
        .slice(-cap)
        .reverse()
        .map((frame) => ({
          ...frame,
          searchText: JSON.stringify(frame).toLowerCase(),
          detailText: JSON.stringify(frame.data) ?? "",
        }));
      return incoming.concat(old.slice(0, cap - incoming.length));
    },
    undefined,
    paused !== null,
  );
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");

  const source = paused ?? feed.state;
  const rows = useMemo(() => {
    const normalizedQuery = query.toLowerCase();
    return source.filter(
      (frame) =>
        (!level || asStr(asDoc(frame.data)?.level) === level) &&
        (!normalizedQuery || asStr(frame.searchText).includes(normalizedQuery)),
    );
  }, [source, query, level]);
  const host = useRef<HTMLDivElement>(null);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => host.current,
    getItemKey: (index) => {
      const entry = rows[index];
      return entry
        ? asStr(entry.id) || `${asStr(entry.time)}:${asStr(entry.event)}:${asStr(entry.detailText)}`
        : index;
    },
    estimateSize: () => 52,
    overscan: 5,
  });
  const lost = feed.status !== "open" || feed.state[0]?.event === "hoprism.disconnected";

  return (
    <>
      <div className="tools flush">
        <SearchInput
          wrapperClassName="min-w-44 flex-1"
          placeholder={t("dae.filterEvents")}
          aria-label={t("dae.filterEvents")}
          value={query}
          onChangeText={setQuery}
        />
        {topic === "logs" && (
          <Choice
            size="default"
            shape="pill"
            surface="tool"
            className="w-auto min-w-28"
            aria-label={t("dae.logLevel")}
            value={level}
            onValueChange={(choice) => setLevel(choice)}
            options={["", "trace", "debug", "info", "warn", "error"].map((value) => ({
              value,
              label: value || t("dae.allLevels"),
            }))}
          />
        )}
        <Button size="sm" variant="outline" onClick={() => setPaused(paused ? null : feed.state)}>
          {paused ? t("dae.resume") : t("dae.pauseDisplay")}
        </Button>
        {topic === "logs" && canOp && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void clearBackendLogs(backend).then((ok) => {
                if (!ok || !mounted.current) return;
                setPaused(null);
                feed.setState([]);
              });
            }}
          >
            {t("dae.clear")}
          </Button>
        )}
        <Tag tone="primary">
          {lost ? t("dae.reconnecting") : t("dae.recordCount", { count: rows.length })}
        </Tag>
      </div>
      <ScrollArea viewportRef={host} viewportClassName="table-window">
        <div style={{ height: list.getTotalSize(), position: "relative" }}>
          {list.getVirtualItems().map((item) => {
            const entry = rows[item.index];
            if (!entry) return null;
            const entryData = asDoc(entry.data);
            return (
              <div
                className="record min-w-0 flex-nowrap"
                key={item.key}
                style={{
                  position: "absolute",
                  insetInline: 0,
                  height: item.size,
                  transform: `translateY(${item.start}px)`,
                }}
              >
                <LogLevelTag level={asStr(entryData?.level)}>
                  {asStr(entryData?.level) || asStr(entry.event)}
                </LogLevelTag>
                <span className="min-w-0 truncate" data-tooltip-content={asStr(entry.detailText)}>
                  {asStr(entryData?.message) || asStr(entry.detailText)}
                </span>
              </div>
            );
          })}
        </div>
        {!rows.length && !feed.state.length && !paused && feed.status === "connecting" ? (
          <DaeEventsSkeleton />
        ) : (
          !rows.length && (
            <Empty>{lost ? t("dae.streamDisconnected") : t("dae.noMatchingRecords")}</Empty>
          )
        )}
      </ScrollArea>
    </>
  );
}
