import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { lazy, useMemo, useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Empty, Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Panel } from "@/components/panel/Panel";
import { RecordJson } from "@/components/panel/RecordJson";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { sourceQueryKey } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { TrafficShape } from "@/visual/TrafficShape";
import { DaeActions, type Resources } from "./Controls";
import { DaeLog } from "./DaeLog";
import { DaeEditorSkeleton, DaeResourceSkeleton, DaeRuntimeGrid } from "./DaeSkeletons";
import {
  asDoc,
  asDocList,
  asNum,
  asStr,
  decodeDaeListOrObject,
  decodeDaeObject,
} from "./doc-helpers";
import { entries } from "./formatters";
import { NativeList } from "./NativeList";
import { nativeList, type DaeTab as Tab } from "./routes";

const TrafficChart = lazy(() => import("@/visual/TrafficChart"));
const SourceEditor = lazy(() => import("./SourceEditor"));

const pages = new Set(["nodes", "providers", "flows", "dnsLog", "dnsCache"]);

export function DaeResource({ tab, caps }: { tab: Tab; caps: Resources }) {
  const { t } = useI18n();
  const [op, label, resource] = tab;
  const { backend } = useApp();
  const canOp = usePermissions().canOperate(backend.id);
  const [cursors, setCursors] = useState([""]);
  const resourceCaps = asDoc(caps[resource]);
  const maxWindow = asNum(resourceCaps?.max_window_seconds) || 600;
  const [windowSize, setWindowSize] = useState(Math.min(60, maxWindow));
  function commitWindow(input: HTMLInputElement) {
    if (input.value && input.validity.valid) setWindowSize(input.valueAsNumber);
    else input.value = String(windowSize);
  }
  const stream = op === "events" || op === "logs";
  const formOnly = op === "trace" || op === "dns";
  const paged = pages.has(op);
  const history = op === "trafficHistory" || op === "memoryHistory";
  const cursor = cursors.at(-1) || "";
  const listQuery: Record<string, string> = paged
    ? {
        limit: String(Math.max(1, Math.min(100, asNum(resourceCaps?.max_page_size) || 100))),
        ...(cursor ? { cursor } : {}),
      }
    : {};
  if (history) {
    listQuery.window_seconds = String(windowSize);
    listQuery.max_points = String(Math.min(120, asNum(resourceCaps?.max_points) || 120));
  }
  const data = useQuery({
    queryKey: sourceQueryKey("core", backend, op, listQuery),
    queryFn: async ({ signal }) => {
      if (stream) throw Error("Stream requires a subscription");
      const raw = await core<unknown>(backend, op, { query: listQuery }, signal);
      return nativeList.has(op) ? decodeDaeListOrObject(op, raw, t) : decodeDaeObject(raw, t);
    },
    enabled: !stream && !formOnly && (op !== "config" || canOp),
    refetchInterval: op === "runtime" || op === "connections" || op === "memory" ? 5000 : false,
  });
  const rows = useMemo(() => entries(op, data.data, t), [op, data.data, t]);
  const report = data.data;
  const reportDoc = asDoc(report);

  return (
    <Panel
      title={label}
      bodyClassName="stack grid-cols-1"
      actions={
        !stream &&
        !formOnly && (
          <Button
            variant="outline"
            size="sm"
            disabled={data.isFetching}
            onClick={() => void data.refetch()}
          >
            <RefreshCw
              size={14}
              className={data.isFetching ? "motion-safe:animate-spin" : undefined}
            />
            {t("dae.refresh")}
          </Button>
        )
      }
    >
      <Issue error={data.error} />
      <DaeActions op={op} caps={caps} data={reportDoc} />
      {history && (
        <Field label={t("dae.historyWindowSeconds")} className="w-fit">
          <Input
            type="number"
            min={1}
            max={maxWindow}
            className="w-24"
            defaultValue={windowSize}
            onBlur={(event) => commitWindow(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing)
                commitWindow(event.currentTarget);
            }}
          />
        </Field>
      )}
      {stream ? (
        <DaeLog topic={op} />
      ) : formOnly ? null : data.isLoading ? (
        <DaeResourceSkeleton op={op} />
      ) : data.fetchStatus === "paused" && !report ? (
        <Empty>{t("dae.offlineResource")}</Empty>
      ) : !report ? null : (
        <>
          {nativeList.has(op) ? (
            <NativeList op={op} records={rows} caps={caps} />
          ) : op === "config" && reportDoc ? (
            <PageLoader fallback={<DaeEditorSkeleton label={t("dae.loadingEditor")} />}>
              <SourceEditor snapshot={reportDoc} caps={caps} />
            </PageLoader>
          ) : op === "trafficHistory" && reportDoc ? (
            <PageLoader
              fallback={
                <LoadingSkeleton kind="chart" label={t("dae.loadingChart")}>
                  <TrafficShape />
                </LoadingSkeleton>
              }
            >
              <TrafficChart
                pauseOnBlur={false}
                samples={asDocList(reportDoc.samples)
                  .filter(
                    (sample) =>
                      sample.upload_bytes_per_second != null &&
                      sample.download_bytes_per_second != null,
                  )
                  .map((sample) => ({
                    timestamp: Date.parse(asStr(sample.sampled_at)),
                    up: Number(sample.upload_bytes_per_second),
                    down: Number(sample.download_bytes_per_second),
                  }))}
              />
            </PageLoader>
          ) : op === "runtime" && reportDoc ? (
            <>
              <DaeRuntimeGrid
                values={[
                  asStr(asDoc(reportDoc.lifecycle)?.state) || undefined,
                  asNum(asDoc(asDoc(reportDoc.traffic)?.connections)?.total),
                  asStr(asDoc(reportDoc.datapath)?.kind) || undefined,
                  asStr(asDoc(reportDoc.generation)?.active_id) || undefined,
                ]}
              />
              <Disclosure title={t("dae.fullRuntimeMetrics")}>
                <RecordJson record={reportDoc} label={t("dae.fullRuntimeMetrics")} />
              </Disclosure>
            </>
          ) : (
            <RecordJson record={report} label={label} />
          )}
          {paged && (
            <div className="tools flush">
              <Button
                size="sm"
                variant="outline"
                disabled={cursors.length === 1}
                onClick={() => setCursors((old) => old.slice(0, -1))}
              >
                {t("dae.prevPage")}
              </Button>
              <span>{t("dae.pageNumber", { page: cursors.length })}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={!asStr(reportDoc?.next_cursor)}
                onClick={() => setCursors((old) => [...old, asStr(reportDoc?.next_cursor)])}
              >
                {t("dae.nextPage")}
              </Button>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
