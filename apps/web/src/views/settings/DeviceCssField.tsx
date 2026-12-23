import { Code } from "lucide-react";
import { lazy, useState, useSyncExternalStore } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Field } from "@/components/panel/Field";
import { FieldTrigger } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { useApp } from "@/lib/queries/context";
import { ProfileDialog, type ProfileDialogRequest } from "../ProfileDialog";
import { DocumentPreview } from "../ProfileDialogSkeleton";

type DeviceCss = { text: string; enabled: boolean };
declare global {
  interface Window {
    hoprismDeviceCss: {
      bypassed: boolean;
      getSnapshot: () => DeviceCss;
      subscribe: (listener: () => void) => () => void;
      write: (change: Partial<DeviceCss>, expectedText?: string) => void;
    };
  }
}

const Editor = lazy(() =>
  import("../ProfileDialogs").then((module) => ({ default: module.ProfileEditor })),
);

function useWriteCss() {
  const { t } = useI18n();
  return (change: Partial<DeviceCss>, expectedText: string) => {
    try {
      window.hoprismDeviceCss?.write(change, expectedText);
    } catch (error) {
      const code = (error as Error).message;
      throw Error(
        t(
          code === "conflict"
            ? "pref.deviceCssConflict"
            : code === "tooLong"
              ? "pref.deviceCssTooLong"
              : "pref.deviceCssStorage",
        ),
      );
    }
  };
}
export function useDeviceCssDraft() {
  const write = useWriteCss();
  const [pending, setPending] = useState<{
    changes: Partial<DeviceCss>;
    originalText: string;
  } | null>(null);
  function stage(changes: Partial<DeviceCss>, originalText: string) {
    setPending((current) => ({
      changes: { ...current?.changes, ...changes },
      originalText: current?.originalText ?? originalText,
    }));
  }
  function save() {
    if (pending) write(pending.changes, pending.originalText);
  }
  return { changes: pending?.changes, stage, save };
}
export type DeviceCssDraft = ReturnType<typeof useDeviceCssDraft>;

function CssControls({ draft }: { draft?: DeviceCssDraft }) {
  const { t } = useI18n();
  const store = window.hoprismDeviceCss;
  const saved = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { text, enabled } = { ...saved, ...draft?.changes };
  const saveCss = useWriteCss();
  const write = draft?.stage ?? saveCss;
  const [dialog, setDialog] = useState<ProfileDialogRequest | null>(null);
  const { notice } = useApp();
  const close = () => setDialog(null);
  function edit() {
    const title = t("pref.editCustomCssTitle");
    setDialog({
      title,
      layout: "document",
      preview: (state) => <DocumentPreview {...state} reset />,
      content: (
        <Editor
          close={close}
          spec={{
            title,
            language: "css",
            initial: text,
            reset: "",
            save: async (next) => write({ text: next }, text),
          }}
        />
      ),
    });
  }
  return (
    <>
      <FieldTrigger
        aria-haspopup="dialog"
        className="flex-1 justify-start"
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          edit();
        }}
      >
        <Code className="size-4 shrink-0" aria-hidden />
        {t("pref.editCss")}
      </FieldTrigger>
      <label className="inline-flex shrink-0 items-center gap-2 text-sm">
        <Switch
          aria-label={t("pref.enableDeviceCssAria")}
          checked={Boolean(text.trim()) && enabled}
          disabled={!text.trim() || (store.bypassed && !enabled)}
          onCheckedChange={(value) => {
            try {
              write({ enabled: value }, text);
            } catch (error) {
              notice((error as Error).message, "error");
            }
          }}
        />
        {t("pref.enable")}
      </label>
      {dialog && <ProfileDialog request={dialog} close={close} />}
    </>
  );
}

export function DeviceCssField({
  placeholder = false,
  draft,
}: {
  placeholder?: boolean;
  draft?: DeviceCssDraft;
}) {
  const { t } = useI18n();
  return (
    <Field
      staticLabel
      layout="stacked"
      label={t("pref.customCssThisBrowser")}
      role="group"
      aria-label={t("pref.customCss")}
    >
      <div className="flex h-10 min-w-0 items-center gap-3">
        {placeholder ? (
          <>
            <SkeletonBlock shape="rect" className="h-10 grow rounded-xl" />
            <SkeletonBlock shape="rect" className="h-5 w-18 rounded-full" />
          </>
        ) : window.hoprismDeviceCss ? (
          <CssControls draft={draft} />
        ) : (
          <span role="status" className="text-sm text-muted-foreground">
            {t("pref.customCssBypassed")}
          </span>
        )}
      </div>
      {!placeholder && window.hoprismDeviceCss?.bypassed && (
        <p className="text-xs text-muted-foreground">{t("pref.customCssBypassed")}</p>
      )}
    </Field>
  );
}
