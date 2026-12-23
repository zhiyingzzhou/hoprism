import type { useConfirmation } from "@/components/Confirmation";
import { api, type Backend, type Models, qc, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { getCurrentLanguage, type Language, tr } from "../i18n/messages.ts";

export function tunRoutingHint() {
  return tr("app.tun.routingHint");
}

const tunStatusPrefix = (backend: Backend) => sourceQueryKey("tun", backend, "status");

// The server localizes the status message using the request's Accept-Language.
export function tunStatusKey(backend: Backend, language: Language) {
  return [...tunStatusPrefix(backend), language];
}

export async function refreshTunStatus(
  backend: Backend,
  observed?: { language: Language; status: Models["TunStatus"] },
) {
  const queryKey = tunStatusPrefix(backend);
  await qc.cancelQueries({ queryKey });
  qc.removeQueries({ queryKey, type: "inactive" });
  if (observed?.language === getCurrentLanguage()) {
    qc.setQueriesData(
      { queryKey: tunStatusKey(backend, observed.language), exact: true },
      observed.status,
    );
  } else {
    await qc.invalidateQueries({ queryKey });
  }
}

export function readTunStatus(backend: Backend, signal?: AbortSignal) {
  return value(api.GET("/backends/{backend}/tun", { ...sourceRequest(backend), signal }));
}

export function canToggleTun(state?: Models["TunStatus"]) {
  return Boolean(state && state.availability !== "blocked" && state.availability !== "unsupported");
}

export function confirmTunToggle(
  ask: ReturnType<typeof useConfirmation>,
  enable: boolean,
  signal?: AbortSignal,
) {
  return ask(tr(enable ? "app.tun.confirmEnable" : "app.tun.confirmDisable"), signal);
}

export async function setTunEnabled(backend: Backend, enable: boolean, signal?: AbortSignal) {
  const language = getCurrentLanguage();
  try {
    const status = await value(
      api.PUT("/backends/{backend}/tun", { ...sourceRequest(backend), signal, body: { enable } }),
    );
    await refreshTunStatus(backend, { language, status });
    void qc.invalidateQueries({ queryKey: sourceQueryKey("core", backend, "config") });
  } catch (error) {
    void refreshTunStatus(backend);
    throw error;
  }
}
