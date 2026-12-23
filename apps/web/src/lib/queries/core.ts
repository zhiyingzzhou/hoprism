import { isCancelledError, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../i18n/messages.ts";
import { api, type Backend, type Models, preserveProtoStructuralSharing, qc, value } from "../api";
import {
  currentSource,
  rejectSource,
  sourceHeaders,
  sourceQueryKey,
  sourceRequest,
} from "../backend-sources";
import { validCoreResponse } from "../core-response";
import { noteExitIpFetchStart } from "../exit-ip-state";
import { exitRouteSignature, patchAffectsExitIp } from "../exit-route";
import { matchesProxyMode, type ProxyModeConfig } from "../proxy-mode";
import { type StreamTopic, subscribeStream } from "../stream";
import { useApp } from "./context";

export type Connection = Models["Connection"];
export type Snapshot = Models["Snapshot"];
export type ProxyNode = Models["ProxyNode"];
export type Provider = Models["Provider"];

export class ProxyModeCleanupWarning extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "ProxyModeCleanupWarning";
  }
}

export class RuntimeReadbackMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeReadbackMismatchError";
  }
}

export function probeBackend(
  controller?: Backend,
  draft?: Models["BackendInput"],
  signal?: AbortSignal,
) {
  return value(
    api.POST("/backends/probe", {
      params: {
        query: { id: controller?.id },
        header: controller ? sourceHeaders(controller) : undefined,
      },
      body: draft,
      signal,
    }),
  );
}

export type CoreOp = Models["CoreRequest"]["op"];
export type CoreOpMap = {
  config: Record<string, unknown> & ProxyModeConfig;
  proxies: { proxies: Record<string, ProxyNode> };
  providers: { providers: Record<string, Provider> };
  ruleProviders: { providers: Record<string, Provider> };
  rules: { rules: unknown[] };
  connections: Snapshot;
  version: { version?: string; meta?: boolean };
  capabilities: Record<string, unknown>;
  delay: { delay?: number };
  providerDelay: { delay?: number };
  groupDelay: Record<string, number>;
  patch: Models["ProxyModePatchResult"];
  dns: { Answer?: { type?: number; data?: string }[] };
  upgradeCore: Record<string, unknown>;
  restart: Record<string, unknown>;
  select: undefined;
  close: undefined;
  closeAll: undefined;
  closeBatch: { closed?: string[]; failed?: Record<string, string> };
  rulesSummary: Models["RulesSummary"];
  flushDNS: undefined;
  flushFakeIP: undefined;
  disableRules: undefined;
  block: undefined;
  closeFiltered: Record<string, unknown>;
  createNode: Record<string, unknown>;
  createProvider: Record<string, unknown>;
  createSource: Record<string, unknown>;
  datapath: Record<string, unknown>;
  deleteDNS: Record<string, unknown>;
  deleteDNSName: Record<string, unknown>;
  deleteNode: Record<string, unknown>;
  deleteProvider: Record<string, unknown>;
  dnsCache: Record<string, unknown>;
  dnsLog: Record<string, unknown>;
  dnsRules: Record<string, unknown>;
  flow: Record<string, unknown>;
  flows: Record<string, unknown>;
  flushWeights: undefined;
  geo: Record<string, unknown>;
  group: Record<string, unknown>;
  groups: Record<string, unknown>;
  memory: Record<string, unknown>;
  memoryHistory: Record<string, unknown>;
  node: Record<string, unknown>;
  nodes: Record<string, unknown>;
  outbounds: Record<string, unknown>;
  patchGroup: Record<string, unknown>;
  patchRuntime: Record<string, unknown>;
  probe: Record<string, unknown>;
  provider: Record<string, unknown>;
  refreshProvider: Record<string, unknown>;
  refreshRuleProvider: undefined;
  reload: Record<string, unknown>;
  resume: Record<string, unknown>;
  runtime: Record<string, unknown>;
  runtimeSettings: Record<string, unknown>;
  saveSource: Record<string, unknown>;
  source: Record<string, unknown>;
  stats: Record<string, unknown>;
  suspend: Record<string, unknown>;
  testProvider: undefined;
  toggleRule: undefined;
  trace: Record<string, unknown>;
  trafficHistory: Record<string, unknown>;
  unfix: undefined;
  updateGeo: Record<string, unknown>;
  upgradeUI: undefined;
  validate: Record<string, unknown>;
  weights: Record<string, unknown>;
};

