import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import {
  GripVertical,
  LoaderCircle,
  MoreHorizontal,
  RefreshCw,
  Square,
  SquareCheck,
} from "lucide-react";
import { useState } from "react";
import { IconBtn, Button as PanelButton } from "@/components/ui/Button";
import "dayjs/locale/en";
import "dayjs/locale/zh-cn";
import { ProfileCard } from "@/components/profiles/ProfileCard";
import { type ProfileAction, ProfileMenu, useProfileMenu } from "@/components/profiles/ProfileMenu";
import { useI18n } from "@/i18n";
import type { Profile } from "@/lib/queries/profiles";
import { useDisplayClock } from "@/lib/useDisplayClock";

dayjs.extend(relativeTime);

function UpdateTime({ item }: { item: Profile }) {
  const { t, language } = useI18n();
  const [showNext, setShowNext] = useState(false);
  const now = useDisplayClock();
  const updated = dayjs(item.updated).locale(language === "en-US" ? "en" : "zh-cn");
  const lastUpdate = t("ui.profiles.updatedAgo", { time: updated.from(now) });
  const timestamp = updated.format("YYYY-MM-DD HH:mm:ss");
  if (!item.remote) {
    return (
      <time dateTime={item.updated} className="truncate" data-tooltip-content={timestamp}>
        {lastUpdate}
      </time>
    );
  }
  const minutes = item.nextUpdate ? dayjs(item.nextUpdate).diff(now, "minute") : null;
  const next =
    item.autoUpdate === false || !item.interval
      ? t("ui.profiles.autoUpdateDisabled")
      : minutes === null
        ? t("ui.profiles.notScheduled")
        : t("ui.profiles.nextUpdateIn", {
            time:
              minutes < 1
                ? t("ui.profiles.underMinute")
                : minutes < 60
                  ? t("ui.profiles.minutes", { minutes })
                  : t("ui.profiles.hoursMinutes", {
                      hours: Math.floor(minutes / 60),
                      minutes: minutes % 60,
                    }),
          });
  return (
    <PanelButton
      variant="plain"
      className="profile-timestamp truncate"
      type="button"
      aria-pressed={showNext}
      data-tooltip-content={
        showNext
          ? `${item.status.endsWith("error") ? `${t("ui.profiles.lastUpdateFailed")}\n` : ""}${item.nextUpdate ? `${dayjs(item.nextUpdate).format("YYYY-MM-DD HH:mm:ss")}\n` : ""}${t("ui.profiles.clickViewLastUpdate")}`
          : `${t("ui.profiles.updatedAtTooltip", { time: timestamp })}\n${t("ui.profiles.clickViewNextUpdate")}`
      }
      onClick={() => setShowNext((value) => !value)}
    >
      {showNext ? next : lastUpdate}
    </PanelButton>
  );
}

export function ProfileItem({
  item,
  active,
  selected,
  batch,
  activating,
  refreshing,
  onSelect,
  onMark,
  items,
  refresh,
  canOperate = true,
}: {
  item: Profile;
  active: boolean;
  selected: boolean;
  batch: boolean;
  activating: boolean;
  refreshing: boolean;
  onSelect: () => void;
  onMark: () => void;
  items: ProfileAction[];
  refresh: () => void;
  canOperate?: boolean;
}) {
  const { t, language } = useI18n();
  const sort = useSortable({ id: item.id, disabled: activating || !canOperate });
  const menu = useProfileMenu();
  const updated = dayjs(item.updated).locale(language === "en-US" ? "en" : "zh-cn");
  const expire = item.usage?.expire;
  return (
    <div
      ref={sort.setNodeRef}
      className="relative min-w-0 rounded-2xl"
      style={{
        transform: CSS.Transform.toString(sort.transform),
        transition: sort.transition,
        zIndex: sort.isDragging ? "var(--z-control)" : undefined,
        boxShadow: sort.isDragging ? "var(--shadow-float)" : undefined,
      }}
    >
      <ProfileCard
        profile={item}
        active={active}
        data-profile-id={item.id}
        onContextMenu={menu.onContextMenu}
        onClick={(event) => {
          if (canOperate && !activating && !(event.target as Element).closest("button")) onSelect();
        }}
        mark={
          batch && (
            <IconBtn
              bare
              label={t("ui.profiles.selectItem", { name: item.name })}
              className="size-11 rounded-2xl"
              aria-pressed={selected}
              onClick={onMark}
            >
              {selected ? <SquareCheck /> : <Square />}
            </IconBtn>
          )
        }
        handle={
          canOperate ? (
            <PanelButton
              variant="plain"
              type="button"
              className="profile-grip"
              ref={sort.setActivatorNodeRef}
              {...sort.attributes}
              {...sort.listeners}
              disabled={activating}
              aria-label={t("ui.profiles.dragItem", { name: item.name })}
            >
              <GripVertical size={14} aria-hidden />
            </PanelButton>
          ) : undefined
        }
        title={
          <PanelButton
            variant="plain"
            className="profile-title-action"
            data-tooltip-content={item.name}
            aria-pressed={active}
            disabled={activating || !canOperate}
            onClick={onSelect}
            onKeyDown={menu.onKeyDown}
          >
            {item.name}
          </PanelButton>
        }
        actions={
          <>
            {canOperate && item.remote && (
              <PanelButton
                variant="ghost"
                size="card-action"
                aria-label={t("ui.profiles.refreshItem", { name: item.name })}
                data-tooltip-content={t("ui.profiles.refreshItem", { name: item.name })}
                className="profile-refresh text-muted-foreground hover:text-foreground"
                disabled={refreshing || activating}
                onClick={refresh}
              >
                <RefreshCw
                  aria-hidden
                  className={`size-icon-sm${refreshing ? " motion-safe:animate-spin" : ""}`}
                />
              </PanelButton>
            )}
            <PanelButton
              variant="ghost"
              size="card-action"
              className="profile-touch-menu text-muted-foreground hover:text-foreground"
              aria-label={t("ui.profiles.menuItem", { name: item.name })}
              data-tooltip-content={t("ui.profiles.menuItem", { name: item.name })}
              onClick={(event) => menu.fromButton(event.currentTarget)}
            >
              <MoreHorizontal aria-hidden className="size-icon-sm" />
            </PanelButton>
          </>
        }
        updated={<UpdateTime item={item} />}
        date={
          <span
            className="profile-date shrink-0 whitespace-nowrap"
            data-tooltip-content={
              expire ? t("ui.profiles.expireTime") : t("ui.profiles.updateTime")
            }
          >
            {expire
              ? t("ui.profiles.expiresOn", { date: dayjs.unix(expire).format("YYYY-MM-DD") })
              : updated.format("YYYY-MM-DD")}
          </span>
        }
      >
        {activating && (
          <div className="absolute inset-0 z-(--z-control) grid place-items-center rounded-[inherit] bg-foreground/10 backdrop-blur-xs">
            <LoaderCircle className="size-5 motion-safe:animate-spin text-foreground" aria-hidden />
          </div>
        )}
      </ProfileCard>
      <ProfileMenu menu={menu} actions={items} />
    </div>
  );
}
