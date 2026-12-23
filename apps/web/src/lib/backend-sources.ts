import { useQuery } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { getCurrentLanguage, tr } from "../i18n/messages.ts";
import { ApiError, api, type Backend, type Models, qc, value } from "./api";
import { writeDeviceValue } from "./device-settings";
import { clearAllExitIpState, clearExitIpState } from "./exit-ip-state";
import { discardAllLogs, discardLogStore } from "./log-store";
import {
  revisionRequest,
  sourceHeaders,
  sourceKey,
  sourceQueryKey,
  sourceRequest,
} from "./source-identity";
import { closeAllStreams, closeSourceStreams } from "./stream";

export { revisionRequest, sourceHeaders, sourceKey, sourceQueryKey, sourceRequest };

const backendListKey = ["backends"];
export const scopedCaches = new Set([
  "core",
  "state",
  "tun",
  "unlock",
  "ip-info",
  "revisions",
  "profiles",
  "profile-settings",
  "enhancements",
  "backups",
  "dav-records",
  "metrics-history",
  "proxy-pac",
  "mixed-proxy-address",
]);

export function invalidateBackendCaches(id: string) {
  return Promise.all(
    Array.from(scopedCaches, (key) => qc.invalidateQueries({ queryKey: [key, id] })),
  );
}
const backendChangeNotice = "hoprism.backends.changed";
const rejected = new Map<string, string>();
let installation: string | null = null,
  restored = false;
const listeners = new Set<() => void>();
const watch = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function currentSource(id: string, version?: string) {
  if (!version) return true;
  if (rejected.get(id) === version) return false;
  const list = qc.getQueryData<Backend[]>(backendListKey);
  return !list || list.find((backend) => backend.id === id)?.sourceVersion === version;
}

function discard(id: string, version: string) {
  closeSourceStreams(id, version);
  discardLogStore(id, version);
  clearExitIpState(id, version);
  qc.removeQueries({
    predicate: ({ queryKey }) =>
      scopedCaches.has(String(queryKey[0])) && queryKey[1] === id && queryKey[2] === version,
  });
}

export function rejectSource(id: string, version: string | undefined) {
  if (!version || !currentSource(id, version)) return;
  rejected.set(id, version);
  discard(id, version);
  for (const listener of listeners) listener();
  void refreshBackends();
}

export function useRejectedSource(backend?: Backend) {
  return useSyncExternalStore(watch, () =>
    Boolean(backend?.sourceVersion && rejected.get(backend.id) === backend.sourceVersion),
  );
}

export function useRestoredInstallation() {
  return useSyncExternalStore(watch, () => restored);
}

function markRestored() {
  if (restored) return;
  restored = true;
  for (const listener of listeners) listener();
}

