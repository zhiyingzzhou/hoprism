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
import { countFormat, known } from "./shared";

type Counter = "hitCount" | "missCount";
type CountedRule = {
  type?: string;
  payload?: string;
  proxy?: string;
  extra?: Partial<Record<Counter, number>>;
};

export const RulesCard = memo(function RulesCard() {
  const { t } = useI18n();
  const result = useCore<{ rules: CountedRule[] }>("rules", 30_000);
  const [field, setField] = useState<Counter>("hitCount");

  const counts = useMemo(() => {
    const rows = (result.data?.rules || []).flatMap((rule, index) => {
      const count = rule.extra?.[field];
      return known(count) ? [{ rule, index, count }] : [];
    });
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    return {
      total,
      measured: rows.length,
      top: rows.sort((first, second) => second.count - first.count).slice(0, 5),
    };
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
            {counts.top.map(({ rule, index, count }) => (
              <li key={index}>
                <div className="insight-stat-row">
                  <div className="min-w-0 space-y-1">
                    <div className="insight-rule-main">
                      {rule.type && <Tag tone="primary">{rule.type}</Tag>}
                      {rule.payload && <span className="insight-name">{rule.payload}</span>}
                    </div>
                    <p className="insight-caption">
                      #{index + 1} · {rule.proxy || t("visual.insights.rulesUnknownTarget")}
                    </p>
                  </div>
                  <b
                    className="insight-count font-mono"
                    data-zero={count === 0 ? "true" : undefined}
                  >
                    {countFormat.format(count)}
                  </b>
                </div>
                {counts.total > 0 && count > 0 && (
                  <div className="insight-rule-bar" aria-hidden="true">
                    <span
                      style={{
                        width: `${Math.max(4, Math.round((count / counts.total) * 100))}%`,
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
