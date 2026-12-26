import { KeyRound, LoaderCircle, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { ButtonSkeleton, DisclosureSkeleton, LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Panel } from "@/components/panel/Panel";
import { Button } from "@/components/ui/Button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { api, type Backend, type Models, value } from "@/lib/api";
import { backendListChanged, sourceRequest, useBackends } from "@/lib/backend-sources";
import { useAction, useApp } from "@/lib/queries/context";
import { probeBackend } from "@/lib/queries/core";
import { useKeyedTasks, useViewSignal } from "@/lib/useRequestController";
import { ControllerForm, DockerHelp } from "../ControllerForm";
import { type DialogRequest, ReadDialog } from "../ReadDialog";
import WorkspaceAccess from "../WorkspaceAccess";
import { anchor } from "./catalog";
import { ControllerRowsSkeleton, SettingsFieldPlaceholder } from "./SettingsSkeleton";
import { useSettingFocus } from "./useSettingFocus";

type Editor = { controller?: Backend; initial?: Models["BackendInput"] };

function ControllerDialog({
  title,
  close,
  writing,
  children,
}: {
  title: string;
  close: () => void;
  writing: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <DialogFrame
      open
      height="tall"
      onClose={writing ? undefined : close}
      showCloseButton={!writing}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{t("cfg.backendDialogDesc")}</DialogDescription>
      </DialogHeader>
      {children}
    </DialogFrame>
  );
}

function ControllerPreview({
  title,
  kind,
  error,
  retry,
}: {
  title: string;
  kind?: string;
  error?: Error | null;
  retry?: () => void;
}) {
  const { t } = useI18n();
  if (error) {
    return (
      <>
        <Issue error={error} />
        {retry && (
          <Button variant="outline" onClick={retry}>
            {t("cfg.reload")}
          </Button>
        )}
      </>
    );
  }
  const hasMoreOptions = !kind || kind === "mihomo" || kind === "smart";
  return (
    <LoadingSkeleton kind="form" label={t("cfg.loadingNamed", { title })} className="stack">
      <div className="form-grid" aria-hidden="true">
        <SettingsFieldPlaceholder label={t("controller.kind")} shape="select" />
        <SettingsFieldPlaceholder label={t("controller.name")} />
      </div>
      <div aria-hidden="true">
        <SettingsFieldPlaceholder label={t("controller.url")} />
      </div>
      {kind === "dae" ? (
        <div className="form-grid" aria-hidden="true">
          <SettingsFieldPlaceholder label={t("controller.daeUsername")} />
          <SettingsFieldPlaceholder label={t("controller.secret")} />
        </div>
      ) : (
        <div aria-hidden="true">
          <SettingsFieldPlaceholder label={t("controller.secret")} />
        </div>
      )}
      {hasMoreOptions && (
        <div>
          <DisclosureSkeleton label={t("controller.moreOptions")} />
        </div>
      )}
    </LoadingSkeleton>
  );
}

function controllerPreview(kind?: string): DialogRequest["preview"] {
  return ({ title, error, retry }) => (
    <>
      <DialogBody>
        <ControllerPreview title={title} kind={kind} error={error} retry={retry} />
      </DialogBody>
      {!error && (
        <DialogFooter aria-hidden="true" className="pt-1">
          <ButtonSkeleton width={88} />
          <ButtonSkeleton width={88} />
        </DialogFooter>
      )}
    </>
  );
}

export default function Backends() {
  const { t } = useI18n();
  const ask = useConfirmation();
  const { backend, notice } = useApp(),
    action = useAction(),
    [editor, setEditor] = useState<DialogRequest | null>(null);
  const [writing, setWriting] = useState(false);
  const viewSignal = useViewSignal();
  const probes = useKeyedTasks();
  const list = useBackends();
  const section = useSettingFocus(!list.isPending);
  const close = () => setEditor(null);
  const form = (fields: Editor) => (
    <ControllerForm
      {...fields}
      onWritingChange={setWriting}
      onSaved={() => {
        close();
        notice(t("cfg.backendSaved"));
      }}
    />
  );
  return (
    <>
      <Issue error={list.error} />
      <Panel
        title={t("cfg.controllersTitle")}
        bodyClassName="entity-list"
        actions={
          <Button
            id={anchor("controllers")}
            size="sm"
            onClick={() =>
              setEditor({
                title: t("cfg.addController"),
                preview: controllerPreview(),
                content: form({}),
              })
            }
          >
            <Plus />
            {t("cfg.addBackend")}
          </Button>
        }
      >
        {list.isLoading && <ControllerRowsSkeleton />}
        {list.isError && (
          <Button variant="outline" onClick={() => void list.refetch()}>
            {t("cfg.reloadControllers")}
          </Button>
        )}
        {list.data && list.data.length > 0 && (
          <InsetList>
            {list.data.map((item) => (
              <InsetListItem key={item.id} className="entity-row grid">
                <div className="entity-icon">
                  <KeyRound />
                </div>
                <div className="wrap-anywhere">
                  <h3 className="text-sm font-semibold">{item.name}</h3>
                  <p className="text-xs text-muted-foreground">
                    {item.kind} ·{" "}
                    {item.managed ? t("cfg.backendManaged") : t("cfg.backendUnmanaged")}
                    {item.managed && item.autoRestoreOnRestart
                      ? t("cfg.backendAutoRestoreSuffix")
                      : ""}
                  </p>
                </div>
                <div className="entity-actions">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={probes.isPending(item.id) || action.isPending}
                    aria-busy={probes.isPending(item.id) || undefined}
                    onClick={() => {
                      const signal = viewSignal();
                      probes.run(item.id, async () => {
                        try {
                          const { version } = await probeBackend(item, undefined, signal);
                          if (!signal.aborted) notice(t("controller.testSuccess", { version }));
                        } catch (error: unknown) {
                          if (
                            signal.aborted ||
                            (error instanceof Error && error.name === "AbortError")
                          )
                            return;
                          notice(
                            error instanceof Error ? error.message : t("cfg.testAction"),
                            "error",
                          );
                        }
                      });
                    }}
                  >
                    {probes.isPending(item.id) && (
                      <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
                    )}
                    {t("cfg.testAction")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={action.isPending}
                    onClick={() =>
                      setEditor({
                        title: t("cfg.editController"),
                        preview: controllerPreview(item.kind),
                        load: async (signal) =>
                          form({
                            controller: item,
                            initial: await value(
                              api.GET("/backends/{backend}", { ...sourceRequest(item), signal }),
                            ),
                          }),
                      })
                    }
                  >
                    {t("cfg.editAction")}
                  </Button>
                  {item.removable && (
                    <Button
                      size="sm"
                      variant="ghost"
                      tone="destructive"
                      disabled={action.isPending}
                      onClick={async () => {
                        if (
                          await ask({
                            message: t("cfg.deleteControllerConfirm"),
                            tone: "destructive",
                          })
                        )
                          action.mutate({
                            run: async () => {
                              await value(api.DELETE("/backends/{backend}", sourceRequest(item)));
                              await backendListChanged();
                            },
                            keys: [],
                            success: t("cfg.backendDeleted"),
                          });
                      }}
                    >
                      {t("cfg.deleteAction")}
                    </Button>
                  )}
                </div>
              </InsetListItem>
            ))}
          </InsetList>
        )}
      </Panel>
      {!backend.managed && (backend.kind === "mihomo" || backend.kind === "smart") && (
        <DockerHelp />
      )}
      <WorkspaceAccess key={section} section={section} />
      {editor && (
        <ControllerDialog title={editor.title} close={close} writing={writing}>
          <ReadDialog request={editor} close={close} />
        </ControllerDialog>
      )}
    </>
  );
}
