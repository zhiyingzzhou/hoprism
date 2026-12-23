import { Copy, Pencil, Trash2 } from "lucide-react";
import { IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import type { IndexedRule } from "@/views/rules/model";
import { RuleLineContent } from "@/views/rules/RuleSkeleton";

export function RuleItem({
  rule,
  copy,
  edit,
  remove,
}: {
  rule: IndexedRule;
  copy: () => void;
  edit?: () => void;
  remove?: () => void;
}) {
  const { t } = useI18n();
  return (
    <RuleLineContent
      ordinal={rule.index + 1}
      criterion={rule.payload || "—"}
      type={rule.type}
      policy={rule.proxy}
      tools={
        <>
          <IconBtn label={t("ui.ruleItem.copy")} onClick={copy}>
            <Copy size={16} />
          </IconBtn>
          {edit && (
            <IconBtn label={t("ui.ruleItem.edit")} onClick={edit}>
              <Pencil size={16} />
            </IconBtn>
          )}
          {remove && (
            <IconBtn tone="destructive" label={t("ui.ruleItem.delete")} onClick={remove}>
              <Trash2 size={16} />
            </IconBtn>
          )}
        </>
      }
    />
  );
}
