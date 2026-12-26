import { RotateCcw } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { DisclosureSkeleton, LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Tag } from "@/components/ui/Badge";
import { Button, buttonVariants } from "@/components/ui/Button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormDialogContent,
} from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import { useI18n } from "@/i18n";
import { EditorSkeleton } from "./EditorSkeleton";

export const profileFieldKeys = {
  type: "profileView.fieldType",
  name: "profileView.fieldName",
  description: "profileView.fieldDescription",
  url: "profileView.fieldUrl",
  userAgent: "profileView.fieldUserAgent",
  timeout: "profileView.fieldTimeout",
  interval: "profileView.fieldInterval",
} as const;

export const profileOptionSwitchKeys = [
  ["with_proxy", "profileView.optionWithProxy"],
  ["self_proxy", "profileView.optionSelfProxy"],
  ["danger_accept_invalid_certs", "profileView.optionAllowInvalidCerts"],
  ["allow_auto_update", "profileView.optionAllowAutoUpdate"],
] as const;

const stages = {
  globalMerge: "editor.stageGlobalMerge",
  globalScript: "editor.stageGlobalScript",
  profileMerge: "editor.stageProfileMerge",
  profileScript: "editor.stageProfileScript",
} as const;

export type EnhanceStage = keyof typeof stages;
type Preview = { title: string; close: () => void; error?: Error | null; retry?: () => void };

export function EnhanceHint({ stage }: { stage: EnhanceStage }) {
  const { t } = useI18n();
  return (
    <Notice tone="neutral" role="note" className="shrink-0 leading-relaxed">
      <div className="space-y-1">
        <p>
          {stage.startsWith("global")
            ? t("editor.scopeAllProfiles")
            : t("editor.scopeCurrentProfile")}
        </p>
        <p>
          {t("editor.executionOrderPrefix")}
          {Object.entries(stages).map(([key, labelKey]) => (
            <Fragment key={key}>
              {" → "}
              {stage === key ? (
                <Tag tone="primary" className="font-semibold">
                  {t(labelKey)}
                </Tag>
              ) : (
                t(labelKey)
              )}
            </Fragment>
          ))}
        </p>
        <p>{t("editor.serverManagedNote")}</p>
      </div>
    </Notice>
  );
}

export function ProfileFormPreview({
  title,
  close,
  error,
  retry,
  remote = true,
  label,
}: Preview & { remote?: boolean; label?: string }) {
  const { t } = useI18n();
  const fieldEntries = remote
    ? [
        profileFieldKeys.type,
        profileFieldKeys.name,
        profileFieldKeys.description,
        profileFieldKeys.url,
        profileFieldKeys.interval,
      ]
    : [profileFieldKeys.type, profileFieldKeys.name, profileFieldKeys.description];
  return (
    <FormDialogContent
      title={title}
      cancelBtn={t("common.cancel")}
      disableOk={!(error && retry)}
      okBtn={t("editor.reload")}
      onCancel={close}
      onOk={retry}
    >
      {error ? (
        <Issue error={error} />
      ) : (
        <LoadingSkeleton
          kind="form"
          label={label ?? t("editor.loadingTitle", { title })}
          className="profile-form"
        >
          {fieldEntries.map((fieldKey) => (
            <Field
              key={fieldKey}
              staticLabel
              layout="stacked"
              label={t(fieldKey)}
              className="profile-field-placeholder"
              aria-hidden="true"
            >
              <SkeletonBlock
                shape="rect"
                className={
                  fieldKey === profileFieldKeys.url
                    ? "h-16 w-full rounded-xl"
                    : "h-10 w-full rounded-xl"
                }
              />
            </Field>
          ))}
          {remote && (
            <>
              <div className="profile-option-row profile-switch-placeholder" aria-hidden="true">
                <span className="text-sm">{t("profileView.optionAllowAutoUpdate")}</span>
                <SkeletonBlock shape="rect" />
              </div>
              <DisclosureSkeleton label={t("controller.moreOptions")} />
            </>
          )}
        </LoadingSkeleton>
      )}
    </FormDialogContent>
  );
}

export function DocumentFrame({
  title,
  readOnly,
  description,
  children,
  actions,
}: {
  title: string;
  readOnly?: boolean;
  description?: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      <DialogHeader className="flex-row items-center gap-2 text-left">
        <DialogTitle>{title}</DialogTitle>
        {readOnly && <Tag tone="muted">{t("editor.readOnlyBadge")}</Tag>}
        {description ? (
          <DialogDescription className="sr-only">{description}</DialogDescription>
        ) : (
          <DialogDescription className="sr-only">{title}</DialogDescription>
        )}
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
        {description && <p className="shrink-0 text-sm text-muted-foreground">{description}</p>}
        {children}
      </div>
      <DialogFooter className="items-center pt-1 max-sm:[&>:is(button,span)]:px-3">
        {actions}
      </DialogFooter>
    </>
  );
}

