import { Activity, AlertTriangle, CheckCircle2, RefreshCw, Server, XCircle } from "lucide-react";
import { useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { proxyModes } from "@/components/panel/ModeSwitch";
import { Panel } from "@/components/panel/Panel";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { latencyTone } from "@/lib/delay";
import { useApp } from "@/lib/queries/context";
import { useFleetOverview } from "@/lib/queries/settings";
import { cn } from "@/lib/utils";

const syncStatusLabelKeys = {
  "in-sync": "home.fleet.inSync",
  "never-applied": "home.fleet.neverApplied",
  drifted: "fleet.drifted",
  pending: "fleet.pending",
} as const;

const fleetGrid = "grid gap-3 sm:grid-cols-2 xl:grid-cols-3";
const defaultVisibleCount = 6;

export function FleetOverview() {
  const { backend, selectBackend } = useApp();
  const { t } = useI18n();
  const fleet = useFleetOverview();
  const [expanded, setExpanded] = useState(false);

  const items = fleet.data ?? [];
  const visibleItems = expanded ? items : items.slice(0, defaultVisibleCount);
  const hasMore = items.length > defaultVisibleCount;

  return (
    <Panel
      title={t("fleet.title")}
      icon={<Server />}
      actions={
        <div className="flex items-center gap-1.5">
          {hasMore && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded
                ? t("home.fleet.collapse")
                : t("home.fleet.expandAll", { count: items.length })}
            </Button>
          )}
          <IconBtn
            label={t("fleet.refresh")}
            disabled={fleet.isFetching}
            onClick={() => void fleet.refetch()}
          >
            <RefreshCw className={fleet.isFetching ? "motion-safe:animate-spin" : undefined} />
          </IconBtn>
        </div>
      }
    >
      <Issue error={fleet.error} />
      {fleet.isLoading ? (
        <LoadingSkeleton kind="cards" label={t("home.fleet.probing")}>
          <div className={fleetGrid}>
            {[0, 1, 2].map((i) => (
              <SkeletonBlock key={i} className="h-24 w-full rounded-2xl" />
            ))}
          </div>
        </LoadingSkeleton>
      ) : fleet.isError && !fleet.data ? null : (
        <div className={fleetGrid}>
          {visibleItems.map((item) => {
            const active = item.id === backend.id;
            const statusKey =
              item.syncStatus && item.syncStatus in syncStatusLabelKeys
                ? syncStatusLabelKeys[item.syncStatus as keyof typeof syncStatusLabelKeys]
                : undefined;
            const syncLabel =
              item.syncStatus === "drifted"
                ? item.revertedToBaseline
                  ? t("fleet.revertedToBaseline")
                  : t("fleet.drifted")
                : item.pendingChanges
                  ? t("fleet.pending")
                  : statusKey
                    ? t(statusKey)
                    : item.syncStatus || t("fleet.managed");
            return (
              <article
                key={item.id}
                className={cn(
                  "surface-inset p-3.5 transition-colors",
                  active && "border-primary/45 bg-card",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {item.reachable ? (
                        <CheckCircle2 className="size-4 shrink-0 text-success-text" aria-hidden />
                      ) : (
                        <XCircle className="size-4 shrink-0 text-destructive-text" aria-hidden />
                      )}
                      <h3 className="truncate text-sm font-semibold text-foreground">
                        {item.name}
                      </h3>
                      {active && <Tag tone="primary">{t("fleet.current")}</Tag>}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {item.kind} {item.coreVersion ? `· ${item.coreVersion}` : ""}
                    </p>
                  </div>
                  {!active && selectBackend && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => selectBackend(item.id)}
                    >
                      {t("fleet.switch")}
                    </Button>
                  )}
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
                  <Tag
                    tone={
                      item.reachable
                        ? latencyTone({ state: "measured", ms: item.latencyMs })
                        : "danger"
                    }
                    className="tabular-nums font-mono"
                  >
                    {item.reachable ? `${item.latencyMs} ms` : t("fleet.offline")}
                  </Tag>
                  {item.mode && (
                    <Tag tone="muted">
                      {proxyModes.find(({ value }) => value === item.mode?.toLowerCase())?.label ??
                        item.mode}
                    </Tag>
                  )}
                  {item.managed && (
                    <Tag
                      tone={
                        item.syncStatus === "drifted" || item.pendingChanges
                          ? "warning"
                          : item.syncStatus === "in-sync"
                            ? "success"
                            : "muted"
                      }
                    >
                      {syncLabel}
                    </Tag>
                  )}
                  <Tag tone="muted">{t("fleet.profiles", { count: item.profileCount })}</Tag>
                  {item.refreshErrorCount > 0 && (
                    <Tag tone="danger">
                      <AlertTriangle className="size-3" aria-hidden />{" "}
                      {t("fleet.refreshErrors", { count: item.refreshErrorCount })}
                    </Tag>
                  )}
                  {item.expiringSoonCount > 0 && (
                    <Tag tone="warning">
                      {t("fleet.expiringSoon", { count: item.expiringSoonCount })}
                    </Tag>
                  )}
                </div>

                {!item.reachable && item.error && (
                  <p
                    className="mt-2 truncate text-xs text-destructive-text"
                    data-tooltip-content={item.error}
                  >
                    <Activity className="mr-1 inline size-3" aria-hidden />
                    {item.error}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
