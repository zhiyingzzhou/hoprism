import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { useAction } from "@/lib/queries/context";
import { updatePreferences } from "@/lib/queries/settings";

const optionKeys = {
  details: "rules.optionDetails",
  disconnect: "rules.optionDisconnect",
  node: "rules.optionNode",
  delay: "rules.optionDelay",
  cards: "rules.optionCards",
} as const;
export type Options = Record<keyof typeof optionKeys, boolean>;
export const defaultOptions: Options = {
  details: false,
  disconnect: false,
  node: true,
  delay: false,
  cards: false,
};
export default function RuleOptions({
  preferences,
  close,
  startBatch,
}: {
  preferences: Options;
  close: () => void;
  startBatch?: () => void;
}) {
  const { t } = useI18n();
  const [pending, setPending] = useState<Partial<Options> | null>(null),
    action = useAction();
  function save(key: keyof Options, checked: boolean) {
    const edit = { [key]: checked };
    setPending(edit);
    action.mutate(
      { run: () => updatePreferences({ ruleOptions: edit }), keys: [] },
      { onSettled: () => setPending(null) },
    );
  }
  return (
    <ModalDialog
      open
      compact
      title={t("rules.optionsTitle")}
      disableOk
      cancelBtn={t("rules.close")}
      loading={!!pending}
      onCancel={close}
      onClose={() => !pending && close()}
      footerActions={
        startBatch && (
          <Button type="button" variant="outline" disabled={!!pending} onClick={startBatch}>
            {t("rules.bulkActions")}
          </Button>
        )
      }
    >
      <ul className="divide-y divide-border/60">
        {(Object.entries(optionKeys) as [keyof Options, (typeof optionKeys)[keyof Options]][]).map(
          ([key, labelKey]) => (
            <li key={key}>
              <label className="flex cursor-pointer items-center justify-between gap-4 py-3 text-sm font-medium text-foreground">
                <span>{t(labelKey)}</span>
                <Checkbox
                  disabled={!!pending}
                  checked={pending?.[key] ?? preferences[key]}
                  onCheckedChange={(checked) => save(key, checked)}
                />
              </label>
            </li>
          ),
        )}
      </ul>
    </ModalDialog>
  );
}
