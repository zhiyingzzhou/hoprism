import { memo, useEffect, useMemo, useRef, useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { useI18n } from "@/i18n";
import { type Latency, latencyTextClass, validLatency } from "@/lib/delay";
import { useApp } from "@/lib/queries/context";
import { core, type ProxyNode, useCore } from "@/lib/queries/core";
import { cn } from "@/lib/utils";
import { delayTarget, directNodeName } from "@/views/proxies/members";
import { CheckFrame } from "../NetworkShapes";
import { countFormat } from "./shared";

const probeTargets = [
  { key: "Cloudflare", name: "Cloudflare", url: "https://cp.cloudflare.com/generate_204" },
  { key: "YouTube", name: "YouTube", url: "https://www.youtube.com/generate_204" },
  { key: "GitHub", name: "GitHub", url: "https://github.com/" },
  {
    key: "Baidu",
    name: "Baidu",
    labelKey: "visual.insights.targetBaidu" as const,
    url: "https://www.baidu.com/",
  },
];

type Finding = {
  key: string;
  name: string;
  labelKey?: "visual.insights.targetBaidu";
  reading?: string;
  problem?: string;
  latency?: Latency;
};

export const ConnectivityChecks = memo(function ConnectivityChecks() {
  const { t } = useI18n();
  const { backend } = useApp();
  const devices = useCore<{ proxies: Record<string, ProxyNode> }>("proxies");
  const choices = useMemo(() => {
    const nodes = devices.data?.proxies ?? {};
    return Object.values(nodes).filter(
      (node) =>
        (node.name === directNodeName(backend.kind) || Array.isArray(node.all)) &&
        delayTarget(backend.kind, node.name, nodes),
    );
  }, [devices.data, backend.kind]);

  const [selection, setSelection] = useState("");
  const [busy, setBusy] = useState(false);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [lastNode, setLastNode] = useState("");
  const [lastTarget, setLastTarget] = useState("");
  const active = useRef<AbortController | null>(null);
  const selected =
    choices.find((node) => node.name === selection)?.name ??
    choices.find((node) => node.name === directNodeName(backend.kind))?.name ??
    choices[0]?.name;
  const targetNode = delayTarget(backend.kind, selected, devices.data?.proxies ?? {});

  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  async function run() {
    if (active.current || !targetNode) return;
    const control = new AbortController();
    active.current = control;
    const timeout = window.setTimeout(() => control.abort("timeout"), 9000);
    setBusy(true);
    setFindings([]);
    setLastNode(selected || "");
    setLastTarget(targetNode);
    try {
      const rows = await Promise.all(
        probeTargets.map(async (target): Promise<Finding> => {
          try {
            const { delay } = await core<{ delay?: number }>(
              backend,
              "delay",
              { name: targetNode, query: { url: target.url, timeout: "5000" } },
              control.signal,
            );
            if (!validLatency(delay, backend.kind)) {
              throw new Error(t("visual.insights.invalidLatency"));
            }
            return {
              key: target.key,
              name: target.name,
              labelKey: target.labelKey,
              reading: `${countFormat.format(delay)} ms`,
              latency: { state: "measured", ms: delay },
            };
          } catch (error) {
            const isTimeout = control.signal.aborted && control.signal.reason === "timeout";
            const problem = control.signal.aborted
              ? isTimeout
                ? t("visual.insights.timeout")
                : t("visual.insights.cancelled")
              : error instanceof Error
                ? error.message
                : t("visual.insights.queryFailed");
            return {
              key: target.key,
              name: target.name,
              labelKey: target.labelKey,
              problem,
              latency: { state: isTimeout ? "timeout" : "error", message: problem },
            };
          }
        }),
      );
      if (active.current === control) setFindings(rows);
    } finally {
      clearTimeout(timeout);
      if (active.current === control) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <CheckFrame>
      <Issue error={devices.error} />
      <div className="insight-actions">
        {devices.isLoading ? (
          <LoadingSkeleton
            kind="inline"
            label={t("visual.insights.loadingPolicies")}
            className="insight-policy-choice"
          >
            <SkeletonBlock shape="rect" className="h-8 w-full rounded-xl" />
          </LoadingSkeleton>
        ) : (
          <Choice
            aria-label={t("visual.insights.policyAria")}
            className="insight-policy-choice"
            contentClassName="insight-choices"
            disabled={busy || !choices.length}
            value={selected || ""}
            onValueChange={(choice) => setSelection(choice)}
            options={
              choices.length
                ? choices.map((node) => node.name)
                : [{ value: "", label: t("visual.insights.noPolicies") }]
            }
          />
        )}
        {busy ? (
          <Button size="sm" variant="outline" onClick={() => active.current?.abort()}>
            {t("visual.insights.cancelProbe")}
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={!selected} onClick={() => void run()}>
            {t("visual.insights.testConnectivity")}
          </Button>
        )}
      </div>
      <div aria-live="polite" className="insight-readings">
        {busy && !findings.length && (
          <LoadingSkeleton kind="list" label={t("visual.insights.waitingResponse")}>
            <div className="insight-results">
              {probeTargets.map((target) => (
                <div key={target.key}>
                  <SkeletonBlock style={{ width: "8ch" }} />
                  <SkeletonBlock style={{ width: "55%" }} />
                </div>
              ))}
            </div>
          </LoadingSkeleton>
        )}
        {findings.length > 0 && (
          <>
            <p className="insight-caption">
              {lastTarget && lastTarget !== lastNode
                ? t("visual.insights.testedPolicyChain", { node: lastNode, target: lastTarget })
                : t("visual.insights.testedPolicy", { node: lastNode })}
            </p>
            <dl className="insight-results">
              {findings.map((row) => (
                <div key={row.key}>
                  <dt>{row.labelKey ? t(row.labelKey) : row.name}</dt>
                  <dd
                    className={
                      row.latency
                        ? cn("font-mono font-medium", latencyTextClass(row.latency))
                        : row.problem
                          ? "text-destructive-text"
                          : undefined
                    }
                  >
                    {row.reading ?? row.problem}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>
    </CheckFrame>
  );
});
