import type { ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Button, buttonVariants } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { fieldLabel, fields } from "./model";
import { allColumns, compactLines, defaultColumns, type Layout } from "./preferences";

export function connectionColumnItemClass(dragging = false) {
  return cn(
    "flex items-center gap-2 rounded-lg px-2 py-1 transition-colors",
    dragging ? "z-(--z-content) bg-accent" : "bg-surface",
  );
}

export function ConnectionColumnList({ children }: { children: ReactNode }) {
  return <ul className="flex flex-col gap-2">{children}</ul>;
}

export function ConnectionCardSettingsContent({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <section
      aria-label={t("conn.cardSettings")}
      className="connection-layout space-y-3 border-y border-border py-3"
    >
      {children}
    </section>
  );
}

export function ConnectionReverseSetting({ children }: { children: ReactNode }) {
  return <div className="connection-reverse-setting">{children}</div>;
}

export function ConnectionCardLinesFrame({
  presets,
  rows,
  add,
  hint,
  fields,
  loading,
}: {
  presets: ReactNode;
  rows: ReactNode;
  add: ReactNode;
  hint: ReactNode;
  fields: ReactNode;
  loading?: boolean;
}) {
  const { t } = useI18n();
  return (
    <section
      aria-label={t("conn.customCardLines")}
      aria-hidden={loading || undefined}
      className="space-y-2"
    >
      <div className="toolbar">
        <strong>{t("conn.customCardLines")}</strong>
        {presets}
      </div>
      {rows}
      <div className="toolbar">
        {add}
        <small>{hint}</small>
      </div>
      <div className="toolbar wrap">{fields}</div>
    </section>
  );
}

function LayoutTextSkeleton({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className}>
      <span className="connection-layout-loading-text">
        <span>{text}</span>
        <SkeletonBlock />
      </span>
    </span>
  );
}

export function ConnectionSettingsFrame({
  layout,
  change,
  close,
  children,
}: {
  layout: Layout;
  change: (edits: Partial<Layout>) => void;
  close: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  function reset() {
    if (layout.cards) {
      change({ lines: compactLines, group: "" });
      return;
    }
    change({
      columnOrder: allColumns,
      columns: defaultColumns,
      widths: {},
      wide: false,
      sort: "",
    });
  }
  return (
    <ModalDialog
      height="workspace"
      open
      compact={!layout.cards}
      title={layout.cards ? t("conn.cardSettings") : t("conn.columnSettings")}
      description={layout.cards ? undefined : t("conn.columnSettingsDesc")}
      titleActions={
        <Button type="button" variant="ghost" size="sm" onClick={reset}>
          {layout.cards ? t("conn.resetCards") : t("conn.resetDefaults")}
        </Button>
      }
      disableOk
      cancelBtn={t("conn.close")}
      onClose={close}
      onCancel={close}
    >
      {children}
    </ModalDialog>
  );
}

export function ConnectionSettingsSkeleton({ layout }: { layout: Layout }) {
  const { t } = useI18n();
  if (!layout.cards) {
    return (
      <LoadingSkeleton
        kind="form"
        label={t("conn.loadingColumnSettings")}
        className="connection-column-loading"
      >
        <ConnectionColumnList>
          {layout.columnOrder.map((field) => (
            <li key={field} className={connectionColumnItemClass()} aria-hidden="true">
              <SkeletonBlock shape="rect" style={{ width: 16, height: 16 }} />
              <span className="connection-column-loading-label">
                <SkeletonBlock style={{ width: `${fieldLabel(field, t).length * 2}ch` }} />
              </span>
              <SkeletonBlock shape="circle" style={{ width: 20, height: 20 }} />
            </li>
          ))}
        </ConnectionColumnList>
        <div className="mt-3" aria-hidden="true">
          <SkeletonBlock style={{ width: "12ch" }} />
        </div>
      </LoadingSkeleton>
    );
  }
  const used = new Set(layout.lines.flat());
  const ghost = buttonVariants({ variant: "ghost", size: "sm" });
  const icon = buttonVariants({ variant: "ghost", size: "icon-xs" });
  const iconGhost = (
    <span className={icon}>
      <SkeletonBlock shape="circle" style={{ width: 12, height: 12 }} />
    </span>
  );
  return (
    <LoadingSkeleton
      kind="form"
      label={t("conn.loadingCardSettings")}
      className="connection-layout-loading"
    >
      <ConnectionCardSettingsContent>
        <ConnectionCardLinesFrame
          loading
          presets={
            <>
              <LayoutTextSkeleton text={t("conn.compactCards")} className={ghost} />
              <LayoutTextSkeleton text={t("conn.detailedCards")} className={ghost} />
            </>
          }
          rows={(() => {
            const seen = new Map<string, number>();
            return layout.lines.map((line, linePos) => {
              const base = line.join(",") || "empty";
              const count = (seen.get(base) ?? 0) + 1;
              seen.set(base, count);
              return (
                <div className="layout-line" key={count === 1 ? base : `${base}#${count}`}>
                  <LayoutTextSkeleton
                    text={t("conn.lineIndex", { index: linePos + 1 })}
                    className="line-target"
                  />
                  {line.map((field) => (
                    <div className="layout-chip" key={field}>
                      <SkeletonBlock shape="circle" style={{ width: 14, height: 14 }} />
                      <LayoutTextSkeleton text={fieldLabel(field, t)} />
                      {iconGhost}
                    </div>
                  ))}
                  {iconGhost}
                </div>
              );
            });
          })()}
          add={
            <LayoutTextSkeleton
              text={t("conn.addLine")}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            />
          }
          hint={t("conn.cardLinesHint", { line: 1 })}
          fields={fields
            .filter((field) => !used.has(field))
            .map((field) => (
              <LayoutTextSkeleton text={fieldLabel(field, t)} className={ghost} key={field} />
            ))}
        />
        <ConnectionReverseSetting>
          <span aria-hidden="true">
            <SkeletonBlock shape="rect" style={{ width: 16, height: 16 }} />{" "}
            <LayoutTextSkeleton text={t("conn.reverseChain")} />
          </span>
        </ConnectionReverseSetting>
      </ConnectionCardSettingsContent>
    </LoadingSkeleton>
  );
}
