import {
  DndContext,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { Eye, EyeOff } from "lucide-react";
import {
  type Ref,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Empty } from "@/components/panel/Empty";
import {
  StickyVirtualList,
  type StickyVirtualListHandle,
} from "@/components/panel/StickyVirtualList";
import { ProxyItem } from "@/components/proxies/ProxyItem";
import { IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { type Backend, type Models, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import type { ProxyNode } from "@/lib/queries/core";
import { createDelaySnapshot, type DelaySnapshot } from "./delay-order";
import { GroupHeader } from "./GroupHeader";
import { groupIcons, iconSource } from "./group-icons";
import { canSelect, type GroupHead, memberRowHeight } from "./group-model";
import { groupRows, isHeader, rowKey } from "./group-rows";
import { useRE2 } from "./search";
import type { ProxyLatency } from "./useLatency";

export type GroupListProps = {
  groups: ProxyNode[];
  backend: Backend;
  profile: string;
  scope: string;
  mode: string;
  settings: Models["Preferences"];
  latency: ProxyLatency;
  urls: Record<string, string>;
  busy: boolean;
  match?: (name: string) => boolean;
  searching: boolean;
  hidden: (group: ProxyNode) => boolean;
  select: (group: ProxyNode, name: string) => void;
  measure: (run: () => Promise<void>) => void;
  measureNode: (run: () => Promise<void>) => void;
  providersLoading?: boolean;
  save: (patch: Models["Preferences"]) => void;
};

export type LaneHandle = { jump: (name: string) => void };
type LaneProps = GroupListProps & {
  columns: number;
  ref?: Ref<LaneHandle>;
  head: (group: string) => GroupHead;
  patch: (group: string, changes: Partial<GroupHead>) => void;
  scroller: HTMLDivElement;
  initialOffset?: number;
  close?: () => void;
  sharedScroll?: boolean;
};

export function GroupLane({
  groups,
  backend,
  scope,
  columns,
  ref,
  head,
  patch,
  scroller,
  initialOffset = 0,
  sharedScroll = false,
  close,
  settings,
  latency,
  urls,
  busy,
  match,
  searching,
  hidden,
  select,
  measure,
  measureNode,
  providersLoading = false,
  save,
}: LaneProps) {
  const { t } = useI18n();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const icons = useMemo(() => groupIcons(settings, backend.id), [settings, backend.id]);
  const left = settings.proxy_group_tools_position === "left",
    list = useRef<StickyVirtualListHandle>(null);
  const pendingExpandRefresh = useRef(new Set<string>());
  const latestGroupDelay = useRef({
    groups,
    head,
    delayOf: latency.delay,
    groupRevision: latency.groupRevision,
  });
  latestGroupDelay.current = {
    groups,
    head,
    delayOf: latency.delay,
    groupRevision: latency.groupRevision,
  };
  function patchHead(group: string, changes: Partial<GroupHead>) {
    if (changes.open && !head(group).open) {
      const wantsDelay = (changes.sort ?? head(group).sort) === "delay";
      if (wantsDelay) pendingExpandRefresh.current.add(group);
      void qc
        .invalidateQueries({
          queryKey: sourceQueryKey("core", backend, "proxies"),
        })
        .finally(() => {
          if (!pendingExpandRefresh.current.delete(group)) return;
          const latest = latestGroupDelay.current;
          const currentGroup = latest.groups.find((item) => item.name === group);
          if (!currentGroup) return;
          const currentHead = latest.head(group);
          if (!currentHead.open || currentHead.sort !== "delay") return;
          const revision = latest.groupRevision(group);
          setDelaySnapshots((previous) => ({
            ...previous,
            [group]: createDelaySnapshot(
              currentGroup.all ?? [],
              (name) => latest.delayOf(name, { group }),
              revision,
            ),
          }));
        });
    }
    patch(group, changes);
  }
  const [locating, setLocating] = useState<string | null>(null);
  const [delaySnapshots, setDelaySnapshots] = useState<Record<string, DelaySnapshot>>({});
  const { member, delay: delayOf, groupRevision, isGroupTesting } = latency;
  const activeSnapshotFor = useCallback(
    (groupName: string) => {
      const stored = delaySnapshots[groupName];
      if (!stored) return undefined;
      return stored.revision === groupRevision(groupName) ? stored : undefined;
    },
    [delaySnapshots, groupRevision],
  );
  useLayoutEffect(() => {
    setDelaySnapshots((previous) => {
      let changed = false;
      const next: Record<string, DelaySnapshot> = {};
      for (const group of groups) {
        const saved = head(group.name);
        const isOpen = searching || !!close || saved.open;
        const wantDelay = isOpen && saved.sort === "delay";
        const members = group.all ?? [];
        const unresolvedWhileLoading =
          providersLoading && members.some((name) => !member(name).node);
        if (!wantDelay || !members.length || unresolvedWhileLoading) {
          if (Object.hasOwn(previous, group.name)) changed = true;
          continue;
        }
        const revision = groupRevision(group.name);
        const existing = previous[group.name];
        if (existing && existing.revision === revision) {
          next[group.name] = existing;
        } else {
          next[group.name] = createDelaySnapshot(
            members,
            (name) => delayOf(name, { group: group.name }),
            revision,
          );
          changed = true;
        }
      }
      if (!changed && Object.keys(previous).length === Object.keys(next).length) return previous;
      return next;
    });
  }, [groups, head, searching, close, providersLoading, member, groupRevision, delayOf]);
  const resortGroup = useCallback(
    (groupName: string) => {
      const group = groups.find((item) => item.name === groupName);
      if (!group) return;
      setDelaySnapshots((previous) => ({
        ...previous,
        [groupName]: createDelaySnapshot(
          group.all ?? [],
          (name) => delayOf(name, { group: groupName }),
          groupRevision(groupName),
        ),
      }));
    },
    [groups, delayOf, groupRevision],
  );
  const anyRegex = groups.some((group) => head(group.name).flags.regex);
  const re2Ready = useRE2(anyRegex);
  const rows = useMemo(() => {
    void re2Ready;
    return groupRows(groups, {
      head,
      member,
      delay: delayOf,
      delaySnapshot: activeSnapshotFor,
      isGroupTesting,
      columns,
      forceOpen: searching || !!close,
      match,
      hideUnavailable: settings.hideUnavailableProxies === true,
      groupByProvider: settings.groupProxiesByProvider === true,
    });
  }, [
    groups,
    head,
    member,
    delayOf,
    activeSnapshotFor,
    isGroupTesting,
    columns,
    searching,
    close,
    match,
    re2Ready,
    settings.hideUnavailableProxies,
    settings.groupProxiesByProvider,
  ]);
  useImperativeHandle(
    ref,
    () => ({
      jump(name) {
        const index = rows.findIndex((row) => isHeader(row) && row.group.name === name);
        if (index >= 0)
          list.current?.scrollToIndex(index, {
            align: "start",
            behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
          });
      },
    }),
    [rows],
  );
  const locateIndex =
    locating === null
      ? -1
      : rows.findIndex(
          (row) =>
            row.kind === "members" &&
            row.group.name === locating &&
            row.names.includes(row.group.now ?? ""),
        );
  const focusLocated = useCallback((button: HTMLButtonElement | null) => {
    if (button) {
      if (!button.disabled) button.focus({ preventScroll: true });
      setLocating(null);
    }
  }, []);
  useLayoutEffect(() => {
    if (locating === null) return;
    if (locateIndex === -1) {
      setLocating(null);
      return;
    }
    list.current?.scrollToIndex(locateIndex, { align: "center", behavior: "auto" });
    const pending = new AbortController();
    const cancel = () => setLocating(null);
    for (const event of ["pointerdown", "keydown", "wheel", "focusin"]) {
      scroller.ownerDocument.addEventListener(event, cancel, {
        capture: true,
        passive: true,
        signal: pending.signal,
      });
    }
    return () => pending.abort();
  }, [locating, locateIndex, scroller]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 5 },
    }),
  );
  const speed = (group: ProxyNode, url?: string) =>
    measure(() => latency.testGroup(group.name, String(settings.proxyTestMode ?? "panel"), url));
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragEnd={({ active, over }) => {
        if (
          over &&
          active.id !== over.id &&
          active.data.current?.scope === over.data.current?.scope
        )
          save({ proxy_group_tools_position: left ? "right" : "left" });
      }}
    >
      <StickyVirtualList
        className="proxy-lane"
        stickyClassName="proxy-sticky-heading"
        ref={list}
        scroller={scroller}
        initialOffset={initialOffset}
        sharedScroll={sharedScroll}
        items={rows}
        isGroupItem={isHeader}
        getItemKey={rowKey}
        estimateGroupItemHeight={82}
        estimateItemHeight={memberRowHeight(columns)}
        renderGroupItem={(row, index, sticky) => (
          <GroupHeader
            group={row.group}
            head={row.head}
            valid={row.valid}
            busy={busy}
            left={left}
            sticky={sticky}
            icon={
              settings.enable_group_icon !== false
                ? (icons.mappings[row.group.name] ?? iconSource(row.group.icon))
                : undefined
            }
            showIcon={settings.enable_group_icon !== false}
            iconSize={icons.size}
            iconMargin={icons.margin}
            customUrl={urls[row.group.name] ?? ""}
            placeholder={
              row.group.testUrl ||
              String(settings.testUrl || "http://cp.cloudflare.com/generate_204")
            }
            patch={(changes) => {
              if (sticky && changes.filter !== undefined)
                list.current?.scrollToIndex(index, {
                  align: "start",
                  behavior: "auto",
                });
              patchHead(row.group.name, changes);
            }}
            toggle={
              close ??
              (() => {
                if (sticky && row.head.open)
                  list.current?.scrollToIndex(index, {
                    align: "start",
                    behavior: "auto",
                  });
                patchHead(row.group.name, { open: !row.head.open });
              })
            }
            locate={() => {
              patchHead(row.group.name, { open: true, filter: "" });
              setLocating(row.group.name);
            }}
            orderStale={row.orderStale}
            resort={() => resortGroup(row.group.name)}
            measure={(url) => speed(row.group, url)}
            saveUrl={(address) =>
              save({
                groupTestUrlsByScope: {
                  [scope]: { [row.group.name]: address },
                },
              })
            }
            extra={
              settings.manageHiddenGroup === true ? (
                <IconBtn
                  bare
                  label={t(hidden(row.group) ? "proxyView.showGroup" : "proxyView.hideGroup", {
                    name: row.group.name,
                  })}
                  onClick={() =>
                    save({
                      hiddenGroupMap: {
                        [backend.id]: { [row.group.name]: !hidden(row.group) },
                      },
                    })
                  }
                >
                  {hidden(row.group) ? (
                    <EyeOff size={18} aria-hidden />
                  ) : (
                    <Eye size={18} aria-hidden />
                  )}
                </IconBtn>
              ) : undefined
            }
          />
        )}
        renderItem={(row, rowIndex) => {
          const start = rows[rowIndex - 1]?.kind === "head" || undefined;
          if (row.kind === "source")
            return (
              <h3 className="proxy-source-heading" data-group-start={start}>
                {row.source}
              </h3>
            );
          if (row.kind === "empty")
            return (
              <Empty size="compact" className="proxy-no-members" data-group-start data-group-end>
                {t("proxyView.noProxies")}
              </Empty>
            );
          return (
            <div
              className="proxy-member-row"
              data-group-start={start}
              data-group-end={rows[rowIndex + 1]?.group !== row.group || undefined}
              data-columns={columns}
              data-group={row.group.name}
              data-source={row.source || undefined}
              style={{
                gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
              }}
            >
              {row.names.map((name, slotIndex) => {
                const resolved = latency.member(name);
                let occ = 0;
                for (let k = 0; k < slotIndex; k++) {
                  if (row.names[k] === name) occ++;
                }
                return (
                  <ProxyItem
                    key={occ ? `${name}\0${occ}` : name}
                    name={name}
                    selectRef={
                      locating === row.group.name && row.group.now === name
                        ? focusLocated
                        : undefined
                    }
                    mini={columns > 1}
                    node={resolved.node}
                    ambiguous={resolved.ambiguous}
                    showType={row.head.showType}
                    selected={row.group.now === name}
                    fixed={row.group.fixed === name}
                    selectable={canOp && canSelect(row.group, backend.kind)}
                    busy={busy}
                    delayValue={latency.delay(name, {
                      group: row.group.name,
                    })}
                    onSelect={() => select(row.group, name)}
                    onDelay={
                      latency.testable(name)
                        ? () => {
                            pendingExpandRefresh.current.delete(row.group.name);
                            measureNode(() => latency.testNode(name, { group: row.group.name }));
                          }
                        : undefined
                    }
                  />
                );
              })}
            </div>
          );
        }}
      />
    </DndContext>
  );
}
