import { Check, Copy, LoaderCircle, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ModalDialog } from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { currentSource, rejectSource } from "@/lib/backend-sources";
import { copyText } from "@/lib/clipboard";
import { formatClock } from "@/lib/format";
import { useApp } from "@/lib/queries/context";
import { useCore } from "@/lib/queries/core";
import { subscribeStream } from "@/lib/stream";
import { useMountedRef } from "@/lib/useRequestController";
import { cn } from "@/lib/utils";
import { LogLevelTag } from "@/views/logs/LogLevelTag";
import {
  type CoreLogEntry,
  detectCoreTrack,
  filterCoreLogs,
  formatCoreLogsForCopy,
  isVerboseCoreLog,
  type UpgradeChannel,
  type UpgradePhase,
} from "./core-upgrade-helpers";
import { restartRuntime, upgradeRuntime } from "./runtime-maintenance";

const MAX_OPERATION_LOGS = 60;

function phaseMessage(
  busy: "upgrading" | "restarting" | null,
  phase: UpgradePhase | "verifying" | null,
  t: ReturnType<typeof useI18n>["t"],
): string | null {
  if (!busy) return null;
  if (busy === "restarting") {
    return phase === "verifying" ? t("cfg.corePhaseVerifying") : t("cfg.corePhaseSendingRestart");
  }
  switch (phase) {
    case "checking":
      return t("cfg.corePhaseChecking");
    case "upgrading":
      return t("cfg.corePhaseUpgrading");
    case "restarting":
      return t("cfg.corePhaseVerifying");
    default:
      return t("cfg.corePhaseProcessing");
  }
}

