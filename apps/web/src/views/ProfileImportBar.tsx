import { ClipboardPaste, Link2, X } from "lucide-react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Button, buttonVariants, IconBtn } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";

type Props =
  | { pending: true }
  | {
      pending?: false;
      url: string;
      busy: boolean;
      importing: boolean;
      change: (url: string) => void;
      paste: () => void;
      submit: () => void;
      create: () => void;
    };

export function ProfileImportBar(props: Props) {
  const { t } = useI18n();
  return (
    <div
      className="profile-import-row flex flex-col gap-2 sm:flex-row"
      aria-hidden={props.pending || undefined}
    >
      <div className="input-shell profile-import-field tool-surface flex h-10 min-w-0 items-center gap-3 rounded-full pr-1.5 pl-5 transition-colors sm:flex-1">
        {props.pending ? (
          <>
            <SkeletonBlock shape="circle" style={{ width: 16, height: 16 }} />
            <span className="min-w-0 flex-1">
              <SkeletonBlock style={{ width: "min(38%, 14ch)", height: 15 }} />
            </span>
            <SkeletonBlock className="size-8 shrink-0" shape="circle" />
            <SkeletonBlock className="h-8 w-14 shrink-0 rounded-full" shape="rect" />
          </>
        ) : (
          <>
            <Link2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <Input
              variant="inline"
              aria-label={t("profileView.importPlaceholder")}
              placeholder={t("profileView.importPlaceholder")}
              autoComplete="off"
              spellCheck={false}
              value={props.url}
              readOnly={props.importing}
              onChange={(event) => props.change(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  props.url.trim() &&
                  !props.busy
                ) {
                  event.preventDefault();
                  props.submit();
                }
              }}
            />
            <IconBtn
              label={props.url ? t("profileView.clear") : t("profileView.paste")}
              disabled={props.busy}
              onClick={() => (props.url ? props.change("") : props.paste())}
            >
              {props.url ? <X /> : <ClipboardPaste />}
            </IconBtn>
            <Button
              size="sm"
              disabled={!props.url.trim() || props.busy}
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
