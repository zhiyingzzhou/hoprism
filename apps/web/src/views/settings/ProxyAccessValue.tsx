import { Copy } from "lucide-react";
import { useId, useRef } from "react";
import { Field } from "@/components/panel/Field";
import { IconBtn } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useI18n } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { useApp } from "@/lib/queries/context";

export function CopyValue({
  label,
  text,
  multiline = false,
}: {
  label: string;
  text: string;
  multiline?: boolean;
}) {
  const { t } = useI18n();
  const { notice } = useApp();
  const id = useId();
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const props = { value: text, readOnly: true, dir: "ltr", className: "font-mono" };
  async function copy() {
    try {
      await copyText(text);
      notice(t("cfg.copiedNamed", { label }));
    } catch {
      field.current?.focus();
      field.current?.select();
      notice(t("cfg.selectedUseSystemCopy"), "info");
    }
  }
  return (
    <Field
      layout="stacked"
      label={label}
      htmlFor={id}
      labelAction={
        <IconBtn className="ml-auto" label={t("cfg.copyNamed", { label })} onClick={copy}>
          <Copy />
        </IconBtn>
      }
    >
      {multiline ? (
        <Textarea
          {...props}
          id={id}
          ref={(element) => {
            field.current = element;
          }}
          spellCheck={false}
          rows={3}
        />
      ) : (
        <Input
          {...props}
          id={id}
          ref={(element) => {
            field.current = element;
          }}
        />
      )}
    </Field>
  );
}
