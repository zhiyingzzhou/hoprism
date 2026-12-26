import { tr } from "../i18n/messages.ts";
import { when } from "./format.ts";

export type SettledLatency =
  | { state: "measured"; ms: number }
  | { state: "untested" }
  | { state: "timeout" | "error"; message: string; target?: string };

export type Latency = (SettledLatency | { state: "testing"; previous?: SettledLatency }) & {
  checkedAt?: number;
};
type Sample = { delay: number; time: string };

export type LatencyTone = "success" | "primary" | "warning" | "danger" | "muted";

const latencyToneClass: Record<LatencyTone, string> = {
  success: "text-success-text",
  primary: "text-primary-text",
  warning: "text-warning-foreground",
  danger: "text-destructive-text",
  muted: "text-muted-foreground",
};

export const untested: SettledLatency = { state: "untested" };
export const testing: Latency = { state: "testing" };
export function testingLatency(previous?: Latency): Latency {
  const prior = previous?.state === "testing" ? previous.previous : previous;
  return prior ? { state: "testing", previous: prior } : testing;
}
export function settledLatency(result: Latency): SettledLatency {
  return result.state === "testing" ? (result.previous ?? untested) : result;
}
export function validLatency(ms: unknown, kind: string | undefined): ms is number {
  return typeof ms === "number" && Number.isFinite(ms) && (ms > 0 || (ms === 0 && kind === "honk"));
}
export function historyLatency(ms?: number, kind?: string): Latency {
  if (validLatency(ms, kind)) return { state: "measured", ms };
  if (ms === 0)
    return {
      state: "error",
      message: tr("app.delay.noHistoryReason"),
    };
  return untested;
}

// A running probe owns the badge. Undated history cannot supersede a local result.
export function latestLatency(
  local: Latency | undefined,
  history: Sample | undefined,
  kind: string,
): Latency {
  if (!history || local?.state === "testing") return local ?? untested;
  if (!local && history.delay > 0) return historyLatency(history.delay, kind);
  const checkedAt = Date.parse(history.time);
  if (local && !(checkedAt > (local.checkedAt ?? 0))) return local;
  const result = historyLatency(history.delay, kind);
  return result.state === "untested" ? (local ?? result) : { ...result, checkedAt };
}

export function failureDetails(result: Latency) {
  if (!("message" in result)) return;
  let target = "";
  if (result.target) {
    try {
      const url = new URL(result.target);
      if (/^https?:$/.test(url.protocol))
        target = url.origin + (url.pathname === "/generate_204" ? url.pathname : "");
    } catch {
      // Never display a raw URL, which may contain credentials.
    }
  }
  const time = result.checkedAt ? when(new Date(result.checkedAt).toISOString()) : "";
  return [result.message, target, time].filter(Boolean).join(" · ");
}

export function latencyTone(result: Latency): LatencyTone {
  if (result.state === "measured") {
    return result.ms < 250 ? "success" : result.ms < 400 ? "primary" : "warning";
  }
  if (result.state === "error" || result.state === "timeout") {
    return "danger";
  }
  return "muted";
}
export function latencyTextClass(result: Latency): string {
  return latencyToneClass[latencyTone(result)];
}
export function latencyFailure(error: unknown): Latency {
  const controller =
    error && typeof error === "object" && "controller" in error
      ? (error.controller as { reason?: unknown } | undefined)
      : undefined;
  return {
    state: controller?.reason === "probe_timeout" ? "timeout" : "error",
    message:
      error instanceof Error && error.message ? error.message : tr("app.delay.probeIncomplete"),
  };
}
export function latencyLabel(result: Latency, unit = false) {
  switch (result.state) {
    case "measured":
      return String(result.ms) + (unit ? " ms" : "");
    case "timeout":
      return tr("app.delay.timeout");
    case "error":
      return tr("app.delay.failed");
    case "testing":
      return tr("app.delay.testing");
    case "untested":
      return tr("app.delay.test");
  }
}
const rank = {
  measured: 0,
  timeout: 1,
  error: 2,
  testing: 3,
  untested: 4,
} as const;
export function compareByDelay(left: Latency, right: Latency) {
  const a = left.state === "testing" && left.previous ? left.previous : left;
  const b = right.state === "testing" && right.previous ? right.previous : right;
  return a.state === "measured" && b.state === "measured"
    ? a.ms - b.ms
    : rank[a.state] - rank[b.state];
}
