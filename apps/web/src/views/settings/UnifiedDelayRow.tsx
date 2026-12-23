import type { ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { SettingHelp, SettingItem } from "@/components/settings/SettingComp";
import { useI18n } from "@/i18n";
import { catalog } from "./catalog";

export function UnifiedDelayRow({
  children,
  reset,
  pending,
  note,
  noteId,
  select = false,
}: {
  children?: ReactNode;
  reset?: ReactNode;
  pending?: ReactNode;
  note?: string;
  noteId?: string;
  select?: boolean;
}) {
  const { t } = useI18n();
  return (
    <SettingItem
      name="unified-delay"
      label={catalog["unified-delay"].label}
      accessory={
        note ? (
          <SettingHelp label={t("cfg.unifiedDelayHelpLabel")}>
            {t("cfg.unifiedDelayHelpText")}
          </SettingHelp>
        ) : (
          <span className="grid size-8 place-items-center pointer-coarse:size-11">
            <SkeletonBlock shape="circle" className="size-icon-sm" />
          </span>
        )
      }
      detail={
        <>
          <span id={noteId}>
            {note ?? <SkeletonBlock className="w-fit">{t("cfg.followProfile")}</SkeletonBlock>}
          </span>
          {pending}
        </>
      }
    >
      <span className="flex items-center justify-end gap-1">
        {reset}
        {children ?? (
          <LoadingSkeleton kind="inline" label={t("cfg.loadingUnifiedDelay")}>
            <SkeletonBlock
              shape="rect"
              className={
                select
                  ? "h-8 rounded-xl border border-transparent px-3 text-sm"
                  : "setting-placeholder-toggle"
              }
            >
              {select ? (
                <span className="inline-flex h-full items-center gap-2 whitespace-nowrap">
                  {t("cfg.followProfile")}
                  <span className="inline-block size-4 shrink-0" />
                </span>
              ) : null}
            </SkeletonBlock>
          </LoadingSkeleton>
        )}
      </span>
    </SettingItem>
  );
}
