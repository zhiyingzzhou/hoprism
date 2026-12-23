import type { ReactNode } from "react";
import { ColorField } from "@/components/ColorField";
import { Field } from "@/components/panel/Field";
import { Checkbox } from "@/components/ui/Checkbox";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { languageOptions, pageOptions, preferenceLanguage, shortcutPaths } from "@/lib/preferences";
import { resolveSkin } from "@/lib/skins";
import { palettes } from "@/lib/theme";
import { fontOptions, hexColor, themeFields } from "@/lib/theme-fields";
import { usePanelMode } from "@/lib/usePanelAppearance";
import { anchor } from "./catalog";
import { type DeviceCssDraft, DeviceCssField } from "./DeviceCssField";
import { ShortcutEditor } from "./ShortcutEditor";
import type { PreferenceFields } from "./usePreferenceDraft";

export function ThemePreferenceFields({
  values,
  change,
  cssDraft,
  autoFocus,
}: PreferenceFields & {
  cssDraft?: DeviceCssDraft;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const mode = usePanelMode(values.theme);
  const base = palettes[resolveSkin(values.skin)][mode];
  const defaults = { ...base, info: base.primary };
  return (
    <div className="form-grid" id={anchor("appearance")}>
      <Field label={t("pref.languageBilingual")} layout="stacked">
        <Choice
          size="default"
          id={anchor("language")}
          options={[...languageOptions]}
          value={preferenceLanguage(values.language)}
          onValueChange={(language) => change({ language })}
        />
      </Field>
      <Field label={t("pref.uiFont")} layout="stacked">
        <Choice
          size="default"
          id={anchor("theme")}
          autoFocus={autoFocus}
          options={fontOptions.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
          value={
            values.font === "sans" ||
            values.font === "serif" ||
            values.font === "mono" ||
            values.font === "custom"
              ? values.font
              : "system"
          }
          onValueChange={(font) => change({ font })}
        />
      </Field>
      {values.font === "custom" && (
        <Field label={t("pref.localFont")} layout="stacked">
          <Input
            value={String(values.font_family ?? "")}
            maxLength={160}
            placeholder={t("common.fontExample")}
            spellCheck={false}
            onChange={(event) => change({ font_family: event.target.value })}
          />
        </Field>
      )}
      {themeFields.map(({ key, labelKey, slot }) => {
        const label = t(labelKey);
        const stored = values[key];
        const customized = typeof stored === "string" && hexColor.test(stored);
        return (
          <ColorField
            key={key}
            label={label}
            value={customized ? stored : defaults[slot]}
            customized={customized}
            onChange={(color) => change({ [key]: color })}
          />
        );
      })}
      <DeviceCssField draft={cssDraft} />
    </div>
  );
}

export function HotkeyPreferenceFields({
  values,
  change,
  dialog = false,
  children,
}: PreferenceFields & {
  dialog?: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const shortcuts = shortcutPaths(values.shortcutPaths);
  return (
    <>
      <label>
        <Checkbox
          id={anchor("hotkeys")}
          autoFocus={dialog}
          checked={values.shortcuts !== false}
          onCheckedChange={(checked) => change({ shortcuts: checked })}
        />
        {t("pref.enableHotkeys")}
      </label>
      <ShortcutEditor
        collapsible={!dialog}
        pages={shortcutPaths(values.menuOrder).map(
          (path) => pageOptions.find((page) => page.value === path)?.label ?? path,
        )}
        saved={(values.keyboardShortcuts ?? {}) as Record<string, string>}
        onChange={(keyboardShortcuts) => change({ keyboardShortcuts })}
      />
      {children}
      <div className="form-grid">
        {[1, 2, 3, 4, 5, 6, 7, 8]
          .filter((slot) => slot <= shortcuts.length)
          .map((slot) => {
            const index = slot - 1;
            const path = shortcuts[index];
            return (
              <Field key={`alt-${slot}`} label={`Alt + ${slot}`} layout="stacked">
                <Choice
                  size="default"
                  value={path}
                  aria-label={`Alt + ${slot}`}
                  options={pageOptions}
                  onValueChange={(choice) => {
                    const next = [...shortcuts];
                    const other = next.indexOf(choice);
                    [next[index], next[other]] = [next[other], next[index]];
                    change({ shortcutPaths: next });
                  }}
                />
              </Field>
            );
          })}
      </div>
    </>
  );
}
