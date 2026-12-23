import { useRef, useState } from "react";
import { ModalDialog } from "@/components/ui/Dialog";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { useAction } from "@/lib/queries/context";
import { updatePreferences } from "@/lib/queries/settings";
import { MiscPreferenceFields } from "./MiscPreferenceFields";

export function MiscSettingsDialog({
  settings,
  close,
}: {
  settings: Models["Preferences"];
  close: () => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Models["Preferences"]>({});
  const validateRef = useRef<(() => boolean) | null>(null);
  const action = useAction();
  function save() {
    if (validateRef.current && !validateRef.current()) return;
    action.mutate(
      {
        run: async () => {
          const { readPreferences } = await import("../preference-import");
          await updatePreferences(readPreferences(draft));
        },
        keys: [],
        success: t("pref.miscSaved"),
      },
      { onSuccess: close },
    );
  }
  return (
    <ModalDialog
      open
      title={t("pref.miscTitle")}
      okBtn={t("common.save")}
      cancelBtn={t("common.cancel")}
      onOk={save}
      loading={action.isPending}
      okDisabled={!Object.keys(draft).length}
      onCancel={close}
      onClose={() => !action.isPending && close()}
    >
      <ValidatedForm
        validateRef={validateRef}
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <fieldset className="min-w-0" disabled={action.isPending}>
          <MiscPreferenceFields
            editor={{
              values: { ...settings, ...draft },
              change: (edits) => setDraft((previous) => ({ ...previous, ...edits })),
            }}
          />
        </fieldset>
      </ValidatedForm>
    </ModalDialog>
  );
}
