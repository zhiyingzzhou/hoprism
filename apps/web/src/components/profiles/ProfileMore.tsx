import { MoreHorizontal, Terminal } from "lucide-react";
import { EnhancementCard } from "@/components/profiles/ProfileCard";
import { ProfileMenu, useProfileMenu } from "@/components/profiles/ProfileMenu";
import { IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";

export function ProfileMore({
  id,
  edit,
  showConsole,
  hasError = false,
}: {
  id: "Merge" | "Script";
  edit: () => void;
  showConsole?: () => void;
  hasError?: boolean;
}) {
  const { t } = useI18n();
  const menu = useProfileMenu();
  return (
    <>
      <EnhancementCard
        kind={id}
        onTitleKeyDown={menu.onKeyDown}
        onContextMenu={menu.onContextMenu}
        onDoubleClick={(event) => {
          if (!(event.target as Element).closest(".enhancement-actions")) edit();
        }}
        onClick={(event) => {
          if (
            !(event.target as Element).closest(".enhancement-actions") &&
            (!event.detail || matchMedia("(pointer: coarse)").matches)
          )
            edit();
        }}
        actions={
          <>
            {showConsole && (
              <div className="relative z-(--z-content) inline-flex">
                <IconBtn
                  className={hasError ? "text-destructive-text" : undefined}
                  label={t("ui.profiles.scriptConsole")}
                  onClick={showConsole}
                >
                  <Terminal />
                </IconBtn>
                {hasError && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-destructive ring-2 ring-card"
                  />
                )}
              </div>
            )}
            <IconBtn
              bare
              className="profile-touch-menu"
              label={t("ui.profiles.menuItem", { name: id })}
              onClick={(event) => menu.fromButton(event.currentTarget)}
            >
              <MoreHorizontal />
            </IconBtn>
          </>
        }
      />
      <ProfileMenu menu={menu} actions={[{ label: t("ui.profiles.editFile"), run: edit }]} />
    </>
  );
}
