import { useState } from "react";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { updatePreferences } from "@/lib/queries/settings";
import { validFontFamily } from "@/lib/theme-fields";

type Preferences = Models["Preferences"];
export type PreferenceFields = { values: Preferences; change: (edits: Preferences) => void };

export function usePreferenceDraft(saved: Preferences | undefined) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Preferences>({});
  const values = { ...saved, ...draft };
  const dirty = Object.keys(draft).length > 0;
  const reset = () => setDraft({});
  const change = (edits: Preferences) =>
    setDraft((previous) => {
      const next = { ...previous, ...edits };
      if (edits.font && edits.font !== "custom" && !validFontFamily(next.font_family)) {
        delete next.font_family;
      }
      return next;
    });
  async function save() {
    if (!dirty) return;
    if (
      ("font" in draft || "font_family" in draft) &&
      values.font === "custom" &&
      !validFontFamily(values.font_family)
    ) {
      throw Error(t("pref.invalidLocalFont"));
    }
    const { readPreferences } = await import("../preference-import");
    await updatePreferences(readPreferences(draft));
    reset();
  }
  return { values, change, dirty, reset, save };
}
