import { Fragment, useId } from "react";
import { Disclosure } from "@/components/Disclosure";
import { FieldError } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { shortcutForEvent, shortcutList } from "@/lib/shortcuts";

export function ShortcutEditor({
  pages,
  saved,
  onChange,
  collapsible = true,
}: {
  pages: string[];
  saved: Record<string, string>;
  onChange: (changes: Record<string, string>) => void;
  collapsible?: boolean;
}) {
  const { t } = useI18n();
  const fieldPrefix = useId();
  const shortcuts = shortcutList(pages, saved);
  const duplicates = [
    ...new Set(
      shortcuts
        .filter(
          (item, index) =>
            item.key && shortcuts.findIndex((other) => other.key === item.key) < index,
        )
        .map((item) => item.key),
    ),
  ];
  const editor = (
    <div className="stack">
      <p>{t("pref.hotkeyHint")}</p>
      <div className="grid items-center gap-x-(--form-gap) gap-y-(--field-gap) @sm:grid-cols-[fit-content(42%)_minmax(0,1fr)] @sm:gap-y-(--form-gap)">
        {shortcuts.map(({ action, label, key, defaultKey }) => (
          <Fragment key={action}>
            <label
              htmlFor={`${fieldPrefix}-${action}`}
              className="mt-(--field-gap) text-sm font-medium first:mt-0 @sm:mt-0"
            >
              {label}
            </label>
            <div className="flex min-w-0 items-center gap-(--field-gap)">
              <Input
                id={`${fieldPrefix}-${action}`}
                className="flex-1"
                readOnly
                value={key}
                placeholder={t("pref.pressAnyKey")}
                aria-label={t("pref.hotkeyInputAria", { label })}
                onKeyDown={(event) => {
                  if (
                    event.key === "Tab" ||
                    (!collapsible && event.key === "Escape") ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  event.preventDefault();
                  event.stopPropagation();
                  const chord = shortcutForEvent(event.nativeEvent);
                  if (chord)
                    onChange({
                      ...saved,
                      [action]: ["Backspace", "Delete"].includes(chord) ? "" : chord,
                    });
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("pref.resetHotkeyAria", { label })}
                onClick={() => onChange({ ...saved, [action]: defaultKey })}
              >
                {t("pref.resetAction")}
              </Button>
            </div>
          </Fragment>
        ))}
      </div>
      {duplicates.length > 0 && (
        <FieldError>
          {t("pref.duplicateHotkeys", { keys: duplicates.join(t("pref.enumSeparator")) })}
        </FieldError>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          onChange(Object.fromEntries(shortcuts.map((item) => [item.action, item.defaultKey])))
        }
      >
        {t("pref.resetAllHotkeys")}
      </Button>
    </div>
  );
  return (
    <div className="@container">
      {collapsible ? <Disclosure title={t("pref.customizeHotkeys")}>{editor}</Disclosure> : editor}
    </div>
  );
}
