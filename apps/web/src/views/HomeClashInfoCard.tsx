import { ChevronRight, Cpu, DatabaseZap, Eraser, Settings, Sparkles } from "lucide-react";
import { lazy, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useConfirmation } from "@/components/Confirmation";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import {
  core,
  invalidateExitIp,
  type ProxyNode,
  supportsRuntimeConfig,
  supportsRuntimeSettings,
  useCore,
} from "@/lib/queries/core";
import { useSettings } from "@/lib/queries/settings";
import { useViewSignal } from "@/lib/useRequestController";
import { type Fact, HomeFacts } from "./HomeFacts";
import { HomeClashInfoShape } from "./HomeSkeletons";
import {
  normalizeLogLevel,
  summarizeListeners,
  summarizeProxies,
} from "./overview/home-info-helpers";
import { clashCoreAvailable } from "./settings/availability";
import { detectCoreTrack } from "./settings/core-upgrade-helpers";

const ClashCoreDialog = lazy(() => import("./settings/ClashCoreDialog"));
const KernelListenersDialog = lazy(() => import("./settings/KernelListenersDialog"));

type MaintenanceOp = "dns" | "fakeip" | "geo";

export function HomeClashInfoCard() {
  const { t } = useI18n();
  const ask = useConfirmation();
  const navigate = useNavigate();
  const { backend, notice } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const viewSignal = useViewSignal(backend.sourceVersion);
  const prefs = useSettings();
  const compatible = supportsRuntimeConfig(backend);
  const editable = supportsRuntimeSettings(backend) && canOp;
  const maintenance = prefs.data?.maintenance !== false;
  const canManageCore = canOp && clashCoreAvailable(backend, maintenance);

  const config = useCore<Record<string, unknown>>("config", false, compatible);
  const proxies = useCore<{ proxies: Record<string, ProxyNode> }>("proxies");
  const version = useCore<{ version?: string }>("version");
  const rulesSummary = useCore<{ rulesCount: number }>("rulesSummary");

  const [dialog, setDialog] = useState<"core" | "listeners" | null>(null);
  const [busyOp, setBusyOp] = useState<MaintenanceOp | null>(null);

  const loading = version.isLoading || rulesSummary.isLoading || (compatible && config.isLoading);
  const loadError = version.error ?? rulesSummary.error ?? (compatible ? config.error : null);

  async function runMaintenance(op: MaintenanceOp) {
    if (busyOp) return;
    if (op === "geo") {
      const ok = await ask(t("home.clash.confirmGeo"));
      if (!ok) return;
    }
    const signal = viewSignal();
    setBusyOp(op);
    try {
      const cmd = op === "dns" ? "flushDNS" : op === "fakeip" ? "flushFakeIP" : "geo";
      await core(backend, cmd, {}, signal);
      if (op === "geo") void invalidateExitIp(backend);
      if (signal.aborted) return;
      notice(
        op === "dns"
          ? t("home.clash.dnsFlushed")
          : op === "fakeip"
            ? t("home.clash.fakeIpFlushed")
            : t("home.clash.geoUpdated"),
      );
    } catch (error) {
      if (signal.aborted) return;
      notice(error instanceof Error ? error.message : t("home.clash.actionFailed"), "error");
    } finally {
      setBusyOp(null);
    }
  }

  const versionText = version.data?.version || "—";
  const detected = detectCoreTrack(version.data?.version, backend.kind);
  const portSummary = compatible ? summarizeListeners(config.data) : "—";
  const { groups, nodes } = summarizeProxies(proxies.data?.proxies);
  const rulesCount = rulesSummary.data?.rulesCount;

  const allowLan = config.data?.["allow-lan"];
  const ipv6 = config.data?.ipv6;
  const sniffing = config.data?.sniffing;
  const logBadge = normalizeLogLevel(config.data?.["log-level"]);

  const featureBadges: Array<{
    key: string;
    label: string;
    tone: "muted" | "primary" | "success" | "warning" | "danger";
  }> = [];
  if (typeof allowLan === "boolean") {
    featureBadges.push({
      key: "lan",
      label: allowLan ? t("home.clash.lanOn") : t("home.clash.lanOff"),
      tone: allowLan ? "success" : "muted",
    });
  }
  if (typeof ipv6 === "boolean") {
    featureBadges.push({
      key: "ipv6",
      label: ipv6 ? t("home.clash.ipv6On") : t("home.clash.ipv6Off"),
      tone: ipv6 ? "success" : "muted",
    });
  }
  if (typeof sniffing === "boolean") {
    featureBadges.push({
      key: "sniffing",
      label: sniffing ? t("home.clash.sniffingOn") : t("home.clash.sniffingOff"),
      tone: sniffing ? "primary" : "muted",
    });
  }
  if (logBadge) {
    featureBadges.push({
      key: "log",
      label: logBadge.label,
      tone: logBadge.tone,
    });
  }

  const rows: Fact[] = [
    [
      t("home.clash.coreVersion"),
      canManageCore ? (
        <Button
          key="core-version"
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto px-0 text-foreground"
          aria-label={t("home.clash.coreVersionAria")}
          onClick={() => setDialog("core")}
        >
          <span className="home-info-inline">
            <span className="font-mono tabular-nums">{versionText}</span>
            {version.data?.version && (
              <Tag tone={detected.track === "unknown" ? "muted" : "primary"}>{detected.badge}</Tag>
            )}
          </span>
          <ChevronRight aria-hidden />
        </Button>
      ) : (
        <span key="core-version" className="home-info-inline">
          <span className="font-mono tabular-nums">{versionText}</span>
          {version.data?.version && (
            <Tag tone={detected.track === "unknown" ? "muted" : "primary"}>{detected.badge}</Tag>
          )}
        </span>
      ),
    ],
    [
      t("home.clash.listenPorts"),
      editable ? (
        <Button
          key="listeners"
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto px-0 text-foreground"
          aria-label={t("home.clash.listenPortsAria")}
          onClick={() => setDialog("listeners")}
        >
          <span className="font-mono tabular-nums">{portSummary}</span>
          <ChevronRight aria-hidden />
        </Button>
      ) : (
        <span key="listeners" className="font-mono tabular-nums">
          {portSummary}
        </span>
      ),
    ],
    [
      t("home.clash.features"),
      featureBadges.length > 0 ? (
        <div key="features" className="home-info-tags">
          {featureBadges.map((item) => (
            <Tag key={item.key} tone={item.tone}>
              {item.label}
            </Tag>
          ))}
        </div>
      ) : (
        "—"
      ),
    ],
    [
      t("home.clash.proxiesLabel"),
      <Button
        key="proxies"
        type="button"
        size="sm"
        variant="ghost"
        className="h-auto px-0 text-foreground"
        aria-label={t("home.clash.proxiesAria")}
        onClick={() => navigate("/proxies")}
      >
        <span className="font-mono tabular-nums">
          {proxies.data ? t("home.clash.proxiesSummary", { groups, nodes }) : "—"}
        </span>
        <ChevronRight aria-hidden />
      </Button>,
    ],
    [
      t("home.clash.rulesLabel"),
      <Button
        key="rules"
        type="button"
        size="sm"
        variant="ghost"
        className="h-auto px-0 text-foreground"
        aria-label={t("home.clash.rulesAria")}
        onClick={() => navigate("/rules")}
      >
        <span className="font-mono tabular-nums">
          {typeof rulesCount === "number" ? t("home.clash.rulesCount", { count: rulesCount }) : "—"}
        </span>
        <ChevronRight aria-hidden />
      </Button>,
    ],
  ];

  return (
    <>
      <Panel
        className="home-info-card"
        title={t("home.clash.title")}
        icon={<Cpu />}
        tone="upload"
        actions={
          <IconBtn
            label={t("home.clash.settingsAction")}
            onClick={() => navigate("/settings?tab=core")}
          >
            <Settings />
          </IconBtn>
        }
      >
        {loading ? (
          <LoadingSkeleton kind="form" label={t("home.clash.loading")}>
            <HomeClashInfoShape />
          </LoadingSkeleton>
        ) : (
          <>
            <Issue error={loadError} />
            <HomeFacts rows={rows} />
            <div className="home-card-footer">
              {editable && maintenance ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={busyOp !== null}
                    onClick={() => void runMaintenance("dns")}
                  >
                    <Eraser aria-hidden />
                    {busyOp === "dns" ? t("home.clash.clearing") : t("home.clash.clearDns")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={busyOp !== null}
                    onClick={() => void runMaintenance("fakeip")}
                  >
                    <DatabaseZap aria-hidden />
                    {busyOp === "fakeip" ? t("home.clash.clearing") : t("home.clash.clearFakeIp")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={busyOp !== null}
                    onClick={() => void runMaintenance("geo")}
                  >
                    <Sparkles aria-hidden />
                    {busyOp === "geo" ? t("home.clash.updating") : t("home.clash.updateGeo")}
                  </Button>
                  {canManageCore && (
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      disabled={busyOp !== null}
                      onClick={() => setDialog("core")}
                    >
                      {t("home.clash.manageCore")}
                    </Button>
                  )}
                </>
              ) : (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => navigate("/settings?tab=core")}
                >
                  {t("home.clash.viewParams")}
                </Button>
              )}
            </div>
          </>
        )}
      </Panel>
      {dialog === "core" && (
        <PageLoader fallback={null}>
          <ClashCoreDialog close={() => setDialog(null)} />
        </PageLoader>
      )}
      {dialog === "listeners" && (
        <PageLoader fallback={null}>
          <KernelListenersDialog close={() => setDialog(null)} />
        </PageLoader>
      )}
    </>
  );
}
