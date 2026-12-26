import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { SearchInput } from "@/components/panel/FilterInput";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Tag } from "@/components/ui/Badge";
import { IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { FormDialogContent } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { when } from "@/lib/format";
import { useAuditLogs } from "@/lib/queries/settings";

export default function AuditLogsDialog({ close }: { close: () => void }) {
  const { t } = useI18n();
  const resultOptions = [
    { value: "", label: t("cfg.auditResultAll") },
    { value: "ok", label: t("cfg.auditResultOk") },
    { value: "error", label: t("cfg.auditResultError") },
    { value: "denied", label: t("audit.denied") },
    { value: "rate_limited", label: t("audit.rateLimited") },
    { value: "failed", label: t("audit.failed") },
    { value: "up-to-date", label: t("audit.current") },
  ] as const;
  const [action, setAction] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [resultFilter, setResultFilter] = useState<(typeof resultOptions)[number]["value"]>("");
  useEffect(() => {
    const id = setTimeout(() => setAction(actionFilter.trim()), 250);
    return () => clearTimeout(id);
  }, [actionFilter]);
  const logs = useAuditLogs({
    limit: 100,
    action: action || undefined,
    result: resultFilter || undefined,
  });

  return (
    <FormDialogContent
      title={t("audit.title")}
      disableOk
      cancelBtn={t("common.close")}
      onCancel={close}
      toolbar={
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <SearchInput
            wrapperClassName="min-w-40 flex-1"
            placeholder={t("audit.actionPlaceholder")}
            aria-label={t("audit.actionPlaceholder")}
            value={actionFilter}
            onChangeText={setActionFilter}
          />
          <Choice
            size="default"
            shape="pill"
            className="w-auto min-w-32"
            aria-label={t("cfg.auditFilterByResult")}
            value={resultFilter}
            options={resultOptions}
            onValueChange={setResultFilter}
          />
        </div>
      }
      titleActions={
        <IconBtn
          bare
          label={t("audit.refresh")}
          disabled={logs.isFetching}
          onClick={() => void logs.refetch()}
        >
          <RefreshCw className={logs.isFetching ? "motion-safe:animate-spin" : undefined} />
        </IconBtn>
      }
    >
      <div className="space-y-3">
        <Issue error={logs.error} />

        {logs.isLoading ? (
          <LoadingSkeleton kind="list" label={t("cfg.auditLoading")}>
            <div className="space-y-2">
              <SkeletonBlock className="h-12 w-full" />
              <SkeletonBlock className="h-12 w-full" />
              <SkeletonBlock className="h-12 w-full" />
            </div>
          </LoadingSkeleton>
        ) : logs.isError && !logs.data ? null : !logs.data?.length ? (
          <Empty>{t("audit.empty")}</Empty>
        ) : (
          <InsetList>
            {logs.data.map((entry) => (
              <InsetListItem key={entry.id} className="block space-y-1 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag
                      tone={
                        entry.result === "ok" || entry.result === "up-to-date"
                          ? "success"
                          : "danger"
                      }
                    >
                      {resultOptions.find((option) => option.value === entry.result)?.label ??
                        entry.result}
                    </Tag>
                    <span className="font-mono font-medium text-foreground">{entry.action}</span>
                    {entry.backendId && <Tag tone="muted">{entry.backendId}</Tag>}
                  </div>
                  <time className="text-muted-foreground">{when(entry.ts)}</time>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground">
                  <span>
                    {t("cfg.auditActor", {
                      actor:
                        !entry.actor || entry.actor === "anonymous"
                          ? t("common.anonymous")
                          : entry.actor,
                    })}
                  </span>
                  <span>{t("cfg.auditIp", { ip: entry.ip || "—" })}</span>
                  {entry.target && (
                    <span className="font-mono break-all">
                      {t("cfg.auditTarget", { target: entry.target })}
                    </span>
                  )}
                </div>
                {entry.detail && <p className="text-foreground/90 wrap-anywhere">{entry.detail}</p>}
              </InsetListItem>
            ))}
          </InsetList>
        )}
      </div>
    </FormDialogContent>
  );
}