let sessionRevision = 0;
const requests = new WeakMap<Request, number>();
export function resetClientSessionState() {
  sessionRevision++;
  const session = qc.getQueryData<Models["AuthSession"]>(["auth-session"]);
  closeAllStreams();
  discardAllLogs();
  clearAllExitIpState();
  rejected.clear();
  installation = null;
  restored = false;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem("hoprism.autoSettingsUrl");
      window.localStorage.removeItem("hoprism.importedPrefs");
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const storageKey = window.localStorage.key(i);
        if (storageKey?.startsWith("hoprism.chainMode.")) toRemove.push(storageKey);
      }
      for (const storageKey of toRemove) window.localStorage.removeItem(storageKey);
    }
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
  if (session)
    qc.setQueryData(["auth-session"], {
      setupRequired: session.setupRequired,
      authenticated: false,
    });
  else void qc.invalidateQueries({ queryKey: ["auth-session"] });
  qc.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== "auth-session" });
  qc.getMutationCache().clear();
  for (const listener of listeners) listener();
}
export function checkStreamSession(retries: number) {
  if (retries < 3 || retries % 3 !== 0) return;
  const revision = sessionRevision;
  void qc
    .fetchQuery({
      queryKey: ["auth-session"],
      staleTime: 0,
      queryFn: ({ signal }) => value(api.GET("/auth/session", { signal })),
    })
    .then((session) => {
      if (revision === sessionRevision && !session.authenticated) resetClientSessionState();
    })
    .catch(() => {});
}
api.use({
  onRequest({ request, params }) {
    requests.set(request, sessionRevision);
    request.headers.set("Accept-Language", getCurrentLanguage());
    request.headers.set("X-Hoprism-Request", "1");
    if (request.method !== "GET" && installation) {
      if (restored) throw new ApiError(tr("app.sources.restoredReload"));
      request.headers.set("X-Hoprism-Generation", installation);
    }
    const id = params.path?.backend ?? params.query?.id,
      version = request.headers.get("X-Hoprism-Source");
    if (typeof id === "string" && version && !currentSource(id, version))
      throw new ApiError(tr("app.sources.changedRetry"), undefined, {
        reason: "source_changed",
      });
  },
  async onResponse({ request, params, response }) {
    if (requests.get(request) !== sessionRevision)
      throw new DOMException("Session changed", "AbortError");
    const generation = response.headers.get("X-Hoprism-Generation");
    if (generation) {
      if (!installation) installation = generation;
      else if (generation !== installation) {
        markRestored();
      }
    }
    const reqPath = new URL(request.url).pathname;
    if (
      response.status === 401 &&
      reqPath !== "/api/auth/login" &&
      reqPath !== "/api/auth/password" &&
      reqPath !== "/api/auth/setup"
    ) {
      resetClientSessionState();
      return;
    }
    if (response.status === 403) {
      const problem: Models["Problem"] | null = await response
        .clone()
        .json()
        .catch(() => null);
      if (problem?.code === "ACCESS_DENIED") {
        void qc.invalidateQueries({ queryKey: ["auth-session"] });
        void refreshBackends();
      }
      return;
    }
    if (response.status !== 409) return;
    const problem: Models["Problem"] | null = await response
      .clone()
      .json()
      .catch(() => null);
    if (problem?.code === "GENERATION_CHANGED") {
      markRestored();
      return;
    }
    const id = params.path?.backend ?? params.query?.id,
      version = request.headers.get("X-Hoprism-Source");
    if (typeof id !== "string" || !version) return;
    if (problem?.controller?.reason === "source_changed") rejectSource(id, version);
  },
});

function refreshBackends() {
  return Promise.all([
    qc.invalidateQueries({ queryKey: backendListKey, exact: true }),
    qc.invalidateQueries({ queryKey: ["fleet-overview"] }),
  ]);
}
export function backendListChanged() {
  writeDeviceValue(backendChangeNotice, `${Date.now()}-${Math.random()}`);
  return refreshBackends();
}
export function useBackendChangeEvents() {
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === backendChangeNotice) void refreshBackends();
    };
    const resumed = (event: PageTransitionEvent) => {
      if (event.persisted) void refreshBackends();
    };
    window.addEventListener("storage", changed);
    window.addEventListener("pageshow", resumed);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("pageshow", resumed);
    };
  }, []);
}

export function useBackends(enabled = true) {
  const result = useQuery({
    queryKey: backendListKey,
    enabled,
    queryFn: async ({ signal }) => {
      const list = await value(api.GET("/backends", { signal }));
      signal.throwIfAborted();
      for (const item of qc.getQueryData<Backend[]>(backendListKey) ?? []) {
        const current = list.find((next) => next.id === item.id);
        if (!current || current.sourceVersion !== item.sourceVersion)
          discard(item.id, item.sourceVersion ?? "");
      }
      return list;
    },
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    refetchInterval: 30_000,
  });
  useEffect(() => {
    if (!result.data || result.data !== qc.getQueryData(backendListKey)) return;
    let cleared = false;
    for (const [id, version] of rejected) {
      if (result.data.find((entry) => entry.id === id)?.sourceVersion !== version) {
        rejected.delete(id);
        cleared = true;
      }
    }
    if (cleared) for (const listener of listeners) listener();
  }, [result.data]);
  return result;
}
