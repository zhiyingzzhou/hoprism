import { Archive, ChevronRight, Copy, FileClock, Info, Server, Settings } from "lucide-react";
import { lazy, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { bytes, formatRelativePast, formatUptime, when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { supportsRuntimeSettings } from "@/lib/queries/core";
import { useStateInfo } from "@/lib/queries/profiles";
import { useSettings, useSystemInfo } from "@/lib/queries/settings";
import { useSystemUpdate, useSystemUpdateStatus } from "@/lib/queries/system-update";
import { BackupSettingsSkeleton } from "./BackupSkeleton";
import { type Fact, HomeFacts } from "./HomeFacts";
import { HomeSystemInfoShape } from "./HomeSkeletons";
import { syncStatusBadge } from "./overview/home-info-helpers";
import { shellOptions } from "./settings/proxy-access";
import { copyProxyEnvironment } from "./settings/read-mixed-proxy-address";
import { isRestartPending } from "./settings/system-update-helpers";

const Backups = lazy(() => import("./Backups"));
const AuditLogsDialog = lazy(() =>
  import("./settings/AuditLogsDialog").then((m) => ({ default: m.AuditLogsDialog })),
);
const ProxyPACDialog = lazy(() =>
  import("./settings/ProxyPACDialog").then((m) => ({ default: m.ProxyPACDialog })),
);
const SystemUpdateDialog = lazy(() =>
  import("./settings/SystemUpdateDialog").then((m) => ({ default: m.SystemUpdateDialog })),
);
const UPTIME_TICK_MS = 60_000;

export function HomeSystemInfoCard() {
  const { t, language } = useI18n();
  const { backend, notice } = useApp();
  const { isAdmin, canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const navigate = useNavigate();
  const action = useAction();
  const query = useSystemInfo();
  const updateQuery = useSystemUpdate(isAdmin);
  const updateStatusQuery = useSystemUpdateStatus(isAdmin, false);
  const active = useStateInfo();
  const prefs = useSettings();

  const [now, setNow] = useState(() => Date.now());
  const [dialog, setDialog] = useState<"pac" | "audit" | "backups" | "update" | null>(null);
  const [copying, setCopying] = useState(false);
  const copyAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => copyAbortRef.current?.abort(), []);

  useEffect(() => {
    let timer: number | null = null;
    const syncNow = () => setNow(Date.now());
    const start = () => {
      if (timer != null || document.hidden) return;
      timer = window.setInterval(syncNow, UPTIME_TICK_MS);
    };
    const stop = () => {
      if (timer == null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else {
        syncNow();
        start();
      }
    };

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const fallbackShell = navigator.platform.startsWith("Win") ? "powershell" : "bash";
  const selectedShell =
    shellOptions.find((option) => option.value === prefs.data?.env_type) ??
    shellOptions.find((option) => option.value === fallbackShell) ??
    shellOptions[0];

  async function copyProxyEnv() {
    if (copyAbortRef.current) return;
    const request = new AbortController();
    copyAbortRef.current = request;
    setCopying(true);
    try {
      await copyProxyEnvironment(backend, selectedShell.value, request.signal, {
        unavailable: t("cfg.clipboardUnavailable"),
        denied: t("cfg.clipboardDenied"),
      });
      if (!request.signal.aborted) {
        notice(t("home.system.copiedEnv", { shell: selectedShell.label }));
      }
    } catch (error) {
      if (!request.signal.aborted) {
        notice(error instanceof Error ? error.message : t("home.system.copyEnvError"), "error");
      }
    } finally {
      if (copyAbortRef.current === request) copyAbortRef.current = null;
      if (!request.signal.aborted) setCopying(false);
    }
  }

  const data = query.data;
  const syncBadge = syncStatusBadge(
    backend.managed,
    active.data?.syncStatus,
    active.data?.revertedToBaseline,
  );
  const restartReady = isRestartPending(updateStatusQuery.data?.operation);
  const hasUpdate = Boolean(updateQuery.data?.hasUpdate);
  const hostTooltip = data
    ? t("home.system.hostTooltip", {
        os: data.osInfo,
        arch: data.arch,
        mode:
          data.runtimeMode === "container"
            ? t("home.system.modeContainer")
            : t("home.system.modeService"),
        startedAt: when(data.startedAt, language),
      })
    : undefined;
  const backupTooltip = data?.lastBackupAt
    ? t("home.system.backupTooltip", { time: when(data.lastBackupAt, language) })
    : t("home.system.noBackupTooltip");

  const rows: Fact[] = [
    [
      t("home.system.controllerLabel"),
      isAdmin ? (
        <Button
          key="backend-link"
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto px-0 text-foreground"
          aria-label={t("home.system.controllerAria")}
          onClick={() => navigate("/settings?tab=backends")}
        >
          <span className="truncate">
            {backend.name}
            {data && data.backendCount > 1
              ? t("home.system.controllerCount", { count: data.backendCount })
              : ""}
          </span>
          <ChevronRight aria-hidden />
        </Button>
      ) : (
        <span key="backend-link" className="truncate text-sm font-medium text-foreground">
          {backend.name}
          {data && data.backendCount > 1
            ? t("home.system.controllerCount", { count: data.backendCount })
            : ""}
        </span>
      ),
    ],
    [
      t("home.system.syncLabel"),
      backend.managed ? (
        <Button
          key="sync-status"
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto px-0 text-foreground"
          aria-label={t("home.system.syncAria")}
          onClick={() => navigate("/profile")}
        >
          <Tag tone={syncBadge.tone}>{syncBadge.label}</Tag>
          <ChevronRight aria-hidden />
        </Button>
      ) : (
        <Tag key="sync-status" tone={syncBadge.tone}>
          {syncBadge.label}
        </Tag>
      ),
    ],
    [
      t("home.system.terminalProxyLabel"),
      supportsRuntimeSettings(backend) ? (
        <div key="terminal-proxy" className="home-info-inline">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={copying}
            onClick={() => void copyProxyEnv()}
          >
            <Copy aria-hidden />
            {copying
              ? t("home.system.copying")
              : t("home.system.copyShell", { shell: selectedShell.label })}
          </Button>
          <Button type="button" size="xs" variant="secondary" onClick={() => setDialog("pac")}>
            PAC
          </Button>
        </div>
      ) : (
        <Tag key="terminal-proxy" tone="muted">
          {backend.kind === "dae"
            ? t("home.system.transparentProxy")
            : t("home.system.notApplicable")}
        </Tag>
      ),
    ],
    [
      t("home.system.backupLabel"),
      canOp ? (
        <Button
          key="backups"
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto px-0 text-foreground"
          aria-label={t("home.system.backupAria")}
          data-tooltip-content={backupTooltip}
          onClick={() => setDialog("backups")}
        >
          <span className="font-mono tabular-nums">
            {data
              ? `${bytes(data.dbSizeBytes)} · ${data.lastBackupAt ? formatRelativePast(data.lastBackupAt, now, language) : t("home.system.notBackedUp")}`
              : "—"}
          </span>
          <ChevronRight aria-hidden />
        </Button>
      ) : (
        <span key="backups" className="font-mono text-sm tabular-nums text-muted-foreground">
          {data
            ? `${bytes(data.dbSizeBytes)} · ${data.lastBackupAt ? formatRelativePast(data.lastBackupAt, now, language) : t("home.system.notBackedUp")}`
            : "—"}
        </span>
      ),
    ],
    [
      t("home.system.serviceLabel"),
      data ? (
        <div key="service" className="home-info-inline" data-tooltip-content={hostTooltip}>
          {isAdmin ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-auto px-0 text-foreground"
              aria-label={t("home.system.updateAria")}
              aria-haspopup="dialog"
              onClick={() => setDialog("update")}
            >
              <span className="font-mono tabular-nums">{data.version}</span>
              {restartReady ? (
                <Tag tone="success">{t("systemUpdate.badgeRestart")}</Tag>
              ) : hasUpdate ? (
                <Tag tone="warning">{t("home.system.updateAvailable")}</Tag>
              ) : null}
              <ChevronRight aria-hidden />
            </Button>
          ) : (
            <span className="font-mono text-sm tabular-nums text-foreground">{data.version}</span>
          )}
          {!canOp && <Tag tone="muted">{t("users.permReadonly")}</Tag>}
          <span className="text-xs font-normal text-muted-foreground tabular-nums">
            · {formatUptime(data.startedAt, now, language)}
          </span>
        </div>
      ) : (
        "—"
      ),
    ],
  ];

  return (
    <>
      <Panel
        className="home-info-card"
        title={t("home.system.title")}
        icon={<Info />}
        tone="danger"
        actions={
          <IconBtn label={t("home.system.settingsAria")} onClick={() => navigate("/settings")}>
            <Settings />
          </IconBtn>
        }
      >
        {query.isPending ? (
          <LoadingSkeleton kind="form" label={t("home.system.loading")}>
            <HomeSystemInfoShape />
          </LoadingSkeleton>
        ) : (
          <>
            {query.isError && <Issue error={query.error} />}
            <HomeFacts rows={rows} />
            {(isAdmin || canOp) && (
              <div className="home-card-footer">
                {isAdmin && (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      onClick={() => navigate("/settings?tab=backends")}
                    >
                      <Server aria-hidden />
                      {t("home.system.manageBackends")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      onClick={() => setDialog("audit")}
                    >
                      <FileClock aria-hidden />
                      {t("home.system.auditLogs")}
                    </Button>
                  </>
                )}
                {canOp && (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => setDialog("backups")}
                  >
                    <Archive aria-hidden />
                    {t("home.system.workspaceBackups")}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </Panel>
      {dialog === "pac" && (
        <PageLoader fallback={null}>
          <ProxyPACDialog backend={backend} close={() => setDialog(null)} />
        </PageLoader>
      )}
      {dialog === "audit" && (
        <PageLoader fallback={null}>
          <AuditLogsDialog close={() => setDialog(null)} />
        </PageLoader>
      )}
      {dialog === "update" && (
        <PageLoader fallback={null}>
          <SystemUpdateDialog close={() => setDialog(null)} />
        </PageLoader>
      )}
      {dialog === "backups" && (
        <ModalDialog
          open
          title={t("home.system.backupsTitle")}
          disableOk
          cancelBtn={t("home.system.close")}
          loading={action.isPending}
          onCancel={() => !action.isPending && setDialog(null)}
          onClose={() => !action.isPending && setDialog(null)}
        >
          <PageLoader fallback={<BackupSettingsSkeleton managed={backend.managed} />}>
            <Backups action={action} />
          </PageLoader>
        </ModalDialog>
      )}
    </>
  );
}
