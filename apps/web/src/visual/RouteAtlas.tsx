import { ArrowRight, Globe2, Maximize2, Network, Pause, Play } from "lucide-react";
import { lazy, useMemo, useRef, useState } from "react";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Segmented } from "@/components/panel/Segmented";
import { Button, IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { DialogDescription, DialogFrame, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { useDialogPull } from "@/lib/useDialogPull";
import {
  type AtlasConnection,
  type GeoContext,
  summarizeGlobe,
  summarizePaths,
} from "./atlas-model";
import { AtlasShape, TopologyEmpty } from "./NetworkShapes";
import { useGlobeViewState } from "./useGlobeViewState";
import "./atlas.css";

const RouteGlobe = lazy(() => import("./RouteGlobe"));

type AtlasProps = {
  connections: AtlasConnection[];
  geoContext?: GeoContext;
  onFilter?: (term: string) => void;
  feedState?: "loading" | "offline";
  onFrozenChange?: (frozen: boolean) => void;
};

function Topology({
  connections,
  onFilter,
  expanded,
  selectedKey,
  onSelect,
}: AtlasProps & {
  expanded: boolean;
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  const { t } = useI18n();
  const paths = useMemo(() => summarizePaths(connections), [connections]);
  const route = paths.find((item) => item.key === selectedKey) ?? paths[0];
  if (!route) return <TopologyEmpty />;
  const visible = paths.slice(0, expanded ? 128 : 16);
  const nodes = [
    {
      term: route.source,
      label: t("visual.atlas.source"),
      name: route.source || t("visual.atlas.unknownSource"),
    },
    ...route.chain.map((name, index) => ({
      term: name,
      label: t("visual.atlas.hopNodeIndexed", { index: String(index + 1).padStart(2, "0") }),
      name,
    })),
    {
      term: route.target,
      label: t("visual.atlas.target"),
      name: route.target || t("visual.atlas.unknownTarget"),
    },
  ];
  return (
    <div className="atlas-stack">
      <label className="atlas-path-picker">
        <span>{t("visual.atlas.selectPath")}</span>
        <Choice
          aria-label={t("visual.atlas.selectPathAria")}
          value={route.key}
          onValueChange={onSelect}
          options={(visible.includes(route) ? visible : [route, ...visible]).map((path) => ({
            value: path.key,
            label: `${path.count} × ${path.source || t("visual.atlas.unknownSource")} → ${path.target || t("visual.atlas.unknownTarget")}`,
          }))}
        />
      </label>
      <ScrollArea
        axis="horizontal"
        viewportClassName="atlas-path"
        viewportProps={{ role: "group", "aria-label": t("visual.atlas.topologyAria") }}
      >
        <ol>
          {nodes.map(({ label, name, term }, index) => {
            const content = (
              <>
                <span className="atlas-node-label">{label}</span>
                <span className="atlas-node-value">{name}</span>
              </>
            );
            return (
              <li key={`${label}:${term}`}>
                {onFilter && term ? (
                  <Button
                    type="button"
                    variant="plain"
                    className="atlas-node"
                    aria-label={t("visual.atlas.nodeFilterAria", { label, name })}
                    onClick={() => onFilter(term)}
                  >
                    {content}
                  </Button>
                ) : (
                  <span className="atlas-node">{content}</span>
                )}
                {index < nodes.length - 1 && (
                  <ArrowRight aria-hidden size={16} className="atlas-edge" />
                )}
              </li>
            );
          })}
        </ol>
      </ScrollArea>
      <p className="atlas-note">
        {t("visual.atlas.connectionsUsingPath", { count: route.count })} ·{" "}
        {paths.length > visible.length
          ? t("visual.atlas.busiestPaths", { count: visible.length })
          : t("visual.atlas.distinctPaths", { count: paths.length })}
        {onFilter ? t("visual.atlas.clickToFilter") : ""}
      </p>
    </div>
  );
}

function sameGlobeSummary(
  a: ReturnType<typeof summarizeGlobe>,
  b: ReturnType<typeof summarizeGlobe>,
): boolean {
  if (a.unmapped !== b.unmapped) return false;
  if (a.regions.length !== b.regions.length || a.links.length !== b.links.length) return false;
  if (
    a.coverage?.total !== b.coverage?.total ||
    a.coverage?.sources !== b.coverage?.sources ||
    a.coverage?.destinations !== b.coverage?.destinations ||
    a.coverage?.sameRegion !== b.coverage?.sameRegion
  ) {
    return false;
  }
  for (let i = 0; i < a.regions.length; i++) {
    const ar = a.regions[i];
    const br = b.regions[i];
    if (!ar || !br || ar.code !== br.code || ar.count !== br.count) {
      return false;
    }
  }
  for (let i = 0; i < a.links.length; i++) {
    const al = a.links[i];
    const bl = b.links[i];
    if (
      !al ||
      !bl ||
      al.from !== bl.from ||
      al.to !== bl.to ||
      al.count !== bl.count ||
      Boolean(al.relay) !== Boolean(bl.relay)
    ) {
      return false;
    }
  }
  return true;
}

function GlobePanel({
  connections,
  geoContext,
  view,
  waiting,
}: {
  connections: AtlasConnection[];
  geoContext?: GeoContext;
  view: ReturnType<typeof useGlobeViewState>;
  waiting: boolean;
}) {
  const previous = useRef<ReturnType<typeof summarizeGlobe> | null>(null);
  const summary = useMemo(() => {
    const next = summarizeGlobe(connections, view.showLinks, geoContext);
    if (previous.current && sameGlobeSummary(previous.current, next)) {
      return previous.current;
    }
    previous.current = next;
    return next;
  }, [connections, view.showLinks, geoContext]);
  return <RouteGlobe {...summary} view={view} waiting={waiting} />;
}

const views = [
  { value: "paths", labelKey: "visual.atlas.tabPaths", icon: Network },
  { value: "globe", labelKey: "visual.atlas.tabGlobe", icon: Globe2 },
] as const;

export default function RouteAtlas({
  connections,
  geoContext,
  onFilter,
  feedState,
  onFrozenChange,
}: AtlasProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"paths" | "globe">("paths");
  const [selectedKey, setSelectedKey] = useState("");
  const [frozen, setFrozen] = useState<AtlasConnection[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const expandTrigger = useRef<HTMLButtonElement>(null);
  const pull = useDialogPull(() => setExpanded(false));
  const globeView = useGlobeViewState();
  const snapshot = frozen ?? connections;
  const waiting = !frozen && feedState === "loading";
  const content = (large: boolean) => (
    <div className="atlas-content">
      <div className="atlas-toolbar">
        <Segmented
          size="sm"
          aria-label={t("visual.atlas.viewTabsAria")}
          options={views.map((view) => ({
            value: view.value,
            label: t(view.labelKey),
            icon: view.icon,
          }))}
          value={mode}
          onChange={setMode}
        />
        <div className="atlas-toolbar-actions">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-pressed={frozen !== null}
            disabled={waiting}
            onClick={() => {
              const nextFrozen = frozen ? null : connections;
              setFrozen(nextFrozen);
              onFrozenChange?.(nextFrozen !== null);
            }}
          >
            {frozen ? <Play /> : <Pause />}
            {frozen ? t("visual.atlas.resume") : t("visual.atlas.pause")}
          </Button>
          {!large && (
            <IconBtn
              ref={expandTrigger}
              label={t("visual.atlas.expand")}
              onClick={() => setExpanded(true)}
            >
              <Maximize2 size={18} />
            </IconBtn>
          )}
        </div>
      </div>
      {!frozen && feedState === "offline" && (
        <p role="status" className="atlas-note">
          {t("visual.atlas.streamOffline")}
          {snapshot.length > 0 && t("visual.atlas.lastSnapshotKept")}
        </p>
      )}
      {mode === "globe" ? (
        <PageLoader
          fallback={
            <LoadingSkeleton kind="list" label={t("visual.atlas.loading")}>
              <AtlasShape />
            </LoadingSkeleton>
          }
        >
          <GlobePanel
            connections={snapshot}
            geoContext={geoContext}
            view={globeView}
            waiting={waiting}
          />
        </PageLoader>
      ) : waiting ? (
        <LoadingSkeleton kind="list" label={t("visual.atlas.loading")}>
          <AtlasShape />
        </LoadingSkeleton>
      ) : (
        <Topology
          connections={snapshot}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
          expanded={large}
          onFilter={
            onFilter &&
            ((term) => {
              setExpanded(false);
              onFilter(term);
            })
          }
        />
      )}
    </div>
  );
  return (
    <section aria-label={t("visual.atlas.title")}>
      {expanded ? (
        <Button variant="secondary" onClick={() => setExpanded(false)}>
          {t("visual.atlas.collapse")}
        </Button>
      ) : (
        content(false)
      )}
      <DialogFrame
        open={expanded}
        onClose={() => setExpanded(false)}
        contentRef={pull}
        returnFocusTo={expandTrigger}
        showCloseButton
        className="atlas-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t("visual.atlas.title")}</DialogTitle>
          <DialogDescription>{t("visual.atlas.description")}</DialogDescription>
        </DialogHeader>
        {expanded && content(true)}
      </DialogFrame>
    </section>
  );
}
