import { hasTranslation, type TranslationKey } from "../../i18n/messages.ts";

import type { Models } from "../../lib/api.ts";
export type SystemUpdateOperationLike = Models["SystemUpdateOperation"];
export type SystemUpdateInfoLike = Models["SystemUpdateInfo"];

export function isOperationRunning(op?: SystemUpdateOperationLike | null): boolean {
  return op?.status === "running";
}

export function isRestartPending(op?: SystemUpdateOperationLike | null): boolean {
  return op?.status === "succeeded" && op.stage === "restart-pending" && op.needsRestart;
}

export function canStartUpdate(
  info?: SystemUpdateInfoLike | null,
  op?: SystemUpdateOperationLike | null,
): boolean {
  if (!info?.updateSupported) return false;
  if (isOperationRunning(op) || isRestartPending(op)) return false;
  const retryableFailure =
    op?.status === "failed" &&
    op.action === "update" &&
    op.error?.code !== "SYSTEM_UPDATE_NO_UPDATE";
  return Boolean(info.hasUpdate || retryableFailure);
}

export function canStartRollback(
  info?: Pick<SystemUpdateInfoLike, "updateSupported"> | null,
  op?: SystemUpdateOperationLike | null,
  rollbackCount = 0,
): boolean {
  if (!info?.updateSupported || rollbackCount <= 0) return false;
  return !isOperationRunning(op);
}

export function stageProgressPercent(op?: SystemUpdateOperationLike | null): number {
  if (!op) return 0;
  if (op.status === "succeeded") return 100;
  switch (op.stage) {
    case "checking":
      return 12;
    case "downloading": {
      if (op.progress && op.progress.percent > 0) {
        return Math.min(82, Math.max(18, Math.round(18 + op.progress.percent * 0.64)));
      }
      return 24;
    }
    case "verifying":
      return 88;
    case "installing":
      return 95;
    case "restart-pending":
    case "completed":
      return 100;
    default:
      return 10;
  }
}

export function formatReleaseSummary(body?: string | null, maxLength = 2000): string {
  const trimmed = body?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength).trimEnd()}…`;
}

export function shouldEnterRestartRecovery(error: unknown): boolean {
  return !(
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status >= 400
  );
}

async function runWithin<Result>(
  task: (signal: AbortSignal) => Promise<Result>,
  parent: AbortSignal | undefined,
  timeoutMs: number,
): Promise<Result> {
  parent?.throwIfAborted();
  if (timeoutMs <= 0) throw new DOMException("Deadline reached", "TimeoutError");
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  try {
    return await Promise.race([aborted, task(signal)]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", cancel);
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function waitForHealthyRestart(options: {
  submitRestart?: (signal: AbortSignal) => Promise<unknown>;
  onUnconfirmed?: () => void;
  onCountdown?: (seconds: number) => void;
  countdownSeconds?: number;
  submitTimeoutMs?: number;
  fetchHealth: (signal?: AbortSignal) => Promise<boolean>;
  fetchInfo?: (signal?: AbortSignal) => Promise<{ version?: string } | null>;
  expectedVersion?: string;
  onTimeout?: () => void;
  updateServiceWorker?: (signal: AbortSignal) => Promise<void>;
  reload: () => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  maxAttempts?: number;
  intervalMs?: number;
  probeTimeoutMs?: number;
  totalTimeoutMs?: number;
  now?: () => number;
}): Promise<boolean> {
  const {
    submitRestart,
    onUnconfirmed,
    onCountdown,
    countdownSeconds = 0,
    submitTimeoutMs = 5000,
    fetchHealth,
    fetchInfo,
    expectedVersion,
    onTimeout,
    updateServiceWorker,
    reload,
    signal,
    sleep = delay,
    maxAttempts = 12,
    intervalMs = 1000,
    probeTimeoutMs = 3000,
    totalTimeoutMs = 30_000,
    now = () => performance.now(),
  } = options;

  const started = now();
  const deadline = started + totalTimeoutMs;
  const budget = (limit: number) => Math.min(limit, deadline - now());
  if (signal?.aborted) return false;
  if (submitRestart) {
    try {
      await runWithin(submitRestart, signal, budget(submitTimeoutMs));
    } catch (error) {
      if (signal?.aborted) return false;
      if (!shouldEnterRestartRecovery(error)) throw error;
      onUnconfirmed?.();
    }
  }

  const probeAt = Math.min(deadline, started + countdownSeconds * 1000);
  for (let remaining = probeAt - now(); remaining > 0; remaining = probeAt - now()) {
    if (signal?.aborted) return false;
    onCountdown?.(Math.ceil(remaining / 1000));
    await sleep(Math.min(1000, remaining), signal);
  }
  if (signal?.aborted) return false;
  onCountdown?.(0);

  for (let attempt = 0; attempt < maxAttempts && now() < deadline; attempt += 1) {
    if (signal?.aborted) return false;
    const healthy = await runWithin(fetchHealth, signal, budget(probeTimeoutMs)).catch(() => false);
    if (signal?.aborted) return false;
    let ready = healthy;
    if (healthy && expectedVersion) {
      const info = fetchInfo
        ? await runWithin(fetchInfo, signal, budget(probeTimeoutMs)).catch(() => null)
        : null;
      ready = info?.version === expectedVersion;
    }
    if (signal?.aborted) return false;
    if (ready && now() < deadline) {
      if (updateServiceWorker) {
        await runWithin(updateServiceWorker, signal, budget(3000)).catch(() => {});
      }
      if (signal?.aborted) return false;
      reload();
      return true;
    }

    const sleepMs = budget(intervalMs);
    if (attempt < maxAttempts - 1 && sleepMs > 0) {
      await sleep(sleepMs, signal);
    }
  }
  if (signal?.aborted) return false;
  onTimeout?.();
  return false;
}

export function localizedCodeMessage(
  code: string | undefined,
  params: Record<string, string> | undefined,
  zhText: string | undefined,
  enText: string | undefined,
  language: string,
  translateFn: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string | undefined {
  if (code) {
    const key = `systemUpdate.code.${code}`;
    if (hasTranslation(key)) {
      return translateFn(key, params);
    }
  }
  const fallback = language === "en-US" ? enText || zhText : zhText || enText;
  if (!fallback) return undefined;
  if (!params) return fallback;
  let rendered = fallback;
  for (const [k, v] of Object.entries(params)) {
    rendered = rendered.replaceAll(`{${k}}`, String(v));
  }
  return rendered;
}
