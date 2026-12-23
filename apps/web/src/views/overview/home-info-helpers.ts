import { tr } from "../../i18n/messages.ts";
import { listeners, validPort } from "../settings/proxy-access.ts";

const shortListenerLabels: Partial<Record<(typeof listeners)[number]["key"], string>> = {
  port: "HTTP",
  "socks-port": "SOCKS",
  "redir-port": "Redir",
  "tproxy-port": "TProxy",
};

const builtinProxyNames = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE"]);

export function summarizeListeners(config?: Record<string, unknown>): string {
  if (!config) return "—";
  let sawListenerField = false;
  const active: string[] = [];
  for (const { key } of listeners) {
    const value = config[key];
    if (typeof value === "number") {
      sawListenerField = true;
    }
    if (validPort(value)) {
      const label =
        key === "mixed-port" ? tr("home.clash.listenerMixed") : shortListenerLabels[key];
      active.push(`${label} ${value}`);
    }
  }
  if (active.length) return active.join(" · ");
  return sawListenerField ? tr("home.clash.listenersDisabled") : "—";
}

export function summarizeProxies(proxies?: Record<string, { type?: string; all?: string[] }>): {
  groups: number;
  nodes: number;
} {
  if (!proxies) return { groups: 0, nodes: 0 };
  let groups = 0;
  let nodes = 0;
  for (const [name, item] of Object.entries(proxies)) {
    if (!item) continue;
    if (Array.isArray(item.all)) {
      if (name !== "GLOBAL") groups += 1;
      continue;
    }
    if (!builtinProxyNames.has(name)) {
      nodes += 1;
    }
  }
  return { groups, nodes };
}

export function normalizeLogLevel(
  raw?: unknown,
): { label: string; tone: "muted" | "warning" | "danger" } | null {
  if (typeof raw !== "string") return null;
  const level = raw.trim().toLowerCase();
  switch (level) {
    case "debug":
      return { label: "DEBUG", tone: "warning" };
    case "info":
      return { label: "INFO", tone: "muted" };
    case "warn":
    case "warning":
      return { label: "WARN", tone: "muted" };
    case "error":
      return { label: "ERROR", tone: "danger" };
    case "silent":
      return { label: "SILENT", tone: "muted" };
    default:
      return null;
  }
}

export function syncStatusBadge(
  managed: boolean,
  status?: string,
  revertedToBaseline = false,
): { label: string; tone: "success" | "warning" | "muted"; actionable: boolean } {
  if (!managed) return { label: tr("home.sync.runtimeManaged"), tone: "muted", actionable: false };
  switch (status) {
    case "in-sync":
      return { label: tr("home.sync.inSync"), tone: "success", actionable: false };
    case "drifted":
      return {
        label: revertedToBaseline ? tr("home.sync.revertedToBaseline") : tr("home.sync.drifted"),
        tone: "warning",
        actionable: true,
      };
    case "pending":
    case "uncertain":
      return { label: tr("home.sync.pending"), tone: "warning", actionable: true };
    default:
      return { label: tr("home.sync.neverApplied"), tone: "muted", actionable: true };
  }
}
