import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Empty, Issue } from "@/components/panel/Empty";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { YamlDiffDialog } from "@/components/panel/YamlDiffDialog";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { InputUnit } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { tr } from "@/i18n/messages";
import { api, type Backend, type Models, qc, value } from "@/lib/api";
import { revisionRequest, sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { useStateInfo } from "@/lib/queries/profiles";
import { updatePreferences, useSettings } from "@/lib/queries/settings";
import { useRequestController } from "@/lib/useRequestController";
import BackupHistory, { type BackupSource, refreshAfterRestore } from "./BackupHistory";
import {
  BackupAutomaticSkeleton,
  BackupSettingsFrame,
  backupFieldKeys,
  PublicationRowsSkeleton,
} from "./BackupSkeleton";
import BackupWebdav from "./BackupWebdav";
import { InstanceFiles } from "./InstanceFiles";
import { PanelSnapshots } from "./settings/dialogs";

async function importFile(file: File, backend: Backend, signal: AbortSignal) {
  if (file.size > 8 * 1024 * 1024) throw Error(tr("backup.fileTooLarge"));
  const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (/\.zip$/i.test(file.name) || (signature[0] === 80 && signature[1] === 75)) {
    return value(
      api.POST("/backends/{backend}/backups/verge", {
        ...sourceRequest(backend),
        body: file,
        signal,
        headers: { "Content-Type": "application/zip" },
        bodySerializer: (body) => body,
      }),
    );
  }
  const text = await file.text();
  let body: Models["Archive"];
  try {
    body = JSON.parse(text);
  } catch {
    throw Error(tr("backup.invalidFile"));
  }
  return value(
    api.POST("/backends/{backend}/backups", { ...sourceRequest(backend), body, signal }),
  );
}

function PublicationHistory({ close }: { close: () => void }) {
  const { t } = useI18n();
  const ask = useConfirmation();
  const { backend } = useApp();
  const state = useStateInfo();
  const revisions = useQuery({
    queryKey: sourceQueryKey("revisions", backend),
    queryFn: ({ signal }) =>
      value(
        api.GET("/backends/{backend}/revisions", {
          ...sourceRequest(backend),
          signal,
        }),
      ),
  });
  const action = useAction();
  const [previewState, setPreviewState] = useState<{
    revisionId: string;
    revisionTime: string;
    loading: boolean;
    fullYamlLoading?: boolean;
    preview: Models["PublicationPreview"] | null;
    error: Error | null;
  } | null>(null);

  const previewRequest = useRequestController(backend.sourceVersion);
  const closePreview = () => {
    previewRequest.cancel();
    setPreviewState(null);
  };
  function openPreview(item: Models["Revision"]) {
    const version = state.data?.version;
    if (!version) return;
    const signal = previewRequest.begin();
    setPreviewState({
      revisionId: item.id,
      revisionTime: when(item.time),
      loading: true,
      fullYamlLoading: false,
      preview: null,
      error: null,
    });
    const req = revisionRequest(backend, version, { id: item.id });
    void value(
      api.GET("/backends/{backend}/revisions/{id}/preview", {
        signal,
        params: { ...req.params, query: { omitFullYaml: true } },
      }),
    )
      .then((preview) =>
        setPreviewState((prev) =>
          !signal.aborted && prev?.revisionId === item.id
            ? { ...prev, loading: false, preview }
            : prev,
        ),
      )
      .catch((error: Error) =>
        setPreviewState((prev) =>
          !signal.aborted && prev?.revisionId === item.id
            ? { ...prev, loading: false, error }
            : prev,
        ),
      );
  }

  function loadPreviewFullYaml() {
    const current = previewState;
    const version = state.data?.version;
    if (!current || !version || current.fullYamlLoading || !current.preview) return;
    if (current.preview.candidateYaml || current.preview.currentYaml) return;
    const signal = previewRequest.begin();
    setPreviewState((prev) => (prev ? { ...prev, fullYamlLoading: true } : prev));
    void value(
      api.GET("/backends/{backend}/revisions/{id}/preview", {
        signal,
        ...revisionRequest(backend, version, { id: current.revisionId }),
      }),
    )
      .then((full) =>
        setPreviewState((prev) =>
          !signal.aborted && prev?.revisionId === current.revisionId
            ? {
                ...prev,
                fullYamlLoading: false,
                preview: prev.preview
                  ? {
                      ...prev.preview,
                      candidateYaml: full.candidateYaml,
                      currentYaml: full.currentYaml,
                    }
                  : full,
              }
            : prev,
        ),
      )
      .catch((error: Error) =>
        setPreviewState((prev) =>
          !signal.aborted && prev?.revisionId === current.revisionId
            ? { ...prev, fullYamlLoading: false, error }
            : prev,
        ),
      );
  }

  function restoreRevision(id: string) {
    const version = state.data?.version;
    if (!version) return;
    action.mutate(
      {
        run: () =>
          value(
            api.POST("/backends/{backend}/revisions/{id}", {
              ...revisionRequest(backend, version, { id }),
            }),
          ),
        keys: refreshAfterRestore,
        success: t("backup.configRestored"),
      },
      {
        onError: () => {
          void qc.invalidateQueries({ queryKey: sourceQueryKey("state", backend) });
        },
      },
    );
  }

  return (
    <ModalDialog
      height="form"
      open
      title={t("backup.publicationsTitle")}
      cancelBtn={t("common.close")}
      disableOk
      loading={action.isPending}
      onCancel={close}
      onClose={() => !action.isPending && close()}
    >
      <Issue error={revisions.error} />
      {revisions.isLoading && <PublicationRowsSkeleton />}
      {revisions.isError && (
        <Button type="button" size="sm" variant="outline" onClick={() => void revisions.refetch()}>
          {t("backup.reloadHistory")}
        </Button>
      )}
      {revisions.data?.length === 0 && <Empty>{t("backup.emptyPublications")}</Empty>}
      {Boolean(revisions.data?.length) && (
        <InsetList>
          {revisions.data?.map((item) => (
            <InsetListItem key={item.id} className="flex-wrap gap-3 py-3">
              <span className="min-w-0 flex-1 text-sm tabular-nums">{when(item.time)}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={action.isPending || !state.data?.version}
                onClick={() => openPreview(item)}
              >
                {t("profileView.previewChanges")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={action.isPending || !state.data?.version}
                onClick={async () => {
                  if (await ask(t("backup.confirmApplyRevision"))) restoreRevision(item.id);
                }}
              >
                {t("backup.restoreAction")}
              </Button>
            </InsetListItem>
          ))}
        </InsetList>
      )}
      {previewState && (
        <YamlDiffDialog
          open
          title={t("backup.previewRollbackTitle", { time: previewState.revisionTime })}
          description={t("backup.previewRollbackDesc")}
          preview={previewState.preview}
          loading={previewState.loading}
          fullYamlLoading={previewState.fullYamlLoading}
          error={previewState.error}
          confirmLabel={t("backup.confirmRollback")}
          confirmBusy={action.isPending}
          onRequestFullYaml={loadPreviewFullYaml}
          onClose={closePreview}
          onConfirm={() => {
            const id = previewState.revisionId;
            closePreview();
            restoreRevision(id);
          }}
        />
      )}
    </ModalDialog>
  );
}

export default function Backups({ action }: { action: ReturnType<typeof useAction> }) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { isAdmin } = usePermissions();
  const settings = useSettings();
  const [hours, setHours] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [history, setHistory] = useState<BackupSource | null>(null);
  const intervalId = useId();
  const [revisions, setRevisions] = useState(false);
  const [snapshots, setSnapshots] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const scheduled = settings.data?.enable_auto_backup_schedule === true;
  const interval = Number(settings.data?.auto_backup_interval_hours || 24);
  const setOptions = (patch: Record<string, unknown>) =>
    action.mutate({ run: () => updatePreferences(patch), keys: [] });

  return (
    <BackupSettingsFrame
      error={<Issue error={settings.error} />}
      automatic={
        isAdmin ? (
          settings.isLoading ? (
            <BackupAutomaticSkeleton />
          ) : !settings.data ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void settings.refetch()}
            >
              {t("backup.reloadSettings")}
            </Button>
          ) : (
            <div className="form-fields">
              <label>
                {t(backupFieldKeys.schedule)}
                <Switch
                  checked={scheduled}
                  disabled={!settings.data || action.isPending}
                  onCheckedChange={(checked) =>
                    setOptions({
                      enable_auto_backup_schedule: checked,
                      auto_backup_interval_hours: interval,
                    })
                  }
                />
              </label>
              <label htmlFor={intervalId}>
                {t(backupFieldKeys.interval)}
                <InputUnit
                  id={intervalId}
                  unit={t("backup.unitHours")}
                  aria-label={t(backupFieldKeys.interval)}
                  type="number"
                  min={1}
                  max={168}
                  disabled={!scheduled || action.isPending}
                  value={hours ?? interval}
                  onChange={(event) => setHours(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                  }}
                  onBlur={() => {
                    const next = Math.max(1, Math.min(168, Math.round(Number(hours))));
                    if (hours?.trim() && Number.isFinite(next) && next !== interval)
                      setOptions({ auto_backup_interval_hours: next });
                    setHours(null);
                  }}
                />
              </label>
              <label>
                {t(backupFieldKeys.onChange)}
                <Switch
                  checked={settings.data?.auto_backup_on_change !== false}
                  disabled={!settings.data || action.isPending}
                  onCheckedChange={(checked) => setOptions({ auto_backup_on_change: checked })}
                />
              </label>
            </div>
          )
        ) : undefined
      }
      local={
        <div className="toolbar wrap">
          <Button
            type="button"
            size="sm"
            disabled={action.isPending}
            onClick={() =>
              action.mutate({
                run: () => value(api.POST("/backends/{backend}/backups", sourceRequest(backend))),
                keys: ["backups"],
                success: t("backup.localCreated"),
              })
            }
          >
            {t("backup.backupAction")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={action.isPending}
            onClick={() => setHistory("local")}
          >
            {t("backup.viewHistory")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={action.isPending}
            aria-busy={importing}
            onClick={() => file.current?.click()}
          >
            {t("backup.importBackup")}
            {importing && (
              <span className="sr-only" role="status">
                {t("backup.importing")}
              </span>
            )}
          </Button>
          <input
            hidden
            aria-label={t("backup.filesAria")}
            ref={file}
            type="file"
            accept=".json,.zip"
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              event.target.value = "";
              if (chosen) {
                setImporting(true);
                action.mutate(
                  {
                    run: (signal) => importFile(chosen, backend, signal),
                    keys: ["backups"],
                    success: t("backup.localImported"),
                  },
                  { onSuccess: () => setHistory("local"), onSettled: () => setImporting(false) },
                );
              }
            }}
          />
        </div>
      }
      webdav={
        isAdmin ? (
          <BackupWebdav action={action} openHistory={() => setHistory("webdav")} />
        ) : undefined
      }
      snapshots={
        isAdmin ? (
          <Button
            type="button"
            size="sm"
            className="justify-self-start"
            onClick={() => setSnapshots(true)}
          >
            {t("snapshots.title")}
          </Button>
        ) : undefined
      }
      publications={
        backend.managed && (
          <InstanceFiles
            extra={
              <Button type="button" size="sm" variant="outline" onClick={() => setRevisions(true)}>
                {t("backup.publicationsTitle")}
              </Button>
            }
          />
        )
      }
    >
      {history && <BackupHistory initial={history} close={() => setHistory(null)} />}
      {revisions && <PublicationHistory close={() => setRevisions(false)} />}
      {snapshots && <PanelSnapshots close={() => setSnapshots(false)} />}
    </BackupSettingsFrame>
  );
}
