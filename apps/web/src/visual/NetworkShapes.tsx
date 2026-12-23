import { ArrowRight, Gauge, Network } from "lucide-react";
import type { ReactNode } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Empty } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { useI18n } from "@/i18n";
import "./atlas.css";
import "./globe-map.css";
import "./network-insights.css";

export function TopologyEmpty() {
  const { t } = useI18n();
  return (
    <Empty size="compact" icon={<Network />} className="atlas-empty">
      {t("visual.atlas.empty")}
    </Empty>
  );
}

export function AtlasShape() {
  const { t } = useI18n();
  return (
    <div className="atlas-stack" aria-hidden="true">
      <div className="atlas-path-picker">
        <span>{t("visual.atlas.selectPath")}</span>
        <SkeletonBlock shape="rect" className="atlas-choice" />
      </div>
      <div className="atlas-path overflow-hidden">
        <ol>
          {[0, 1, 2].map((index) => (
            <li key={index}>
              <span className="atlas-node">
                <SkeletonBlock className="atlas-node-label w-[7ch]">
                  {t("visual.atlas.hopNode")}
                </SkeletonBlock>
                <SkeletonBlock className="atlas-node-value w-[12ch]">
                  {t("visual.atlas.nodeName")}
                </SkeletonBlock>
              </span>
              {index < 2 && <ArrowRight size={16} className="atlas-edge" />}
            </li>
          ))}
        </ol>
      </div>
      <p className="atlas-note">
        <SkeletonBlock className="w-1/2">{t("visual.atlas.pathNote")}</SkeletonBlock>
      </p>
    </div>
  );
}

export function AtlasModuleShape({ empty }: { empty: boolean }) {
  return (
    <div className="atlas-content" aria-hidden="true">
      <div className="atlas-toolbar">
        <SkeletonBlock shape="rect" className="h-9 w-[8.5rem] rounded-full" />
        <div className="atlas-toolbar-actions">
          <SkeletonBlock shape="rect" className="h-8 w-14" />
          <SkeletonBlock shape="circle" className="size-8 pointer-coarse:size-11" />
        </div>
      </div>
      {empty ? <TopologyEmpty /> : <AtlasShape />}
    </div>
  );
}

export function InsightRows({ quota = false }: { quota?: boolean }) {
  const { t } = useI18n();
  const caption = (
    <p className="insight-caption">
      <SkeletonBlock className="w-2/3">{t("visual.insights.statsNote")}</SkeletonBlock>
    </p>
  );
  if (quota) {
    return (
      <div className="insight-body" aria-hidden="true">
        <ul className="insight-quota-list">
          {[0, 1].map((index) => (
            <li key={index} className="insight-quota">
              <div className="insight-stat-row">
                <SkeletonBlock className="insight-name w-1/2">
                  {t("visual.insights.provider")}
                </SkeletonBlock>
                <SkeletonBlock className="w-[4ch]">{t("visual.insights.share")}</SkeletonBlock>
              </div>
              <SkeletonBlock className="h-1.5" />
              {caption}
              {caption}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="insight-body" aria-hidden="true">
      {caption}
      <ul className="insight-list">
        {[0, 1, 2].map((index) => (
          <li key={index}>
            <div className="insight-stat-row">
              <div>
                <SkeletonBlock className="insight-name w-2/3">
                  {t("visual.insights.rule")}
                </SkeletonBlock>
                {caption}
              </div>
              <SkeletonBlock className="w-[3ch]" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HistoryBody({
  current,
  peak,
  chart,
  waiting,
}: {
  current: ReactNode;
  peak: ReactNode;
  chart: ReactNode;
  waiting?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="insight-body">
      <dl className="insight-metrics">
        <div className="insight-metric">
          <dt>{t("visual.insights.current")}</dt>
          <dd>{current}</dd>
        </div>
        <div className="insight-metric">
          <dt>{t("visual.insights.peak")}</dt>
          <dd>{peak}</dd>
        </div>
      </dl>
      <div className="insight-chart-frame">{chart}</div>
      <p className="insight-caption">
        {t("visual.insights.recentSamples")}
        {waiting && t("visual.insights.waitingData")}
      </p>
    </div>
  );
}

export function InsightsLayout({
  history,
  checks,
  rules,
  quotas,
}: {
  history: ReactNode;
  checks: ReactNode;
  rules: ReactNode;
  quotas: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section aria-label={t("visual.insights.ariaLabel")} className="network-insights">
      {history}
      {checks}
      {rules}
      {quotas}
    </section>
  );
}

export function CheckFrame({
  pending = false,
  children,
}: {
  pending?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Panel
      wrapTitle
      className="insight-card"
      headerClassName="px-4 pt-4 pb-1"
      bodyClassName="p-4 pt-3"
      title={t("visual.insights.connectivityTitle")}
      subtitle={t("visual.insights.connectivitySubtitle")}
      tone="success"
      icon={pending ? <SkeletonBlock shape="circle" className="size-4.5" /> : <Gauge />}
    >
      <p className="insight-caption">{t("visual.insights.connectivityDesc")}</p>
      {children}
    </Panel>
  );
}

export function InsightsShape() {
  const { t } = useI18n();
  const symbol = <SkeletonBlock shape="circle" className="size-4.5" />;
  const value = <SkeletonBlock className="w-[5ch]">{t("visual.insights.value")}</SkeletonBlock>;
  return (
    <InsightsLayout
      history={
        <Panel
          wrapTitle
          className="insight-card"
          headerClassName="px-4 pt-4 pb-1"
          bodyClassName="p-4 pt-3"
          title={t("visual.insights.historyTitle")}
          subtitle={t("visual.insights.historySubtitle")}
          icon={symbol}
          actions={<SkeletonBlock shape="rect" className="h-8 w-24 rounded-xl" />}
        >
          <HistoryBody
            current={value}
            peak={value}
            chart={<SkeletonBlock shape="rect" className="insight-chart" />}
          />
        </Panel>
      }
      checks={
        <CheckFrame pending>
          <div className="insight-actions">
            <SkeletonBlock shape="rect" className="insight-policy-choice h-8 rounded-xl" />
            <SkeletonBlock shape="rect" className="h-8 w-[5.5rem] rounded-full" />
          </div>
        </CheckFrame>
      }
      rules={
        <Panel
          wrapTitle
          className="insight-card"
          headerClassName="px-4 pt-4 pb-1"
          bodyClassName="p-4 pt-3"
          title={t("visual.insights.rulesTitle")}
          subtitle={t("visual.insights.rulesSubtitle")}
          tone="upload"
          icon={symbol}
          actions={<SkeletonBlock shape="rect" className="h-8 w-16 rounded-xl" />}
        >
          <InsightRows />
        </Panel>
      }
      quotas={
        <Panel
          wrapTitle
          className="insight-card"
          headerClassName="px-4 pt-4 pb-1"
          bodyClassName="p-4 pt-3"
          title={t("visual.insights.quotaTitle")}
          subtitle={t("visual.insights.quotaSubtitle")}
          tone="memory"
          icon={symbol}
        >
          <InsightRows quota />
        </Panel>
      }
    />
  );
}
