import { LoaderCircle } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import {
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { useApp } from "@/lib/queries/context";
import { groupIcons } from "./group-icons";

export function IconSettingsDialog({
  open,
  busy,
  close,
  returnFocusTo,
  children,
}: {
  open: boolean;
  busy: boolean;
  close: () => void;
  returnFocusTo?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <DialogFrame
      height="form"
      open={open}
      onClose={() => {
        if (!busy) close();
      }}
      showCloseButton={false}
      sheet
      returnFocusTo={returnFocusTo}
    >
      <DialogHeader>
        <DialogTitle>{t("proxies.customIcons")}</DialogTitle>
        <DialogDescription className="sr-only">{t("proxyView.iconDialogDesc")}</DialogDescription>
      </DialogHeader>
      {children}
    </DialogFrame>
  );
}

export function IconSettingsBody({
  children,
  pending = false,
}: {
  children: ReactNode;
  pending?: boolean;
}) {
  const { t } = useI18n();
  const fields = <div className="grid gap-3 py-1">{children}</div>;
  return (
    <ScrollArea className="form-dialog-scroll -mx-4" viewportClassName="px-4">
      {pending ? (
        <LoadingSkeleton kind="form" label={t("proxyView.loadingIconSettings")}>
          {fields}
        </LoadingSkeleton>
      ) : (
        fields
      )}
    </ScrollArea>
  );
}

export function IconSettingsActions({
  close,
  save,
  busy = false,
}: {
  close: () => void;
  save?: () => void;
  busy?: boolean;
}) {
  const { t } = useI18n();
  return (
    <DialogFooter>
      <Button type="button" variant="secondary" onClick={close} disabled={busy}>
        {t("common.cancel")}
      </Button>
      <Button type="button" onClick={save} disabled={!save || busy}>
        {busy && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
        {t("proxyView.iconSave")}
      </Button>
    </DialogFooter>
  );
}

export function IconSettingsSkeleton({
  close,
  settings,
}: {
  close: () => void;
  settings: Models["Preferences"];
}) {
  const { t } = useI18n();
  const { backend } = useApp();
  const groups = Object.keys(groupIcons(settings, backend.id).mappings);
  return (
    <>
      <IconSettingsBody pending>
        <Field label={t("proxyView.iconGroupName")} layout="stacked">
          <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
        </Field>
        <Field
          label={t("proxyView.iconAddressLabel")}
          hint={t("proxyView.iconAddressHelp")}
          layout="stacked"
        >
          <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
        </Field>
        <SkeletonBlock shape="rect" className="h-9 w-full rounded-full" />
        <div className="grid grid-cols-2 gap-2">
          {[t("proxyView.iconSizeLabel"), t("proxyView.iconMarginLabel")].map((label) => (
            <Field label={label} layout="stacked" key={label}>
              <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
            </Field>
          ))}
        </div>
        {groups.map((group) => (
          <div
            className="surface-inset flex items-center justify-between gap-2 px-2.5 py-1"
            key={group}
          >
            <SkeletonBlock shape="rect" className="h-8 w-[12ch] rounded-full" />
            <SkeletonBlock shape="circle" className="size-8 pointer-coarse:size-11 shrink-0" />
          </div>
        ))}
      </IconSettingsBody>
      <IconSettingsActions close={close} />
    </>
  );
}
