import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { RuntimeSource } from "./sources";

export function ProviderNotes({
  notes,
  stacked,
}: {
  notes: NonNullable<RuntimeSource["notes"]>;
  stacked?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      className={cn(
        "flex items-center text-xs text-muted-foreground tabular-nums",
        stacked ? "flex-col gap-2" : "flex-wrap gap-x-3 gap-y-1",
      )}
      data-tooltip-content={t("sources.notesHint")}
    >
      <span>{t("sources.notes")}</span>
      {notes.amount && (
        <span
          className={cn(
            "text-foreground wrap-anywhere",
            stacked ? "text-base font-semibold" : "font-medium",
          )}
        >
          {notes.amount}
        </span>
      )}
      {notes.expires && <span>{t("proxyView.providerExpiresAt", { date: notes.expires })}</span>}
    </div>
  );
}
