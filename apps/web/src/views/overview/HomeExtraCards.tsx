import { lazy } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Empty, Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { useI18n } from "@/i18n";
import type { Backend } from "@/lib/api";
import { bytes } from "@/lib/format";
import { MetricsHistoryCard } from "@/visual/MetricsHistoryCard";
import { FleetOverview } from "../FleetOverview";
import { HomeClashInfoCard } from "../HomeClashInfoCard";
import { HomeIpInfoCard } from "../HomeIpInfoCard";
import { OutboundRowsShape, SiteActionsShape, SiteTilesShape } from "../HomeSkeletons";
import { HomeSystemInfoCard } from "../HomeSystemInfoCard";

const WebsiteTests = lazy(() => import("../WebsiteTests"));

type HonkOutbound = {
  name: string;
  activeConns: number;
  totalConns: number;
  upload: number;
  download: number;
  errors: number;
};

export function HomeExtraCards({
  backend,
  honk,
  testList,
  visible,
  websiteNode,
  exitLeafNode,
}: {
  backend: Backend;
  honk: {
    data?: { outbounds: HonkOutbound[] };
    error: Error | null;
    isLoading: boolean;
  };
  testList: unknown;
  visible: (key: string) => boolean;
  websiteNode: string | undefined;
  exitLeafNode?: string;
}) {
  const { t } = useI18n();
  return (
    <>
      {backend.kind === "honk" && (
        <div className="home-full-card">
          <Panel title={t("home.honk.title")}>
            <Issue error={honk.error} />
            {honk.isLoading && (
              <LoadingSkeleton kind="list" label={t("home.honk.loading")}>
                <OutboundRowsShape />
              </LoadingSkeleton>
            )}
            {honk.data?.outbounds?.map((item) => (
              <div className="honk-outbound-row" key={item.name}>
                <b className="grow">{item.name}</b>
                <span>
                  {t("home.honk.conns", { active: item.activeConns, total: item.totalConns })}
                </span>
                <span>
                  <span className="inline-flex gap-3">
                    <span>↑ {bytes(item.upload)}</span>
                    <span>↓ {bytes(item.download)}</span>
                  </span>
                </span>
                <span>{t("home.honk.errors", { count: item.errors })}</span>
              </div>
            ))}
            {honk.data && !honk.data.outbounds?.length && <Empty>{t("home.honk.empty")}</Empty>}
          </Panel>
        </div>
      )}
      {visible("test") && (
        <PageLoader
          fallback={
            <Panel
              title={t("home.websiteTests.title")}
              actions={<SiteActionsShape />}
              icon={<SkeletonBlock shape="circle" className="size-5" />}
            >
              <LoadingSkeleton kind="cards" label={t("home.websiteTests.loading")}>
                <SiteTilesShape count={Array.isArray(testList) ? testList.length : undefined} />
              </LoadingSkeleton>
            </Panel>
          }
        >
          <WebsiteTests
            key={JSON.stringify([backend.id, websiteNode])}
            node={websiteNode}
            routeNode={exitLeafNode}
          />
        </PageLoader>
      )}
      {visible("ip") && <HomeIpInfoCard />}
      {visible("clashinfo") && <HomeClashInfoCard />}
      {visible("systeminfo") && <HomeSystemInfoCard />}
      {visible("history") && (
        <div className="home-full-card">
          <MetricsHistoryCard />
        </div>
      )}
      {visible("fleet") && (
        <div className="home-full-card">
          <FleetOverview />
        </div>
      )}
    </>
  );
}