export function DocumentPreview({
  title,
  close,
  error,
  retry,
  stage,
  readOnly,
  reset,
  description,
}: Preview & {
  stage?: EnhanceStage;
  readOnly?: boolean;
  reset?: boolean;
  description?: string;
}) {
  const { t } = useI18n();
  return (
    <DocumentFrame
      title={title}
      readOnly={readOnly}
      description={error ? undefined : description}
      actions={
        <>
          <div className="document-tools" aria-hidden="true">
            {(readOnly ? ["expand"] : ["paste", "format", "expand"]).map((tool) => (
              <span key={tool} className="card-action-size" />
            ))}
          </div>
          {reset && (
            <span className={buttonVariants({ variant: "outline", className: "invisible" })}>
              <RotateCcw aria-hidden />
              {t("editor.resetDefault")}
            </span>
          )}
          <Button type="button" variant="secondary" onClick={close}>
            {readOnly ? t("common.close") : t("common.cancel")}
          </Button>
          {error && retry ? (
            <Button type="button" onClick={retry}>
              {t("editor.reload")}
            </Button>
          ) : (
            !readOnly && (
              <span className={buttonVariants({ className: "invisible" })}>{t("editor.save")}</span>
            )
          )}
        </>
      }
    >
      {stage && <EnhanceHint stage={stage} />}
      {error ? (
        <Issue error={error} />
      ) : (
        <div className="code-surface">
          <EditorSkeleton label={t("editor.loadingTitle", { title })} />
        </div>
      )}
    </DocumentFrame>
  );
}

export type SequenceSection = "rules" | "proxies" | "proxy-groups";
const sequenceFieldCount = {
  rules: 3,
  proxies: 1,
  "proxy-groups": 8,
} satisfies Record<SequenceSection, number>;

export function SequenceFrame({
  title,
  mode,
  children,
  actions,
}: {
  title: string;
  mode?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <>
      <DialogHeader className="flex-row items-center justify-between gap-2 text-left">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">{title}</DialogDescription>
        {mode}
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      {actions && (
        <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2 pt-1">
          {actions}
        </DialogFooter>
      )}
    </>
  );
}

export function SequencePreview({
  title,
  close,
  error,
  retry,
  section,
}: Preview & { section: SequenceSection }) {
  const { t } = useI18n();
  return (
    <SequenceFrame
      title={title}
      mode={!error && <SkeletonBlock shape="rect" style={{ width: 64, height: 32 }} />}
      actions={
        <>
          <Button type="button" variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          {error && retry ? (
            <Button type="button" onClick={retry}>
              {t("editor.reload")}
            </Button>
          ) : (
            !error && <SkeletonBlock shape="rect" style={{ width: 64, height: 36 }} />
          )}
        </>
      }
    >
      {error ? (
        <Issue error={error} />
      ) : (
        <LoadingSkeleton
          kind="editor"
          label={t("editor.loadingTitle", { title })}
          className="sequence-grid"
        >
          <div className={`sequence-form sequence-form-${section}`} aria-hidden="true">
            <div className="sequence-inputs">
              {Array.from({ length: sequenceFieldCount[section] }, (_, n) => `f-${n + 1}`).map(
                (slot) =>
                  section === "proxies" ? (
                    <SkeletonBlock key={slot} shape="rect" style={{ width: "100%", height: 200 }} />
                  ) : (
                    <div key={slot} className="sequence-field">
                      <SkeletonBlock style={{ width: "20%" }} />
                      <SkeletonBlock
                        shape="rect"
                        style={{ width: "max(calc(100% - 150px), 55%)", height: 40 }}
                      />
                    </div>
                  ),
              )}
            </div>
            <div className="sequence-actions">
              <SkeletonBlock shape="rect" className="sequence-action-placeholder" />
              <SkeletonBlock shape="rect" className="sequence-action-placeholder" />
            </div>
          </div>
          <div className="sequence-card" aria-hidden="true">
            <SkeletonBlock shape="rect" className="sequence-filter-placeholder" />
            <div className="sequence-result-placeholders">
              {["62%", "48%", "68%", "54%"].map((width) => (
                <div
                  key={width}
                  className="flex items-center gap-3 border-b px-4 py-2.5 text-xs last:border-0"
                >
                  <SkeletonBlock shape="text" style={{ width }} />
                  <SkeletonBlock
                    shape="circle"
                    className="ml-auto"
                    style={{ width: 20, height: 20 }}
                  />
                </div>
              ))}
            </div>
          </div>
        </LoadingSkeleton>
      )}
    </SequenceFrame>
  );
}

export function QrFrame({
  title,
  close,
  error,
  retry,
  children,
}: Preview & { children?: ReactNode }) {
  const { t } = useI18n();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">{t("editor.scanQr")}</DialogDescription>
      </DialogHeader>
      <div className="relative mx-auto mb-2 aspect-square min-h-0 w-full max-w-72">
        <div className="absolute inset-0 flex flex-col gap-3 overflow-y-auto">
          {error ? (
            <>
              <Issue error={error} />
              <DialogFooter>
                <Button type="button" variant="secondary" onClick={close}>
                  {t("common.cancel")}
                </Button>
                {retry && (
                  <Button type="button" onClick={retry}>
                    {t("editor.reload")}
                  </Button>
                )}
              </DialogFooter>
            </>
          ) : (
            (children ?? (
              <LoadingSkeleton
                kind="form"
                label={t("editor.loadingTitle", { title })}
                className="size-full p-4"
              >
                <SkeletonBlock shape="rect" className="size-full" />
              </LoadingSkeleton>
            ))
          )}
        </div>
      </div>
    </>
  );
}
