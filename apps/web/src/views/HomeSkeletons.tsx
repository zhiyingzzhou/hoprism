import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { ModeSwitch, proxyModes } from "@/components/panel/ModeSwitch";
import { Panel } from "@/components/panel/Panel";
import { TrafficMetrics } from "@/components/traffic/TrafficMetrics";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { supportsRuntimeSettings } from "@/lib/queries/core";
import { TrafficShape } from "@/visual/TrafficShape";
import { HomeFacts } from "./HomeFacts";
import { HomeTrafficTabs } from "./HomeTrafficTabs";
import { SubscriptionGauge } from "./SubscriptionGauge";
import { HomeTunShape } from "./TunControlFrame";
import "./home-cards.css";

export function HomeClashInfoShape() {
  const { t } = useI18n();
  return (
    <>
      <HomeFacts
        rows={[
          [
            t("home.clash.coreVersion"),
            <SkeletonBlock key="version" style={{ width: "13ch" }}>
              —
            </SkeletonBlock>,
          ],
          [
            t("home.clash.listenPorts"),
            <SkeletonBlock key="ports" style={{ width: "14ch" }}>
              —
            </SkeletonBlock>,
          ],
          [
            t("home.clash.features"),
            <span key="flags" className="home-info-tags">
              <SkeletonBlock className="h-5 w-14 rounded-full" />
              <SkeletonBlock className="h-5 w-12 rounded-full" />
              <SkeletonBlock className="h-5 w-11 rounded-full" />
            </span>,
          ],
          [
            t("home.clash.proxiesLabel"),
            <SkeletonBlock key="proxies" style={{ width: "11ch" }}>
              —
            </SkeletonBlock>,
          ],
          [
            t("home.clash.rulesLabel"),
            <SkeletonBlock key="rules" style={{ width: "8ch" }}>
              —
            </SkeletonBlock>,
          ],
        ]}
      />
      <div className="home-card-footer" aria-hidden="true">
        <SkeletonBlock className="h-6 w-16 rounded-full" />
        <SkeletonBlock className="h-6 w-20 rounded-full" />
        <SkeletonBlock className="h-6 w-18 rounded-full" />
      </div>
    </>
  );
}

export function HomeFactsShape() {
  return <HomeClashInfoShape />;
}

export function HomeSystemInfoShape() {
  const { t } = useI18n();
  return (
    <>
      <HomeFacts
        rows={[
          [
            t("home.system.controllerLabel"),
            <SkeletonBlock key="controller" style={{ width: "13ch" }}>
              —
            </SkeletonBlock>,
          ],
          [
            t("home.system.syncLabel"),
            <SkeletonBlock key="sync" className="h-5 w-14 rounded-full" />,
          ],
          [
            t("home.system.terminalProxyLabel"),
            <span key="proxy" className="home-info-inline">
              <SkeletonBlock className="h-6 w-20 rounded-full" />
              <SkeletonBlock className="h-6 w-10 rounded-full" />
            </span>,
          ],
          [
            t("home.system.backupLabel"),
            <SkeletonBlock key="backup" style={{ width: "13ch" }}>
              —
            </SkeletonBlock>,
          ],
          [
            t("home.system.serviceLabel"),
            <SkeletonBlock key="service" style={{ width: "16ch" }}>
              —
            </SkeletonBlock>,
          ],
        ]}
      />
      <div className="home-card-footer" aria-hidden="true">
        <SkeletonBlock className="h-6 w-18 rounded-full" />
        <SkeletonBlock className="h-6 w-18 rounded-full" />
        <SkeletonBlock className="h-6 w-20 rounded-full" />
      </div>
    </>
  );
}

