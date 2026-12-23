import { useId, useState } from "react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { useI18n } from "@/i18n";
import { mergeDescribedBy, useFieldControl } from "@/lib/form-validation";
import { cn } from "@/lib/utils";
import { Field } from "./panel/Field";
import { Button, FieldTrigger } from "./ui/Button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "./ui/Dialog";
import { inputFieldClassName } from "./ui/Input";

function HexInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const field = useFieldControl();
  return (
    <HexColorInput
      id={field?.controlId}
      data-field-id={field?.fieldId}
      aria-describedby={mergeDescribedBy(field?.hintId, field?.errorId)}
      aria-invalid={field?.invalid ? true : undefined}
      className={cn(inputFieldClassName, "font-mono")}
      color={value}
      onChange={onChange}
      prefixed
    />
  );
}

export function ColorField({
  label,
  value,
  customized,
  onChange,
}: {
  label: string;
  value: string;
  customized: boolean;
  onChange: (value: string | null) => void;
}) {
  const id = useId();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Field label={label} htmlFor={id} layout="stacked">
      <FieldTrigger id={id} type="button" className="justify-start" onClick={() => setOpen(true)}>
        <span aria-hidden className="size-4 rounded-sm border" style={{ backgroundColor: value }} />
        {value.toUpperCase()}
      </FieldTrigger>
      <DialogFrame
        open={open}
        size="sm"
        onClose={() => setOpen(false)}
        className="sm:max-w-xs"
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className="sr-only">{t("ui.colorField.hexLabel")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <HexColorPicker color={value} onChange={onChange} style={{ width: "100%" }} />
          <Field label={t("ui.colorField.hexLabel")} layout="stacked">
            <HexInput value={value} onChange={onChange} />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={!customized}
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
          >
            {t("ui.colorField.useDefault")}
          </Button>
        </DialogFooter>
      </DialogFrame>
    </Field>
  );
}
