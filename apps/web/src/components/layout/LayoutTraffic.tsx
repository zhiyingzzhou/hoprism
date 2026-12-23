import type { LucideIcon } from "lucide-react";
import { ArrowDown, ArrowUp, ChevronDown, Cpu } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { type Traffic, TrafficGraph, type TrafficRef } from "@/components/traffic/TrafficGraph";
import { Button } from "@/components/ui/Button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/Collapsible";
import { useI18n } from "@/i18n";
import type { Backend } from "@/lib/api";
import { readDeviceValue, writeDeviceValue } from "@/lib/device-settings";
import { useStream } from "@/lib/queries/core";
import parseTraffic from "@/lib/traffic-value";

const panelKey = "hoprism.trafficCardCollapsed";

export function LayoutTraffic({
  backend,
  compact,
  memoryAvailable,
  graph,
}: {
  backend: Backend;
  compact: boolean;
  memoryAvailable: boolean;
  graph: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(() => readDeviceValue(panelKey) !== "true");
  const graphRef = useRef<TrafficRef>(null);
  const traffic = useStream<Traffic | null, Traffic>(
    backend,
    "traffic",
    null,
    (_, frame) => frame,
    open || compact,
  );
  const memory = useStream<{ inuse: number } | null, { inuse: number } | null>(
    backend,
    "memory",
    null,
    (_, frame) => frame,
    memoryAvailable && open && !compact,
  );
  const live = traffic.status === "open" && traffic.state !== null;
  const readings: [string, string, LucideIcon, string, number | undefined, string][] = [
    ["up", t("ui.traffic.uploadSpeed"), ArrowUp, traffic.status, traffic.state?.up, "/s"],
    ["down", t("ui.traffic.downloadSpeed"), ArrowDown, traffic.status, traffic.state?.down, "/s"],
  ];
  if (memoryAvailable)
    readings.push([
      "memory",
      t("ui.traffic.memoryUsage"),
      Cpu,
      memory.status,
      memory.state?.inuse,
      "",
    ]);
  useEffect(() => {
    if (traffic.state) graphRef.current?.appendData(traffic.state);
  }, [traffic.state]);
  if (compact) {
    const [amount = "—", unit = ""] =
      traffic.status === "open" && traffic.state !== null
        ? parseTraffic(traffic.state.down)
        : ["—", ""];
    const description = live
      ? t("ui.traffic.compactDownload", { amount, unit })
      : traffic.status === "offline"
        ? t("ui.traffic.disconnected")
        : t("ui.traffic.connecting");
    return (
      // biome-ignore lint/a11y/useSemanticElements: non-form status summary group
      <div
        className="flex flex-none rounded-lg flex-col items-center gap-1 py-2 text-3xs text-muted-foreground"
        role="group"
        aria-label={t("ui.traffic.compactAria")}
        data-tooltip-content={description}
        data-tooltip-side="right"
      >
        <i className={live ? "status-dot" : "quiet-dot"} aria-hidden />
        <ArrowDown aria-hidden className="size-3 text-download" />
        <span className="max-w-full truncate text-center font-mono tabular-nums">
          <span className="sr-only">{description}</span>
          {amount}
          {unit && <small className="block">{unit}/s</small>}
        </span>
      </div>
    );
  }
  return (
    <Collapsible
      className="the-traffic"
      aria-label={t("ui.traffic.ariaLabel")}
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        writeDeviceValue(panelKey, String(!value));
      }}
    >
      <CollapsibleTrigger
        className="traffic-heading rounded-lg"
        aria-label={t("ui.traffic.statusHeading")}
      >
        <i className={live ? "status-dot" : "quiet-dot"} aria-hidden />
        <strong>{t("ui.traffic.statusHeading")}</strong>
        <ChevronDown aria-hidden size={15} />
      </CollapsibleTrigger>
      <CollapsibleContent className="traffic-readings">
        {readings.map(([id, label, Icon, status, reading, suffix]) => {
          const [amount, unit] =
            status === "open" && reading != null ? parseTraffic(reading) : ["—", ""];
          return (
            <div key={id} className="traffic-reading" data-tooltip-content={label}>
              <span className="sr-only">{label}</span>
              <Icon size={16} aria-hidden />
              {reading == null && status !== "offline" ? (
                <LoadingSkeleton kind="inline" label={t("ui.traffic.loadingMetric", { label })}>
                  <SkeletonBlock style={{ width: "7ch" }} />
                </LoadingSkeleton>
              ) : (
                <span>
                  <b>{amount}</b> {unit}
                  {unit && suffix}
                </span>
              )}
            </div>
          );
        })}
        {graph &&
          (traffic.state === null && traffic.status !== "offline" ? (
            <LoadingSkeleton
              kind="chart"
              className="traffic-graph"
              label={t("ui.traffic.loadingChart")}
            >
              <SkeletonBlock shape="rect" style={{ height: "100%" }} />
            </LoadingSkeleton>
          ) : (
            <Button
              variant="plain"
              type="button"
              className="traffic-graph"
              aria-label={t("ui.traffic.toggleChartStyle")}
              onClick={() => graphRef.current?.toggleStyle()}
            >
              <TrafficGraph ref={graphRef} />
            </Button>
          ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
