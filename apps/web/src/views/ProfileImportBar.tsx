import { ClipboardPaste, Link2, X } from "lucide-react";
import { useRef, useState } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Button, buttonVariants, IconBtn } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { commandShortcut } from "@/lib/format";
import { useMediaQuery } from "@/lib/useMediaQuery";
import type { ImportDraft } from "./profiles/profiles-state";

type Props =
  | { pending: true }
  | {
      pending?: false;
      draft: ImportDraft;
      busy: boolean;
      importing: boolean;
      change: (patch: Partial<ImportDraft>) => void;
      submit: () => void;
      create: () => void;
    };

export function ProfileImportBar(props: Props) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const touch = useMediaQuery("(pointer: coarse)");
  const [denied, setDenied] = useState(false);
  const canRead = !denied && typeof navigator.clipboard?.readText === "function";
  const placeholder = canRead
    ? t("profileView.importPlaceholder")
    : touch
      ? t("profileView.pasteTouch")
      : t("profileView.pasteShortcut", { shortcut: commandShortcut("V") });
  const proxyHint = t("profileView.importProxyHint");

  async function pasteOrClear() {
    const field = input.current;
    if (props.pending || !field) return;
    field.focus();
    if (props.draft.url) return props.change({ url: "" });
    try {
      const url = (await navigator.clipboard.readText()).trim();
      if (url && document.activeElement === field && !field.value && !field.readOnly)
        props.change({ url });
    } catch {
      setDenied(true);
    }
  }

  return (
    <div
      data-toolbar-end=""
      className="profile-import-row @container flex flex-col gap-2 sm:flex-row"
      aria-hidden={props.pending || undefined}
    >
      <div className="input-shell profile-import-field flex h-10 min-w-0 items-center gap-1 rounded-full border bg-card pr-0.75 pl-3.5 transition-colors @xs:pl-5 sm:flex-1">
        {props.pending ? (
          <>
            <SkeletonBlock shape="circle" className="mr-2 hidden size-4 @xs:block" />
            <span className="min-w-0 flex-1">
              <SkeletonBlock style={{ width: "min(38%, 14ch)", height: 15 }} />
            </span>
            <SkeletonBlock className="size-8 shrink-0 pointer-coarse:size-9" shape="circle" />
            <SkeletonBlock className="h-8 w-18 shrink-0 rounded-full" shape="rect" />
            <SkeletonBlock className="h-8 w-14 shrink-0 rounded-full" shape="rect" />
          </>
        ) : (
          <>
            <Link2
              aria-hidden
              className="mr-2 hidden size-4 shrink-0 text-muted-foreground @xs:block"
            />
            <Input
              ref={input}
              variant="inline"
              aria-label={t("profileView.importPlaceholder")}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              value={props.draft.url}
              readOnly={props.importing}
              onChange={(event) => props.change({ url: event.target.value })}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  props.draft.url.trim() &&
                  !props.busy
                ) {
                  event.preventDefault();
                  props.submit();
                }
              }}
            />
            {(props.draft.url || canRead) && (
              <IconBtn
                bare
                className="hover:bg-transparent hover:text-primary-text pointer-coarse:size-9"
                label={props.draft.url ? t("profileView.clear") : t("profileView.paste")}
                disabled={props.busy}
                onClick={pasteOrClear}
              >
                {props.draft.url ? <X /> : <ClipboardPaste />}
              </IconBtn>
            )}
            <label
              className="h-8 shrink-0 gap-1.5 pr-2.5 pl-0.5 text-xs font-medium whitespace-nowrap transition-colors hover:text-primary-text has-aria-checked:text-primary-text has-disabled:cursor-not-allowed has-disabled:opacity-50"
              data-tooltip-content={proxyHint}
            >
              <Checkbox
                className="shadow-none"
                checked={props.draft.viaProxy}
                disabled={props.busy}
                aria-description={proxyHint}
                onCheckedChange={(viaProxy) => props.change({ viaProxy })}
                onPaste={(event) => {
                  if (props.draft.url || props.busy) return;
                  const url = event.clipboardData.getData("text/plain").trim();
                  if (!url) return;
                  event.preventDefault();
                  props.change({ url });
                  input.current?.focus();
                }}
              />
              {t("profileView.importProxy")}
            </label>
            <Button
              size="sm"
              className="[--shadow-pop:none]"
              disabled={!props.draft.url.trim() || props.busy}
              aria-busy={props.importing}
              onClick={props.submit}
            >
              {t("profileView.import")}
            </Button>
          </>
        )}
      </div>
      {props.pending ? (
        <span className={buttonVariants({ variant: "secondary", size: "lg" })}>
          <SkeletonBlock>{t("profileView.new")}</SkeletonBlock>
        </span>
      ) : (
        <Button variant="secondary" size="lg" onClick={props.create}>
          {t("profileView.new")}
        </Button>
      )}
    </div>
  );
}
