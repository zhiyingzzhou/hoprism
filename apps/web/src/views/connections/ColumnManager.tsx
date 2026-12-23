import {
  closestCenter,
  DndContext,
  type SensorDescriptor,
  type SensorOptions,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { Disclosure } from "@/components/Disclosure";
import { Button, IconBtn } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useI18n } from "@/i18n";
import { ConnectionColumnList, connectionColumnItemClass } from "./ConnectionSettingsFrame";
import { type Field, fieldLabel } from "./model";
import type { Layout } from "./preferences";

function ColumnItem({
  field,
  visible,
  locked,
  toggle,
}: {
  field: Field;
  visible: boolean;
  locked: boolean;
  toggle: () => void;
}) {
  const { t } = useI18n();
  const sort = useSortable({ id: field });
  const label = fieldLabel(field, t);
  return (
    <li
      ref={sort.setNodeRef}
      data-managed-column={field}
      style={{
        transform: CSS.Transform.toString(sort.transform),
        transition: sort.transition,
      }}
      className={connectionColumnItemClass(sort.isDragging)}
    >
      <Checkbox checked={visible} disabled={locked} onCheckedChange={toggle} aria-label={label} />
      <span className="mr-2 flex-1 text-sm text-foreground">{label}</span>
      <IconBtn
        bare
        label={t("conn.dragField", { label })}
        ref={sort.setActivatorNodeRef}
        {...sort.attributes}
        {...sort.listeners}
        style={{
          touchAction: "none",
          cursor: sort.isDragging ? "grabbing" : "grab",
        }}
      >
        <GripVertical />
      </IconBtn>
    </li>
  );
}

export default function ColumnManager({
  layout,
  change,
  sensors,
}: {
  layout: Layout;
  change: (edits: Partial<Layout>) => void;
  sensors: SensorDescriptor<SensorOptions>[];
}) {
  const { t } = useI18n();
  const order = layout.columnOrder;
  const visible = new Set(layout.columns);
  function reorder(from: number, to: number) {
    if (from < 0 || to < 0 || from === to) return;
    const columnOrder = arrayMove(order, from, to);
    change({
      columnOrder,
      columns: columnOrder.filter((field) => visible.has(field)),
    });
  }
  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={({ active, over }) => {
          if (over) reorder(order.indexOf(active.id as Field), order.indexOf(over.id as Field));
        }}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <ConnectionColumnList>
            {order.map((field) => (
              <ColumnItem
                key={field}
                field={field}
                visible={visible.has(field)}
                locked={visible.size === 1 && visible.has(field)}
                toggle={() => {
                  const next = new Set(visible);
                  if (next.has(field)) {
                    if (next.size <= 1) return;
                    next.delete(field);
                  } else next.add(field);
                  change({
                    columns: order.filter((column) => next.has(column)),
                  });
                }}
              />
            ))}
          </ConnectionColumnList>
        </SortableContext>
      </DndContext>
      <Disclosure
        className="mt-3"
        contentClassName="grid gap-2"
        title={t("conn.moreDisplayOptions")}
      >
        <label className="flex items-center gap-2 text-sm text-foreground">
          <Checkbox
            checked={layout.reverse}
            onCheckedChange={(checked) => change({ reverse: checked })}
          />
          {t("conn.reverseChain")}
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <Checkbox
            checked={layout.wide}
            onCheckedChange={(checked) => change({ wide: checked })}
          />
          {t("conn.wideTable")}
        </label>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!Object.keys(layout.widths).length}
          onClick={() => change({ widths: {} })}
        >
          {t("conn.resetWidths")}
        </Button>
      </Disclosure>
    </>
  );
}
