import { useVirtualizer } from "@tanstack/react-virtual";
import { type Ref, useCallback, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { DialogDescription, DialogFooter, DialogFrame, DialogTitle } from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { latencyLabel, latencyTextClass } from "@/lib/delay";
import { useDialogPull } from "@/lib/useDialogPull";
import { cn } from "@/lib/utils";
import { GroupLane, type GroupListProps, type LaneHandle } from "./GroupLane";
import { groupIcons, iconSource } from "./group-icons";
import { columnsFor, compactGroupCards, type GroupHead } from "./group-model";

type Props = GroupListProps & {
  ref: Ref<LaneHandle>;
  scroller: HTMLDivElement;
  initialOffset: number;
  head: (name: string) => GroupHead;
  patch: (name: string, changes: Partial<GroupHead>) => void;
};
export function MobileGroupCards({ ref, scroller, initialOffset, ...props }: Props) {
  const { t } = useI18n();
  const { groups, settings, backend, latency } = props;
  const [active, setActive] = useState<string | null>(null),
    [detail, attachDetail] = useState<HTMLDivElement | null>(null),
    [detailWidth, setDetailWidth] = useState(0);
  useEffect(() => {
    if (!detail) return;
    setDetailWidth(detail.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setDetailWidth(entry.contentRect.width);
    });
    observer.observe(detail);
    return () => observer.disconnect();
  }, [detail]);
  const group = groups.find((item) => item.name === active);
  const cards = useVirtualizer({
    count: Math.ceil(groups.length / 2),
    estimateSize: () => compactGroupCards.height,
    gap: compactGroupCards.gap,
    paddingStart: compactGroupCards.inset,
    paddingEnd: compactGroupCards.inset,
    initialOffset,
    getScrollElement: () => scroller,
    getItemKey: (index) => groups[2 * index]?.name ?? index,
    overscan: 3,
  });
  const icons = useMemo(() => groupIcons(settings, backend.id), [settings, backend.id]);
  const close = useCallback(() => setActive(null), []),
    pull = useDialogPull(close);
  useImperativeHandle(
    ref,
    () => ({
      jump(name) {
        const index = groups.findIndex((item) => item.name === name);
        if (index >= 0) cards.scrollToIndex(Math.floor(index / 2), { align: "start" });
      },
    }),
    [cards, groups],
  );
  return (
    <>
      <div className="proxy-card-grid" style={{ height: cards.getTotalSize() }}>
        {cards.getVirtualItems().map((row) => (
          <div key={row.key} className="proxy-card-pair" style={{ top: row.start }}>
            {groups.slice(row.index * 2, row.index * 2 + 2).map((item) => {
              const icon =
                settings.enable_group_icon === false
                  ? undefined
                  : (icons.mappings[item.name] ?? iconSource(item.icon));
              const delay = item.now ? latency.delay(item.now, { group: item.name }) : undefined;
              return (
                <article key={item.name} className="proxy-summary-card" data-card-group={item.name}>
                  <Button
                    type="button"
                    variant="plain"
                    className="proxy-card-open"
                    aria-label={t("proxyView.openGroup", { name: item.name })}
                    aria-haspopup="dialog"
                    onClick={() => {
                      setActive(item.name);
                      void qc.invalidateQueries({
                        queryKey: sourceQueryKey("core", backend, "proxies"),
                      });
                    }}
                  >
                    <strong>{item.name}</strong>
                    <small>
                      {item.type} · {item.all?.length ?? 0}
                    </small>
                    <span>{item.now ?? "—"}</span>
                    {icon && (
                      <img
                        alt=""
                        referrerPolicy="no-referrer"
                        src={icon}
                        style={{ width: icons.size, height: icons.size }}
                      />
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className={cn(
                      "proxy-card-delay tabular-nums font-mono",
                      delay ? latencyTextClass(delay) : "text-muted-foreground",
                    )}
                    disabled={props.busy || !item.all?.length}
                    aria-label={t("proxyView.testGroup", { name: item.name })}
                    onClick={() =>
                      props.measure(() =>
                        latency.testGroup(item.name, String(settings.proxyTestMode ?? "panel")),
                      )
                    }
                  >
                    {delay ? latencyLabel(delay, true) : t("proxyView.testShort")}
                  </Button>
                </article>
              );
            })}
          </div>
        ))}
      </div>
      {group && (
        <DialogFrame
          open
          onClose={close}
          contentRef={pull}
          showCloseButton={false}
          sheet
          aria-label={group.name}
          height="workspace"
          className="max-h-[85dvh]"
        >
          <DialogTitle asChild>
            <span className="sr-only">{group.name}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">{t("proxyView.groupDetails")}</DialogDescription>
          <ScrollArea
            className="proxy-card-area min-h-0 flex-1"
            viewportRef={attachDetail}
            viewportClassName="proxy-card-detail proxy-list-area"
          >
            {detail && (
              <GroupLane
                {...props}
                groups={[group]}
                scroller={detail}
                columns={columnsFor(
                  detailWidth || detail.clientWidth || document.documentElement.clientWidth,
                  settings.proxy_layout_column,
                )}
                close={close}
              />
            )}
          </ScrollArea>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={close}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </>
  );
}
