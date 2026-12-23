import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { useAction } from "@/lib/queries/context";
import { catalog } from "./catalog";
import { useDeviceCssDraft } from "./DeviceCssField";
import { HotkeyPreferenceFields, ThemePreferenceFields } from "./PersonalPreferenceFields";
import { usePreferenceDraft } from "./usePreferenceDraft";

export function PersonalPreferenceDialog({
  kind,
  settings,
  close,
}: {
  kind: "theme" | "hotkeys";
  settings: Models["Preferences"];
  close: () => void;
}) {
  const { t } = useI18n();
  const preferences = usePreferenceDraft(settings);
  const css = useDeviceCssDraft();
  const action = useAction();
  const title = catalog[kind].label;
  const closeWhenIdle = () => {
    if (!action.isPending) close();
  };
  const save = () =>
    action.mutate(
      {
        run: async () => {
          await preferences.save();
          try {
            css.save();
          } catch (error) {
            if (preferences.dirty)
              throw Error(t("pref.sharedThemeSavedPrefix", { message: (error as Error).message }));
            throw error;
          }
        },
        keys: [],
        success: t("pref.namedSaved", { title }),
      },
      { onSuccess: close },
    );
  return (
    <ModalDialog
      open
      title={title}
      okBtn={t("common.save")}
      cancelBtn={t("common.cancel")}
      onOk={save}
      okDisabled={!preferences.dirty && !css.changes}
      loading={action.isPending}
      onCancel={closeWhenIdle}
      onClose={closeWhenIdle}
    >
      <fieldset disabled={action.isPending} className="stack min-w-0">
        {kind === "theme" ? (
          <ThemePreferenceFields {...preferences} cssDraft={css} autoFocus />
        ) : (
          <HotkeyPreferenceFields {...preferences} dialog />
        )}
      </fieldset>
    </ModalDialog>
  );
}
