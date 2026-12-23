import { Activity } from "lucide-react";
import { lazy, useMemo, useState } from "react";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Panel } from "@/components/panel/Panel";
import { TrafficMetrics } from "@/components/traffic/TrafficMetrics";
import { useI18n } from "@/i18n";
import type { Backend, Models } from "@/lib/api";
import { type Snapshot, useExitIp, useStream } from "@/lib/queries/core";
import type { Profile } from "@/lib/queries/profiles";
import type { TrafficSample } from "@/lib/traffic-canvas";
import { AtlasModuleShape, InsightsShape } from "@/visual/NetworkShapes";
import { TrafficShape } from "@/visual/TrafficShape";
import { HomeTrafficTabs, type TrafficView } from "../HomeTrafficTabs";
import { SubscriptionGauge } from "../SubscriptionGauge";

const TrafficChart = lazy(() => import("@/visual/TrafficChart"));
const Atlas = lazy(() => import("@/visual/RouteAtlas"));
const NetworkInsights = lazy(() => import("@/visual/NetworkInsights"));

type TrafficRate = { up: number; down: number } | null;
type ConnectionSummary = {
  received: boolean;
  count: number;
  uploadTotal?: number;
  downloadTotal?: number;
};
type ConnectionSummaryFrame = Snapshot & { connectionCount?: number };

const reduceTrafficSeries = (previous: TrafficSample[], sample: { up?: number; down?: number }) => [
  ...previous.slice(-599),
  {
    timestamp: Date.now(),
    up: Number(sample.up) || 0,
    down: Number(sample.down) || 0,
  },
];

const reduceTrafficBatch = (
  previous: TrafficSample[],
  samples: { up?: number; down?: number }[],
) => {
  const base = Date.now();
  const next = samples.map((sample, idx) => ({
    timestamp: base + idx,
    up: Number(sample.up) || 0,
    down: Number(sample.down) || 0,
  }));
  const combined = previous.length + next.length;
  if (combined <= 600) return previous.concat(next);
  return previous.slice(combined - 600).concat(next);
};

const reduceLatestTraffic = (_: TrafficRate, sample: { up?: number; down?: number }) => ({
  up: Number(sample.up) || 0,
  down: Number(sample.down) || 0,
});

const reduceConnectionSummary = (
  _: ConnectionSummary,
  snapshot: ConnectionSummaryFrame,
): ConnectionSummary => ({
  received: true,
  count:
    typeof snapshot.connectionCount === "number"
      ? snapshot.connectionCount
      : Array.isArray(snapshot.connections)
        ? snapshot.connections.length
        : 0,
  uploadTotal: snapshot.uploadTotal,
  downloadTotal: snapshot.downloadTotal,
});

const reduceConnectionsSnapshot = (
  _: Omit<Snapshot, "connections"> & {
    connections: NonNullable<Snapshot["connections"]>;
    received?: boolean;
  },
  snapshot: Snapshot,
) => ({
  ...snapshot,
  received: true,
  connections: Array.isArray(snapshot.connections) ? snapshot.connections : [],
});

const reduceMemory = (_: { inuse: number } | null, sample: { inuse: number } | null) => sample;

const CONNECTION_SUMMARY_PARAMS = { summary: "1" } as const;

function HomeTrafficPlot({ backend, pauseOnBlur }: { backend: Backend; pauseOnBlur: boolean }) {
  const { t } = useI18n();
  const traffic = useStream<TrafficSample[], { up?: number; down?: number }>(
    backend,
    "traffic",
    [],
    reduceTrafficSeries,
    true,
    reduceTrafficBatch,
  );
  if (traffic.status !== "offline" && !traffic.state.length) {
    return (
      <LoadingSkeleton kind="chart" label={t("home.traffic.connecting")}>
        <TrafficShape />
      </LoadingSkeleton>
    );
  }
  return (
    <PageLoader
      fallback={
        <LoadingSkeleton kind="chart" label={t("home.traffic.loadingView")}>
          <TrafficShape />
        </LoadingSkeleton>
      }
    >
      <TrafficChart samples={traffic.state} pauseOnBlur={pauseOnBlur} />
    </PageLoader>
  );
}

