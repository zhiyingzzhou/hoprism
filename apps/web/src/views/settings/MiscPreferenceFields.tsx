import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Field } from "@/components/panel/Field";
import { Checkbox } from "@/components/ui/Checkbox";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { fixedColumnCount, fixedColumnCounts } from "../proxies/group-model";
import { type MiscField, miscPreferenceFields } from "./catalog";

export { closeOldConnections, nodeColumns } from "./catalog";

type Editor = { values: Models["Preferences"]; change: (changes: Models["Preferences"]) => void };

export function MiscPreferenceControl({
  field,
  values,
  change,
  size = "default",
}: Editor & {
  field: MiscField;
  size?: "sm" | "default";
}) {
  const { t } = useI18n();
  const automaticColumns = { label: t("pref.columnsAuto"), value: "6" };
  const columnOptions = [
    automaticColumns,
    ...fixedColumnCounts.map((count) => ({ label: String(count), value: String(count) })),
  ];
  const current = values[field.key];
  const input = {
    id: field.id,
    "aria-label": field.label,
  };
  switch (field.type) {
    case "check":
      return (
        <Checkbox
          {...input}
          checked={current === true}
          onCheckedChange={(checked) => change({ [field.key]: checked })}
        />
      );
    case "select":
      return (
        <Choice
          {...input}
          size={size}
          options={columnOptions}
          value={String(fixedColumnCount(current) ?? automaticColumns.value)}
          onValueChange={(value) => change({ [field.key]: Number(value) })}
        />
      );
    case "url":
      return (
        <Input
          {...input}
          type="url"
          dir="ltr"
          spellCheck={false}
          required
          pattern="https?://.+"
          value={String(current ?? "http://cp.cloudflare.com/generate_204")}
          onChange={(event) => change({ [field.key]: event.target.value })}
        />
      );
    case "number":
      return (
        <Input
          {...input}
          type="number"
          step={1}
          min={field.min}
          max={field.max}
          required
          value={String(current ?? field.initial)}
          disabled={
            field.key === "auto_delay_detection_interval_minutes" &&
            values.enable_auto_delay_detection !== true
          }
          onBlur={
            field.key === "auto_delay_detection_interval_minutes"
              ? (event) => {
                  if (event.currentTarget.validity.valid) return;
                  const minutes = Math.round(event.currentTarget.valueAsNumber);
                  change({
                    [field.key]: Number.isFinite(minutes)
                      ? Math.min(field.max, Math.max(field.min, minutes))
                      : field.initial,
                  });
                }
              : undefined
          }
          onChange={(event) =>
            change({ [field.key]: event.target.value === "" ? "" : event.target.valueAsNumber })
          }
        />
      );
  }
}

export function MiscPreferenceFields({ editor }: { editor?: Editor }) {
  useI18n();
  return (
    <div className="form-grid" aria-hidden={editor ? undefined : true}>
      {miscPreferenceFields.map((field) => (
        <Field
          key={field.key}
          label={field.label}
          required={
            field.type === "url" ||
            (field.type === "number" &&
              (field.key !== "auto_delay_detection_interval_minutes" ||
                editor?.values.enable_auto_delay_detection === true))
          }
          layout={field.type === "check" ? "inline" : "stacked"}
          className={field.type === "check" ? "check-label" : undefined}
          data-placeholder-field={editor ? undefined : field.label}
          hint={field.hint}
        >
          {editor ? (
            <MiscPreferenceControl field={field} {...editor} />
          ) : (
            <SkeletonBlock
              shape="rect"
              className={`setting-placeholder-${field.type === "check" || field.type === "select" ? field.type : "input"}`}
            />
          )}
        </Field>
      ))}
    </div>
  );
}
