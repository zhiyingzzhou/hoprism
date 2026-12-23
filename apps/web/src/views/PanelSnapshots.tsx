import { useMutation, useQuery } from "@tanstack/react-query";
import { ArchiveRestore, KeyRound, Plus, RefreshCw, RotateCcw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Empty, Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button, IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { PasswordInput } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { ApiError, api, qc, value } from "@/lib/api";
import { backendListChanged } from "@/lib/backend-sources";
import { bytes, download, when } from "@/lib/format";
import { BackupFileList, BackupFileRow, BackupRecordPlaceholders } from "./BackupSkeleton";

export type PanelSnapshotsMode = "manage" | "restore";

export default function PanelSnapshots({
  close,
  mode = "manage",
}: {
  close: () => void;
  mode?: PanelSnapshotsMode;
}) {
  const ask = useConfirmation();
  const { t } = useI18n();
  const picker = useRef<HTMLInputElement>(null);
  const passphraseRef = useRef<HTMLInputElement>(null);
  const [passphrase, setPassphrase] = useState("");
  const isRestore = mode === "restore";
  const records = useQuery({
    queryKey: ["panel-snapshots"],
    queryFn: ({ signal }) => value(api.GET("/panel-snapshots", { signal })),
  });
  const action = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["panel-snapshots"] }),
  });
  const busy = action.isPending;
  const trimmedPass = passphrase.trim();
  const passHeader = trimmedPass ? { "X-Hoprism-Snapshot-Passphrase": trimmedPass } : undefined;
  const isPassphraseError =
    action.error instanceof ApiError &&
    (action.error.field === "passphrase" ||
      action.error.code === "PASSPHRASE_REQUIRED" ||
      action.error.code === "SNAPSHOT_DECRYPT_FAILED");
  const passphraseError = isPassphraseError ? action.error?.message : undefined;
  const generalActionError = isPassphraseError ? null : action.error;

  useEffect(() => {
    if (isPassphraseError) {
      queueMicrotask(() => passphraseRef.current?.focus());
    }
  }, [isPassphraseError]);

  async function restoreSnapshot(item: { id: string; time: string }) {
    if (
      await ask(
        t("backup.confirmRestoreSnapshot", {
          id: item.id,
          time: when(item.time),
        }),
      )
    ) {
      action.mutate(async () => {
        await value(
          api.POST("/panel-snapshots/{id}/restore", { params: { path: { id: item.id } } }),
        );
        void backendListChanged();
        window.location.reload();
      });
    }
  }

  return (
    <ModalDialog
      open
      title={isRestore ? t("snapshots.restoreTitle") : t("snapshots.title")}
      disableOk
      cancelBtn={t("common.close")}
      loading={busy}
      onClose={() => !busy && close()}
      onCancel={close}
    >
      <div className="grid gap-4">
        <p className="text-sm leading-relaxed text-muted-foreground">
          {isRestore ? t("snapshots.restoreDesc") : t("backup.snapshotsDesc")}
        </p>

        <div className="surface-inset p-3.5">
          <Field
            layout="stacked"
            error={passphraseError}
            label={
              <span className="inline-flex items-center gap-1.5 text-foreground">
                <KeyRound className="size-3.5 text-muted-foreground" aria-hidden />
                {isRestore ? t("snapshots.restorePassphraseLabel") : t("snapshots.passphraseLabel")}
              </span>
            }
          >
            <PasswordInput
              ref={passphraseRef}
              autoComplete="new-password"
              placeholder={
                isRestore
                  ? t("snapshots.restorePassphrasePlaceholder")
                  : t("snapshots.passphrasePlaceholder")
              }
              value={passphrase}
              disabled={busy}
              onChange={(event) => {
                setPassphrase(event.target.value);
                if (isPassphraseError) action.reset();
              }}
            />
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {!isRestore && (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => action.mutate(() => value(api.POST("/panel-snapshots")))}
              >
                <Plus className="size-3.5" aria-hidden />
                {t("snapshots.create")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant={isRestore ? "default" : "outline"}
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              <Upload className="size-3.5" aria-hidden />
              {t("snapshots.import")}
            </Button>
            <input
              hidden
              type="file"
              accept=".sqlite,.db,.hprm"
              aria-label={t("backup.snapshotsAcceptAria")}
              ref={picker}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file)
                  action.mutate(async () => {
                    const limitMiB = file.name.toLowerCase().endsWith(".hprm") ? 257 : 256;
                    if (!file.size || file.size > limitMiB * 1024 * 1024)
                      throw Error(t("backup.snapshotTooLarge"));
                    await value(
                      api.POST("/panel-snapshots", {
                        body: file,
                        headers: {
                          "Content-Type": "application/octet-stream",
                          ...passHeader,
                        },
                        bodySerializer: (body) => body,
                      }),
                    );
                  });
              }}
            />
          </div>
          <IconBtn
            label={t("snapshots.refresh")}
            disabled={busy || records.isFetching}
            onClick={() => void records.refetch()}
          >
            <RefreshCw
              className={records.isFetching ? "motion-safe:animate-spin" : undefined}
              aria-hidden
            />
          </IconBtn>
        </div>

        <Issue error={records.error || generalActionError} />
        {records.isError && (
          <div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void records.refetch()}
            >
              {t("editor.reload")}
            </Button>
          </div>
        )}

        {!records.isError && records.data?.length === 0 ? (
          <div className="surface-inset">
            <Empty
              icon={<ArchiveRestore size={20} />}
              description={isRestore ? t("snapshots.restoreEmptyDesc") : t("backup.snapshotsEmpty")}
            >
              {isRestore ? t("snapshots.restoreEmptyTitle") : t("snapshots.emptyTitle")}
            </Empty>
          </div>
        ) : (
          <BackupFileList
            title={isRestore ? t("snapshots.restoreListTitle") : t("snapshots.listTitle")}
          >
            {records.isLoading && <BackupRecordPlaceholders local={!isRestore} />}
            {records.data?.map((item) => {
              const params = { path: { id: item.id } };
              return (
                <BackupFileRow
                  key={item.id}
                  title={t("backup.snapshotRowTitle", {
                    kind: item.id.startsWith("auto-")
                      ? t("backup.snapshotAuto")
                      : t("backup.snapshotManual"),
                    time: when(item.time),
                  })}
                  metadata={
                    <span className="inline-flex flex-wrap items-center gap-x-2">
                      <span>{bytes(item.size)}</span>
                      <span className="font-mono text-2xs">
                        {t("backup.snapshotId", { id: item.id })}
                      </span>
                    </span>
                  }
                  actions={
                    isRestore ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void restoreSnapshot(item)}
                      >
                        <RotateCcw className="size-3.5" aria-hidden />
                        {t("backup.restoreAction")}
                      </Button>
                    ) : (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            action.mutate(async () => {
                              const ext = trimmedPass ? "hprm" : "sqlite";
                              const blob = await value(
                                api.GET("/panel-snapshots/{id}", {
                                  params,
                                  headers: passHeader,
                                  parseAs: "blob",
                                }),
                              );
                              download(`hoprism-${item.id}.${ext}`, blob);
                            })
                          }
                        >
                          {trimmedPass ? t("backup.downloadEncrypted") : t("backup.download")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void restoreSnapshot(item)}
                        >
                          {t("backup.restoreAction")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          tone="destructive"
                          disabled={busy}
                          onClick={async () => {
                            if (
                              await ask({
                                message: t("backup.confirmDeleteSnapshot", {
                                  id: item.id,
                                  time: when(item.time),
                                }),
                                tone: "destructive",
                              })
                            )
                              action.mutate(() =>
                                value(api.DELETE("/panel-snapshots/{id}", { params })),
                              );
                          }}
                        >
                          {t("profileView.actionDelete")}
                        </Button>
                      </>
                    )
                  }
                />
              );
            })}
          </BackupFileList>
        )}
      </div>
    </ModalDialog>
  );
}
