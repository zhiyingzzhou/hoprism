import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownToLine, ArrowUpToLine, Trash2, Undo2 } from "lucide-react";
import { useMemo, useRef } from "react";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { iconSource } from "@/views/proxies/group-icons";

type Side = "prepend" | "append";
export type SequenceRow = {
  part: Side | "original";
  position: number;
  name: string;
  detail: string;
  title: string;
  policy?: string;
  icon?: string;
};
export function describeEntry(entry: unknown, section: "rules" | "proxy-groups" | "proxies") {
  if (typeof entry === "string" && section === "rules") {
    const rule = entry.replace(/,no-resolve$/i, ""),
      first = rule.indexOf(","),
      last = rule.lastIndexOf(",");
    return {
      name: entry,
      title: first < 0 ? entry : rule.slice(first + 1, last) || "-",
      detail: first < 0 ? "" : rule.slice(0, first),
      policy: first < 0 ? undefined : rule.slice(last + 1),
    };
  }
  const item = entry as { name?: string; type?: string; icon?: string } | null,
    name = typeof entry === "string" ? entry : String(item?.name ?? "");
  return {
    name,
    title: name,
    detail: String(item?.type ?? ""),
    icon: section === "proxy-groups" ? iconSource(item?.icon) : undefined,
  };
}
const keyFor = (row: SequenceRow) => `${row.part}:${row.position}`;

function Item({
  row,
  removed,
  move,
  remove,
}: {
  row: SequenceRow;
  removed: boolean;
  move?: () => void;
  remove: () => void;
}) {
  const { t } = useI18n();
  const sortable = row.part !== "original";
  const sort = useSortable({ id: keyFor(row), disabled: !sortable });
  const caption = (
    <span
      data-tooltip-content={row.title}
      className={cn(
        "block truncate text-panel-title font-bold text-foreground",
        removed && "line-through",
      )}
    >
      {row.title}
    </span>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: virtualized list item inside positioned wrapper
    <div
      role="listitem"
      ref={sort.setNodeRef}
      style={{
        transform: CSS.Transform.toString(sort.transform),
        transition: sort.transition,
      }}
      className={cn(
        "flex h-14 items-center gap-2 rounded-xl px-3 text-sm font-medium",
        removed ? "bg-destructive/12" : sortable ? "bg-success/12" : "bg-muted/70",
      )}
    >
      {row.icon && (
        <img
          src={row.icon}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="mr-1.5 max-h-10 w-8 shrink-0 rounded-md object-contain"
        />
      )}
      <div className="min-w-0 flex-1">
        {sortable ? (
          <Button
            type="button"
            variant="plain"
            className="profile-title-action cursor-move touch-none block w-full text-left"
            aria-label={t("ui.profiles.sequenceDrag", { name: row.name })}
            ref={sort.setActivatorNodeRef}
            {...sort.attributes}
            {...sort.listeners}
          >
            {caption}
          </Button>
        ) : (
          caption
        )}
        {row.detail && (
          <span
            className={cn(
              "flex items-center justify-between pt-0.5",
              row.policy && "max-w-prose gap-2",
            )}
          >
            <Tag tone="primary" className="mr-2">
              {row.detail}
            </Tag>
            {row.policy && (
              <span className="truncate text-control text-muted-foreground">{row.policy}</span>
            )}
          </span>
        )}
      </div>
      {move && (
        <IconBtn
          bare
          label={
            row.part === "prepend" ? t("ui.profiles.moveAppend") : t("ui.profiles.movePrepend")
          }
          onClick={move}
        >
          {row.part === "prepend" ? <ArrowDownToLine /> : <ArrowUpToLine />}
        </IconBtn>
      )}
      <IconBtn
        bare
        tone={removed ? "default" : "destructive"}
        label={
          removed
            ? t("ui.profiles.restoreItem", { name: row.name })
            : t("ui.profiles.deleteItem", { name: row.name })
        }
        onClick={remove}
      >
        {removed ? <Undo2 /> : <Trash2 />}
      </IconBtn>
    </div>
  );
}

export function ProfileSequenceList({
  rows,
  deleted,
  reorder,
  toggle,
  transfer,
}: {
  rows: SequenceRow[];
  deleted: string[];
  reorder: (part: Side, from: number, to: number) => void;
  toggle: (row: SequenceRow) => void;
  transfer?: (row: SequenceRow) => void;
}) {
  const { t } = useI18n();
  const scroll = useRef<HTMLDivElement>(null),
    ids = useMemo(() => rows.map(keyFor), [rows]),
    rowById = useMemo(() => new Map(rows.map((row) => [keyFor(row), row])), [rows]),
    sortableIds = useMemo(() => rows.filter((row) => row.part !== "original").map(keyFor), [rows]),
    removed = useMemo(() => new Set(deleted), [deleted]);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 56,
    gap: 8,
    overscan: 8,
    getItemKey: (index) => ids[index] ?? index,
  });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (!over || active.id === over.id) return;
        const from = rowById.get(String(active.id)),
          to = rowById.get(String(over.id));
        if (from && to && from.part !== "original" && from.part === to.part)
          reorder(from.part, from.position, to.position);
      }}
    >
      <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
        {/* biome-ignore lint/a11y/useSemanticElements: virtualized list uses positioned spacer wrapper */}
        <div
          ref={scroll}
          role="list"
          aria-label={t("ui.profiles.sequenceListAria")}
          className="min-h-0 overflow-y-auto"
        >
          <div className="relative" style={{ height: list.getTotalSize() }}>
            {list.getVirtualItems().map((entry) => {
              const row = rows[entry.index];
              if (!row) return null;
              return (
                <div key={entry.key} className="absolute w-full" style={{ top: entry.start }}>
                  <Item
                    row={row}
                    removed={row.part === "original" && removed.has(row.name)}
                    remove={() => toggle(row)}
                    move={transfer && row.part !== "original" ? () => transfer(row) : undefined}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </SortableContext>
    </DndContext>
  );
}
