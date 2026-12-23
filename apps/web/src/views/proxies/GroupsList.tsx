import { useEffect, useMemo, useRef, useState } from "react";
import { ProxyGroupNavigator } from "@/components/proxies/ProxyGroupNavigator";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useWindowWidth } from "@/hooks/useWindowWidth";
import { GroupLane, type GroupListProps, type LaneHandle } from "./GroupLane";
import { columnsFor } from "./group-model";
import { MobileGroupCards } from "./MobileGroupCards";
import { useGroupHeads } from "./useGroupHeads";

export function GroupsList(props: GroupListProps) {
  const { width } = useWindowWidth(),
    { settings, groups } = props;
  const split = settings.twoColumnProxyGroup === true && groups.length > 1;
  return (
    <GroupLayout
      key={`${props.scope}:${props.mode}:${split ? (width <= 768 ? "cards" : "split") : "list"}`}
      {...props}
      width={width}
      split={split}
    />
  );
}

function GroupLayout({
  width,
  split,
  ...props
}: GroupListProps & { width: number; split: boolean }) {
  const { settings, groups, scope, backend, profile, mode } = props,
    compact = split && width <= 768;
  const [scroller, attachScroll] = useState<HTMLDivElement | null>(null),
    laneRefs = useRef<(LaneHandle | null)[]>([]);
  const [available, setAvailable] = useState(0);
  useEffect(() => {
    if (!scroller) return;
    const perLane = split && !compact ? 2 : 1;
    let lastCols = -1;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const nextWidth = entry.contentRect.width;
      const nextCols = columnsFor(nextWidth / perLane, settings.proxy_layout_column);
      if (nextCols !== lastCols) {
        lastCols = nextCols;
        setAvailable(nextWidth);
      }
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller, split, compact, settings.proxy_layout_column]);
  const defaultSort =
    settings.proxySort === "name" || settings.proxySort === "delay"
      ? settings.proxySort
      : "original";
  const heads = useGroupHeads(
    `hoprism.proxy.heads:${scope}`,
    defaultSort,
    backend.id,
    profile,
    !split && width >= 900 && !props.searching ? groups[0]?.name : undefined,
  );
  const scrollKey = `hoprism.proxy.scroll:${scope}:${mode}${split ? (compact ? ":cards" : ":split") : ""}`;
  const [initialOffset] = useState(() => {
    try {
      return Math.max(0, Number(localStorage.getItem(scrollKey)) || 0);
    } catch {
      return 0;
    }
  });
  const offset = useRef(initialOffset);
  useEffect(() => {
    const persist = () => {
      try {
        localStorage.setItem(scrollKey, String(offset.current));
      } catch {}
    };
    window.addEventListener("pagehide", persist);
    return () => {
      window.removeEventListener("pagehide", persist);
      persist();
    };
  }, [scrollKey]);
  const lanes = useMemo(
    () =>
      split && !compact
        ? [
            groups.filter((_, index) => index % 2 === 0),
            groups.filter((_, index) => index % 2 === 1),
          ]
        : [groups],
    [split, compact, groups],
  );
  const names = useMemo(() => groups.map((group) => group.name), [groups]);
  const columns = columnsFor(
    (available || width) / (split && !compact ? 2 : 1),
    settings.proxy_layout_column,
  );
  return (
    <div className="proxy-list-area">
      <ScrollArea
        className="h-full"
        viewportRef={attachScroll}
        viewportClassName="proxy-list-scroll"
        viewportProps={{
          "data-layout": compact ? "cards" : split ? "dual" : "single",
          onScroll: (event) => {
            offset.current = event.currentTarget.scrollTop;
          },
        }}
      >
        {scroller &&
          (compact ? (
            <MobileGroupCards
              {...props}
              {...heads}
              ref={(handle) => {
                laneRefs.current[0] = handle;
              }}
              scroller={scroller}
              initialOffset={initialOffset}
            />
          ) : (
            <div
              className="proxy-lanes"
              style={{
                gridTemplateColumns: `repeat(${lanes.length},minmax(0,1fr))`,
              }}
            >
              {lanes.map((lane, lanePos) => (
                <GroupLane
                  key={lane[0]?.name ?? `lane-${lanePos}`}
                  {...props}
                  {...heads}
                  groups={lane}
                  sharedScroll={split}
                  columns={columns}
                  ref={(handle) => {
                    laneRefs.current[lanePos] = handle;
                  }}
                  scroller={scroller}
                  initialOffset={initialOffset}
                />
              ))}
            </div>
          ))}
      </ScrollArea>
      <ProxyGroupNavigator
        proxyGroupNames={names}
        enableHoverJump={!compact && settings.enable_hover_jump_navigator !== false}
        hoverDelay={Number(settings.hover_jump_navigator_delay ?? 280)}
        onGroupLocation={(name) => {
          const position = names.indexOf(name);
          if (position >= 0) laneRefs.current[split && !compact ? position % 2 : 0]?.jump(name);
        }}
      />
    </div>
  );
}
