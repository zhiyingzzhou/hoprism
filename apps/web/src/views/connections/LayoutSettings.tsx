import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useI18n } from "@/i18n";
import ColumnManager from "./ColumnManager";
import {
  ConnectionCardLinesFrame,
  ConnectionCardSettingsContent,
  ConnectionReverseSetting,
} from "./ConnectionSettingsFrame";
import { type Field, fieldLabel, fields, isField } from "./model";
import { compactLines, detailedLines, type Layout } from "./preferences";

type Props = { layout: Layout; change: (edits: Partial<Layout>) => void };
function useLayoutSensors() {
  return useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 160, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
}
function FieldChip({ field, children }: { field: Field; children: React.ReactNode }) {
  const { t } = useI18n();
  const sort = useSortable({ id: field });
  return (
    <div
      ref={sort.setNodeRef}
      style={{
        transform: CSS.Transform.toString(sort.transform),
        transition: sort.transition,
      }}
      className="layout-chip"
    >
      <Button
        variant="plain"
        type="button"
        className="layout-handle"
        {...sort.attributes}
        {...sort.listeners}
        aria-label={t("conn.dragField", { label: fieldLabel(field, t) })}
        data-tooltip-content={t("conn.dragReorderTooltip")}
      >
        <GripVertical size={14} />
      </Button>
      {children}
    </div>
  );
}
function CardLine({ index, children }: { index: number; children: React.ReactNode }) {
  const drop = useDroppable({ id: `line:${index}` });
  return (
    <div ref={drop.setNodeRef} className="layout-line" data-over={drop.isOver}>
      {children}
    </div>
  );
}
function CardLines({ layout, change }: Props) {
  const { t } = useI18n();
  const sensors = useLayoutSensors(),
    lines = layout.lines,
    used = lines.flat(),
    available = fields.filter((field) => !used.includes(field)),
    [target, setTarget] = useState(0);
  const active = Math.min(target, lines.length - 1);
  function move(field: Field, index: number, position?: number) {
    const next = lines.map((line) => line.filter((item) => item !== field));
    const targetLine = next[index];
    if (!targetLine) return;
    targetLine.splice(position ?? targetLine.length, 0, field);
    change({ lines: next });
  }
  return (
    <ConnectionCardLinesFrame
      presets={
        <>
          <Button size="sm" variant="ghost" onClick={() => change({ lines: compactLines })}>
            {t("conn.compactCards")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => change({ lines: detailedLines })}>
            {t("conn.detailedCards")}
          </Button>
        </>
      }
      rows={
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active: drag, over }) => {
            if (!isField(drag.id) || !over || drag.id === over.id) return;
            const dest = String(over.id),
              index = dest.startsWith("line:")
                ? Number(dest.slice(5))
                : lines.findIndex((line) => line.includes(dest as Field));
            if (index >= 0 && index < lines.length) {
              const targetLine = lines[index];
              move(
                drag.id,
                index,
                targetLine && isField(dest) ? targetLine.indexOf(dest) : undefined,
              );
            }
          }}
        >
          {(() => {
            const seen = new Map<string, number>();
            return lines.map((line, linePos) => {
              const base = line.join(",") || "empty";
              const count = (seen.get(base) ?? 0) + 1;
              seen.set(base, count);
              return (
                <CardLine key={count === 1 ? base : `${base}#${count}`} index={linePos}>
                  <Button
                    variant="plain"
                    type="button"
                    className="line-target"
                    aria-pressed={linePos === active}
                    onClick={() => setTarget(linePos)}
                  >
                    {t("conn.lineIndex", { index: linePos + 1 })}
                  </Button>
                  <SortableContext items={line} strategy={rectSortingStrategy}>
                    {line.map((field) => {
                      const label = fieldLabel(field, t);
                      return (
                        <FieldChip key={field} field={field}>
                          <span>{label}</span>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t("conn.removeField", { label })}
                            disabled={used.length === 1}
                            onClick={() =>
                              change({
                                lines: lines.map((row) => row.filter((item) => item !== field)),
                              })
                            }
                          >
                            <X />
                          </Button>
                        </FieldChip>
                      );
                    })}
                  </SortableContext>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("conn.deleteLine", { index: linePos + 1 })}
                    disabled={lines.length === 1 || used.length === line.length}
                    onClick={() =>
                      change({
                        lines: lines.filter((_, position) => position !== linePos),
                      })
                    }
                  >
                    <Trash2 />
                  </Button>
                </CardLine>
              );
            });
          })()}
        </DndContext>
      }
      add={
        <Button
          size="sm"
          variant="outline"
          disabled={lines.length >= 6}
          onClick={() => {
            change({ lines: [...lines, []] });
            setTarget(lines.length);
          }}
        >
          {t("conn.addLine")}
        </Button>
      }
      hint={t("conn.cardLinesHint", { line: active + 1 })}
      fields={available.map((field) => {
        const label = fieldLabel(field, t);
        return (
          <Button
            size="sm"
            variant="ghost"
            key={field}
            aria-label={t("conn.addField", { label })}
            onClick={() => move(field, active)}
          >
            {label}
          </Button>
        );
      })}
    />
  );
}
export default function LayoutSettings({ layout, change }: Props) {
  const { t } = useI18n();
  const sensors = useLayoutSensors();
  if (!layout.cards) return <ColumnManager layout={layout} change={change} sensors={sensors} />;
  return (
    <ConnectionCardSettingsContent>
      <CardLines layout={layout} change={change} />
      <ConnectionReverseSetting>
        <label>
          <Checkbox
            checked={layout.reverse}
            onCheckedChange={(checked) => change({ reverse: checked })}
          />{" "}
          {t("conn.reverseChain")}
        </label>
      </ConnectionReverseSetting>
    </ConnectionCardSettingsContent>
  );
}