export function HomeIpInfoShape() {
  const { t } = useI18n();
  return (
    <div className="home-ip-skeleton" aria-hidden="true">
      <div className="home-ip-grid">
        <div className="home-ip-primary">
          <div className="home-ip-country">
            <SkeletonBlock shape="circle" className="size-6 shrink-0" />
            <SkeletonBlock className="w-28" />
          </div>
          <dl className="home-ip-meta">
            <div>
              <dt>IP</dt>
              <dd className="home-ip-value">
                <SkeletonBlock className="h-6 w-24" />
              </dd>
            </div>
            <div>
              <dt>{t("home.ip.asn")}</dt>
              <dd>
                <SkeletonBlock className="w-16" />
              </dd>
            </div>
          </dl>
        </div>
        <dl className="home-ip-details">
          <div>
            <dt>{t("home.ip.isp")}</dt>
            <dd>
              <SkeletonBlock className="w-24" />
            </dd>
          </div>
          <div>
            <dt>{t("home.ip.org")}</dt>
            <dd>
              <SkeletonBlock className="w-32" />
            </dd>
          </div>
          <div>
            <dt>{t("home.ip.location")}</dt>
            <dd>
              <SkeletonBlock className="w-28" />
            </dd>
          </div>
          <div>
            <dt>{t("home.ip.timezone")}</dt>
            <dd>
              <SkeletonBlock className="w-32" />
            </dd>
          </div>
        </dl>
      </div>
      <div className="home-ip-footer">
        <SkeletonBlock className="h-6 w-28" />
        <SkeletonBlock className="h-4 w-24" />
      </div>
    </div>
  );
}

export function HomeProfileShape() {
  const { t } = useI18n();
  return (
    <>
      <div className="home-profile-summary">
        <SkeletonBlock className="home-file-icon" shape="rect" />
        <SkeletonBlock className="home-profile-name" />
        <SkeletonBlock className="h-5 w-16 rounded-full" />
      </div>
      <HomeFacts
        profile
        rows={[
          [
            t("home.profile.source"),
            <SkeletonBlock key="source" style={{ width: "14ch" }}>
              —
            </SkeletonBlock>,
          ],
          [
            t("home.profile.updatedAt"),
            <>
              <SkeletonBlock>2000/12/31 12:00:00</SkeletonBlock>
              <IconShape />
            </>,
          ],
          [
            t("home.profile.usageRatioLabel"),
            <SkeletonBlock key="usage" style={{ width: "13ch" }}>
              —
            </SkeletonBlock>,
          ],
          [
            t("home.profile.expiresAt"),
            <SkeletonBlock key="expire" style={{ width: "9ch" }}>
              —
            </SkeletonBlock>,
          ],
        ]}
      />
      <div className="home-profile-progress">
        <SkeletonBlock className="home-progress-value" style={{ width: "4ch", height: "1lh" }} />
        <SkeletonBlock shape="rect" />
      </div>
    </>
  );
}

export function HomeProxyShape({ mode }: { mode?: string }) {
  const { t } = useI18n();
  return (
    <>
      <div className="home-node-summary">
        <div className="min-w-0">
          <div className="grid gap-1">
            <SkeletonBlock className="w-24" />
            <SkeletonBlock className="w-14" />
          </div>
        </div>
        {mode !== "direct" && <SkeletonBlock className="h-6 w-14 shrink-0 rounded-full" />}
      </div>
      <div className="home-node-fields">
        {[t("home.proxy.groupLabel"), t("home.proxy.nodeLabel")].map((label) => (
          <div className="home-node-field" key={label}>
            <span>{label}</span>
            <SkeletonBlock shape="rect" className="h-10 rounded-xl" />
          </div>
        ))}
      </div>
    </>
  );
}

export function HomeModeShape() {
  return (
    <div className="home-mode-card">
      <div className="home-mode-placeholder" inert aria-hidden="true">
        <ModeSwitch disabled onChange={() => {}} chain={{ disabled: true }} />
      </div>
      <p>
        <i aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 rounded-full bg-muted" />
        <SkeletonBlock>{proxyModes[0].description}</SkeletonBlock>
      </p>
    </div>
  );
}

