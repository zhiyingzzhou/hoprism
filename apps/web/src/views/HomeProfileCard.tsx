import dayjs from "dayjs";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  Layers2,
  List,
  MoreHorizontal,
  RefreshCw,
} from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router-dom";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import { Progress } from "@/components/ui/Progress";
import { useI18n } from "@/i18n";
import { api, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import { bytes, when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { type Profile, publicationWarning } from "@/lib/queries/profiles";
import { subscriptionQuota } from "@/lib/subscription-quota";
import { safeHttpUrl } from "@/lib/utils";
import { HomeFacts } from "./HomeFacts";
import { HomeProfileShape } from "./HomeSkeletons";
import { RuntimeCards } from "./profiles/RuntimeCards";
import type { RuntimeSources } from "./proxies/useRuntimeSources";

type Props = {
  runtime: RuntimeSources;
  current?: Profile;
  hasProfiles: boolean;
  syncStatus?: string;
  loading: boolean;
  error: Error | null;
};

export function HomeProfileCard({
  runtime,
  current,
  hasProfiles,
  syncStatus,
  loading,
  error,
}: Props) {
  const { t } = useI18n();
  const action = useAction();
  const home = safeHttpUrl(current?.home);
  const usage = current?.usage;
  const { backend } = useApp();
  const warning = backend.managed && publicationWarning(syncStatus);
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const refresh = () =>
    current?.remote &&
    action.mutate({
      run: (signal) =>
        value(
          api.POST("/backends/{backend}/profiles/{id}/refresh", {
            ...sourceRequest(backend, { id: current.id }),
            signal,
          }),
        ),
      success: t("home.profile.savedNotice"),
    });
  const { used, total, percent } = subscriptionQuota(usage);

  return (
    <Panel
      className="home-summary-card"
      title={t("home.profile.title")}
      icon={<Layers2 />}
      actions={
        <>
          <Button size="sm" variant="secondary" asChild>
            <Link to="/profile">
              {t("home.profile.manage")}
              <List size={16} />
            </Link>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconBtn label={t("home.profile.moreActions")}>
                <MoreHorizontal />
              </IconBtn>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <Link to="/profile">{t("home.profile.goToManage")}</Link>
              </DropdownMenuItem>
              {home && (
                <DropdownMenuItem asChild>
                  <a href={home} target="_blank" rel="noreferrer">
                    {t("home.profile.openHomepage")}
                  </a>
                </DropdownMenuItem>
              )}
              {canOp && current?.remote && (
                <DropdownMenuItem disabled={action.isPending} onSelect={refresh}>
                  {t("home.profile.refresh")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    >
      <Issue error={error} />
      {current ? (
        <>
          <div className="home-profile-summary">
            <span className="home-file-icon">
              <FileText size={21} />
            </span>
            {home ? (
              <a
                className="home-profile-name"
                href={home}
                target="_blank"
                rel="noreferrer"
                data-tooltip-content={current.name}
              >
                {current.name}
              </a>
            ) : (
              <strong className="home-profile-name" data-tooltip-content={current.name}>
                {current.name}
              </strong>
            )}
            <Tag tone="success" className="home-profile-active">
              <CheckCircle2 aria-hidden /> {t("home.profile.enabled")}
            </Tag>
          </div>
          <HomeFacts
            profile
            rows={[
              [
                t("home.profile.source"),
                current.remote && home ? (
                  <a key="source-link" href={home} target="_blank" rel="noreferrer">
                    {current.host || t("home.profile.homepage")} <ExternalLink size={15} />
                  </a>
                ) : current.remote ? (
                  current.host || "—"
                ) : (
                  t("home.profile.localConfig")
                ),
              ],
              [
                t("home.profile.updatedAt"),
                <Fragment key="updated-value">
                  <time dateTime={current.updated}>
                    {current.updated && dayjs(current.updated).isValid()
                      ? when(current.updated)
                      : "—"}
                  </time>
                  {canOp && current.remote && (
                    <IconBtn
                      label={t("home.profile.refreshCurrent")}
                      data-tooltip-content={t("home.profile.refresh")}
                      disabled={action.isPending}
                      onClick={refresh}
                    >
                      <RefreshCw
                        size={15}
                        className={action.isPending ? "motion-safe:animate-spin" : undefined}
                      />
                    </IconBtn>
                  )}
                </Fragment>,
              ],
              ...(usage
                ? ([
                    [
                      t("home.profile.usageRatioLabel"),
                      `${used === undefined ? t("home.profile.usageMissing") : bytes(used)} / ${total === undefined ? t("home.profile.totalMissing") : bytes(total)}`,
                    ],
                    [
                      t("home.profile.expiresAt"),
                      usage.expire ? dayjs.unix(usage.expire).format("YYYY/M/D") : "—",
                    ],
                  ] as const)
                : []),
            ]}
          />
          {percent !== undefined && (
            <div className="home-profile-progress">
              <b className="home-progress-value">{Number(percent.toFixed(1))}%</b>
              <Progress
                aria-label={t("home.profile.usageProgressAria")}
                value={Math.min(100, percent)}
              />
            </div>
          )}
        </>
      ) : loading ? (
        <LoadingSkeleton kind="form" label={t("home.profile.loading")}>
          <HomeProfileShape />
        </LoadingSkeleton>
      ) : (
        <>
          {warning && (
            <p role="status" className="mb-2 text-xs text-warning-foreground">
              {warning}
            </p>
          )}
          <RuntimeCards runtime={runtime} home>
            {!error && (
              <Button asChild variant="plain" className="home-profile-empty">
                <Link to="/profile" aria-label={t("home.profile.viewProfilesAria")}>
                  <Empty
                    size="compact"
                    icon={<Layers2 className="text-primary-text" />}
                    description={t("home.profile.goProfiles")}
                    className="p-0"
                  >
                    {warning
                      ? t("home.profile.manage")
                      : t(hasProfiles ? "home.profile.noneActive" : "home.profile.noneImported")}
                  </Empty>
                </Link>
              </Button>
            )}
          </RuntimeCards>
        </>
      )}
    </Panel>
  );
}
