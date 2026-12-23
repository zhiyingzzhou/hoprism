import { Activity } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Panel } from "@/components/panel/Panel";
import { Choice } from "@/components/ui/Choice";
import { useI18n } from "@/i18n";
import { bytes } from "@/lib/format";
import { HistoryBody } from "../NetworkShapes";
import { SparklineCanvas } from "../SparklineCanvas";
import { countFormat, known } from "./shared";

export type InsightSample = { connectionCount?: number; memoryBytes?: number };

export function RuntimeHistoryCard(sample: InsightSample) {
  const { t } = useI18n();
  const current = useRef(sample);
  const [samples, setSamples] = useState<InsightSample[]>(() => [sample]);
  const [field, setField] = useState<keyof InsightSample>("connectionCount");

  useEffect(() => {
    current.current = sample;
  }, [sample]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const next = current.current;
      setSamples((old) => [...old.slice(-119), next]);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const values = useMemo(
    () => samples.map((item) => (known(item[field]) ? item[field] : null)),
    [samples, field],
  );
  const isMemory = field === "memoryBytes";
  const label = isMemory ? t("visual.insights.coreMemory") : t("visual.insights.activeConnections");
  const describe = (input?: number) =>
    !known(input)
      ? "—"
      : isMemory
        ? bytes(input)
        : t("visual.insights.countUnit", { count: countFormat.format(input) });
  const measured = values.filter(known);

  return (
    <Panel
      wrapTitle
      className="insight-card"
      headerClassName="px-4 pt-4 pb-1"
      bodyClassName="p-4 pt-3"
      title={t("visual.insights.historyTitle")}
      subtitle={t("visual.insights.historySubtitle")}
      icon={<Activity />}
      tone={isMemory ? "memory" : "primary"}
      actions={
        <Choice
          aria-label={t("visual.insights.historyMetricAria")}
          value={field}
          onValueChange={(choice) => setField(choice as keyof InsightSample)}
          options={[
            { value: "connectionCount", label: t("visual.insights.activeConnections") },
            { value: "memoryBytes", label: t("visual.insights.coreMemory") },
          ]}
        />
      }
    >
      <HistoryBody
        current={describe(sample[field])}
        peak={describe(measured.length ? Math.max(...measured) : undefined)}
        waiting={!measured.length}
        chart={
          <SparklineCanvas
            values={values}
            colorVar={isMemory ? "--memory" : "--primary-text"}
            ariaLabel={t("visual.insights.sparklineAria", {
              label,
              count: measured.length,
              value: describe(sample[field]),
            })}
            className="insight-chart"
          />
        }
      />
    </Panel>
  );
}
