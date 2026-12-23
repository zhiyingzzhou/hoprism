import { useLocation } from "react-router-dom";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Panel } from "@/components/panel/Panel";
import { Segmented } from "@/components/panel/Segmented";
import { StatCell } from "@/components/panel/StatusCard";
import { Tag } from "@/components/ui/Badge";
import { buttonVariants } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import { TrafficShape } from "@/visual/TrafficShape";
import { EditorSkeleton } from "../EditorSkeleton";
import type { Resources } from "./Controls";
import type { DaeOp } from "./doc-helpers";
import { DaeQueryFields } from "./QueryFields";
import { type DaeTab, daeSelection, nativeList, resolveDaeRoute } from "./routes";

export function DaeEditorSkeleton({ label }: { label: string }) {
  return (
    <div style={{ height: "12lh", minHeight: 160 }}>
      <EditorSkeleton label={label} />
    </div>
  );
}

function RecordShapes({ event = false }: { event?: boolean }) {
  return [0, 1, 2, 3].map((index) => (
    <div className="record" key={index} style={{ minHeight: event ? 52 : 64 }}>
      {event ? (
        <>
          <Tag tone="primary">
            <SkeletonBlock style={{ width: "5ch" }} />
          </Tag>
          <SkeletonBlock style={{ width: "56%" }} />
        </>
      ) : (
        <>
          <div className="grow">
            <SkeletonBlock style={{ width: "28%" }} />
            <SkeletonBlock style={{ width: "53%", marginTop: 4 }} />
          </div>
          <SkeletonBlock shape="rect" className="size-4" />
        </>
      )}
    </div>
  ));
}

export function DaeEventsSkeleton() {
  const { t } = useI18n();
  return (
    <LoadingSkeleton kind="list" label={t("dae.connectingEvents")}>
      <RecordShapes event />
    </LoadingSkeleton>
  );
}

const runtimeLabelKeys = [
  "dae.runtimeState",
  "dae.runtimeActiveConns",
  "dae.runtimeDatapath",
  "dae.runtimeGeneration",
] as const;
export function DaeRuntimeGrid({
  values,
}: {
  values?: readonly (string | number | null | undefined)[];
}) {
  const { t } = useI18n();
  return (
    <div className="form-grid">
      {runtimeLabelKeys.map((labelKey, index) => (
        <StatCell
          key={labelKey}
          className="p-3"
          asHeading={!!values}
          label={t(labelKey)}
          value={
            values ? (
              (values[index] ?? t("dae.notProvided"))
            ) : (
              <div aria-hidden="true">
                <SkeletonBlock style={{ width: "7ch", height: "1lh" }} />
              </div>
            )
          }
        />
      ))}
    </div>
  );
}

function RecordListShape({ topic }: { topic?: "logs" | "events" }) {
  const { t } = useI18n();
  return (
    <>
      <div className="tools flush">
        <SkeletonBlock shape="rect" className="h-10 w-full" />
        {topic === "logs" && <SkeletonBlock shape="rect" className="h-10 w-24" />}
        {topic && (
          <SkeletonBlock shape="rect" className={buttonVariants({ variant: "plain", size: "sm" })}>
            {t("dae.pauseDisplay")}
          </SkeletonBlock>
        )}
        <SkeletonBlock style={{ width: "4ch", height: "1.5em" }} />
      </div>
      <div className="table-window">
        <RecordShapes event={!!topic} />
      </div>
    </>
  );
}

export function DaeTabs({
  tabs,
  active,
  onSelect,
}: {
  tabs: DaeTab[];
  active: string;
  onSelect?: (tab: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="page-tools" aria-hidden={onSelect ? undefined : true} inert={!onSelect}>
      <Segmented
        aria-label={t("cfg.labelRuntime")}
        size="sm"
        wrap
        value={active}
        onChange={(key) => onSelect?.(key)}
        options={tabs.map(([value, label]) => ({
          value,
          label: onSelect ? label : <SkeletonBlock>{label}</SkeletonBlock>,
          disabled: !onSelect,
        }))}
      />
    </div>
  );
}

export function DaeCapabilitiesSkeleton() {
  const { t } = useI18n();
  const location = useLocation(),
    path = location.pathname.replace(/\/+$/, "") || "/";
  const { backend } = useApp();
  const caps = qc.getQueryData<{ resources: Resources }>(
    sourceQueryKey("core", backend, "capabilities"),
  )?.resources;
  const route = resolveDaeRoute(path, t) ?? resolveDaeRoute("/", t) ?? ["dae", []];
  const { active, tabs } = daeSelection(
    route[1],
    new URLSearchParams(location.search).get("tab"),
    caps,
  );
  if (!active) return null;
  const [op, label] = active,
    stream = op === "events" || op === "logs",
    form = op === "trace" || op === "dns";
  return (
    <LoadingSkeleton
      kind={form ? "form" : op === "runtime" ? "cards" : "list"}
      label={t("dae.loadingCapabilities")}
    >
      <DaeTabs tabs={caps ? tabs : [active]} active={op} />
      <Panel
        title={<SkeletonBlock>{label}</SkeletonBlock>}
        bodyClassName="stack grid-cols-1"
        actions={!stream && !form && <SkeletonBlock shape="rect" className="h-8 w-16" />}
      >
        {stream ? (
          <RecordListShape topic={op} />
        ) : form ? (
          <div className="form-stack">
            <DaeQueryFields op={op} pending />
            <SkeletonBlock shape="rect" className="h-9 w-full" />
          </div>
        ) : (
          <>
            {(op === "trafficHistory" || op === "memoryHistory") && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <SkeletonBlock>{t("dae.historyWindowSeconds")}</SkeletonBlock>
                <SkeletonBlock shape="rect" className="h-10 w-24" />
              </div>
            )}
            <ResourceShape op={op} />
          </>
        )}
      </Panel>
    </LoadingSkeleton>
  );
}

function ResourceShape({ op }: { op: DaeOp }) {
  const { t } = useI18n();
  if (op === "config") return <DaeEditorSkeleton label={t("dae.loadingResource")} />;
  if (nativeList.has(op)) return <RecordListShape />;
  if (op === "runtime") return <DaeRuntimeGrid />;
  if (op === "trafficHistory") return <TrafficShape />;
  return <SkeletonBlock shape="rect" style={{ height: "6em" }} />;
}
export function DaeResourceSkeleton({ op }: { op: DaeOp }) {
  const { t } = useI18n();
  if (op === "config") return <ResourceShape op={op} />;
  return (
    <LoadingSkeleton
      kind={op === "trafficHistory" ? "chart" : "list"}
      label={t("dae.loadingResource")}
      className="stack grid-cols-1"
    >
      <ResourceShape op={op} />
    </LoadingSkeleton>
  );
}
