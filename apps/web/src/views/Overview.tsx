import { Network, Router, Settings } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { ClashModeCard } from "@/components/proxies/ClashModeCard";
import { IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { readDeviceSetting, useDeviceSetting } from "@/lib/device-settings";
import { usePermissions } from "@/lib/permissions";
import { type ProxyModeConfig, standardProxyMode } from "@/lib/proxy-mode";
import { useAction, useApp } from "@/lib/queries/context";
import {
  type ProxyNode,
  patchRuntimeConfig,
  supportsRuntimeConfig,
  supportsRuntimeSettings,
  useCore,
} from "@/lib/queries/core";
import { useProfiles, useStateInfo } from "@/lib/queries/profiles";
import { useSettings } from "@/lib/queries/settings";
import { HomeProfileCard } from "./HomeProfileCard";
import { HomeProxyCard } from "./HomeProxyCard";
import { HomeModeShape } from "./HomeSkeletons";
import { HomeCardsDialog } from "./overview/HomeCardsDialog";
import { HomeExtraCards } from "./overview/HomeExtraCards";
import { HomeTrafficCard } from "./overview/HomeTrafficCard";
import { delayTarget, directNodeName } from "./proxies/members";
import TunControl from "./TunControl";
import "./home-cards.css";

const optInCards = new Set(["history", "fleet"]);

type ProxyConfig = ProxyModeConfig;

function resolveLeafNode(
  start: string | undefined,
  nodes: Record<string, ProxyNode> | undefined,
): string | undefined {
  if (!start || !nodes) return start;
  const visited = new Set<string>();
  let current: string | undefined = start;
  while (current && !visited.has(current)) {
    visited.add(current);
    const node: ProxyNode | undefined = nodes[current];
    if (!node?.all || !node.now) return current;
    current = node.now;
  }
  return current;
}

export default function Overview() {
  const { t } = useI18n();
  const { backend, notice } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const nav = useNavigate();
  const prefs = useSettings();
  const action = useAction();
  const config = useCore<ProxyConfig>("config");
  const proxies = useCore<{ proxies: Record<string, ProxyNode> }>("proxies");
  const version = useCore<{ version: string }>("version");
  const profiles = useProfiles();
  const active = useStateInfo();

  const honk = useCore<{
    outbounds: {
      name: string;
      activeConns: number;
      totalConns: number;
      upload: number;
      download: number;
      errors: number;
    }[];
  }>("stats", 5000, backend.kind === "honk");

  const [homeOpen, setHomeOpen] = useState(false);
  const [flags, setFlags] = useState<Record<string, boolean>>({});

  const groupKey = `hoprism.home.group.${backend.id}`;
  const [preferred, setPreferred] = useDeviceSetting(
    groupKey,
    () => ({
      name: (readDeviceSetting(groupKey) as { name?: string } | null)?.name ?? "",
    }),
    notice,
  );

  const mode = standardProxyMode(config.data) ?? "rule";
  const current = profiles.data?.find(
    (item) => active.data?.syncStatus === "in-sync" && item.id === active.data.profile,
  );
  const selected =
    proxies.data?.proxies[
      mode === "global"
        ? "GLOBAL"
        : preferred.name || active.data?.group || current?.groups[0] || ""
    ] ||
    Object.values(proxies.data?.proxies || {}).find((item) => item.name !== "GLOBAL" && item.all);

  const websiteNode = delayTarget(
    backend.kind,
    mode === "direct" || !selected ? directNodeName(backend.kind) : selected.name,
    proxies.data?.proxies ?? {},
  );
  const exitLeafNode = resolveLeafNode(websiteNode, proxies.data?.proxies);
  const visible = (key: string) => {
    const saved = (prefs.data?.homeCards as Record<string, boolean> | undefined)?.[key];
    return optInCards.has(key) ? saved === true : saved !== false;
  };
  const patch = (body: Record<string, unknown>) =>
    action.mutate({
      run: () => patchRuntimeConfig(backend, body),
      keys: [],
    });

  return (
    <BasePage
      className="home-page"
      title={t("home.title")}
      subtitle={<span aria-hidden="true">{t("home.subtitle")}</span>}
      links="own-settings"
      header={
        <IconBtn
          label={t("home.settingsButton")}
          onClick={() => {
            setFlags({});
            setHomeOpen(true);
          }}
        >
          <Settings />
        </IconBtn>
      }
    >
      <Issue error={version.error} />
      <div className="home-grid">
        {visible("profile") && (
          <HomeProfileCard
            current={current}
            hasProfiles={!!profiles.data?.length}
            syncStatus={active.data?.syncStatus}
            error={profiles.error || active.error}
            loading={profiles.isLoading || active.isLoading}
          />
        )}
        {visible("proxy") && (
          <HomeProxyCard
            nodes={proxies.data?.proxies ?? {}}
            group={selected}
            chooseGroup={(name) => setPreferred({ name })}
            mode={mode}
            scope={JSON.stringify([backend.id, active.data?.profile ?? ""])}
            settings={prefs.data ?? {}}
            loading={proxies.isLoading || config.isLoading}
            error={proxies.error || config.error}
          />
        )}
        {visible("network") && supportsRuntimeSettings(backend) && (
          <Panel title={t("home.network.title")} icon={<Network />}>
            <TunControl home />
          </Panel>
        )}
        {visible("mode") && (
          <Panel title={t("home.mode.title")} icon={<Router />}>
            {config.isLoading ? (
              <LoadingSkeleton kind="form" label={t("home.mode.loading")}>
                <HomeModeShape />
              </LoadingSkeleton>
            ) : (
              <ClashModeCard
                config={config.data}
                disabled={
                  !canOp ||
                  !config.data?.mode ||
                  action.isPending ||
                  !supportsRuntimeConfig(backend)
                }
                onChangeMode={(nextMode) => patch({ mode: nextMode })}
                onChain={canOp && backend.managed ? () => nav("/proxies?chain=1") : undefined}
              />
            )}
          </Panel>
        )}
        {visible("traffic") && (
          <HomeTrafficCard
            active={active}
            backend={backend}
            current={current}
            exitNode={exitLeafNode}
            onFilterConnections={(term) => nav(`/connections?q=${encodeURIComponent(term)}`)}
            prefs={prefs}
            profiles={profiles}
          />
        )}
        <HomeExtraCards
          backend={backend}
          honk={honk}
          testList={prefs.data?.test_list}
          visible={visible}
          websiteNode={websiteNode}
          exitLeafNode={exitLeafNode}
        />
      </div>
      <HomeCardsDialog
        flags={flags}
        onOpenChange={setHomeOpen}
        open={homeOpen}
        pending={action.isPending}
        save={action.mutate}
        setFlags={setFlags}
        visible={visible}
      />
    </BasePage>
  );
}