function HomeTrafficMetricsBar({
  backend,
  prefs,
}: {
  backend: Backend;
  prefs?: Models["Preferences"];
}) {
  const traffic = useStream<TrafficRate, { up?: number; down?: number }>(
    backend,
    "traffic",
    null,
    reduceLatestTraffic,
  );
  const hiddenTiles = Array.isArray(prefs?.hiddenTiles) ? prefs.hiddenTiles : [];
  const needConnectionSummary =
    !hiddenTiles.includes("CONNECTIONS") ||
    !hiddenTiles.includes("UPLOADED") ||
    !hiddenTiles.includes("DOWNLOADED");
  const connections = useStream<ConnectionSummary, ConnectionSummaryFrame>(
    backend,
    "connections",
    { received: false, count: 0 },
    reduceConnectionSummary,
    needConnectionSummary,
    undefined,
    CONNECTION_SUMMARY_PARAMS,
  );
  const memoryEnabled = prefs?.enable_memory_usage !== false;
  const memory = useStream<{ inuse: number } | null, { inuse: number } | null>(
    backend,
    "memory",
    null,
    reduceMemory,
    memoryEnabled,
  );

  return (
    <TrafficMetrics
      order={prefs?.tileOrder}
      hidden={prefs?.hiddenTiles}
      memory={memoryEnabled}
      pending={{
        UPLOAD: traffic.status !== "offline",
        DOWNLOAD: traffic.status !== "offline",
        CONNECTIONS: !connections.state.received && connections.status !== "offline",
        UPLOADED: !connections.state.received && connections.status !== "offline",
        DOWNLOADED: !connections.state.received && connections.status !== "offline",
        MEMORY: memory.status !== "offline" && memory.state === null,
      }}
      values={{
        UPLOAD: traffic.state?.up,
        DOWNLOAD: traffic.state?.down,
        CONNECTIONS:
          connections.status === "open" && connections.state.received
            ? connections.state.count
            : undefined,
        UPLOADED: connections.state.uploadTotal,
        DOWNLOADED: connections.state.downloadTotal,
        MEMORY: memory.state?.inuse,
      }}
    />
  );
}

function AtlasViewBody({
  backend,
  exitNode,
  onFilterConnections,
}: {
  backend: Backend;
  exitNode?: string;
  onFilterConnections: (term: string) => void;
}) {
  const { t } = useI18n();
  const ipInfo = useExitIp(backend);
  const exitRegion = ipInfo.data?.country_code;
  const geoContext = useMemo(
    () => (exitRegion || exitNode ? { exitRegion, exitNode } : undefined),
    [exitRegion, exitNode],
  );
  const connections = useStream<
    Omit<Snapshot, "connections"> & {
      connections: NonNullable<Snapshot["connections"]>;
      received?: boolean;
    },
    Snapshot
  >(backend, "connections", { connections: [] }, reduceConnectionsSnapshot);

  return (
    <PageLoader
      fallback={
        <LoadingSkeleton kind="list" label={t("home.traffic.loadingView")}>
          <AtlasModuleShape
            empty={connections.state.received === true && !connections.state.connections.length}
          />
        </LoadingSkeleton>
      }
    >
      <Atlas
        connections={connections.state.connections}
        geoContext={geoContext}
        feedState={
          connections.status === "offline"
            ? "offline"
            : !connections.state.received
              ? "loading"
              : undefined
        }
        onFilter={onFilterConnections}
      />
    </PageLoader>
  );
}

function InsightsViewBody({ backend }: { backend: Backend }) {
  const { t } = useI18n();
  const connections = useStream<ConnectionSummary, ConnectionSummaryFrame>(
    backend,
    "connections",
    { received: false, count: 0 },
    reduceConnectionSummary,
    true,
    undefined,
    CONNECTION_SUMMARY_PARAMS,
  );
  const memory = useStream<{ inuse: number } | null, { inuse: number } | null>(
    backend,
    "memory",
    null,
    reduceMemory,
  );
  return (
    <PageLoader
      fallback={
        <LoadingSkeleton kind="cards" label={t("home.traffic.loadingView")}>
          <InsightsShape />
        </LoadingSkeleton>
      }
    >
      <NetworkInsights
        key={JSON.stringify([backend.id, backend.sourceVersion])}
        connectionCount={
          connections.status === "open" && connections.state.received
            ? connections.state.count
            : undefined
        }
        memoryBytes={memory.state?.inuse}
      />
    </PageLoader>
  );
}

export function HomeTrafficCard({
  active,
  backend,
  current,
  exitNode,
  onFilterConnections,
  prefs,
  profiles,
}: {
  active: { isLoading: boolean; error: Error | null };
  backend: Backend;
  current: Profile | undefined;
  exitNode?: string;
  onFilterConnections: (term: string) => void;
  prefs: { data?: Models["Preferences"] };
  profiles: { isLoading: boolean; error: Error | null };
}) {
  const { t } = useI18n();
  const [view, setView] = useState<TrafficView>("traffic");

  return (
    <div className="home-full-card">
      <Panel
        title={t("home.traffic.title")}
        icon={<Activity />}
        actions={<HomeTrafficTabs value={view} onChange={setView} />}
      >
        {view === "traffic" ? (
          <>
            {prefs.data?.traffic_graph !== false && (
              <HomeTrafficPlot
                backend={backend}
                pauseOnBlur={prefs.data?.pause_render_traffic_stats_on_blur !== false}
              />
            )}
            <div className="home-traffic-summary">
              <SubscriptionGauge
                profile={current}
                loading={profiles.isLoading || active.isLoading}
                error={profiles.error || active.error}
              />
              <HomeTrafficMetricsBar backend={backend} prefs={prefs.data} />
            </div>
          </>
        ) : view === "atlas" ? (
          <AtlasViewBody
            backend={backend}
            exitNode={exitNode}
            onFilterConnections={onFilterConnections}
          />
        ) : (
          <InsightsViewBody backend={backend} />
        )}
      </Panel>
    </div>
  );
}
