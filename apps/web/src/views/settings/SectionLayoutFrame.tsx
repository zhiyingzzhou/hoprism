import type { ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { DialogFrame, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import "../settings-home.css";

import type { HomeSection } from "./HomeSettingsGrid";

export function SectionLayoutFrame({
  close,
  children,
}: {
  close: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <DialogFrame
      open
      height="workspace"
      onClose={close}
      sheet
      size="lg"
      showCloseButton
      aria-describedby={undefined}
    >
      <DialogHeader>
        <DialogTitle>{t("settings.layoutTooltip")}</DialogTitle>
      </DialogHeader>
      {children}
    </DialogFrame>
  );
}

export function SectionLayoutSkeleton({ sections }: { sections: HomeSection[] }) {
  const { t } = useI18n();
  const check = <SkeletonBlock shape="rect" className="size-4 shrink-0 rounded-xs" />;
  return (
    <LoadingSkeleton
      kind="form"
      label={t("settings.layoutLoading")}
      className="settings-layout-body"
    >
      <div className="settings-layout-presets" aria-hidden="true">
        <SkeletonBlock shape="rect" className="h-8 w-20 rounded-full" />
        <SkeletonBlock shape="rect" className="h-8 w-20 rounded-full" />
      </div>
      <ScrollArea
        viewportClassName="overscroll-contain"
        contentClassName="settings-layout-sections"
        aria-hidden="true"
      >
        {sections.map(({ key, label, items }) => (
          <div key={key} className="settings-layout-section surface-inset">
            <div className="settings-section-head">
              <span className="settings-layout-label-placeholder">
                {check}
                <SkeletonBlock className="h-3.5 overflow-hidden text-sm">{label}</SkeletonBlock>
              </span>
              <SkeletonBlock shape="circle" className="size-8 shrink-0" />
              <SkeletonBlock shape="circle" className="size-8 shrink-0" />
            </div>
            <div className="settings-section-items">
              {items.map((item) => (
                <span className="settings-layout-label-placeholder" key={item.key}>
                  {check}
                  <SkeletonBlock className="h-3.5 overflow-hidden text-xs">
                    {item.label}
                  </SkeletonBlock>
                </span>
              ))}
            </div>
          </div>
        ))}
      </ScrollArea>
    </LoadingSkeleton>
  );
}
