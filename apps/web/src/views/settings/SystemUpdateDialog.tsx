import {
  Check,
  Download,
  ExternalLink,
  History,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Server,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Disclosure } from "@/components/Disclosure";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import { Progress } from "@/components/ui/Progress";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { type TranslationKey, useI18n } from "@/i18n";
import { type ApiError, api, type Models } from "@/lib/api";
import { bytes, when } from "@/lib/format";
import { useApp } from "@/lib/queries/context";
import { useSystemInfo } from "@/lib/queries/settings";
import {
  recheckSystemUpdate,
  restartSystemForUpdate,
  rollbackSystemUpdate,
  startSystemUpdate,
  useSystemUpdate,
  useSystemUpdateStatus,
} from "@/lib/queries/system-update";
import { refreshServiceWorker } from "@/lib/service-worker";
import { useViewSignal } from "@/lib/useRequestController";
import { cn, safeHttpUrl } from "@/lib/utils";
import {
  canStartRollback,
  canStartUpdate,
  formatReleaseSummary,
  isOperationRunning,
  isRestartPending,
  localizedCodeMessage,
  stageProgressPercent,
  waitForHealthyRestart,
} from "./system-update-helpers";

const RESTART_COUNTDOWN_SECONDS = 8;
const HERO_CARD_CLASS =
  "surface-inset flex min-h-18 flex-wrap items-center justify-between gap-3 px-4 py-3";
const STATUS_SLOT_CLASS = "min-h-24";

function stageLabel(
  op: Models["SystemUpdateOperation"],
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (op.stage) {
    case "checking":
      return t("systemUpdate.stageChecking");
    case "downloading":
      return t("systemUpdate.stageDownloading");
    case "verifying":
      return t("systemUpdate.stageVerifying");
    case "installing":
      return t("systemUpdate.stageInstalling");
    case "restart-pending":
      return t(
        op.action === "rollback"
          ? "systemUpdate.rollbackRestartPending"
          : "systemUpdate.stageRestartPending",
        { version: op.targetVersion ?? op.currentVersion },
      );
    case "completed":
      return t("systemUpdate.stageCompleted", {
        version: op.targetVersion ?? op.currentVersion,
      });
  }
}

