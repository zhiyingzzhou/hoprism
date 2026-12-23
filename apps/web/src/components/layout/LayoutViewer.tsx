import { LayoutViewerFields } from "@/components/layout/LayoutViewerDialog";
import { Issue } from "@/components/panel/Empty";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { readDeviceValue } from "@/lib/device-settings";
import { noticePosition, noticePositions } from "@/lib/preferences";
import { useAction } from "@/lib/queries/context";
import { updatePreferences, useSettings } from "@/lib/queries/settings";

export default function LayoutViewer() {
  const { t } = useI18n();
  const menuIcons = [
    { value: "monochrome", label: t("ui.layoutViewer.iconMonochrome") },
    { value: "colorful", label: t("ui.layoutViewer.iconColorful") },
    { value: "disable", label: t("ui.layoutViewer.iconDisabled") },
  ];
  const preferences = useSettings();
  const action = useAction();
  const change = (values: Models["Preferences"]) =>
    action.mutate({ run: () => updatePreferences(values), keys: [] });
  const settings = preferences.data;
  return (
    <>
      <Issue error={preferences.error} />
      {settings ? (
        <LayoutViewerFields
          renderControl={(key, label) => {
            if (key === "hover_jump_navigator_delay") {
              return (
                <Input
                  key={String(settings[key] ?? 280)}
                  type="number"
                  className="h-8 w-24 rounded-lg px-2.5 text-sm"
                  disabled={action.isPending || settings.enable_hover_jump_navigator === false}
                  min={0}
                  max={5000}
                  aria-label={label}
                  defaultValue={Number(settings[key] ?? 280)}
                  onBlur={(event) => {
                    const delay = event.target.value.trim()
                      ? Math.max(0, Math.min(5000, Math.round(Number(event.target.value))))
                      : 280;
                    event.target.value = String(delay);
                    if (delay !== (settings[key] ?? 280)) change({ [key]: delay });
                  }}
                />
              );
            }
            if (key === "menu_icon" || key === "notice_position") {
              const opts = key === "notice_position" ? noticePositions : menuIcons;
              const current =
                key === "notice_position"
                  ? noticePosition(settings[key])
                  : String(settings[key] ?? "monochrome");
              return (
                <Select
                  disabled={action.isPending}
                  value={current}
                  onValueChange={(next) => change({ [key]: next })}
                >
                  <SelectTrigger size="sm" aria-label={label} className="w-35">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {opts.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              );
            }
            const fallback =
              key !== "collapse_navbar" || readDeviceValue("hoprism.navCollapsed") === "true";
            return (
              <Switch
                aria-label={label}
                disabled={action.isPending}
                checked={(settings[key] ?? fallback) === true}
                onCheckedChange={(checked) => change({ [key]: checked })}
              />
            );
          }}
        />
      ) : preferences.isLoading ? (
        <LayoutViewerFields />
      ) : (
        <Button type="button" onClick={() => void preferences.refetch()}>
          {t("settings.reload")}
        </Button>
      )}
    </>
  );
}
