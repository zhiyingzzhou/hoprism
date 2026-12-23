import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, GripVertical, Trash2 } from "lucide-react";
import { DelayBadge } from "@/components/panel/DelayBadge";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { historyLatency } from "@/lib/delay";
import type { ProxyNode } from "@/lib/queries/core";
import type { Hop } from "@/lib/queries/profiles";
import { cn } from "@/lib/utils";

export const keyOf = (hop: Hop) => JSON.stringify([hop.profile, hop.node]);
export function SortableProxyChainItem({
  hop,
  node,
  source,
  showSource,
  accessibleName,
  index,
  count,
  disabled,
  onRemove,
}: {
  hop: Hop;
  node?: ProxyNode;
  source?: string;
  showSource: boolean;
  accessibleName: string;
  index: number;
  count: number;
  disabled: boolean;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const sort = useSortable({ id: keyOf(hop), disabled });
  const isFirst = index === 0,
    isLast = index === count - 1 && count > 1;
  const roleLabel = isFirst
    ? t("ui.proxyChain.entry")
    : isLast
      ? t("ui.proxyChain.exit")
      : undefined;
  const delay = historyLatency(node?.history?.at(-1)?.delay);
  return (
    <li
      ref={sort.setNodeRef}
      style={{
        transform: CSS.Transform.toString(sort.transform),
        transition: sort.transition,
      }}
    >
      <div
        className={cn(
          "surface-inset grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-3 py-2.5",
          sort.isDragging && "opacity-50 shadow-float",
        )}
      >
        <Button
          type="button"
          variant="plain"
          ref={sort.setActivatorNodeRef}
          {...sort.attributes}
          {...sort.listeners}
          disabled={disabled}
          aria-label={t("ui.proxyChain.drag", { name: accessibleName })}
          data-tooltip-content={showSource ? accessibleName : undefined}
          className="row-span-2 grid size-8 cursor-grab touch-none place-items-center rounded-full text-muted-foreground hover:bg-muted active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </Button>
        <span
          className="min-w-0 truncate text-sm leading-5 font-medium"
          data-tooltip-content={source ? `${source} · ${hop.node}` : hop.node}
        >
          {hop.node}
        </span>
        <div className="col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {showSource && (
            <span className="min-w-0 basis-full wrap-anywhere text-xs leading-4 text-muted-foreground">
              {source
                ? t("ui.proxyChain.fromProfile", { source })
                : t("ui.proxyChain.unknownSource")}
            </span>
          )}
          <Tag tone={isFirst ? "success" : isLast ? "warning" : "primary"}>
            {roleLabel ?? index + 1}
          </Tag>
          {node?.type && <Tag>{node.type}</Tag>}
          {delay.state !== "untested" && <DelayBadge value={delay} unit />}
        </div>
        <IconBtn
          className="col-start-3 row-span-2 row-start-1 hover:text-destructive-text"
          label={t("ui.proxyChain.remove", { name: accessibleName })}
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 />
        </IconBtn>
      </div>
      {index < count - 1 && !sort.isDragging && (
        <ArrowDown aria-hidden className="mx-auto my-0.5 size-3.5 text-muted-foreground" />
      )}
    </li>
  );
}
