import { useVirtualizer } from "@tanstack/react-virtual";
import { useMemo, useRef, useState } from "react";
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
  fullYamlLoading = false,
  error,
  confirmLabel,
  confirmBusy,
  onRequestFullYaml,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description?: string;
  preview: Models["PublicationPreview"] | null;
  loading: boolean;
  fullYamlLoading?: boolean;
  error: Error | null;
  confirmLabel: string;
  confirmBusy?: boolean;
  onRequestFullYaml?: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [mode, setMode] = useState<ViewMode>("diff");
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const summary = preview?.summary;
  const hasChanges = Boolean(preview?.unifiedDiff);
  const diffLines = useMemo(
    () => (preview?.unifiedDiff ? preview.unifiedDiff.split("\n") : []),
    [preview?.unifiedDiff],
  );
  const fullText =
    mode === "candidate" ? (preview?.candidateYaml ?? "") : (preview?.currentYaml ?? "");
  const fullLines = useMemo(
    () => (mode !== "diff" && fullText ? fullText.split("\n") : []),
    [mode, fullText],
  );
  const activeLines = mode === "diff" ? diffLines : fullLines;
  const virtual = useVirtualizer({
    count: activeLines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    overscan: 20,
  });
  const handleModeChange = (next: ViewMode) => {
    setMode(next);
    if (
      next !== "diff" &&
      preview &&
      !preview.candidateYaml &&
      !preview.currentYaml &&
      onRequestFullYaml
    ) {
      onRequestFullYaml();
    }
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const showFullLoading = mode !== "diff" && fullYamlLoading && !fullText;

  return (
    <DialogFrame
      open={open}
      onClose={() => {
        if (!confirmBusy) onClose();
      }}
      size="lg"
      height="workspace"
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
        <div className="flex min-h-0 flex-1 flex-col gap-3">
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
              onChange={handleModeChange}
              options={[
                { value: "diff", label: t("diff.view") },
                { value: "candidate", label: t("diff.candidate") },
                { value: "current", label: t("diff.current") },
              ]}
            />
          </div>

          <ScrollArea
            axis="both"
            viewportRef={scrollRef}
            className="min-h-0 flex-1"
            viewportClassName="surface-inset"
          >
            {mode === "diff" ? (
              hasChanges ? (
                <pre
                  className="relative min-w-max p-3 font-mono text-xs leading-5"
                  style={{ height: virtual.getTotalSize() + 24 }}
                >
                  {virtual.getVirtualItems().map((slot) => {
                    const line = diffLines[slot.index] ?? "";
                    const cls =
                      line.startsWith("+++") || line.startsWith("---")
                        ? "text-muted-foreground font-semibold"
                        : line.startsWith("@@")
                          ? "bg-primary/10 text-primary-text rounded px-1 -mx-1"
                          : line.startsWith("+")
                            ? "bg-success/12 text-success-text px-1 -mx-1"
                            : line.startsWith("-")
                              ? "bg-destructive/12 text-destructive-text px-1 -mx-1"
                              : "text-foreground/85";
                    return (
                      <span
                        key={slot.index}
                        className={`block whitespace-pre h-5 ${cls}`}
                        style={{
                          position: "absolute",
                          top: slot.start + 12,
                          left: 12,
                          right: 12,
                        }}
                      >
                        {line}
                      </span>
                    );
                  })}
                </pre>
              ) : (
                <Empty>{t("diff.noYamlDiff")}</Empty>
              )
            ) : showFullLoading ? (
              <LoadingSkeleton kind="list" label={t("diff.loading")}>
                <div className="grid gap-2 p-3">
                  <SkeletonBlock className="h-5 w-1/2" />
                  <SkeletonBlock className="h-40 w-full" />
                </div>
              </LoadingSkeleton>
            ) : fullLines.length > 0 ? (
              <pre
                className="relative min-w-max p-3 font-mono text-xs leading-5 text-foreground/90"
                style={{ height: virtual.getTotalSize() + 24 }}
              >
                {virtual.getVirtualItems().map((slot) => (
                  <span
                    key={slot.index}
                    className="block whitespace-pre h-5"
                    style={{
                      position: "absolute",
                      top: slot.start + 12,
                      left: 12,
                    }}
                  >
                    {fullLines[slot.index] ?? ""}
                  </span>
                ))}
              </pre>
            ) : (
              <pre className="p-3 font-mono text-xs leading-5 whitespace-pre text-foreground/90" />
            )}
          </ScrollArea>
          <p className="text-xs text-muted-foreground">{t("diff.readonlyNote")}</p>
        </div>
      )}

      <DialogFooter className="mt-auto">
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
