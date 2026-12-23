import { Check, CloudDownload, FileCode2, Layers } from "lucide-react";
import type { ComponentProps, KeyboardEventHandler, ReactNode } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { StatusCard } from "@/components/panel/StatusCard";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Progress } from "@/components/ui/Progress";
import { useI18n } from "@/i18n";
import { bytes } from "@/lib/format";
import type { Profile } from "@/lib/queries/profiles";
import { subscriptionQuota } from "@/lib/subscription-quota";
import { cn } from "@/lib/utils";

type CardProps = ComponentProps<"div">;

function QuotaMetric({
  label,
  value,
  pending,
}: {
  label: string;
  value?: number;
  pending: boolean;
}) {
  const { t } = useI18n();
  const formatted = value === undefined ? t("ui.profiles.unreported") : bytes(value);
  return (
    <div className="flex min-w-0 items-center gap-1">
      <dt className="shrink-0 text-xs text-muted-foreground">
        {pending ? <SkeletonBlock>{label}</SkeletonBlock> : label}
      </dt>
      <dd
        className="truncate font-mono text-control leading-4 font-medium tabular-nums"
        data-tooltip-content={pending ? undefined : `${label} ${formatted}`}
      >
        {pending ? <SkeletonBlock>{formatted}</SkeletonBlock> : formatted}
      </dd>
    </div>
  );
}

function ProfileQuota({ profile, pending }: { profile?: Profile; pending: boolean }) {
  const { t } = useI18n();
  const { used, total, percent } = subscriptionQuota(profile?.usage);
  if (used === undefined && total === undefined) {
    const empty = profile?.remote === false ? t("ui.profiles.localFile") : t("ui.profiles.noQuota");
    return (
      <p className="text-xs text-muted-foreground">
        {pending ? <SkeletonBlock className="w-fit">{empty}</SkeletonBlock> : empty}
      </p>
    );
  }
  const caption =
    percent !== undefined
      ? `${percent.toFixed(1)}%`
      : used === undefined
        ? t("ui.profiles.usedUnreported")
        : total === undefined
          ? t("ui.profiles.totalUnreported")
          : "—";
  return (
    <div className="grid gap-1">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <dl className="flex min-w-0 items-center gap-3">
          <QuotaMetric label={t("ui.profiles.used")} value={used} pending={pending} />
          <QuotaMetric label={t("ui.profiles.total")} value={total} pending={pending} />
        </dl>
        <span
          className={cn(
            "shrink-0 text-xs tabular-nums",
            percent === undefined ? "text-muted-foreground" : "font-mono text-primary-text",
          )}
          data-tooltip-content={pending ? undefined : caption}
        >
          {pending ? <SkeletonBlock>{caption}</SkeletonBlock> : caption}
        </span>
      </div>
      {pending ? (
        <SkeletonBlock shape="rect" className="h-1.5 rounded-full" />
      ) : percent === undefined ? (
        <span aria-hidden="true" className="bg-hatch h-1.5 rounded-full" />
      ) : (
        <Progress
          striped
          aria-label={t("ui.profiles.quotaAria")}
          aria-valuetext={caption}
          value={Math.min(100, percent)}
          className="h-1.5"
        />
      )}
    </div>
  );
}