export function SiteTilesShape({ count = 4 }: { count?: number }) {
  const { t } = useI18n();
  if (!count)
    return (
      <p className="py-4 text-center text-sm text-muted-foreground">
        {t("home.websiteTests.empty")}
      </p>
    );
  const slots = Array.from({ length: Math.min(count, 12) }, (_, n) => `site-slot-${n + 1}`);
  return (
    <div className="home-site-scroll">
      <div className="home-site-grid">
        {slots.map((slot) => (
          <div key={slot} className="home-site-tile">
            <div className="home-site-handle">
              <SkeletonBlock shape="circle" />
              <SkeletonBlock style={{ width: "5ch", height: "1lh" }} />
            </div>
            <div className="home-site-result">
              <SkeletonBlock style={{ width: "45%" }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function IconShape() {
  return <SkeletonBlock shape="circle" className="size-8 shrink-0" />;
}

function LinkShape({ label }: { label: string }) {
  return (
    <SkeletonBlock
      shape="rect"
      className="h-8 shrink-0 rounded-full border border-transparent px-2.5 text-xs"
    >
      <span className="flex items-center gap-1.5">
        {label}
        <i className="size-4" />
      </span>
    </SkeletonBlock>
  );
}

export function SiteActionsShape() {
  return (
    <>
      <IconShape />
      <IconShape />
    </>
  );
}

export function OutboundRowsShape() {
  return [0, 1, 2].map((row) => (
    <div key={row} className="honk-outbound-row">
      <SkeletonBlock className="grow" />
      <SkeletonBlock style={{ width: "16ch" }} />
      <SkeletonBlock style={{ width: "13ch" }} />
      <SkeletonBlock style={{ width: "4ch" }} />
    </div>
  ));
}

export function HomeRouteSkeleton({
  settings = {},
  kind = "mihomo",
}: {
  settings?: Models["Preferences"];
  kind?: string;
}) {
  const { t } = useI18n();
  const cards = [
    [
      "profile",
      t("home.profile.title"),
      <HomeProfileShape key="profile-body" />,
      <>
        <LinkShape label={t("home.profile.manage")} />
        <IconShape />
      </>,
    ],
    [
      "proxy",
      t("home.proxy.title"),
      <HomeProxyShape key="proxy-body" />,
      <>
        <IconShape />
        <IconShape />
        <LinkShape label={t("home.proxy.linkLabel")} />
      </>,
    ],
    ["network", t("home.network.title"), <HomeTunShape key="network-body" />],
    ["mode", t("home.mode.title"), <HomeModeShape key="mode-body" />],
    [
      "traffic",
      t("home.traffic.title"),
      <>
        {settings.traffic_graph !== false && <TrafficShape />}
        <div className="home-traffic-summary">
          <SubscriptionGauge loading />
          <TrafficMetrics
            pending
            order={settings.tileOrder}
            hidden={settings.hiddenTiles}
            memory={settings.enable_memory_usage !== false}
          />
        </div>
      </>,
      <HomeTrafficTabs key="traffic-tabs" />,
    ],
    ["outbounds", t("home.honk.title"), <OutboundRowsShape key="outbounds-body" />],
    [
      "test",
      t("home.websiteTests.title"),
      <SiteTilesShape
        key="test-body"
        count={Array.isArray(settings.test_list) ? settings.test_list.length : undefined}
      />,
      <SiteActionsShape key="test-actions" />,
    ],
    ["ip", t("home.ip.title"), <HomeIpInfoShape key="ip-body" />, <IconShape key="ip-actions" />],
    [
      "clashinfo",
      t("home.clash.title"),
      <HomeClashInfoShape key="clashinfo-body" />,
      <IconShape key="clashinfo-actions" />,
    ],
    [
      "systeminfo",
      t("home.system.title"),
      <HomeSystemInfoShape key="systeminfo-body" />,
      <IconShape key="systeminfo-actions" />,
    ],
  ] as const;
  const hidden = settings.homeCards as Record<string, boolean> | undefined;
  return (
    <BasePage
      title={t("home.title")}
      subtitle={<span aria-hidden="true">{t("home.subtitle")}</span>}
      className="home-page"
      links="own-settings"
      header={<SkeletonBlock shape="circle" className="size-8 pointer-coarse:size-11" />}
    >
      <LoadingSkeleton kind="cards" className="home-grid" label={t("home.loading")}>
        {cards.map(([key, title, shape, actions]) => {
          if (key === "outbounds" && kind !== "honk") return null;
          if (key === "network" && !supportsRuntimeSettings({ kind })) return null;
          if (key !== "outbounds" && hidden?.[key] === false) return null;
          const card = (
            <Panel
              key={key}
              title={title}
              actions={actions}
              className={
                key === "profile" || key === "proxy"
                  ? "home-summary-card"
                  : key === "ip"
                    ? "home-ip-card"
                    : key === "clashinfo" || key === "systeminfo"
                      ? "home-info-card"
                      : undefined
              }
              icon={key !== "outbounds" && <SkeletonBlock shape="circle" className="size-5" />}
            >
              {shape}
            </Panel>
          );
          return key === "traffic" || key === "outbounds" ? (
            <div className="home-full-card" key={key}>
              {card}
            </div>
          ) : (
            card
          );
        })}
      </LoadingSkeleton>
    </BasePage>
  );
}
