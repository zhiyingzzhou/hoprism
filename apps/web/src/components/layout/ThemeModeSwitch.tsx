import { Segmented } from "@/components/panel/Segmented";
import { useI18n } from "@/i18n";

const themeValues = ["light", "dark", "system"] as const;
type ThemeValue = (typeof themeValues)[number];

export function ThemeModeSwitch({
  value,
  onChange,
  disabled,
}: {
  value?: string;
  onChange?: (value: ThemeValue) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const options = [
    { value: "light", label: t("ui.theme.light") },
    { value: "dark", label: t("ui.theme.dark") },
    { value: "system", label: t("ui.theme.systemShort") },
  ] as const;
  const active = options.find((item) => item.value === value)?.value ?? "system";
  return (
    <Segmented<ThemeValue>
      value={active}
      options={options}
      size="sm"
      disabled={disabled}
      aria-label={t("ui.theme.modeAria")}
      onChange={(next) => {
        if (next !== active) onChange?.(next);
      }}
    />
  );
}
