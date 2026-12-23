import { ListFilter } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { Tag } from "@/components/ui/Badge";
import { Choice } from "@/components/ui/Choice";
import { useI18n } from "@/i18n";
import { useCore } from "@/lib/queries/core";
import { InsightRows } from "../NetworkShapes";
import { countFormat } from "./shared";

type Counter = "hitCount" | "missCount";
type RuleHitStat = {
  index: number;
  type: string;
  payload: string;
  proxy: string;
  count: number;
};
type RulesSummaryPayload = {
  rulesCount: number;
  measuredHit: number;
  totalHit: number;
  topHit: RuleHitStat[];
  measuredMiss: number;
  totalMiss: number;
  topMiss: RuleHitStat[];
};

export const RulesCard = memo(function RulesCard() {
  const { t } = useI18n();
  const result = useCore<RulesSummaryPayload>("rulesSummary", 30_000);
  const [field, setField] = useState<Counter>("hitCount");

  const counts = useMemo(() => {
    const data = result.data;
    if (!data) return { total: 0, measured: 0, top: [] as RuleHitStat[] };
    if (field === "hitCount") {
      return { total: data.totalHit, measured: data.measuredHit, top: data.topHit ?? [] };
    }
    return { total: data.totalMiss, measured: data.measuredMiss, top: data.topMiss ?? [] };
  }, [result.data, field]);

  return (
    <Panel
      wrapTitle
      className="insight-card"
      headerClassName="px-4 pt-4 pb-1"
      bodyClassName="p-4 pt-3"
      title={t("visual.insights.rulesTitle")}
      subtitle={t("visual.insights.rulesSubtitle")}
      icon={<ListFilter />}
      tone="upload"
      actions={
        <Choice
          aria-label={t("visual.insights.rulesTypeAria")}
          value={field}
          onValueChange={(choice) => setField(choice as Counter)}
          options={[
            { value: "hitCount", label: t("visual.insights.hit") },
            { value: "missCount", label: t("visual.insights.miss") },
          ]}
        />
      }
    >
      <Issue error={result.error} />
      {result.isLoading ? (
        <LoadingSkeleton kind="list" label={t("visual.insights.loadingRules")}>
          <InsightRows />
        </LoadingSkeleton>
      ) : counts.measured ? (
        <div className="insight-body">
          <p className="insight-caption">
            {t("visual.insights.rulesSummaryPrefix", { measured: counts.measured })}
            <b className="font-mono tabular-nums text-foreground">
              {countFormat.format(counts.total)}
            </b>
            {t("visual.insights.rulesSummarySuffix")}
          </p>
          <ol className="insight-list">
            {counts.top.map((rule) => (
              <li key={rule.index}>
                <div className="insight-stat-row">
                  <div className="min-w-0 space-y-1">
                    <div className="insight-rule-main">
                      {rule.type && <Tag tone="primary">{rule.type}</Tag>}
                      {rule.payload && <span className="insight-name">{rule.payload}</span>}
                    </div>
                    <p className="insight-caption">
                      #{rule.index + 1} · {rule.proxy || t("visual.insights.rulesUnknownTarget")}
                    </p>
                  </div>
                  <b
                    className="insight-count font-mono"
                    data-zero={rule.count === 0 ? "true" : undefined}
                  >
                    {countFormat.format(rule.count)}
                  </b>
                </div>
                {counts.total > 0 && rule.count > 0 && (
                  <div className="insight-rule-bar" aria-hidden="true">
                    <span
                      style={{
                        width: `${Math.max(4, Math.round((rule.count / counts.total) * 100))}%`,
                      }}
                    />
                  </div>
                )}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        !result.error && (
          <Empty size="compact" icon={<ListFilter />} className="insight-empty">
            {result.fetchStatus === "paused"
              ? t("visual.insights.rulesOffline")
              : t("visual.insights.rulesEmpty")}
          </Empty>
        )
      )}
    </Panel>
  );
});
