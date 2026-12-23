import { arrayMove } from "@dnd-kit/sortable";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useState } from "react";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { useAction } from "@/lib/queries/context";
import { updatePreferences } from "@/lib/queries/settings";
import type { HomeSection } from "./HomeSettingsGrid";

type SettingsMenuSection = NonNullable<Models["Preferences"]["settingsMenuOrder"]>[number];
const isSettingsMenuSection = (value: string): value is SettingsMenuSection =>
  value === "system" || value === "clash" || value === "basics" || value === "advanced";

export default function SectionLayout({
  sections,
  order,
  hidden: savedHidden,
  loading,
}: {
  sections: HomeSection[];
  order: string[];
  hidden: string[];
  loading: boolean;
}) {
  const { t } = useI18n();
  const action = useAction();
  const [pendingHidden, setPendingHidden] = useState<string[] | null>(null);
  const hidden = pendingHidden ?? savedHidden;
  const save = (
    changes: Partial<Pick<Models["Preferences"], "hiddenSettingsItems" | "settingsMenuOrder">>,
  ) => {
    setPendingHidden(changes.hiddenSettingsItems ?? null);
    action.mutate(
      { run: () => updatePreferences(changes), keys: [] },
      { onSettled: () => setPendingHidden(null) },
    );
  };
  const toggle = (key: string) =>
    save({
      hiddenSettingsItems: hidden.includes(key)
        ? hidden.filter((item) => item !== key)
        : [...hidden, key],
    });
  return (
    <fieldset disabled={action.isPending} className="settings-layout-body">
      {/* biome-ignore lint/a11y/useSemanticElements: preset button group inside fieldset */}
      <div
        className="settings-layout-presets"
        role="group"
        aria-label={t("settings.layoutPresetsLabel")}
      >
        <Button
          variant="outline"
          size="sm"
          aria-pressed={
            !hidden.length &&
            !order.some((key, index) => key !== ["system", "clash", "basics", "advanced"][index])
          }
          onClick={() => save({ settingsMenuOrder: [], hiddenSettingsItems: [] })}
        >
          {t("settings.layoutPresetAll")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-pressed={
            hidden.length === 2 && hidden.includes("advanced") && hidden.includes("hotkeys")
          }
          onClick={() =>
            save({
              settingsMenuOrder: [],
              hiddenSettingsItems: ["advanced", "hotkeys"],
            })
          }
        >
          {t("settings.layoutPresetCompact")}
        </Button>
      </div>
      <ScrollArea
        viewportClassName="overscroll-contain"
        contentClassName="settings-layout-sections"
      >
        {sections.map(({ key, label, items }, index) => (
          <div key={key} className="settings-layout-section surface-inset">
            <div className="settings-section-head">
              <label>
                <Checkbox checked={!hidden.includes(key)} onCheckedChange={() => toggle(key)} />{" "}
                {label}
              </label>
              {([-1, 1] as const).map((step) => (
                <Button
                  key={step}
                  variant="outline"
                  size="icon-sm"
                  disabled={!order[index + step]}
                  aria-label={t(step < 0 ? "settings.layoutMoveUp" : "settings.layoutMoveDown", {
                    label,
                  })}
                  onClick={() =>
                    save({
                      settingsMenuOrder: arrayMove(order, index, index + step).filter(
                        isSettingsMenuSection,
                      ),
                    })
                  }
                >
                  {step < 0 ? <ArrowUp /> : <ArrowDown />}
                </Button>
              ))}
            </div>
            <div className="settings-section-items">
              {key === "clash" && loading && (
                <LoadingSkeleton kind="inline" label={t("settings.layoutLoadingCore")} />
              )}
              {items.map((item) => (
                <label key={item.key}>
                  <Checkbox
                    disabled={hidden.includes(key)}
                    checked={!hidden.includes(item.key)}
                    onCheckedChange={() => toggle(item.key)}
                  />{" "}
                  {item.label}
                </label>
              ))}
            </div>
          </div>
        ))}
      </ScrollArea>
    </fieldset>
  );
}
