import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ComponentType, ReactNode } from "react";
import { type ItemProps, LayoutItem } from "./LayoutSidebar";

function SortableItem(props: ItemProps) {
  const sort = useSortable({ id: props.item.path });
  return (
    <LayoutItem
      {...props}
      sort={{ ...sort, transformStyle: CSS.Transform.toString(sort.transform) }}
    />
  );
}
export default function SortableMenu({
  order,
  save,
  children,
}: {
  order: string[];
  save: (order: string[]) => void;
  children: (entry: ComponentType<ItemProps>) => ReactNode;
}) {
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
        const source = order.indexOf(String(active.id)),
          target = order.indexOf(String(over.id));
        if (source >= 0 && target >= 0) save(arrayMove(order, source, target));
      }}
    >
      <SortableContext items={order} strategy={verticalListSortingStrategy}>
        {children(SortableItem)}
      </SortableContext>
    </DndContext>
  );
}
