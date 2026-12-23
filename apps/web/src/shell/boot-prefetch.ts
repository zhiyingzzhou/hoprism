import { api, qc } from "@/lib/api";

let started = false;

export function prefetchBootstrap(): void {
  if (started || typeof window === "undefined") return;
  started = true;

  // Kick off the active route chunk in parallel with bootstrap API handshake.
  if (document.documentElement.dataset.bootSurface === "workspace") {
    const path = window.location.pathname;
    if (path === "/" || path === "") void import("../views/Overview");
    else if (path.startsWith("/proxies")) void import("../views/Proxies");
    else if (path.startsWith("/rules")) void import("../views/Rules");
    else if (path.startsWith("/connections")) void import("../views/connections/Connections");
    else if (path.startsWith("/logs")) void import("../views/Logs");
    else if (path.startsWith("/profile")) void import("../views/Profiles");
    else if (path.startsWith("/unlock")) void import("../views/Unlock");
    else if (path.startsWith("/settings")) void import("../views/Settings");
  }

  // Collapse auth/session + settings + backends serial waterfall into 1 RTT.
  void api
    .GET("/bootstrap")
    .then(({ data, response }) => {
      if (!response.ok || !data?.session) return;
      if (!qc.getQueryData(["auth-session"])) {
        qc.setQueryData(["auth-session"], data.session);
      }
      if (data.session.authenticated) {
        if (data.preferences && !qc.getQueryData(["settings"])) {
          qc.setQueryData(["settings"], data.preferences);
        }
        if (data.backends && !qc.getQueryData(["backends"])) {
          qc.setQueryData(["backends"], data.backends);
        }
      }
    })
    .catch(() => {
      // Fall back transparently to individual queries.
    });
}
