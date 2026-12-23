import type { ReactNode } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { Segmented } from "@/components/panel/Segmented";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { type Tab, tabs, visibleTabs } from "./catalog";

export function SettingsTabPage({
  tab,
  goBack,
  onTab,
  children,
}: {
  tab: Tab;
  children: ReactNode;
  goBack?: () => void;
  onTab?: (tab: Tab) => void;
}) {
  const { t } = useI18n();
  const { isAdmin } = usePermissions();
  const tabOptions = visibleTabs(isAdmin).map((value) => ({ value, label: tabs[value] }));
  return (
    <BasePage
      title={t("settings.title")}
      className="settings-detail-page"
      header={
        goBack ? (
          <Button size="sm" variant="ghost" onClick={goBack}>
            {t("cfg.backToSettings")}
          </Button>
        ) : (
          <SkeletonBlock shape="rect" className="h-8 w-20 rounded-full" />
        )
      }
    >
      <div className="grid min-w-0 gap-5">
        {onTab ? (
          <Segmented
            wrap
            current="page"
            className="settings-tabs justify-self-start"
            itemClassName="max-sm:px-2"
            aria-label={t("cfg.settingsCategoriesAria")}
            size="sm"
            value={tab}
            onChange={onTab}
            options={tabOptions}
          />
        ) : (
          <div
            className="settings-tabs inline-flex max-w-full flex-wrap justify-self-start rounded-2xl bg-muted p-1"
            aria-hidden
          >
            {tabOptions.map(({ value, label }) => (
              <span
                key={value}
                className={cn(
                  "flex h-7 items-center rounded-full px-3 max-sm:px-2",
                  tab === value && "bg-card",
                )}
              >
                <SkeletonBlock className="h-2.5 overflow-hidden text-xs font-medium">
                  {label}
                </SkeletonBlock>
              </span>
            ))}
          </div>
        )}
        {children}
      </div>
    </BasePage>
  );
}
