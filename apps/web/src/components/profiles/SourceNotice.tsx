import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { useI18n } from "@/i18n";
import { ApiError, api, qc, value } from "@/lib/api";
import { cn } from "@/lib/utils";

export async function allowFakeIPHost(host: string, signal?: AbortSignal) {
  await value(api.PUT("/workspace/fake-ip-hosts/{host}", { signal, params: { path: { host } } }));
  await qc.invalidateQueries({ queryKey: ["workspace"] });
}

export function SourceNotice({
  error,
  onClose,
  onAllow,
  floating = false,
}: {
  error: Error | null;
  onClose: () => void;
  onAllow?: (host: string) => void;
  floating?: boolean;
}) {
  const { t } = useI18n();
  if (!error) return null;
  const host =
    error instanceof ApiError && error.source?.reason === "fake_ip" ? error.source.host : null;
  return (
    <Notice
      floating={floating}
      appearance={floating ? "filled" : "soft"}
      tone="error"
      role="alert"
      onClose={onClose}
      closeLabel={t("ui.sourceNotice.close")}
      className={cn(!floating && "border-destructive/35")}
      actions={
        host && onAllow ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={cn(
              floating &&
                "border-notice-foreground/45 bg-notice-foreground/15 text-notice-foreground hover:bg-notice-foreground/25 hover:text-notice-foreground focus-visible:border-notice-focus focus-visible:ring-notice-focus",
            )}
            aria-label={t("ui.sourceNotice.allowAndRetryAria", { host })}
            onClick={() => onAllow(host)}
          >
            {t("ui.sourceNotice.allowAndRetry")}
          </Button>
        ) : undefined
      }
    >
      {error.message}
    </Notice>
  );
}
