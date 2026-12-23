import { BarChart3 } from "lucide-react";
import { useMemo, useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { Segmented } from "@/components/panel/Segmented";
import { Tag } from "@/components/ui/Badge";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { bytes } from "@/lib/format";
import { useApp } from "@/lib/queries/context";
import { useMetricsHistory } from "@/lib/queries/settings";
import { SparklineCanvas } from "./SparklineCanvas";

type RangeOpt = "24h" | "7d" | "30d";

export function MetricsHistoryCard() {
  const { backend } = useApp();
  const { t } = useI18n();
  const [range, setRange] = useState<RangeOpt>("24h");
  const history = useMetricsHistory(backend, range);

  const stats = useMemo(() => {
    const pts: Models["MetricsHistoryPoint"][] = history.data ?? [];
    let up = 0;
    let down = 0;
    let upChecks = 0;
    let totalChecks = 0;
    for (const p of pts) {
      up += p.upBytes;
      down += p.downBytes;
      upChecks += p.upChecks;
      totalChecks += p.totalChecks;
    }
    const avgAvail = totalChecks > 0 ? Number(((upChecks / totalChecks) * 100).toFixed(1)) : null;
    return {
      up,
      down,
      avgAvail,
      downSeries: pts.map((p) => p.downBytes),
      upSeries: pts.map((p) => p.upBytes),
      count: pts.length,
    };
  }, [history.data]);

  return (
    <Panel
      title={t("metrics.title")}
      icon={<BarChart3 />}
      actions={
        <Segmented
          aria-label={t("metrics.title")}
          size="sm"
          value={range}
          onChange={setRange}
          options={[
            { value: "24h", label: t("metrics.range24h") },
            { value: "7d", label: t("metrics.range7d") },
            { value: "30d", label: t("metrics.range30d") },
          ]}
        />
      }
    >
      <Issue error={history.error} />
      {history.isLoading ? (
        <LoadingSkeleton kind="chart" label={t("visual.metrics.loading")}>
          <SkeletonBlock className="h-24 w-full rounded-xl" />
        </LoadingSkeleton>
      ) : history.isError && !history.data ? null : !stats.count ? (
        <Empty>{t("metrics.empty")}</Empty>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Tag
              tone={
                stats.avgAvail === null
                  ? "muted"
                  : stats.avgAvail >= 99
                    ? "success"
                    : stats.avgAvail >= 90
                      ? "warning"
                      : "danger"
              }
            >
              {t("metrics.availability")}{" "}
              {stats.avgAvail !== null ? `${stats.avgAvail}%` : t("metrics.noSamples")}
            </Tag>
            <Tag tone="upload">
              ↑ {t("metrics.upload")} {bytes(stats.up)}
            </Tag>
            <Tag tone="download">
              ↓ {t("metrics.download")} {bytes(stats.down)}
            </Tag>
            <span className="ml-auto text-muted-foreground">
              {t("metrics.buckets", { count: stats.count })}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="surface-inset p-3">
              <div className="mb-1 text-2xs font-medium text-muted-foreground">
                {t("metrics.downTrend")}
              </div>
              <SparklineCanvas
                values={stats.downSeries}
                colorVar="--download"
                ariaLabel={t("metrics.downTrend")}
                className="h-14 w-full"
              />
            </div>
            <div className="surface-inset p-3">
              <div className="mb-1 text-2xs font-medium text-muted-foreground">
                {t("metrics.upTrend")}
              </div>
              <SparklineCanvas
                values={stats.upSeries}
                colorVar="--upload"
                ariaLabel={t("metrics.upTrend")}
                className="h-14 w-full"
              />
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}