export default function ClashCoreDialog({ close }: { close: () => void }) {
  const { t } = useI18n();
  const mounted = useMountedRef();
  const operation = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  useEffect(() => () => operation.current?.abort(), []);
  const variants: ReadonlyArray<{
    channel: Exclude<UpgradeChannel, "auto">;
    title: string;
    subtitle: string;
    badge: string;
    track: "release" | "alpha";
  }> = [
    {
      channel: "release",
      title: "Mihomo",
      subtitle: t("cfg.clashCoreChannelReleaseDesc"),
      badge: t("cfg.coreBadgeRelease"),
      track: "release",
    },
    {
      channel: "alpha",
      title: "Mihomo Alpha",
      subtitle: t("cfg.clashCoreChannelAlphaDesc"),
      badge: t("cfg.coreBadgeAlpha"),
      track: "alpha",
    },
  ];
  const ask = useConfirmation();
  const { backend, notice } = useApp();
  const version = useCore<{ version?: string }>("version");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState<"upgrading" | "restarting" | null>(null);
  const [phase, setPhase] = useState<UpgradePhase | "verifying" | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [operationLogs, setOperationLogs] = useState<CoreLogEntry[]>([]);
  const [showDebugLogs, setShowDebugLogs] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const capturingRef = useRef(false);
  const stopCaptureTimerRef = useRef<number | undefined>(undefined);
  const copyResetTimerRef = useRef<number | undefined>(undefined);
  const logViewportRef = useRef<HTMLDivElement>(null);
  const nextLogIdRef = useRef(0);

  useEffect(() => {
    return () => {
      window.clearTimeout(stopCaptureTimerRef.current);
      stopCaptureTimerRef.current = undefined;
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = undefined;
      capturingRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!capturing || !currentSource(backend.id, backend.sourceVersion)) return;
    const unsubscribe = subscribeStream(
      backend.id,
      backend.sourceVersion,
      "logs",
      () => rejectSource(backend.id, backend.sourceVersion),
      {
        status: () => {},
        receive: (frames) => {
          if (!capturingRef.current) return;
          const fallbackTime = formatClock(new Date());
          const entries: CoreLogEntry[] = [];
          for (const raw of frames) {
            if (typeof raw !== "object" || raw === null) continue;
            const frame = raw as { time?: unknown; type?: unknown; payload?: unknown };
            const payload = typeof frame.payload === "string" ? frame.payload.trim() : "";
            if (!payload) continue;
            entries.push({
              id: ++nextLogIdRef.current,
              time:
                typeof frame.time === "string" && frame.time.trim()
                  ? frame.time.trim()
                  : fallbackTime,
              type: typeof frame.type === "string" && frame.type ? frame.type : "info",
              payload,
            });
          }
          if (!entries.length) return;
          setOperationLogs((prev) => prev.concat(entries).slice(-MAX_OPERATION_LOGS));
        },
      },
      { replay: "false" },
    );
    return unsubscribe;
  }, [capturing, backend.id, backend.sourceVersion]);

  const debugLogCount = operationLogs.filter((entry) => isVerboseCoreLog(entry.type)).length;
  const visibleLogs = useMemo(
    () => filterCoreLogs(operationLogs, showDebugLogs),
    [operationLogs, showDebugLogs],
  );

  useEffect(() => {
    if (!visibleLogs.length) return;
    const viewport = logViewportRef.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [visibleLogs]);

  function beginLogCapture() {
    window.clearTimeout(stopCaptureTimerRef.current);
    stopCaptureTimerRef.current = undefined;
    window.clearTimeout(copyResetTimerRef.current);
    copyResetTimerRef.current = undefined;
    setOperationLogs([]);
    setShowDebugLogs(false);
    setCopiedLogs(false);
    capturingRef.current = true;
    setCapturing(true);
  }

  function endLogCapture() {
    window.clearTimeout(stopCaptureTimerRef.current);
    stopCaptureTimerRef.current = window.setTimeout(() => {
      capturingRef.current = false;
      if (mounted.current) setCapturing(false);
      stopCaptureTimerRef.current = undefined;
    }, 300);
  }

  async function copyLogs() {
    if (!visibleLogs.length) return;
    try {
      await copyText(formatCoreLogsForCopy(visibleLogs));
      if (!mounted.current) return;
      setCopiedLogs(true);
      notice(t("cfg.coreLogsCopied"));
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = window.setTimeout(() => {
        if (mounted.current) setCopiedLogs(false);
        copyResetTimerRef.current = undefined;
      }, 1500);
    } catch {
      if (mounted.current) notice(t("cfg.coreLogsCopyFailed"), "error");
    }
  }

  const detected = detectCoreTrack(version.data?.version, backend.kind);
  const statusText = phaseMessage(busy, phase, t);

  async function runUpgrade(targetChannel: UpgradeChannel, label: string) {
    if (busyRef.current) return;
    const confirmed = await ask(
      force ? t("cfg.coreUpgradeConfirmForce", { label }) : t("cfg.coreUpgradeConfirm", { label }),
    );
    if (!confirmed || busyRef.current || !mounted.current) return;

    operation.current?.abort();
    busyRef.current = true;
    setError(null);
    const controller = new AbortController();
    operation.current = controller;
    beginLogCapture();
    setBusy("upgrading");
    setPhase("checking");
    try {
      const result = await upgradeRuntime(backend, targetChannel, {
        force,
        signal: controller.signal,
        onPhase: (nextPhase) => {
          if (mounted.current && operation.current === controller) setPhase(nextPhase);
        },
      });
      if (controller.signal.aborted || !mounted.current) return;
      if (result.status === "up-to-date") {
        notice(t("cfg.coreUpToDate", { version: result.version }), "info");
      } else if (result.status === "reinstalled") {
        notice(t("cfg.coreReinstalled", { version: result.version }));
      } else {
        notice(t("cfg.coreUpgraded", { version: result.version }));
      }
    } catch (err) {
      if (controller.signal.aborted || !mounted.current) return;
      const failure = err instanceof Error ? err : Error(String(err));
      setError(failure);
      notice(failure.message, "error");
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        busyRef.current = false;
        if (mounted.current) {
          if (!controller.signal.aborted) endLogCapture();
          setBusy(null);
          setPhase(null);
        }
      }
    }
  }

  async function runRestart() {
    if (busyRef.current) return;
    if (!(await ask(t("cfg.coreRestartConfirm"))) || busyRef.current || !mounted.current) return;

    operation.current?.abort();
    busyRef.current = true;
    setError(null);
    const controller = new AbortController();
    operation.current = controller;
    beginLogCapture();
    setBusy("restarting");
    setPhase("restarting");
    try {
      const result = await restartRuntime(backend, {
        signal: controller.signal,
        onPhase: (nextPhase) => {
          if (mounted.current && operation.current === controller) setPhase(nextPhase);
        },
      });
      if (controller.signal.aborted || !mounted.current) return;
      notice(
        result.version
          ? t("cfg.coreRestartedVersion", { version: result.version })
          : t("cfg.coreRestarted"),
      );
    } catch (err) {
      if (controller.signal.aborted || !mounted.current) return;
      const failure = err instanceof Error ? err : Error(String(err));
      setError(failure);
      notice(failure.message, "error");
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        busyRef.current = false;
        if (mounted.current) {
          if (!controller.signal.aborted) endLogCapture();
          setBusy(null);
          setPhase(null);
        }
      }
    }
  }

  return (
    <ModalDialog
      open
      compact
      title={t("cfg.labelClashCore")}
      disableOk
      cancelBtn={t("common.close")}
      loading={busy !== null}
      onCancel={() => !busy && close()}
      onClose={() => !busy && close()}
      titleActions={
        <>
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || version.isLoading}
            onClick={() => void runUpgrade("auto", t("cfg.coreUpgradeCurrent"))}
          >
            {busy === "upgrading" ? (
              <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
            ) : (
              <Sparkles aria-hidden />
            )}
            {t("cfg.coreUpgradeAction")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void runRestart()}
          >
            {busy === "restarting" ? (
              <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
            ) : (
              <RotateCw aria-hidden />
            )}
            {t("cfg.coreRestartAction")}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="surface-inset flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">{t("systemUpdate.currentVersion")}</div>
            <div className="truncate font-mono text-sm font-medium">
              {version.isLoading ? (
                <SkeletonBlock className="mt-1 h-4 w-24" />
              ) : (
                version.data?.version || t("cfg.coreVersionMissing")
              )}
            </div>
          </div>
          <Tag tone={detected.track === "unknown" ? "muted" : "primary"}>{detected.badge}</Tag>
        </div>

        {statusText && (
          <Notice
            as="output"
            tone="info"
            aria-live="polite"
            icon={<LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />}
          >
            {statusText}
          </Notice>
        )}

        <div className="grid gap-2">
          {backend.kind === "smart" ? (
            <div
              aria-current="true"
              className="flex items-center justify-between gap-3 rounded-2xl bg-highlight-soft/70 px-3.5 py-3 ring-1 ring-primary/30"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium">Mihomo Smart</div>
                <div className="text-xs text-muted-foreground">{t("cfg.coreSmartDesc")}</div>
              </div>
              <Tag tone="primary">Smart</Tag>
            </div>
          ) : (
            variants.map((variant) => {
              const active = detected.track === variant.track;
              return (
                <Button
                  key={variant.channel}
                  type="button"
                  variant="plain"
                  aria-current={active ? "true" : undefined}
                  disabled={busy !== null || version.isLoading}
                  onClick={() => {
                    if (active && !force) return;
                    void runUpgrade(
                      variant.channel,
                      active
                        ? t("cfg.coreReinstallTarget", {
                            title: variant.title,
                            badge: variant.badge,
                          })
                        : t("cfg.coreSwitchTarget", {
                            title: variant.title,
                            badge: variant.badge,
                          }),
                    );
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-3 text-left transition-colors",
                    active
                      ? "bg-highlight-soft/70 ring-1 ring-primary/30"
                      : "surface-inset hover:bg-surface",
                  )}
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{variant.title}</span>
                    <span className="block text-xs text-muted-foreground">{variant.subtitle}</span>
                  </span>
                  <Tag tone={active ? "primary" : "muted"}>{variant.badge}</Tag>
                </Button>
              );
            })
          )}
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl px-1 py-1 text-xs">
          <Checkbox
            checked={force}
            disabled={busy !== null}
            onCheckedChange={(checked) => setForce(checked)}
            className="mt-0.5"
          />
          <span className="grid gap-0.5">
            <span className="font-medium text-foreground">{t("cfg.coreForceReinstallLabel")}</span>
            <span className="text-muted-foreground">{t("cfg.coreForceReinstallHint")}</span>
          </span>
        </label>

        <Issue error={error ?? version.error} />
        {visibleLogs.length > 0 && (
          <section className="surface-inset overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-surface/60 px-3.5 py-2">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <span>{t("cfg.coreOpLogs")}</span>
                <Tag tone="muted" className="tabular-nums">
                  {visibleLogs.length}
                </Tag>
              </div>
              <div className="flex items-center gap-1">
                {debugLogCount > 0 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-pressed={showDebugLogs}
                    onClick={() => setShowDebugLogs((prev) => !prev)}
                  >
                    {t("common.debug")} ({debugLogCount})
                  </Button>
                )}
                <Button type="button" size="xs" variant="ghost" onClick={() => void copyLogs()}>
                  {copiedLogs ? <Check aria-hidden /> : <Copy aria-hidden />}
                  {copiedLogs ? t("cfg.copied") : t("cfg.copy")}
                </Button>
              </div>
            </div>
            <ScrollArea
              className="min-w-0"
              viewportRef={logViewportRef}
              viewportClassName="max-h-52 overscroll-contain select-text"
              viewportProps={{ role: "log", "aria-label": t("cfg.coreOpLogs") }}
            >
              <div className="divide-y divide-border/60">
                {visibleLogs.map((entry) => (
                  <div
                    key={entry.id}
                    className="grid gap-1 px-3.5 py-2 transition-colors hover:bg-surface/60"
                  >
                    <div className="flex items-center gap-2">
                      <LogLevelTag level={entry.type}>{entry.type.toUpperCase()}</LogLevelTag>
                      <span className="font-mono text-2xs leading-4 text-muted-foreground tabular-nums">
                        {entry.time}
                      </span>
                    </div>
                    <div className="font-mono text-xs leading-5 wrap-anywhere text-foreground">
                      {entry.payload}
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
          </section>
        )}

        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("cfg.coreUpgradeFooterNote")}
        </p>
      </div>
    </ModalDialog>
  );
}
