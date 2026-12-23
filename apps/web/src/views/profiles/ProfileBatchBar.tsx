import { CheckSquare, MinusSquare, Square, Trash2 } from "lucide-react";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";

export function ProfileBatchBar({
  allMarked,
  selectedCount,
  busy,
  onToggleAll,
  onDeleteSelected,
  onFinish,
}: {
  allMarked: boolean;
  selectedCount: number;
  busy: boolean;
  onToggleAll: () => void;
  onDeleteSelected: () => void;
  onFinish: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <IconBtn
        bare
        label={allMarked ? t("profileView.deselectAll") : t("profileView.selectAll")}
        onClick={onToggleAll}
      >
        {allMarked ? <CheckSquare /> : selectedCount ? <MinusSquare /> : <Square />}
      </IconBtn>
      <IconBtn
        bare
        className="text-destructive-text hover:bg-destructive/12 hover:text-destructive-text"
        disabled={!selectedCount || busy}
        label={t("profileView.deleteSelected")}
        onClick={onDeleteSelected}
      >
        <Trash2 />
      </IconBtn>
      <Button type="button" size="sm" variant="outline" onClick={onFinish}>
        {t("profileView.done")}
      </Button>
      <span className="flex-1 text-right text-sm text-muted-foreground">
        {t("profileView.selectedCount", { count: selectedCount })}
      </span>
    </>
  );
}