function deploymentLabel(
  deployment: Models["SystemUpdateInfo"]["deployment"] | undefined,
  runtimeMode: Models["SystemInfo"]["runtimeMode"] | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string {
  if (deployment === "container" || (!deployment && runtimeMode === "container")) {
    return t("systemUpdate.deploymentContainer");
  }
  if (deployment === "native" || (!deployment && runtimeMode === "native")) {
    return t("systemUpdate.deploymentNative");
  }
  return t("systemUpdate.deploymentSource");
}

function HeroCardSkeleton({ label }: { label: string }) {
  return (
    <LoadingSkeleton kind="form" label={label}>
      <div className={HERO_CARD_CLASS}>
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <SkeletonBlock shape="text" className="h-5 w-16" />
            <SkeletonBlock shape="rect" className="h-5 w-14 rounded-full" />
            <SkeletonBlock shape="rect" className="h-5 w-16 rounded-full" />
            <SkeletonBlock shape="rect" className="h-5 w-16 rounded-full" />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <SkeletonBlock shape="text" className="h-3.5 w-24" />
            <SkeletonBlock shape="text" className="h-3.5 w-28" />
            <SkeletonBlock shape="text" className="h-3.5 w-20" />
          </div>
        </div>
        <SkeletonBlock shape="rect" className="h-5 w-16 rounded-full" />
      </div>
    </LoadingSkeleton>
  );
}

function StatusSlotSkeleton({ label }: { label: string }) {
  return (
    <LoadingSkeleton kind="form" label={label}>
      <div className={cn(STATUS_SLOT_CLASS, "flex items-center gap-3 surface-inset px-3.5 py-3")}>
        <SkeletonBlock shape="circle" className="size-4 shrink-0" />
        <div className="min-w-0 flex-1 space-y-2">
          <SkeletonBlock shape="text" className="h-4 w-40" />
          <SkeletonBlock shape="text" className="h-3.5 w-64 max-w-full" />
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <SkeletonBlock shape="rect" className="h-8 w-32 rounded-full" />
            <SkeletonBlock shape="rect" className="h-8 w-32 rounded-full" />
          </div>
        </div>
      </div>
    </LoadingSkeleton>
  );
}

function reloadPanel() {
  void refreshServiceWorker(AbortSignal.timeout(8000))
    .catch(() => {})
    .finally(() => window.location.reload());
}
export function SystemUpdateDialog({ close }: { close: () => void }) {
  const ask = useConfirmation();
  const { notice } = useApp();
  const viewSignal = useViewSignal();
  const { t, language } = useI18n();

  const systemInfo = useSystemInfo(true);
  const updateQuery = useSystemUpdate(true);
  const [fastPoll, setFastPoll] = useState(false);
  const statusQuery = useSystemUpdateStatus(true, fastPoll);

  const [rechecking, setRechecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const restartController = useRef<AbortController | null>(null);
  const [restartState, setRestartState] = useState<"idle" | "waiting" | "unconfirmed" | "timeout">(
    "idle",
  );
  const restarting = restartState === "waiting" || restartState === "unconfirmed";
  const [countdown, setCountdown] = useState(0);
  const [actionError, setActionError] = useState<Error | null>(null);
  const expectedTargetVersion = statusQuery.data?.operation?.targetVersion ?? undefined;

  useEffect(() => () => restartController.current?.abort(), []);

  const info = updateQuery.data;
  const releaseUrl = safeHttpUrl(info?.releaseInfo?.htmlUrl);
  const status = statusQuery.data;
  const operation = status?.operation;
  const rollbacks = status?.rollbackVersions ?? [];

  const running = isOperationRunning(operation);
  const restartPending = isRestartPending(operation);
  const automaticRestart = info?.restartMode === "automatic";
  const container = (info?.deployment ?? systemInfo.data?.runtimeMode) === "container";
  const restartHint: TranslationKey = automaticRestart
    ? container
      ? "systemUpdate.containerRestartPolicyHint"
      : "systemUpdate.supervisedRestartHint"
    : container
      ? "systemUpdate.manualContainerRestart"
      : "systemUpdate.manualRestartRequired";
  const busy = running || submitting || restarting;
  const isChecking = !restarting && !running && (rechecking || (!info && updateQuery.isPending));

  useEffect(() => {
    if (fastPoll && operation && operation.status !== "running") {
      setFastPoll(false);
    }
  }, [fastPoll, operation]);

  const currentVersion = info?.currentVersion ?? systemInfo.data?.version ?? "—";
  const commitShort =
    info?.build.commit && info.build.commit !== "dev" ? info.build.commit.slice(0, 7) : "dev";
  const buildTypeLabel =
    info?.build.buildType === "release"
      ? t("systemUpdate.buildRelease")
      : t("systemUpdate.buildDev");
  const runtimeLabel = deploymentLabel(info?.deployment, systemInfo.data?.runtimeMode, t);
  const channelLabel =
    info?.channel === "rc" ? t("systemUpdate.channelRc") : t("systemUpdate.channelStable");

  const statusTag = (() => {
    if (running) return { label: t("systemUpdate.badgeUpdating"), tone: "primary" as const };
    if (restartPending) return { label: t("systemUpdate.badgeRestart"), tone: "success" as const };
    if (info?.hasUpdate)
      return { label: t("systemUpdate.badgeAvailable"), tone: "warning" as const };
    if (info?.checkSucceeded)
      return { label: t("systemUpdate.badgeUpToDate"), tone: "success" as const };
    return null;
  })();

  const updateAllowed = canStartUpdate(info, operation) && !busy && !isChecking;
  const rollbackAllowed = canStartRollback(info, operation, rollbacks.length) && !busy;
  const releaseSummary = formatReleaseSummary(info?.releaseInfo?.body);
  const warningText = localizedCodeMessage(
    info?.warningCode,
    info?.warningParams,
    info?.warning,
    info?.warningEn,
    language,
    t,
  );
  const unsupportedReasonText = localizedCodeMessage(
    info?.unsupportedReasonCode,
    info?.unsupportedReasonParams,
    info?.unsupportedReason,
    info?.unsupportedReasonEn,
    language,
    t,
  );
  const operationErrorText = localizedCodeMessage(
    operation?.error?.code,
    operation?.error?.params,
    operation?.error?.message,
    operation?.error?.enMessage,
    language,
    t,
  );

  async function handleRecheck() {
    if (rechecking || busy) return;
    setActionError(null);
    setRestartState("idle");
    setRechecking(true);
    try {
      await Promise.all([recheckSystemUpdate(viewSignal()), statusQuery.refetch()]);
    } catch (error) {
      setActionError(error as Error);
    } finally {
      setRechecking(false);
    }
  }

  async function handleStartUpdate() {
    if (!info || !updateAllowed) return;
    const confirmed = await ask({
      title: t("systemUpdate.confirmUpdateTitle"),
      message: t("systemUpdate.confirmUpdateMessage", { version: info.latestVersion }),
      confirmLabel: t("systemUpdate.confirmUpdateAction"),
      cancelLabel: t("common.cancel"),
    });
    if (!confirmed) return;

    setActionError(null);
    setSubmitting(true);
    setFastPoll(true);
    try {
      await startSystemUpdate(viewSignal());
      if (viewSignal().aborted) return;
      await statusQuery.refetch();
    } catch (error) {
      setFastPoll(false);
      setActionError(error as Error);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRollback(targetVersion: string) {
    if (!rollbackAllowed) return;
    const confirmed = await ask({
      title: t("systemUpdate.confirmRollbackTitle"),
      message: t("systemUpdate.confirmRollbackMessage", { version: targetVersion }),
      confirmLabel: t("systemUpdate.confirmRollbackAction"),
      cancelLabel: t("common.cancel"),
    });
    if (!confirmed) return;

    setActionError(null);
    setSubmitting(true);
    try {
      await rollbackSystemUpdate(targetVersion, viewSignal());
      if (viewSignal().aborted) return;
      setRestartState("idle");
      notice(t("systemUpdate.rollbackRestartPending", { version: targetVersion }));
    } catch (error) {
      setActionError(error as Error);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRestart() {
    if (busy || restartController.current) return;
    const controller = new AbortController();
    restartController.current = controller;
    setActionError(null);
    setRestartState("waiting");
    try {
      await waitForHealthyRestart({
        signal: controller.signal,
        submitRestart: restartSystemForUpdate,
        onUnconfirmed: () => setRestartState("unconfirmed"),
        countdownSeconds: RESTART_COUNTDOWN_SECONDS,
        onCountdown: setCountdown,
        expectedVersion: expectedTargetVersion,
        fetchHealth: async (signal) => {
          const res = await api.GET("/health", { cache: "no-store", signal });
          return res.response.ok;
        },
        fetchInfo: async (signal) => {
          const res = await api.GET("/system-info", { cache: "no-store", signal });
          return res.data ?? null;
        },
        onTimeout: () => setRestartState("timeout"),
        updateServiceWorker: refreshServiceWorker,
        reload: () => window.location.reload(),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setRestartState("idle");
      const localized = localizedCodeMessage(
        (error as Partial<ApiError>).code,
        undefined,
        error instanceof Error ? error.message : undefined,
        undefined,
        language,
        t,
      );
      setActionError(new Error(localized || t("systemUpdate.operationFailed")));
      void Promise.all([updateQuery.refetch(), statusQuery.refetch()]);
    } finally {
      restartController.current = null;
    }
  }

  const hasHeroData = Boolean(info || systemInfo.data);

  return (
    <ModalDialog
      open
      title={t("systemUpdate.title")}
      disableOk
      cancelBtn={t("common.close")}
      onCancel={close}
      onClose={close}
      titleActions={
        <IconBtn
          bare
          label={t("systemUpdate.recheck")}
          disabled={rechecking || updateQuery.isFetching || busy}
          onClick={() => void handleRecheck()}
        >
          <RefreshCw
            className={cn((rechecking || updateQuery.isFetching) && "motion-safe:animate-spin")}
          />
        </IconBtn>
      }
    >
      <div className="stack">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("systemUpdate.description")}
        </p>

        <Issue error={actionError ?? updateQuery.error ?? statusQuery.error} />

        {!hasHeroData && updateQuery.isPending ? (
          <HeroCardSkeleton label={t("systemUpdate.checkingInline")} />
        ) : (
          <div className={HERO_CARD_CLASS}>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                  {currentVersion}
                </span>
                <Tag tone="primary">{buildTypeLabel}</Tag>
                <Tag tone="muted">{runtimeLabel}</Tag>
                {info && <Tag tone="muted">{channelLabel}</Tag>}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="font-mono">
                  {t("common.commit")} {commitShort}
                </span>
                {info?.build.buildTime && <span>{when(info.build.buildTime, language)}</span>}
                {info && (
                  <span className="font-mono">
                    {info.build.platform}/{info.build.arch}
                  </span>
                )}
              </div>
            </div>
            {isChecking ? (
              <SkeletonBlock shape="rect" className="h-5 w-16 rounded-full" />
            ) : (
              statusTag && <Tag tone={statusTag.tone}>{statusTag.label}</Tag>
            )}
          </div>
        )}

        {warningText && (
          <Notice tone="warning">
            <div className="space-y-0.5">
              <div data-slot="notice-title" className="font-medium">
                {t("systemUpdate.checkFailedTitle")}
              </div>
              <div data-slot="notice-detail" className="text-xs opacity-90">
                {warningText}
                {info?.lastAttemptedAt
                  ? ` ${t("systemUpdate.failedAttemptHint", {
                      time: when(info.lastAttemptedAt, language),
                    })}`
                  : ""}
                {info?.cached && info?.lastCheckedAt
                  ? ` ${t("systemUpdate.cachedCheckHint", {
                      time: when(info.lastCheckedAt, language),
                    })}`
                  : ""}
              </div>
            </div>
          </Notice>
        )}

        {restartState === "timeout" ? (
          <Notice
            tone="warning"
            className={STATUS_SLOT_CLASS}
            actions={
              <Button type="button" size="sm" onClick={reloadPanel}>
                <RotateCw aria-hidden />
                {t("systemUpdate.reloadPage")}
              </Button>
            }
          >
            <div className="space-y-0.5">
              <div data-slot="notice-title" className="font-medium">
                {t("systemUpdate.restartTimedOutTitle")}
              </div>
              <div data-slot="notice-detail" className="text-xs opacity-90">
                {t("systemUpdate.restartTimedOutDesc")}
              </div>
            </div>
          </Notice>
        ) : restarting ? (
          <Notice
            as="output"
            tone="info"
            className={STATUS_SLOT_CLASS}
            icon={<LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />}
          >
            <div className="space-y-0.5">
              <div data-slot="notice-title" className="font-medium">
                {restartState === "unconfirmed"
                  ? t("systemUpdate.restartUnconfirmed")
                  : t("systemUpdate.restarting")}
              </div>
              <div data-slot="notice-detail" className="text-xs whitespace-pre-line opacity-90">
                {countdown > 0 && `${t("systemUpdate.restartCountdown", { seconds: countdown })}\n`}
                {t("systemUpdate.restartingCloseHint")}
              </div>
            </div>
          </Notice>
        ) : running && operation ? (
          <div
            className={cn(
              STATUS_SLOT_CLASS,
              "surface-inset flex min-w-0 flex-col justify-center space-y-2.5 px-4 py-3",
            )}
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
                <LoaderCircle
                  className="size-3.5 shrink-0 motion-safe:animate-spin text-primary-text"
                  aria-hidden
                />
                {stageLabel(operation, t)}
              </span>
              <span className="font-mono text-muted-foreground tabular-nums">
                {operation.progress && operation.progress.totalBytes > 0
                  ? `${bytes(operation.progress.downloadedBytes)} / ${bytes(operation.progress.totalBytes)}`
                  : `${stageProgressPercent(operation)}%`}
              </span>
            </div>
            <Progress value={stageProgressPercent(operation)} />
          </div>
        ) : isChecking ? (
          <StatusSlotSkeleton label={t("systemUpdate.checkingInline")} />
        ) : restartPending && operation ? (
          <Notice
            tone={automaticRestart ? "success" : "warning"}
            className={STATUS_SLOT_CLASS}
            actions={
              <Button
                type="button"
                size="sm"
                onClick={automaticRestart ? handleRestart : reloadPanel}
              >
                <RotateCw aria-hidden />
                {t(automaticRestart ? "systemUpdate.restartNow" : "systemUpdate.reloadPage")}
              </Button>
            }
          >
            <div className="space-y-0.5">
              <div data-slot="notice-title" className="font-medium">
                {stageLabel(operation, t)}
              </div>
              <div data-slot="notice-detail" className="text-xs opacity-90">
                {t(restartHint)}
              </div>
            </div>
          </Notice>
        ) : operation?.status === "failed" ? (
          <Notice
            tone="error"
            className={STATUS_SLOT_CLASS}
            actions={
              updateAllowed ? (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => void handleStartUpdate()}
                >
                  <RefreshCw aria-hidden />
                  {t("systemUpdate.retryUpdate")}
                </Button>
              ) : undefined
            }
          >
            {operationErrorText || t("systemUpdate.operationFailed")}
          </Notice>
        ) : info ? (
          info.hasUpdate && info.updateSupported ? (
            <Notice
              tone="warning"
              className={STATUS_SLOT_CLASS}
              icon={<Download className="size-4" aria-hidden />}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!updateAllowed}
                    onClick={() => void handleStartUpdate()}
                  >
                    <Download aria-hidden />
                    {t("systemUpdate.updateNow", { version: info.latestVersion })}
                  </Button>
                  {releaseUrl && (
                    <Button asChild variant="outline" size="sm">
                      <a href={releaseUrl} target="_blank" rel="noreferrer noopener">
                        <ExternalLink aria-hidden />
                        {t("systemUpdate.viewOnGithub")}
                      </a>
                    </Button>
                  )}
                </div>
              }
            >
              <div className="space-y-0.5">
                <div data-slot="notice-title" className="font-medium">
                  {t("systemUpdate.updateAvailableTitle", { version: info.latestVersion })}
                </div>
                <div data-slot="notice-detail" className="text-xs opacity-90">
                  {t("systemUpdate.updateAvailableDesc")}
                </div>
              </div>
            </Notice>
          ) : !info.updateSupported ? (
            <Notice
              tone={info.hasUpdate ? "warning" : "neutral"}
              className={STATUS_SLOT_CLASS}
              icon={<Server className="size-4" aria-hidden />}
              actions={
                releaseUrl ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={releaseUrl} target="_blank" rel="noreferrer noopener">
                      <ExternalLink aria-hidden />
                      {t("systemUpdate.viewOnGithub")}
                    </a>
                  </Button>
                ) : undefined
              }
            >
              <div className="space-y-0.5">
                <div data-slot="notice-title" className="font-medium">
                  {info.hasUpdate
                    ? t("systemUpdate.updateAvailableTitle", { version: info.latestVersion })
                    : t("systemUpdate.unsupportedTitle")}
                </div>
                <div data-slot="notice-detail" className="text-xs opacity-90">
                  {unsupportedReasonText ||
                    (info.deployment === "container"
                      ? t("systemUpdate.manualDockerHint")
                      : t("systemUpdate.manualNativeHint"))}
                </div>
              </div>
            </Notice>
          ) : info.checkSucceeded ? (
            <Notice
              tone="success"
              className={STATUS_SLOT_CLASS}
              icon={<Check className="size-4" aria-hidden />}
              actions={
                releaseUrl ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={releaseUrl} target="_blank" rel="noreferrer noopener">
                      <ExternalLink aria-hidden />
                      {t("systemUpdate.viewOnGithub")}
                    </a>
                  </Button>
                ) : undefined
              }
            >
              <div className="space-y-0.5">
                <div data-slot="notice-title" className="font-medium">
                  {t("systemUpdate.upToDate")}
                </div>
                {info.lastCheckedAt && (
                  <div data-slot="notice-detail" className="text-xs opacity-90">
                    {t("systemUpdate.lastChecked", { time: when(info.lastCheckedAt, language) })}
                  </div>
                )}
              </div>
            </Notice>
          ) : null
        ) : null}

        {!restarting &&
          !running &&
          !restartPending &&
          operation?.status === "succeeded" &&
          operation.stage === "completed" && (
            <Notice tone="success">
              <div className="text-xs font-medium">{stageLabel(operation, t)}</div>
            </Notice>
          )}

        {!restarting && !running && !restartPending && info?.hasUpdate && releaseSummary && (
          <div className={cn("transition-opacity", isChecking && "opacity-60")}>
            <Disclosure variant="inset" title={t("systemUpdate.releaseNotes")}>
              <ScrollArea viewportClassName="max-h-40 px-1">
                <div className="whitespace-pre-wrap wrap-anywhere text-xs leading-relaxed text-muted-foreground">
                  {releaseSummary}
                </div>
              </ScrollArea>
            </Disclosure>
          </div>
        )}

        {rollbacks.length > 0 && (
          <Disclosure
            variant="inset"
            title={
              <span className="inline-flex items-center gap-1.5">
                <History className="size-3.5 text-muted-foreground" aria-hidden />
                {t("systemUpdate.rollbackSection", { count: rollbacks.length })}
              </span>
            }
          >
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{t("systemUpdate.rollbackHint")}</p>
              <InsetList
                aria-label={t("systemUpdate.rollbackSection", { count: rollbacks.length })}
              >
                {rollbacks.map((item) => {
                  const compatibility =
                    item.schemaCompatibility ??
                    (item.schemaCompatible === false
                      ? "incompatible"
                      : item.schemaCompatible === true
                        ? "compatible"
                        : "unknown");
                  const incompatible = compatibility === "incompatible";
                  const unknownCompat = compatibility === "unknown";
                  const rollbackBlocked = incompatible || unknownCompat;
                  return (
                    <InsetListItem key={`${item.source}:${item.version}`}>
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-medium text-foreground">
                            {item.version}
                          </span>
                          <Tag tone={item.source === "image" ? "primary" : "muted"}>
                            {item.source === "image"
                              ? t("systemUpdate.rollbackSourceImage")
                              : t("systemUpdate.rollbackSourceBackup")}
                          </Tag>
                          {incompatible && (
                            <Tag tone="warning">{t("systemUpdate.rollbackSchemaIncompatible")}</Tag>
                          )}
                          {unknownCompat && (
                            <Tag tone="warning">{t("systemUpdate.rollbackSchemaUnknown")}</Tag>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                          {item.createdAt && <span>{when(item.createdAt, language)}</span>}
                          {item.sizeBytes != null && item.sizeBytes > 0 && (
                            <span className="font-mono">{bytes(item.sizeBytes)}</span>
                          )}
                          {item.sha256 && (
                            <span className="font-mono">SHA-256: {item.sha256.slice(0, 12)}</span>
                          )}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={!rollbackAllowed || rollbackBlocked}
                        onClick={() => void handleRollback(item.version)}
                      >
                        <RotateCcw aria-hidden />
                        {t("systemUpdate.rollbackAction")}
                      </Button>
                    </InsetListItem>
                  );
                })}
              </InsetList>
            </div>
          </Disclosure>
        )}
      </div>
    </ModalDialog>
  );
}
