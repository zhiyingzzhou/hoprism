import { tr } from "../../i18n/messages.ts";

export type CoreTrack = "release" | "alpha" | "smart" | "unknown";
export type UpgradeChannel = "auto" | "release" | "alpha";
export type UpgradePhase = "checking" | "upgrading" | "restarting";

export function detectCoreTrack(
  version?: string | null,
  kind?: string | null,
): { track: CoreTrack; label: string; badge: string } {
  const normalized = (version ?? "").trim();
  if (kind === "smart" || /alpha-smart/i.test(normalized)) {
    return { track: "smart", label: "Mihomo Smart", badge: "Smart" };
  }
  if (/^alpha(?:[-_.]|$)|\balpha\b/i.test(normalized)) {
    return { track: "alpha", label: "Mihomo Alpha", badge: tr("cfg.coreBadgeAlpha") };
  }
  if (normalized) {
    return { track: "release", label: "Mihomo", badge: tr("cfg.coreBadgeRelease") };
  }
  return { track: "unknown", label: "Mihomo", badge: tr("cfg.coreBadgeUnknown") };
}

export function buildUpgradeQuery(channel: string, force?: boolean): Record<string, string> {
  const query: Record<string, string> = {};
  if (channel === "release" || channel === "alpha") {
    query.channel = channel;
  }
  if (force === true) {
    query.force = "true";
  }
  return query;
}

export function isTransientCoreDisconnect(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { status?: unknown; controller?: { reason?: unknown } };
  if (candidate.controller?.reason === "unreachable") return true;
  return candidate.status === 502 || candidate.status === 504;
}

export type CoreLogEntry = { id: number; time: string; type: string; payload: string };

export function isVerboseCoreLog(type: string): boolean {
  const normalized = type.trim().toLowerCase();
  return normalized === "debug" || normalized === "trace";
}

export function filterCoreLogs(
  logs: readonly CoreLogEntry[],
  includeDebug: boolean,
): CoreLogEntry[] {
  if (includeDebug) return [...logs];
  const filtered = logs.filter((entry) => !isVerboseCoreLog(entry.type));
  return filtered.length > 0 ? filtered : [...logs];
}

export function formatCoreLogsForCopy(logs: readonly CoreLogEntry[]): string {
  return logs
    .map((entry) => `[${entry.time}] [${entry.type.toUpperCase()}] ${entry.payload}`)
    .join("\n");
}
