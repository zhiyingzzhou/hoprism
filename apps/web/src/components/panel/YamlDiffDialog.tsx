import { useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Segmented } from "@/components/panel/Segmented";
import { Tag } from "@/components/ui/Badge";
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

type ViewMode = "diff" | "candidate" | "current";

function deltaLabel(label: string, delta: number) {
  if (delta === 0) return null;
  return `${label} ${delta > 0 ? "+" : ""}${delta}`;
}

export function YamlDiffDialog({
  open,
  title,
  description,
  preview,
  loading,
  error,
  confirmLabel,
  confirmBusy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description?: string;
  preview: Models["PublicationPreview"] | null;
  loading: boolean;
  error: Error | null;
  confirmLabel: string;
  confirmBusy?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [mode, setMode] = useState<ViewMode>("diff");
  const { t } = useI18n();
  const summary = preview?.summary;
  const hasChanges = Boolean(preview?.unifiedDiff);
  const diffLines = preview?.unifiedDiff ? preview.unifiedDiff.split("\n") : [];

  return (
    <DialogFrame
      open={open}
      onClose={() => {
        if (!confirmBusy) onClose();
      }}
      size="lg"
      sheet={false}
      showCloseButton={!confirmBusy}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>

      <Issue error={error} />

      {loading && (
        <LoadingSkeleton kind="list" label={t("diff.loading")}>
          <div className="grid gap-2">
            <SkeletonBlock className="h-6 w-2/3" />
            <SkeletonBlock className="h-48 w-full" />
          </div>
        </LoadingSkeleton>
      )}

      {preview && !loading && (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {summary && (
                <>
                  <Tag tone="success">{t("diff.addedLines", { count: summary.addedLines })}</Tag>
                  <Tag tone="danger">{t("diff.removedLines", { count: summary.removedLines })}</Tag>
                  {deltaLabel(t("diff.proxiesLabel"), summary.proxiesDelta) && (
                    <Tag tone="primary">
                      {deltaLabel(t("diff.proxiesLabel"), summary.proxiesDelta)}
                    </Tag>
                  )}
                  {deltaLabel(t("diff.groupsLabel"), summary.groupsDelta) && (
                    <Tag tone="primary">
                      {deltaLabel(t("diff.groupsLabel"), summary.groupsDelta)}
                    </Tag>
                  )}
                  {deltaLabel(t("diff.rulesLabel"), summary.rulesDelta) && (
                    <Tag tone="primary">{deltaLabel(t("diff.rulesLabel"), summary.rulesDelta)}</Tag>
                  )}
                  {summary.dnsChanged && <Tag tone="warning">{t("diff.dnsChanged")}</Tag>}
                  {summary.unifiedDelayChanged && (
                    <Tag tone="warning">{t("diff.unifiedDelayChanged")}</Tag>
                  )}
                  {preview.truncated && <Tag tone="muted">{t("diff.truncated")}</Tag>}
                </>
              )}
            </div>
            <Segmented
              aria-label={t("diff.ariaView")}
              size="sm"
              value={mode}
              onChange={setMode}
              options={[
                { value: "diff", label: t("diff.view") },
                { value: "candidate", label: t("diff.candidate") },
                { value: "current", label: t("diff.current") },
              ]}
            />
          </div>

          <ScrollArea axis="both" viewportClassName="max-h-[55dvh] surface-inset">
            {mode === "diff" ? (
              hasChanges ? (
                <pre className="p-3 font-mono text-xs leading-5">
                  {(() => {
                    let cursor = 0;
                    return diffLines.map((line, idx) => {
                      const key = `${cursor}:${line}`;
                      cursor += line.length + 1;
                      const cls =
                        line.startsWith("+++") || line.startsWith("---")
                          ? "text-muted-foreground font-semibold"
                          : line.startsWith("@@")
                            ? "bg-primary/10 text-primary-text block px-1 -mx-1 rounded"
                            : line.startsWith("+")
                              ? "bg-success/12 text-success-text block px-1 -mx-1"
                              : line.startsWith("-")
                                ? "bg-destructive/12 text-destructive-text block px-1 -mx-1"
                                : "text-foreground/85";
                      return (
                        <span key={key} className={cls}>
                          {line}
                          {idx < diffLines.length - 1 ? "\n" : ""}
                        </span>
                      );
                    });
                  })()}
                </pre>
              ) : (
                <Empty>{t("diff.noYamlDiff")}</Empty>
              )
            ) : (
              <pre className="p-3 font-mono text-xs leading-5 whitespace-pre text-foreground/90">
                {mode === "candidate" ? preview.candidateYaml : preview.currentYaml}
              </pre>
            )}
          </ScrollArea>
          <p className="text-xs text-muted-foreground">{t("diff.readonlyNote")}</p>
        </div>
      )}

      <DialogFooter>
        <Button variant="secondary" disabled={confirmBusy} onClick={onClose}>
          {t("diff.cancel")}
        </Button>
        <Button disabled={loading || Boolean(error) || !preview || confirmBusy} onClick={onConfirm}>
          {confirmBusy ? t("diff.applying") : confirmLabel}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
