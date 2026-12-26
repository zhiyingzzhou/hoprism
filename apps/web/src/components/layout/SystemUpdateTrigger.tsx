import { ArrowUpCircle } from "lucide-react";
import { useState } from "react";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useSystemInfo } from "@/lib/queries/settings";
import { useSystemUpdate, useSystemUpdateStatus } from "@/lib/queries/system-update";
import { SystemUpdateDialog } from "@/views/settings/dialogs";
import { isRestartPending } from "@/views/settings/system-update-helpers";

export function SystemUpdateTrigger({ compact }: { compact: boolean }) {
  const { t } = useI18n();
  const { isAdmin } = usePermissions();
  const [open, setOpen] = useState(false);

  const systemInfo = useSystemInfo(true);
  const updateQuery = useSystemUpdate(isAdmin);
  const statusQuery = useSystemUpdateStatus(isAdmin, false);

  const version = updateQuery.data?.currentVersion ?? systemInfo.data?.version ?? "";
  const restartReady = isRestartPending(statusQuery.data?.operation);
  const hasUpdate = Boolean(updateQuery.data?.hasUpdate);

  const tooltip = restartReady
    ? t("systemUpdate.sidebarRestartTooltip")
    : hasUpdate && updateQuery.data?.latestVersion
      ? t("systemUpdate.sidebarUpdateTooltip", { version: updateQuery.data.latestVersion })
      : t("systemUpdate.sidebarVersionTooltip", { version: version || "…" });

  return (
    <>
      <div
        className="sidebar-version-wrap"
        data-tooltip-content={!isAdmin ? tooltip : undefined}
        data-tooltip-side={!isAdmin && compact ? "right" : undefined}
      >
        <Button
          type="button"
          variant="plain"
          className="sidebar-version-btn"
          aria-label={[
            t("systemUpdate.title"),
            version,
            restartReady
              ? t("systemUpdate.badgeRestart")
              : hasUpdate
                ? updateQuery.data?.latestVersion
                : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          aria-haspopup={isAdmin ? "dialog" : undefined}
          data-tooltip-content={isAdmin ? tooltip : undefined}
          data-tooltip-side={isAdmin && compact ? "right" : undefined}
          disabled={!isAdmin}
          onClick={() => isAdmin && setOpen(true)}
        >
          <span className="sidebar-version-icon-wrap">
            <ArrowUpCircle className="size-3.5 shrink-0" aria-hidden />
            {(hasUpdate || restartReady) && (
              <span
                className={
                  restartReady ? "sidebar-version-dot is-restart" : "sidebar-version-dot is-update"
                }
                aria-hidden
              />
            )}
          </span>
          {!compact && (
            <>
              <span className="sidebar-version-label font-mono tabular-nums">
                {version || "v—"}
              </span>
              {restartReady ? (
                <Tag tone="success" className="ms-auto px-1.5 py-0 text-3xs leading-snug">
                  {t("systemUpdate.badgeRestart")}
                </Tag>
              ) : hasUpdate ? (
                <Tag tone="warning" className="ms-auto px-1.5 py-0 text-3xs leading-snug">
                  {updateQuery.data?.latestVersion}
                </Tag>
              ) : null}
            </>
          )}
        </Button>
      </div>
      {open && isAdmin && <SystemUpdateDialog close={() => setOpen(false)} />}
    </>
  );
}
