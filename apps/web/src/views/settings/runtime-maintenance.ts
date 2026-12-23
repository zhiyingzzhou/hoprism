import { tr } from "@/i18n/messages";
import { ApiError, type Backend, qc } from "@/lib/api";
import { currentSource, sourceQueryKey } from "@/lib/backend-sources";
import { core, invalidateExitIp } from "@/lib/queries/core";
import {
  buildUpgradeQuery,
  isTransientCoreDisconnect,
  type UpgradePhase,
} from "./core-upgrade-helpers";

type CoreVersion = { version?: string };
type UpgradeReply = CoreVersion & { status?: string };

export type UpgradeResult = {
  updated: boolean;
  status: "upgraded" | "reinstalled" | "up-to-date";
  version: string;
  previousVersion: string;
};

function isRetryablePollError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (error instanceof ApiError) {
    return (error.status ?? 0) >= 500 || error.controller?.reason === "unreachable";
  }
  return false;
}

async function commitRuntimeSnapshot(backend: Backend, version: CoreVersion, config: unknown) {
  const versionKey = sourceQueryKey("core", backend, "version");
  const configKey = sourceQueryKey("core", backend, "config");
  await Promise.all([versionKey, configKey].map((queryKey) => qc.cancelQueries({ queryKey })));
  if (!currentSource(backend.id, backend.sourceVersion)) {
    throw Error(tr("cfg.runtimeSourceChanged"));
  }
  qc.setQueryData(versionKey, version);
  qc.setQueryData(configKey, config);
  void qc.invalidateQueries({
    queryKey: sourceQueryKey("core", backend),
    predicate: ({ queryKey }) => queryKey[3] !== "version" && queryKey[3] !== "config",
  });
  void qc.invalidateQueries({ queryKey: sourceQueryKey("state", backend) });
  void qc.invalidateQueries({ queryKey: sourceQueryKey("profiles", backend) });
  void qc.invalidateQueries({ queryKey: sourceQueryKey("revisions", backend) });
  void invalidateExitIp(backend);
}

function operationSignal(timeout: number, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

export async function upgradeRuntime(
  backend: Backend,
  channel: string,
  options?: { signal?: AbortSignal; force?: boolean; onPhase?: (phase: UpgradePhase) => void },
): Promise<UpgradeResult> {
  options?.onPhase?.("checking");
  const before = await core<CoreVersion>(backend, "version", {}, options?.signal);
  if (!before.version) throw Error(tr("cfg.coreVersionReadFailed"));

  const query = buildUpgradeQuery(channel, options?.force);
  options?.onPhase?.("upgrading");

  let reply: UpgradeReply | undefined;
  let droppedError: unknown;
  try {
    reply = await core<UpgradeReply>(
      backend,
      "upgradeCore",
      Object.keys(query).length ? { query } : {},
      options?.signal,
    );
  } catch (error) {
    if (!isTransientCoreDisconnect(error)) throw error;
    droppedError = error;
  }

  if (reply?.status === "up-to-date") {
    return {
      updated: false,
      status: "up-to-date",
      version: reply.version ?? before.version,
      previousVersion: before.version,
    };
  }

  options?.onPhase?.("restarting");
  const signal = operationSignal(45_000, options?.signal);
  const startedAt = Date.now();
  let sawInterruption = Boolean(droppedError);

  while (!signal.aborted) {
    await abortableDelay(400, signal);
    if (signal.aborted) break;
    let version: CoreVersion;
    let config: unknown;
    try {
      version = await core<CoreVersion>(backend, "version", {}, signal);
      if (!version.version) continue;
      const versionChanged = version.version !== before.version;
      const forceReady =
        !droppedError &&
        options?.force === true &&
        (versionChanged || sawInterruption || Date.now() - startedAt >= 1200);
      if (!versionChanged && !forceReady) continue;
      config = await core(backend, "config", {}, signal);
    } catch (error) {
      if (signal.aborted) break;
      if (isRetryablePollError(error)) {
        sawInterruption = true;
        continue;
      }
      throw error;
    }

    signal.throwIfAborted();
    await commitRuntimeSnapshot(backend, version, config);
    const resolvedVersion = version.version as string;
    const status = resolvedVersion === before.version ? "reinstalled" : "upgraded";
    return {
      updated: true,
      status,
      version: resolvedVersion,
      previousVersion: before.version,
    };
  }

  options?.signal?.throwIfAborted();
  if (droppedError) throw droppedError;
  throw Error(tr("cfg.coreUpgradeTimeout"));
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function restartRuntime(
  backend: Backend,
  options?: { signal?: AbortSignal; onPhase?: (phase: "restarting" | "verifying") => void },
): Promise<{ version?: string }> {
  options?.onPhase?.("restarting");
  try {
    await core(backend, "restart", {}, options?.signal);
  } catch (error) {
    if (!isTransientCoreDisconnect(error)) throw error;
  }

  options?.onPhase?.("verifying");
  const signal = operationSignal(30_000, options?.signal);
  while (!signal.aborted) {
    await abortableDelay(400, signal);
    if (signal.aborted) break;
    let version: CoreVersion;
    let config: unknown;
    try {
      version = await core<CoreVersion>(backend, "version", {}, signal);
      config = await core(backend, "config", {}, signal);
    } catch (error) {
      if (signal.aborted) break;
      if (isRetryablePollError(error)) continue;
      throw error;
    }

    signal.throwIfAborted();
    await commitRuntimeSnapshot(backend, version, config);
    return { version: version.version };
  }

  options?.signal?.throwIfAborted();
  throw Error(tr("cfg.coreRestartTimeout"));
}
