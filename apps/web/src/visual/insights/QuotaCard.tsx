import { Layers } from "lucide-react";
import { memo, useMemo } from "react";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { Progress } from "@/components/ui/Progress";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { bytes } from "@/lib/format";
import { type Provider, useCore } from "@/lib/queries/core";
import { InsightRows } from "../NetworkShapes";
import { countFormat, known } from "./shared";

export const QuotaCard = memo(function QuotaCard() {
  const { t, language } = useI18n();
  const result = useCore<{ providers: Record<string, Provider> }>("providers", 60_000);
  const quotas = useMemo(
    () =>
      Object.entries(result.data?.providers || {}).flatMap(([name, provider]) => {
        const info = provider.subscriptionInfo;
        return info && [info.Upload, info.Download, info.Total, info.Expire].some(known)
          ? [{ name, ...info }]
          : [];
      }),
    [result.data],
  );

  return (
    <Panel
      wrapTitle
      className="insight-card"
      headerClassName="px-4 pt-4 pb-1"
      bodyClassName="p-4 pt-3"
      title={t("visual.insights.quotaTitle")}
      subtitle={t("visual.insights.quotaSubtitle")}
      icon={<Layers />}
      tone="memory"
    >
      <Issue error={result.error} />
      {quotas.length > 0 && (
        <ScrollArea viewportClassName="insight-quotas">
          <ul className="insight-quota-list">
            {quotas.map(({ name, Upload, Download, Total, Expire }) => {
              const used = known(Upload) && known(Download) ? Upload + Download : undefined;
              const total = known(Total) && Total > 0 ? Total : undefined;
              const ratio = used !== undefined && total !== undefined ? used / total : undefined;
              const remaining =
                used !== undefined && total !== undefined ? Math.max(0, total - used) : undefined;
              return (
                <li className="insight-quota" key={name}>
                  <div className="insight-stat-row">
                    <span className="insight-name">{name}</span>
                    <b className="insight-count font-mono">
                      {ratio === undefined
                        ? t("visual.insights.quotaRatioMissing")
                        : `${countFormat.format(Math.round(ratio * 100))}%`}
                    </b>
                  </div>
                  {ratio !== undefined && (
                    <Progress
                      aria-label={t("visual.insights.quotaProgressAria", { name })}
                      value={Math.min(ratio, 1) * 100}
                      className="h-1.5 w-full"
                    />
                  )}
                  <p className="insight-caption font-mono tabular-nums">
                    {t("visual.insights.quotaUsed", {
                      used: bytes(used),
                      total:
                        total !== undefined ? bytes(total) : t("visual.insights.quotaLimitMissing"),
                    })}
                    {remaining !== undefined &&
                      t("visual.insights.quotaRemaining", { remaining: bytes(remaining) })}
                  </p>
                  <p className="insight-caption font-mono tabular-nums">
                    {t("visual.insights.quotaUploadDownload", {
                      up: bytes(Upload),
                      down: bytes(Download),
                      expire:
                        known(Expire) && Expire > 0
                          ? t("visual.insights.quotaExpiresOn", {
                              date: new Date(Expire * 1000).toLocaleDateString(language),
                            })
                          : t("visual.insights.quotaExpireMissing"),
                    })}
                  </p>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
      {result.isLoading ? (
        <LoadingSkeleton kind="list" label={t("visual.insights.loadingProviders")}>
          <InsightRows quota />
        </LoadingSkeleton>
      ) : (
        !quotas.length &&
        !result.error && (
          <Empty size="compact" icon={<Layers />} className="insight-empty">
            {result.fetchStatus === "paused"
              ? t("visual.insights.providersOffline")
              : t("visual.insights.providersEmpty")}
          </Empty>
        )
      )}
    </Panel>
  );
});
