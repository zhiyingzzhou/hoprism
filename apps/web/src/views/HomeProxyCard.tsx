import { Activity, ArrowDownAZ, ChevronRight, Clock, Gauge, ListOrdered, Pin } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { HomeProxySelect } from "@/components/proxies/HomeProxySelect";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { type Latency, latencyLabel, latencyTone } from "@/lib/delay";
import { readDeviceSetting, useDeviceSetting } from "@/lib/device-settings";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { type Provider, type ProxyNode, useCore } from "@/lib/queries/core";
import { HomeProxyShape } from "./HomeSkeletons";
import { applyDelaySnapshot, createDelaySnapshot, type DelaySnapshot } from "./proxies/delay-order";
import { canSelect, sortedMembers } from "./proxies/group-model";
import { directNodeName, presetNodes } from "./proxies/members";
import { useGroupSelection } from "./proxies/useGroupSelection";
import { useLatency, useProbeSettings } from "./proxies/useLatency";

const sorts = ["original", "delay", "name"] as const;
const emptyProviders: Record<string, Provider> = {};
const sortKey = "hoprism.home.proxy.sort";
function DelayChip({ reading, banner }: { reading: Latency; banner?: boolean }) {
  const { t } = useI18n();
  return (
    <Tag
      banner={banner}
      tone={latencyTone(reading)}
      className="h-6 font-mono tabular-nums"
      data-tooltip-content={"message" in reading ? reading.message : undefined}
    >
      {reading.state === "untested" ? t("home.proxy.untested") : latencyLabel(reading, true)}
    </Tag>
  );
}
function savedSort() {
  const stored = readDeviceSetting(sortKey) as { index?: number } | null;
  return {
    index: stored?.index === 1 || stored?.index === 2 ? stored.index : 0,
  };
}
export function HomeProxyCard({
  nodes,
  group,
  chooseGroup,
  mode,
  settings,
  scope,
  loading,
  error,
}: {
  nodes: Record<string, ProxyNode>;
  group?: ProxyNode;
  chooseGroup: (group: string) => void;
  mode: string;
  settings: Models["Preferences"];
  scope: string;
  loading: boolean;
  error: Error | null;
}) {
  const { t } = useI18n();
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    action = useAction(),
    [sort, changeSort] = useDeviceSetting(sortKey, savedSort, notice);
  const providers = useCore<{ providers: Record<string, Provider> }>(
      "providers",
      false,
      backend.kind === "mihomo" || backend.kind === "smart" || backend.kind === "refind",
    ),
    preset = useProbeSettings(settings, scope),
    latency = useLatency({
      backend,
      scope,
      ...preset,
      nodes,
      providers: providers.data?.providers ?? emptyProviders,
    });
  const select = useGroupSelection(backend, scope, settings.auto_close_connection === true),
    direct = mode === "direct",
    global = mode === "global",
    source = { group: group?.name },
    name = direct ? directNodeName(backend.kind) : group?.now,
    chosen = name ? latency.member(name).node : undefined,
    reading = name ? latency.delay(name, source) : undefined;
  const groups = useMemo(
    () =>
      Object.values(nodes).filter(
        (item) =>
          item.name !== "GLOBAL" &&
          !item.hidden &&
          (backend.kind === "honk"
            ? Array.isArray(item.all)
            : ["Selector", "URLTest"].includes(item.type)),
      ),
    [nodes, backend.kind],
  );
  const [open, setOpen] = useState<"group" | "member" | null>(null),
    [delaySnapshot, setDelaySnapshot] = useState<{
      group: string;
      snapshot: DelaySnapshot;
    } | null>(null),
    delayButton = useRef<HTMLButtonElement>(null),
    currentSort = sorts[sort.index] ?? "original",
    { delay: delayOf, groupRevision } = latency;
  useLayoutEffect(() => {
    if (open !== "member" || !group || currentSort !== "delay") {
      setDelaySnapshot((previous) => (previous === null ? previous : null));
      return;
    }
    const revision = groupRevision(group.name);
    setDelaySnapshot((previous) => {
      if (previous?.group === group.name && previous.snapshot.revision === revision) {
        return previous;
      }
      return {
        group: group.name,
        snapshot: createDelaySnapshot(
          group.all ?? [],
          (memberName) => delayOf(memberName, { group: group.name }),
          revision,
        ),
      };
    });
  }, [open, group, currentSort, groupRevision, delayOf]);
  const activeDelaySnapshot =
    group &&
    delaySnapshot?.group === group.name &&
    delaySnapshot.snapshot.revision === groupRevision(group.name)
      ? delaySnapshot.snapshot
      : undefined;
  const members = useMemo(
    () =>
      open === "member" && group
        ? currentSort === "delay"
          ? applyDelaySnapshot(group.all ?? [], activeDelaySnapshot, (memberName) =>
              delayOf(memberName, { group: group.name }),
            )
          : sortedMembers([...(group.all ?? [])], currentSort, (memberName) =>
              delayOf(memberName, { group: group.name }),
            )
        : [],
    [open, group, currentSort, activeDelaySnapshot, delayOf],
  );
  const mayTest = !direct && !!group?.all?.some(latency.testable);
  const autoName =
    mayTest && name && latency.testable(name) && chosen && !latency.member(name).ambiguous
      ? name
      : undefined;
  const autoGroup = group?.name,
    autoEnabled = settings.enable_auto_delay_detection === true;
  const autoInterval = Math.min(
    1440,
    Math.max(1, Math.round(Number(settings.auto_delay_detection_interval_minutes) || 5)),
  );
  const probeKey = autoEnabled && autoName && autoGroup && latency.probeKey(autoName, source);
  const hasFreshReading = Boolean(
    reading &&
      (reading.state === "testing" || reading.state === "measured" || reading.state === "error"),
  );
  const probeCurrent = useEffectEvent(async () => {
    if (!autoName || !autoGroup || reading?.state === "testing" || document.hidden) return;
    try {
      await latency.testNode(autoName, { group: autoGroup });
    } catch {
      /* The node's measured state already carries the failure. */
    }
  });
  useEffect(() => {
    if (!probeKey) return;
    let active = true;
    const check = async () => {
      if (!active) return;
      await probeCurrent();
      if (active) timer = window.setTimeout(check, autoInterval * 60_000);
    };
    const initialDelay = hasFreshReading ? autoInterval * 60_000 : 100;
    let timer = window.setTimeout(check, initialDelay);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [probeKey, autoInterval, hasFreshReading]);
  const readingNodes = loading && !error;
  const sortLabels = [
    t("home.proxy.sortOriginal"),
    t("home.proxy.sortDelay"),
    t("home.proxy.sortName"),
  ] as const;
  return (
    <Panel
      className="home-summary-card"
      title={t("home.proxy.title")}
      icon={<Activity />}
      actions={
        <>
          <IconBtn
            ref={delayButton}
            label={t("home.proxy.delayTest")}
            disabled={!mayTest || action.isPending}
            onClick={() => {
              if (!group) return;
              action.mutate({
                run: () => latency.testGroup(group.name, "panel"),
                keys: [],
              });
            }}
          >
            <Gauge />
          </IconBtn>
          <IconBtn
            disabled={direct || !group}
            label={sortLabels[sort.index] ?? t("home.proxy.sortOriginal")}
            onClick={() => changeSort({ index: (sort.index + 1) % 3 })}
          >
            {sort.index === 0 ? (
              <ListOrdered size={16} />
            ) : sort.index === 1 ? (
              <Clock size={16} />
            ) : (
              <ArrowDownAZ size={16} />
            )}
          </IconBtn>
          <Button size="sm" variant="secondary" asChild>
            <Link to="/proxies" aria-label={t("home.proxy.viewProxiesAria")}>
              <span className="hidden sm:inline">{t("home.proxy.linkLabel")}</span>
              <ChevronRight />
            </Link>
          </Button>
        </>
      }
    >
      <Issue error={error} />
      {readingNodes ? (
        <LoadingSkeleton kind="form" label={t("home.proxy.loading")}>
          <HomeProxyShape mode={mode} />
        </LoadingSkeleton>
      ) : !name && !group ? (
        error ? null : (
          <Empty size="compact">{t("home.proxy.empty")}</Empty>
        )
      ) : (
        <div className="home-node-summary home-node-banner">
          <div className="min-w-0">
            <div className="home-node-name truncate" data-tooltip-content={name}>
              {name || t("home.proxy.empty")}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span className="home-node-meta mr-1">{chosen?.type}</span>
              {global && (
                <Tag banner tone="primary">
                  {t("home.proxy.globalMode")}
                </Tag>
              )}
              {direct && (
                <Tag banner tone="success">
                  {t("home.proxy.directMode")}
                </Tag>
              )}
              {(["udp", "tfo", "xudp", "mptcp", "smux"] as const)
                .filter((flag) => chosen?.[flag])
                .map((flag) => (
                  <Tag banner key={flag} tone="muted">
                    {flag.toUpperCase()}
                  </Tag>
                ))}
            </div>
          </div>
          {reading && !direct && <DelayChip reading={reading} banner />}
        </div>
      )}
      {group && !readingNodes && (
        <div className="home-node-fields">
          <HomeProxySelect
            label={t("home.proxy.groupLabel")}
            disabled={global || direct}
            displayValue={<span className="block truncate">{group.name}</span>}
            keepOpenRef={delayButton}
            open={open === "group" && !direct && !global}
            onOpenChange={(shown) =>
              setOpen((current) => (shown ? "group" : current === "group" ? null : current))
            }
          >
            {open === "group" &&
              (groups.includes(group) ? groups : [group, ...groups]).map((item) => (
                <Button
                  key={item.name}
                  type="button"
                  variant="plain"
                  role="option"
                  aria-selected={item.name === group.name}
                  focus="inset"
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-muted ${
                    item.name === group.name
                      ? "bg-accent text-accent-foreground font-medium"
                      : "text-foreground"
                  }`}
                  onClick={() => chooseGroup(item.name)}
                >
                  <span className="truncate">{item.name}</span>
                </Button>
              ))}
          </HomeProxySelect>
          <HomeProxySelect
            label={t("home.proxy.nodeLabel")}
            disabled={direct || !canOp || !canSelect(group, backend.kind)}
            displayValue={
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {group.fixed && group.fixed === name && !direct && (
                  <Pin className="size-3.5 shrink-0 text-highlight-text" aria-hidden />
                )}
                {reading && !direct && <DelayChip reading={reading} />}
              </div>
            }
            keepOpenRef={delayButton}
            open={open === "member" && !direct}
            onOpenChange={(shown) =>
              setOpen((current) => (shown ? "member" : current === "member" ? null : current))
            }
            items={{
              count: members.length,
              selected: name === undefined ? -1 : members.indexOf(name),
              disabled: (index) => {
                const member = members[index];
                return !member || (!latency.member(member).node && !presetNodes.has(member));
              },
              render: (index) => {
                const member = members[index];
                if (member === undefined) return null;
                const unresolved = !latency.member(member).node && !presetNodes.has(member);
                return (
                  <Button
                    aria-posinset={index + 1}
                    aria-setsize={members.length}
                    type="button"
                    variant="plain"
                    role="option"
                    aria-label={member}
                    disabled={unresolved}
                    aria-selected={member === name}
                    focus="inset"
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-muted disabled:opacity-50 ${
                      member === name
                        ? "bg-accent text-accent-foreground font-medium"
                        : "text-foreground"
                    }`}
                    onClick={() => void select(group, member)}
                  >
                    <span className="min-w-0 flex-1 truncate">{member}</span>
                    {group.fixed === member && (
                      <Pin className="size-3.5 shrink-0 text-highlight-text" aria-hidden />
                    )}
                    {!unresolved && latency.testable(member) && (
                      <DelayChip reading={latency.delay(member, source)} />
                    )}
                  </Button>
                );
              },
            }}
          />
        </div>
      )}
    </Panel>
  );
}
