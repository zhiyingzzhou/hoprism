import { useQuery } from "@tanstack/react-query";
import { FileCode2, FileText, Flame, RefreshCw, RotateCcw, Square } from "lucide-react";
import { useState } from "react";
import { BasePage, PageToolbar } from "@/components/layout/BasePage";
import { Issue } from "@/components/panel/Empty";
import { YamlDiffDialog } from "@/components/panel/YamlDiffDialog";
import type { ProfileAction } from "@/components/profiles/ProfileMenu";
import { ScriptConsole } from "@/components/profiles/ScriptConsole";
import { SourceNotice } from "@/components/profiles/SourceNotice";
import { Button, IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { type TranslationKey, useI18n } from "@/i18n";
import { api, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import {
  type Profile,
  publicationWarning,
  refreshProfileQueries,
  restorePublishedProfile,
  useProfiles,
  useStateInfo,
} from "@/lib/queries/profiles";
import { useMountedRef } from "@/lib/useRequestController";
import { safeHttpUrl } from "@/lib/utils";
import { BaselineDialog } from "./BaselineDialog";
import { ProfileDialog, type ProfileDialogRequest } from "./ProfileDialog";
import { ProfileImportBar } from "./ProfileImportBar";
import { UnmanagedProfileNote } from "./ProfileSkeleton";
import { ProfileBatchBar } from "./profiles/ProfileBatchBar";
import { ProfileGrid } from "./profiles/ProfileGrid";
import {
  areAllSelected,
  currentProfileId,
  type ProfileDialogAction,
  toggleSelectedId,
} from "./profiles/profiles-state";
import { useProfileActions } from "./profiles/useProfileActions";
import { useProfileActivation } from "./profiles/useProfileActivation";
import { runtimeProfileDialog } from "./RuntimeProfile";
import "./profile-library.css";

export default function Profiles() {
  const mounted = useMountedRef();
  const [dialog, setDialog] = useState<ProfileDialogRequest | null>(null);
  const closeDialog = () => setDialog(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [batch, setBatch] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [remove, setRemove] = useState<string[]>([]);
  const [baselineDialogMode, setBaselineDialogMode] = useState<"initial" | "update" | null>(null);
  const [pendingActivationId, setPendingActivationId] = useState<string | null>(null);

  const { t } = useI18n();
  const { backend, notice } = useApp();
  const { canOperate, isAdmin } = usePermissions();
  const canOp = canOperate(backend.id);
  const profiles = useProfiles(30_000);
  const state = useStateInfo();
  const scriptLog = useQuery({
    queryKey: sourceQueryKey("enhancements", backend, "console"),
    queryFn: ({ signal }) =>
      value(
        api.GET("/backends/{backend}/enhancements/console", { ...sourceRequest(backend), signal }),
      ),
  });

  const docs = profiles.data ?? [];
  const changed = () => refreshProfileQueries(backend);
  const current = currentProfileId(state.data);
  const currentProfile = current ? docs.find((item) => item.id === current) : undefined;

  const noteState = (() => {
    const syncStatus = state.data?.syncStatus;
    if (syncStatus === "drifted" && state.data?.revertedToBaseline) {
      return {
        kind: "reverted" as const,
        message: t("profileView.noteReverted"),
      };
    }
    const warning = publicationWarning(syncStatus);
    if (warning) {
      return { kind: "drifted" as const, message: warning };
    }
    if (state.data?.pendingChanges) {
      return { kind: "pending" as const, message: t("profileView.notePending") };
    }
    return null;
  })();

  const actions = useProfileActions({
    backend,
    docs,
    changed,
    notice,
    closeDialog,
    setDialog,
    setBatch,
    setSelected,
    setRemove,
    canOperate: canOp,
  });

  const activation = useProfileActivation({
    backend,
    current,
    stateRefetch: () => state.refetch(),
    pendingChanges: state.data?.pendingChanges,
    changed,
    run: actions.run,
    notice,
    setError: actions.setError,
    lock: actions.lock,
    onBaselineRequired: (id) => {
      setPendingActivationId(id);
      setBaselineDialogMode("initial");
    },
  });

  const toggle = (id: string) => setSelected((old) => toggleSelectedId(old, id));
  const allMarked = areAllSelected(docs, selected);
  const chooseOrPromptBaseline = (id: string, force = false) => {
    activation.choose(id, force);
  };
  const restorePublished = () => {
    void actions.run(async () => {
      try {
        await restorePublishedProfile(backend, state.data);
        await changed();
        notice(t("profileView.restoredPublished"));
      } catch (problem) {
        await state.refetch();
        throw problem;
      }
    });
  };

  const menuFor = (item: Profile): ProfileAction[] => {
    const homeAction: ProfileAction[] =
      item.remote && safeHttpUrl(item.home)
        ? [
            {
              label: t("profileView.actionHome"),
              run: () => window.open(safeHttpUrl(item.home), "_blank", "noopener,noreferrer"),
            },
          ]
        : [];
    if (!canOp) {
      return [
        ...homeAction,
        ...(item.remote
          ? [
              {
                label: t("profileView.actionShareQr"),
                run: () => actions.openItemDialog(item, "shareQr"),
              },
            ]
          : []),
        {
          label: t("profileView.actionEditFile"),
          run: () => actions.openItemDialog(item, "editFile"),
        },
      ];
    }
    const dialogActions: {
      action: ProfileDialogAction;
      labelKey: TranslationKey;
      separatorBefore?: boolean;
    }[] = [
      ...(item.remote
        ? [{ action: "shareQr" as const, labelKey: "profileView.actionShareQr" as const }]
        : []),
      {
        action: "editInfo",
        labelKey: "profileView.actionEditInfo",
        separatorBefore: true,
      },
      { action: "editFile", labelKey: "profileView.actionEditFile" },
      { action: "editRules", labelKey: "profileView.actionEditRules" },
      { action: "editProxies", labelKey: "profileView.actionEditProxies" },
      { action: "editGroups", labelKey: "profileView.actionEditGroups" },
      { action: "editOverride", labelKey: "profileView.actionEditOverride" },
      { action: "editScript", labelKey: "profileView.actionEditScript" },
    ];
    return [
      ...homeAction,
      {
        label: t("profileView.actionUse"),
        run: () => chooseOrPromptBaseline(item.id, true),
        disabled: !backend.managed,
      },
      {
        label: t("profileView.actionPreviewPublish"),
        run: () => activation.openActivationPreview(item, item.id === current),
        disabled: !backend.managed,
      },
      ...dialogActions.map(
        ({ action, labelKey, separatorBefore }): ProfileAction => ({
          label: t(labelKey),
          separatorBefore,
          run: () => actions.openItemDialog(item, action),
        }),
      ),
      ...(item.remote
        ? [
            {
              label: t("profileView.actionUpdate"),
              disabled: actions.refreshing.has(item.id),
              run: () => actions.refreshOne(item.id, "direct"),
            },
            {
              label: t("profileView.actionUpdateProxy"),
              disabled: actions.refreshing.has(item.id),
              run: () => actions.refreshOne(item.id, "core"),
            },
          ]
        : []),
      {
        label: t("profileView.actionDelete"),
        separatorBefore: true,
        destructive: true,
        run: () => (batch ? toggle(item.id) : setRemove([item.id])),
      },
    ];
  };

  return (
    <BasePage
      full
      title={t("profiles.title")}
      className="profiles-page"
      onDragOver={(event) => {
        if (canOp && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!canOp || !event.dataTransfer.files.length) return;
        event.preventDefault();
        actions.dropFiles([...event.dataTransfer.files]);
      }}
      header={
        <PageToolbar>
          {batch ? (
            <ProfileBatchBar
              allMarked={allMarked}
              selectedCount={selected.length}
              busy={actions.busy}
              onToggleAll={() => setSelected(allMarked ? [] : docs.map((item) => item.id))}
              onDeleteSelected={() => setRemove(selected)}
              onFinish={() => {
                setBatch(false);
                setSelected([]);
              }}
            />
          ) : (
            <>
              {[
                {
                  key: "batch",
                  label: t("profileView.batchActions"),
                  icon: Square,
                  handler: () => setBatch(true),
                  disabled: !canOp || !docs.length,
                },
                {
                  key: "refreshAll",
                  label: t("profileView.updateAll"),
                  icon: RefreshCw,
                  handler: () => void actions.refreshAll().catch(actions.setError),
                  disabled:
                    !canOp || !docs.some((item) => item.remote && !actions.refreshing.has(item.id)),
                },
                ...(backend.managed &&
                (!state.data?.hasBaseline ||
                  state.data?.syncStatus === "drifted" ||
                  state.data?.revertedToBaseline)
                  ? [
                      {
                        key: "baseline",
                        label: state.data?.hasBaseline
                          ? t("baseline.titleUpdate")
                          : t("baseline.titleInitial"),
                        icon: FileCode2,
                        handler: () => {
                          setPendingActivationId(null);
                          setBaselineDialogMode(state.data?.hasBaseline ? "update" : "initial");
                        },
                        disabled: !canOp || !state.data?.version,
                      },
                    ]
                  : []),
                {
                  key: "runtime",
                  label: t("profileView.viewRuntime"),
                  icon: FileText,
                  handler: () => setDialog(runtimeProfileDialog(backend, closeDialog)),
                  disabled: !backend.managed,
                },
                {
                  key: "reactivate",
                  label: t("profileView.reactivate"),
                  icon: Flame,
                  className: "text-primary-text",
                  handler: activation.reapply,
                  disabled: !canOp || !current || !backend.managed,
                },
                {
                  key: "recheck",
                  label: t("profileView.recheck"),
                  icon: RotateCcw,
                  handler: () => void state.refetch(),
                  disabled: !backend.managed || state.isFetching,
                },
              ].map(({ key, label, icon: Icon, className, handler, disabled }) => (
                <IconBtn
                  bare
                  key={key}
                  className={className}
                  disabled={disabled || actions.busy}
                  onClick={handler}
                  label={label}
                >
                  <Icon />
                </IconBtn>
              ))}
              {profiles.isError && (
                <IconBtn
                  bare
                  className="text-warning-foreground"
                  label={t("profileView.reloadList")}
                  onClick={() => void profiles.refetch()}
                >
                  <RefreshCw />
                </IconBtn>
              )}
            </>
          )}
        </PageToolbar>
      }
    >
      {canOp && (
        <ProfileImportBar
          url={actions.url}
          busy={actions.busy}
          importing={actions.importing}
          change={actions.setDraftUrl}
          submit={actions.importUrl}
          paste={() =>
            void actions.run(async () => {
              try {
                const text = await navigator.clipboard.readText();
                if (text) actions.setDraftUrl(text);
              } catch {
                throw Error(t("profileView.clipboardDenied"));
              }
            })
          }
          create={actions.openCreateDialog}
        />
      )}
      {actions.importing && (
        <span className="sr-only" role="status" aria-label={t("profileView.importing")}>
          {t("profileView.importing")}
        </span>
      )}
      <SourceNotice
        floating
        error={actions.error}
        onClose={() => actions.setError(null)}
        onAllow={isAdmin && actions.hasRetry ? actions.allowFakeIPAndRetry : undefined}
      />
      <Issue error={profiles.error} />
      <Issue error={state.error} />
      {backend.managed && noteState && (
        <div className="profile-library-note">
          <span role="status">{noteState.message}</span>
          {noteState.kind === "reverted" && canOp && (
            <Button
              variant="link"
              size="xs"
              className="font-medium text-primary-text"
              disabled={actions.busy || state.isFetching}
              onClick={restorePublished}
            >
              {t("profileView.restorePublished")}
            </Button>
          )}
          {(noteState.kind === "reverted" || noteState.kind === "drifted") && canOp && (
            <Button
              variant="link"
              size="xs"
              disabled={actions.busy || !state.data?.version}
              onClick={() => {
                setPendingActivationId(null);
                setBaselineDialogMode("update");
              }}
            >
              {t("baseline.titleUpdate")}
            </Button>
          )}
          {noteState.kind === "pending" && currentProfile && canOp && (
            <>
              <Button
                variant="link"
                size="xs"
                className="font-medium text-primary-text"
                disabled={actions.busy || state.isFetching}
                onClick={activation.reapply}
              >
                {t("profileView.applyNow")}
              </Button>
              <Button
                variant="link"
                size="xs"
                disabled={actions.busy || !backend.managed}
                onClick={() => activation.openActivationPreview(currentProfile, true)}
              >
                {t("profileView.previewChanges")}
              </Button>
            </>
          )}
        </div>
      )}
      {!backend.managed && <UnmanagedProfileNote />}
      <ProfileGrid
        docs={docs}
        loading={profiles.isLoading}
        current={current}
        batch={batch}
        selected={selected}
        visibleSwitch={activation.visibleSwitch}
        refreshing={actions.refreshing}
        hasConsoleError={Boolean(scriptLog.data?.some((entry) => entry.level === "error"))}
        menuFor={menuFor}
        reorder={actions.reorderProfiles}
        choose={(id) => chooseOrPromptBaseline(id)}
        toggle={toggle}
        refreshOne={(id) => actions.refreshOne(id)}
        globalEditor={actions.globalEditor}
        openConsole={() => setConsoleOpen(true)}
        canOperate={canOp}
      />
      {dialog && <ProfileDialog request={dialog} close={closeDialog} />}
      {baselineDialogMode && (
        <BaselineDialog
          open
          mode={baselineDialogMode}
          version={state.data?.version}
          successNotice={
            pendingActivationId ? t("profileView.baselineSavedReady") : t("baseline.savedNotice")
          }
          onClose={() => {
            setBaselineDialogMode(null);
            setPendingActivationId(null);
          }}
          onSaved={() => {
            const nextId = pendingActivationId;
            setPendingActivationId(null);
            void changed()
              .then(() => {
                if (nextId && mounted.current) activation.choose(nextId, true);
              })
              .catch((problem: unknown) => {
                if (mounted.current) {
                  notice(problem instanceof Error ? problem.message : String(problem), "error");
                }
              });
          }}
        />
      )}
      {activation.diffTarget &&
        (() => {
          const target = activation.diffTarget;
          return (
            <YamlDiffDialog
              open
              title={t("profileView.previewPublishTitle", { name: target.profileName })}
              description={t("profileView.previewPublishDesc")}
              preview={target.preview}
              loading={target.loading}
              fullYamlLoading={target.fullYamlLoading}
              error={target.error}
              confirmLabel={t("profileView.confirmPublish")}
              confirmBusy={activation.activating !== "" || actions.busy}
              onRequestFullYaml={activation.loadActivationFullYaml}
              onClose={() => {
                activation.diffAbort.current?.abort();
                activation.setDiffTarget(null);
              }}
              onConfirm={() => {
                activation.setDiffTarget(null);
                activation.choose(target.profileId, target.keepChain);
              }}
            />
          );
        })()}
      {consoleOpen && (
        <ScriptConsole
          entries={scriptLog.data ?? []}
          loading={scriptLog.isPending}
          error={scriptLog.error}
          retry={() => void scriptLog.refetch()}
          close={() => setConsoleOpen(false)}
        />
      )}
      {!!remove.length &&
        (() => {
          const targets = docs.filter((item) => remove.includes(item.id));
          return (
            <ModalDialog
              open
              title={t("profileView.confirmDeleteTitle")}
              okBtn={t("profileView.confirm")}
              okVariant="destructive"
              cancelBtn={t("common.cancel")}
              loading={actions.busy}
              onCancel={() => setRemove([])}
              onClose={() => !actions.busy && setRemove([])}
              compact
              onOk={() =>
                void actions.run(() => actions.deleteProfiles(remove, batch || remove.length > 1))
              }
            >
              <div className="space-y-2 text-sm">
                <p className="text-foreground">
                  {targets.length === 1 && targets[0]
                    ? t("profileView.confirmDeleteOne", { name: targets[0].name })
                    : t("profileView.confirmDeleteMany", {
                        count: targets.length || remove.length,
                      })}
                </p>
                {targets.length > 1 && (
                  <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                    {targets.map((item) => (
                      <li key={item.id} className="break-all">
                        {item.name}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </ModalDialog>
          );
        })()}
    </BasePage>
  );
}
