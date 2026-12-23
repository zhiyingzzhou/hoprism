import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { api, qc, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import { type useAction, useApp } from "@/lib/queries/context";
import { useViewSignal } from "@/lib/useRequestController";
import { WebdavBackupSection } from "./BackupSkeleton";

export default function BackupWebdav({
  action,
  openHistory,
}: {
  action: ReturnType<typeof useAction>;
  openHistory: () => void;
}) {
  const { t } = useI18n();
  const ask = useConfirmation();
  const config = useQuery({
    queryKey: ["dav-settings"],
    queryFn: ({ signal }) => value(api.GET("/webdav", { signal })),
  });
  const { backend, notice } = useApp();
  const viewSignal = useViewSignal();
  const [editor, setEditor] = useState(false);
  const [address, setAddress] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const saveMutation = useMutation({
    mutationFn: async () => {
      const signal = viewSignal();
      await value(
        api.PUT("/webdav", {
          signal,
          body: {
            url: address,
            username: user,
            password: password || undefined,
          },
        }),
      );
      return signal;
    },
    onSuccess: (signal) => {
      for (const key of ["dav-settings", "dav-records"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
      if (signal.aborted) return;
      notice(t("backup.webdavSaved"));
      close();
    },
  });
  const configured = Boolean(config.data?.url);
  const close = () => {
    saveMutation.reset();
    setPassword("");
    setEditor(false);
  };
  return (
    <WebdavBackupSection
      status={
        config.isLoading && <LoadingSkeleton kind="inline" label={t("backup.loadingWebdav")} />
      }
      actions={
        <div className="toolbar wrap">
          <Button
            type="button"
            size="sm"
            disabled={!configured || action.isPending}
            onClick={() =>
              action.mutate({
                run: (signal) =>
                  value(
                    api.POST("/backends/{backend}/webdav/backups", {
                      ...sourceRequest(backend),
                      signal,
                    }),
                  ),
                keys: ["dav-records"],
                success: t("backup.created"),
              })
            }
          >
            {t("backup.backupAction")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={action.isPending}
            onClick={openHistory}
          >
            {t("backup.viewHistory")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!config.data || action.isPending}
            onClick={() => {
              saveMutation.reset();
              setAddress(config.data?.url ?? "");
              setUser(config.data?.username ?? "");
              setEditor(true);
            }}
          >
            {t("backup.configureWebdav")}
          </Button>
        </div>
      }
    >
      <Issue error={config.error} />
      {config.isError && (
        <Button type="button" size="sm" variant="outline" onClick={() => void config.refetch()}>
          {t("backup.reloadWebdav")}
        </Button>
      )}
      {editor && (
        <ModalDialog
          open
          title={t("backup.webdavSettingsTitle")}
          okBtn={t("editor.save")}
          cancelBtn={t("common.close")}
          loading={saveMutation.isPending || action.isPending}
          footerActions={
            configured ? (
              <Button
                type="button"
                variant="outline"
                tone="destructive"
                className="mr-auto"
                disabled={saveMutation.isPending || action.isPending}
                onClick={async () => {
                  if (
                    !(await ask(
                      { message: t("backup.confirmClearWebdav"), tone: "destructive" },
                      viewSignal(),
                    ))
                  ) {
                    return;
                  }
                  action.mutate(
                    {
                      run: (signal) => value(api.DELETE("/webdav", { signal })),
                      keys: ["dav-settings", "dav-records"],
                      success: t("backup.webdavCleared"),
                    },
                    { onSuccess: close },
                  );
                }}
              >
                {t("backup.clearConfig")}
              </Button>
            ) : undefined
          }
          onCancel={close}
          onClose={() => !saveMutation.isPending && !action.isPending && close()}
          onOk={() => formRef.current?.requestSubmit()}
        >
          <ValidatedForm
            ref={formRef}
            serverError={saveMutation.error}
            onSubmit={(event) => {
              event.preventDefault();
              saveMutation.mutate();
            }}
          >
            <div className="form-fields">
              <Field name="url" label={t("backup.webdavUrlLabel")} required layout="stacked">
                <Input
                  type="url"
                  required
                  dir="ltr"
                  value={address}
                  onChange={(event) => {
                    setAddress(event.target.value);
                    if (saveMutation.error) saveMutation.reset();
                  }}
                />
              </Field>
              <Field name="username" label={t("backup.username")} required layout="stacked">
                <Input
                  required
                  value={user}
                  onChange={(event) => {
                    setUser(event.target.value);
                    if (saveMutation.error) saveMutation.reset();
                  }}
                />
              </Field>
              <Field
                name="password"
                label={t("backup.password")}
                required={
                  !configured || address !== config.data?.url || user !== config.data?.username
                }
                layout="stacked"
              >
                <Input
                  type="password"
                  autoComplete="new-password"
                  required={
                    !configured || address !== config.data?.url || user !== config.data?.username
                  }
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (saveMutation.error) saveMutation.reset();
                  }}
                />
              </Field>
            </div>
            <FormIssue />
          </ValidatedForm>
        </ModalDialog>
      )}
    </WebdavBackupSection>
  );
}
