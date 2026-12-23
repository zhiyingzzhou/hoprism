import { useQuery } from "@tanstack/react-query";
import { Download, FolderArchive, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Segmented } from "@/components/panel/Segmented";
import { Button, IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { api, type Models, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { bytes, download, when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { BackupFileList, BackupFileRow, BackupRecordPlaceholders } from "./BackupSkeleton";

export type BackupSource = "local" | "webdav";
export const refreshAfterRestore = [
  "profiles",
  "state",
  "settings",
  "core",
  "revisions",
  "enhancements",
  "fleet-overview",
  "ip-info",
];
type Entry = Models["BackupInfo"];
const perPage = 8;
function filename(item: Entry, local: boolean) {
  return local ? `hoprism-${item.id}.json` : item.id;
}

export default function BackupHistory({
  initial,
  close,
}: {
  initial: BackupSource;
  close: () => void;
}) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { isAdmin, canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const [source, setSource] = useState<BackupSource>(isAdmin ? initial : "local");
  const [page, setPage] = useState(0);
  const [confirmation, setConfirmation] = useState<{
    kind: "delete" | "restore";
    item: Entry;
  } | null>(null);
  const local = source === "local";
  const action = useAction();
  const config = useQuery({
    queryKey: ["dav-settings"],
    queryFn: ({ signal }) => value(api.GET("/webdav", { signal })),
    enabled: !local,
  });
  const readable = local || Boolean(config.data?.url);
  const key = local ? "backups" : "dav-records";
  const records = useQuery({
    queryKey: sourceQueryKey(key, backend),
    queryFn: ({ signal }) =>
      local
        ? value(api.GET("/backends/{backend}/backups", { ...sourceRequest(backend), signal }))
        : value(
            api.GET("/backends/{backend}/webdav/backups", { ...sourceRequest(backend), signal }),
          ),
    enabled: readable,
  });
  const rows = records.data ?? [];
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const current = Math.min(page, pages - 1);
  const busy = records.isFetching || action.isPending;
  const awaiting = (readable && records.isLoading) || (!local && config.isLoading);

  function confirmAction() {
    if (!confirmation) return;
    const scoped = sourceRequest(backend, { id: confirmation.item.id });
    const restore = confirmation.kind === "restore";
    action.mutate(
      {
        run: (signal) =>
          restore
            ? local
              ? value(api.POST("/backends/{backend}/backups/{id}/restore", { ...scoped, signal }))
              : value(api.POST("/backends/{backend}/webdav/backups/{id}", { ...scoped, signal }))
            : local
              ? value(api.DELETE("/backends/{backend}/backups/{id}", { ...scoped, signal }))
              : value(api.DELETE("/backends/{backend}/webdav/backups/{id}", { ...scoped, signal })),
        keys: restore ? refreshAfterRestore : [key],
        success: restore ? t("backup.restored") : t("backup.deleted"),
      },
      { onSettled: () => setConfirmation(null) },
    );
  }

  return (
    <ModalDialog
      open
      title={t("backup.historyTitle")}
      disableOk
      cancelBtn={t("common.close")}
      loading={action.isPending}
      onCancel={close}
      onClose={() => !action.isPending && close()}
      contentClassName="min-h-80"
    >
      <div className="grid gap-4">
        <div className="flex items-center justify-between gap-2">
          <Segmented
            aria-label={t("backup.sourceAria")}
            size="sm"
            value={source}
            onChange={(next) => {
              if (busy) return;
              setSource(next);
              setPage(0);
            }}
            options={
              isAdmin
                ? [
                    { value: "local", label: t("backup.localTitle") },
                    { value: "webdav", label: t("backup.webdavTitle") },
                  ]
                : [{ value: "local", label: t("backup.localTitle") }]
            }
          />
          <IconBtn
            label={t("backup.refreshHistory")}
            disabled={busy || !readable}
            onClick={() => void records.refetch()}
          >
            <RefreshCw />
          </IconBtn>
        </div>

        <Issue error={records.error || (local ? null : config.error)} />
        {!local && config.isError && (
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => void config.refetch()}>
              {t("backup.reloadWebdav")}
            </Button>
          </div>
        )}
        {awaiting ? (
          <LoadingSkeleton
            kind="inline"
            label={t("backup.loadingHistory")}
            style={{ width: "min(190px, 70%)", height: 20, alignItems: "center" }}
          />
        ) : (
          !(records.isError && !records.data) &&
          !(!local && config.isError && !config.data) &&
          (readable && rows[0] ? (
            <p className="text-sm text-muted-foreground">
              {t("backup.historySummary", {
                count: rows.length,
                latest: when(rows[0].time),
              })}
            </p>
          ) : (
            <Empty size="compact">
              {!readable ? t("backup.webdavDesc") : t("backup.emptyHistory")}
            </Empty>
          ))
        )}

        <BackupFileList>
          {awaiting ? (
            <BackupRecordPlaceholders local={local} />
          ) : (
            rows.slice(current * perPage, (current + 1) * perPage).map((item) => {
              const scoped = sourceRequest(backend, { id: item.id });
              const name = filename(item, local);
              return (
                <BackupFileRow
                  key={item.id}
                  title={name}
                  metadata={
                    <>
                      {item.profilesOnly
                        ? t("backup.kindVerge")
                        : item.id.startsWith("auto-")
                          ? t("backup.kindAuto")
                          : local
                            ? t("backup.localTitle")
                            : "WebDAV"}{" "}
                      · {when(item.time)} · {bytes(item.size)}
                    </>
                  }
                  actions={
                    <>
                      {local && canOp && (
                        <>
                          <IconBtn
                            bare
                            label={t("backup.exportBackup")}
                            data-tooltip-content={t("backup.exportJsonTooltip")}
                            disabled={busy}
                            onClick={() =>
                              action.mutate({
                                run: async (signal) =>
                                  download(
                                    name,
                                    JSON.stringify(
                                      await value(
                                        api.GET("/backends/{backend}/backups/{id}", {
                                          ...scoped,
                                          signal,
                                        }),
                                      ),
                                    ),
                                  ),
                                keys: [],
                              })
                            }
                          >
                            <Download />
                          </IconBtn>
                          <IconBtn
                            bare
                            label={t("backup.exportVergeZip")}
                            data-tooltip-content={t("backup.exportVergeZipTooltip")}
                            disabled={busy}
                            onClick={() =>
                              action.mutate({
                                run: async (signal) =>
                                  download(
                                    "verge-profiles.zip",
                                    await value(
                                      api.GET("/backends/{backend}/backups/{id}/verge", {
                                        ...scoped,
                                        signal,
                                        parseAs: "blob",
                                      }),
                                    ),
                                  ),
                                keys: [],
                              })
                            }
                          >
                            <FolderArchive />
                          </IconBtn>
                        </>
                      )}
                      <IconBtn
                        bare
                        tone="destructive"
                        label={t("backup.deleteBackup")}
                        disabled={busy}
                        onClick={() => setConfirmation({ kind: "delete", item })}
                      >
                        <Trash2 />
                      </IconBtn>
                      <IconBtn
                        bare
                        label={t("backup.restoreBackup")}
                        disabled={busy}
                        onClick={() => setConfirmation({ kind: "restore", item })}
                      >
                        <RotateCcw />
                      </IconBtn>
                    </>
                  }
                />
              );
            })
          )}
        </BackupFileList>

        {pages > 1 && (
          <div className="flex items-center justify-end gap-2">
            <span className="text-xs text-muted-foreground">
              {current + 1} / {pages}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !current}
              onClick={() => setPage(current - 1)}
            >
              {t("backup.prevPage")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || current + 1 === pages}
              onClick={() => setPage(current + 1)}
            >
              {t("backup.nextPage")}
            </Button>
          </div>
        )}
      </div>

      {confirmation && (
        <ModalDialog
          open
          compact
          title={
            confirmation.kind === "delete" ? t("backup.deleteBackup") : t("backup.restoreBackup")
          }
          okBtn={t("profileView.confirm")}
          okVariant={confirmation.kind === "delete" ? "destructive" : "default"}
          cancelBtn={t("common.cancel")}
          loading={action.isPending}
          onCancel={() => setConfirmation(null)}
          onClose={() => !action.isPending && setConfirmation(null)}
          onOk={confirmAction}
        >
          <p className="text-sm text-foreground">
            {confirmation.kind === "delete"
              ? t("backup.confirmDeleteMessage")
              : t("backup.confirmRestoreMessage")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
            {filename(confirmation.item, local)}
          </p>
        </ModalDialog>
      )}
    </ModalDialog>
  );
}