export type CoreOpResult<K extends CoreOp> = CoreOpMap[K];

export async function core<T = undefined, K extends CoreOp = CoreOp>(
  backend: Backend,
  op: K,
  fields: Omit<Models["CoreRequest"], "op"> = {},
  signal?: AbortSignal,
): Promise<[T] extends [undefined] ? CoreOpResult<K> : T> {
  const result: unknown = await value(
    api.POST("/backends/{backend}/core", {
      ...sourceRequest(backend),
      body: { op, ...fields },
      signal,
    }),
  );
  if (!validCoreResponse(backend.kind, op, result)) throw Error(tr("app.core.invalidResponse"));
  return result as [T] extends [undefined] ? CoreOpResult<K> : T;
}

export function refreshRuntime(backend: Backend, op: "config" | "proxies") {
  return Promise.all([
    qc.invalidateQueries({ queryKey: sourceQueryKey("core", backend, op) }),
    qc.invalidateQueries({ queryKey: sourceQueryKey("state", backend) }),
  ]);
}

export function useExitIp(backend: Backend) {
  return useQuery<Models["IpInfo"]>({
    queryKey: sourceQueryKey("ip-info", backend),
    queryFn: async ({ signal }) => {
      const routeAtStart = cachedExitRouteSignature(backend);
      noteExitIpFetchStart(backend, routeAtStart);
      return value(
        api.GET("/backends/{backend}/ip-info", {
          ...sourceRequest(backend),
          signal,
        }),
      );
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: 0,
  });
}

export function cachedExitRouteSignature(backend: Backend): string | null {
  const config = qc.getQueryData<ProxyModeConfig>(sourceQueryKey("core", backend, "config"));
  const proxies = qc.getQueryData<{ proxies?: Record<string, ProxyNode> }>(
    sourceQueryKey("core", backend, "proxies"),
  )?.proxies;
  return exitRouteSignature(config, proxies);
}

export function invalidateExitIp(backend: Backend) {
  return qc.invalidateQueries({ queryKey: sourceQueryKey("ip-info", backend) });
}

export function supportsRuntimeConfig(backend: Pick<Backend, "kind">) {
  return supportsRuntimeSettings(backend) || backend.kind === "refind" || backend.kind === "honk";
}

export function supportsRuntimeSettings(backend: Pick<Backend, "kind">) {
  return backend.kind === "mihomo" || backend.kind === "smart";
}

export async function patchRuntimeConfig(
  backend: Backend,
  body: Record<string, unknown>,
  requestSignal?: AbortSignal,
) {
  const result = await core<Models["ProxyModePatchResult"]>(
    backend,
    "patch",
    { body },
    requestSignal,
  ).catch((error: unknown) => {
    if (typeof body.sniffing === "boolean") void refreshRuntime(backend, "config");
    throw error;
  });
  requestSignal?.throwIfAborted();
  const modeResult = typeof body.mode === "string" ? result : undefined;
  const queryKey = sourceQueryKey("core", backend, "config");
  await qc.cancelQueries({ queryKey });
  let observed: Record<string, unknown> & ProxyModeConfig;
  try {
    if (modeResult?.config) {
      observed = modeResult.config;
      if (currentSource(backend.id, backend.sourceVersion)) qc.setQueryData(queryKey, observed);
    } else {
      observed = await qc.fetchQuery({
        queryKey,
        staleTime: 0,
        queryFn: ({ signal }) =>
          core<Record<string, unknown>>(
            backend,
            "config",
            {},
            requestSignal ? AbortSignal.any([signal, requestSignal]) : signal,
          ),
      });
    }
  } catch (error) {
    requestSignal?.throwIfAborted();
    if (isCancelledError(error) || (error instanceof Error && error.name === "AbortError"))
      throw error;
    throw Error(tr("app.core.readbackPending"));
  } finally {
    void qc.invalidateQueries({ queryKey: sourceQueryKey("state", backend) });
    if (Object.hasOwn(body, "port") || Object.hasOwn(body, "mixed-port")) {
      void qc.invalidateQueries({ queryKey: sourceQueryKey("unlock", backend) });
    }
    if (patchAffectsExitIp(body)) {
      void invalidateExitIp(backend);
    }
  }
  const mismatched: string[] = [];
  const applied: string[] = [];
  for (const [key, expected] of Object.entries(body)) {
    const actual = key === "log-level" && observed[key] === "warn" ? "warning" : observed[key];
    const matches =
      key === "mode" && typeof expected === "string"
        ? matchesProxyMode(observed, expected)
        : actual === expected;
    if (matches) applied.push(key);
    else mismatched.push(key);
  }
  if (mismatched.length > 0) {
    const sep = tr("app.core.listSep");
    throw new RuntimeReadbackMismatchError(
      applied.length > 0
        ? tr("app.core.readbackMismatchApplied", {
            mismatched: mismatched.join(sep),
            applied: applied.join(sep),
          })
        : tr("app.core.readbackMismatch", { mismatched: mismatched.join(sep) }),
    );
  }
  if (modeResult?.connectionCleanupFailed)
    throw new ProxyModeCleanupWarning(tr("app.core.modeCleanupWarning"));
}

export function useCore<T = undefined, K extends CoreOp = CoreOp>(
  op: K,
  interval = false as false | number,
  enabled = true,
) {
  const { backend } = useApp();
  return useQuery({
    queryKey: sourceQueryKey("core", backend, op),
    queryFn: ({ signal }) => core<T, K>(backend, op, {}, signal),
    structuralSharing: op === "proxies" ? preserveProtoStructuralSharing : true,
    refetchInterval: interval,
    enabled,
  });
}

export function useStream<T, Frame = unknown>(
  { id, sourceVersion }: Backend,
  topic: StreamTopic,
  initial: T,
  reduce: (old: T, frame: Frame) => T,
  enabled = true,
  reduceBatch?: (old: T, frames: Frame[]) => T,
  params?: Record<string, string>,
  paused = false,
) {
  const [state, setState] = useState(initial),
    [status, setStatus] = useState("connecting");
  const latest = useRef(initial);
  const frozen = useRef(paused);
  const reducer = useRef(reduce);
  const batching = useRef(reduceBatch);
  const initialRef = useRef(initial);
  useLayoutEffect(() => {
    reducer.current = reduce;
    batching.current = reduceBatch;
  });
  useEffect(() => {
    frozen.current = paused;
    if (!paused) setState(latest.current);
  }, [paused]);
  const serializedParams = params
    ? JSON.stringify(Object.entries(params).sort(([a], [b]) => a.localeCompare(b)))
    : "";
  useEffect(() => {
    latest.current = initialRef.current;
    setState(initialRef.current);
    if (!enabled) {
      setStatus("connecting");
      return;
    }
    if (!currentSource(id, sourceVersion)) {
      setStatus("offline");
      return;
    }
    setStatus("connecting");
    const stableParams = serializedParams
      ? (Object.fromEntries(JSON.parse(serializedParams)) as Record<string, string>)
      : undefined;
    return subscribeStream(
      id,
      sourceVersion,
      topic,
      () => rejectSource(id, sourceVersion),
      {
        status: setStatus,
        receive: (frames) => {
          latest.current = batching.current
            ? batching.current(latest.current, frames as Frame[])
            : (frames as Frame[]).reduce<T>(
                (previous, frame) => reducer.current(previous, frame),
                latest.current,
              );
          if (!frozen.current) setState(latest.current);
        },
      },
      stableParams,
    );
  }, [id, sourceVersion, topic, enabled, serializedParams]);
  const updateState = useCallback((update: React.SetStateAction<T>) => {
    if (frozen.current) {
      setState((current) =>
        typeof update === "function" ? (update as (c: T) => T)(current) : update,
      );
      return;
    }
    latest.current =
      typeof update === "function" ? (update as (current: T) => T)(latest.current) : update;
    setState(latest.current);
  }, []);
  return {
    state,
    status: enabled ? status : "disabled",
    setState: updateState,
  };
}
