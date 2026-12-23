import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Empty } from "@/components/panel/Empty";
import { ProxyItem } from "@/components/proxies/ProxyItem";
import { Button } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useWindowWidth } from "@/hooks/useWindowWidth";
import { useI18n } from "@/i18n";
import { useAction, useApp } from "@/lib/queries/context";
import type { Hop, Profile } from "@/lib/queries/profiles";
import { columnsFor, memberRowHeight } from "./group-model";
import type { ProxyLatency } from "./useLatency";

type Row = {
  kind: "source" | "nodes";
  profile: Profile;
  items: string[];
  key: string;
};
type Props = {
  active: Profile;
  profiles: Profile[];
  group: string;
  mode: string;
  members: string[];
  draft: Hop[];
  disabled: boolean;
  configuredColumns: unknown;
  latency: ProxyLatency;
  add: (hop: Hop) => void;
};
export function ChainCandidates({
  active,
  profiles,
  group,
  mode,
  members,
  draft,
  disabled,
  configuredColumns,
  latency,
  add,
}: Props) {
  const { t } = useI18n();
  const { width } = useWindowWidth(),
    columns = columnsFor(width, configuredColumns),
    action = useAction(),
    { notice } = useApp(),
    scroll = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => {
    const result: Row[] = [],
      known = new Set(active.nodes),
      main = mode === "global" ? active.nodes : members.filter((name) => known.has(name));
    const append = (profile: Profile, items: string[], section: string) => {
      for (let index = 0; index < items.length; index += columns)
        result.push({
          kind: "nodes",
          profile,
          items: items.slice(index, index + columns),
          key: JSON.stringify([section, profile.id, index]),
        });
    };
    append(active, main, "group");
    const included = new Set(main);
    for (const profile of profiles) {
      const items =
        profile.id === active.id
          ? profile.nodes.filter((name) => !included.has(name))
          : profile.nodes;
      if (!items.length) continue;
      result.push({
        kind: "source",
        profile,
        items,
        key: JSON.stringify(["source", profile.id]),
      });
      if (expanded.has(profile.id)) append(profile, items, "subscription");
    }
    return result;
  }, [active, profiles, mode, members, columns, expanded]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: (index) =>
      rows[index]?.kind === "source"
        ? index > 0 && rows[index - 1]?.kind === "nodes"
          ? 56
          : 44
        : memberRowHeight(columns),
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 5,
  });
  return (
    <ScrollArea
      className="chain-candidate-area"
      viewportRef={scroll}
      viewportClassName="chain-candidate-list"
      viewportProps={{ "aria-label": t("chain.candidatesLabel") }}
    >
      <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
        {virtual.getVirtualItems().map((slot) => {
          const row = rows[slot.index];
          if (!row) return null;
          const source = row.profile.id,
            live = source === active.id,
            afterNodes = slot.index > 0 && rows[slot.index - 1]?.kind === "nodes";
          return (
            <div
              key={slot.key}
              ref={virtual.measureElement}
              data-index={slot.index}
              style={{
                position: "absolute",
                insetInline: 0,
                top: 0,
                transform: `translateY(${slot.start}px)`,
              }}
            >
              {row.kind === "source" ? (
                <div className="chain-source-row" data-after-nodes={afterNodes || undefined}>
                  <Button
                    type="button"
                    variant="plain"
                    className="chain-source"
                    aria-expanded={expanded.has(source)}
                    aria-label={t(
                      expanded.has(source) ? "chain.collapseProfile" : "chain.expandProfile",
                      { name: row.profile.name },
                    )}
                    onClick={() =>
                      setExpanded((previous) => {
                        const next = new Set(previous);
                        if (!next.delete(source)) next.add(source);
                        return next;
                      })
                    }
                  >
                    {expanded.has(source) ? (
                      <ChevronUp aria-hidden className="size-4" />
                    ) : (
                      <ChevronDown aria-hidden className="size-4" />
                    )}
                    {row.profile.name}
                    <small>{t("chain.nodeCount", { count: row.items.length })}</small>
                  </Button>
                </div>
              ) : (
                <div
                  className="proxy-member-row"
                  data-columns={columns}
                  style={{
                    gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
                  }}
                >
                  {row.items.map((name, index) => {
                    const node = live ? latency.member(name).node : undefined;
                    const step = draft.findIndex(
                      (hop) => hop.profile === source && hop.node === name,
                    );
                    return (
                      <ProxyItem
                        key={JSON.stringify([name, index])}
                        name={name}
                        node={node}
                        sourceLabel={!node ? row.profile.name : undefined}
                        mini={columns > 1}
                        selectable={!disabled && !!group}
                        busy={action.isPending}
                        selected={step >= 0}
                        hopNumber={step >= 0 ? step + 1 : undefined}
                        showType
                        ambiguous={false}
                        delayValue={node ? latency.delay(name, { group }) : undefined}
                        onSelect={() => add({ profile: source, node: name })}
                        onDelay={
                          node
                            ? () => {
                                void latency.testNode(name, { group }).catch((error: unknown) => {
                                  if (error instanceof Error && error.name === "AbortError") return;
                                  notice(
                                    error instanceof Error
                                      ? error.message
                                      : t("app.delay.probeIncomplete"),
                                    "error",
                                  );
                                });
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {!rows.length && <Empty size="compact">{t("chain.noAvailableNodes")}</Empty>}
    </ScrollArea>
  );
}