export function ProfileCard({
  profile,
  pending = false,
  active,
  handle,
  mark,
  title,
  actions,
  updated,
  date,
  children,
  className,
  ...props
}: Omit<ComponentProps<"article">, "title"> & {
  profile?: Profile;
  pending?: boolean;
  active?: boolean;
  handle?: ReactNode;
  mark?: ReactNode;
  title?: ReactNode;
  actions?: ReactNode;
  updated?: ReactNode;
  date?: ReactNode;
}) {
  const { t } = useI18n();
  const remote = profile?.remote ?? true;
  const Icon = remote ? CloudDownload : FileCode2;
  const source = profile?.desc || profile?.host;
  const kind = (
    <>
      {remote ? t("ui.profiles.remote") : t("ui.profiles.local")}
      <span className="profile-kind-suffix">{t("ui.profiles.configSuffix")}</span>
    </>
  );
  return (
    <StatusCard
      {...props}
      aria-current={active}
      className={cn(
        "profile-card cursor-pointer text-foreground",
        active && "outline-1 -outline-offset-1 outline-primary/45",
        className,
      )}
      icon={
        pending ? (
          <SkeletonBlock shape="rect" className="size-6" />
        ) : (
          mark || (
            <Icon
              className={cn("size-6", active ? "text-primary-text" : "text-muted-foreground")}
              aria-hidden
            />
          )
        )
      }
      title={
        pending ? (
          <SkeletonBlock className="w-4/5 truncate">
            {profile?.name ?? t("ui.profiles.namePlaceholder")}
          </SkeletonBlock>
        ) : (
          title
        )
      }
      subtitle={
        <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span className="shrink-0">{pending ? <SkeletonBlock>{kind}</SkeletonBlock> : kind}</span>
          {source && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className="profile-meta truncate"
                data-tooltip-content={pending ? undefined : source}
              >
                {pending ? <SkeletonBlock>{source}</SkeletonBlock> : source}
              </span>
            </>
          )}
        </p>
      }
      actions={
        <div className="profile-actions flex items-center">
          {pending ? (
            <>
              {remote && <SkeletonBlock className="card-action-size" shape="circle" />}
              <SkeletonBlock className="card-action-size" shape="circle" />
            </>
          ) : (
            actions
          )}
        </div>
      }
      footer={
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1">
            {pending ? <SkeletonBlock shape="rect" className="size-3.5 shrink-0" /> : handle}
            {active && (
              <span className="profile-active inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-primary-text">
                <Check size={12} aria-hidden />
                {t("ui.profiles.inUse")}
              </span>
            )}
            {pending ? (
              <SkeletonBlock className="w-20">{t("ui.profiles.updatedSkeleton")}</SkeletonBlock>
            ) : (
              updated
            )}
          </div>
          {pending ? <SkeletonBlock className="w-20">2026-01-01</SkeletonBlock> : date}
        </div>
      }
      overlay={children}
    >
      <ProfileQuota profile={profile} pending={pending} />
    </StatusCard>
  );
}

export function EnhancementCard({
  kind,
  pending,
  onTitleKeyDown,
  actions,
  className,
  ...props
}: CardProps & {
  kind: "Merge" | "Script";
  pending?: boolean;
  onTitleKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  actions: ReactNode;
}) {
  const { t } = useI18n();
  const title = kind === "Merge" ? t("ui.profiles.globalMerge") : t("ui.profiles.globalScript");
  const kindLabel = kind === "Merge" ? t("ui.profiles.mergeLabel") : t("ui.profiles.scriptLabel");
  const Icon = kind === "Merge" ? Layers : FileCode2;
  const description = t("ui.profiles.appliesToAll");
  return (
    <div
      {...props}
      className={cn(
        "profile-card enhancement-card card-surface cursor-pointer p-5 text-foreground transition-colors hover:bg-surface",
        className,
      )}
    >
      <div className="enhancement-layout">
        {pending ? (
          <SkeletonBlock className="enhancement-glyph" shape="circle" />
        ) : (
          <span className="enhancement-glyph" aria-hidden="true">
            <Icon size={20} />
          </span>
        )}
        <div className="enhancement-name">
          <h2>
            {pending ? (
              <SkeletonBlock className="w-fit">{title}</SkeletonBlock>
            ) : (
              <Button
                variant="plain"
                className="profile-title-action"
                data-tooltip-content={title}
                onKeyDown={onTitleKeyDown}
              >
                {title}
              </Button>
            )}
          </h2>
          <small>
            {pending ? <SkeletonBlock className="w-fit">{description}</SkeletonBlock> : description}
          </small>
        </div>
        <div className="enhancement-tag">
          {pending ? (
            <SkeletonBlock className="h-5 rounded-full px-2 text-2xs font-medium">
              {kindLabel}
            </SkeletonBlock>
          ) : (
            <Tag tone="primary">{kindLabel}</Tag>
          )}
        </div>
        <div className="enhancement-actions">{actions}</div>
      </div>
    </div>
  );
}
