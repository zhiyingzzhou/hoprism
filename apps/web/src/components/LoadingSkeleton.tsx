import type { CSSProperties, ReactNode } from "react";
import { useI18n } from "../i18n/index.tsx";
import { cn } from "../lib/utils.ts";

export type LoadingKind = "list" | "cards" | "editor" | "form" | "chart" | "inline";
type Appearance = { className?: string; style?: CSSProperties };
type Structure =
  | { kind: "inline"; children?: ReactNode }
  | { kind: Exclude<LoadingKind, "inline">; children: ReactNode };

export function SkeletonBlock({
  shape = "text",
  className,
  style,
  children,
}: Appearance & { shape?: "text" | "rect" | "circle"; children?: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className={cn("skeleton-block motion-safe:animate-pulse", className)}
      data-shape={shape}
      style={style}
    >
      {children != null && <span className="invisible">{children}</span>}
    </span>
  );
}

export function ButtonSkeleton({
  size = "default",
  width,
  className,
  label,
}: {
  size?: "default" | "sm";
  width?: number;
  className?: string;
  label?: ReactNode;
}) {
  return (
    <SkeletonBlock
      shape="rect"
      className={cn(size === "sm" ? "h-8 px-3" : "h-9 px-4", "rounded-full", className)}
      style={label == null && width != null ? { width } : undefined}
    >
      {label}
    </SkeletonBlock>
  );
}

export function SwitchSkeleton({ className }: { className?: string }) {
  return <SkeletonBlock shape="rect" className={cn("h-5 w-9 shrink-0 rounded-full", className)} />;
}

export function FieldSkeleton({
  label,
  className,
}: {
  label?: ReactNode;
  shape?: "input" | "select";
  className?: string;
}) {
  return (
    <div className={cn("grid min-w-0 gap-(--field-gap)", className)} aria-hidden="true">
      {label != null && <span className="text-xs font-medium text-muted-foreground">{label}</span>}
      <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
    </div>
  );
}

export function DisclosureSkeleton({
  width,
  label,
  variant = "plain",
  className,
}: {
  width?: number;
  label?: ReactNode;
  variant?: "plain" | "inset";
  className?: string;
}) {
  const trigger = (
    <span className="inline-flex min-h-9 min-w-0 items-center gap-1.5 align-top" aria-hidden="true">
      <SkeletonBlock shape="rect" className="mx-0.5 size-3 shrink-0" />
      <SkeletonBlock className="h-3" style={label == null && width != null ? { width } : undefined}>
        {label}
      </SkeletonBlock>
    </span>
  );
  if (variant === "inset") {
    return (
      <div className={cn("surface-inset p-3.5", className)} aria-hidden="true">
        {trigger}
      </div>
    );
  }
  return trigger;
}

export function LoadingSkeleton({
  kind,
  label,
  className,
  style,
  children,
}: Appearance & Structure & { label?: string }) {
  const { t } = useI18n();
  const resolvedLabel = label ?? t("ui.loading.default");
  const Element = kind === "inline" ? "span" : "div";
  return (
    <Element
      role="status"
      aria-label={resolvedLabel}
      aria-busy="true"
      data-loading-kind={kind}
      data-default-shape={children == null ? "" : undefined}
      className={cn("loading-skeleton", className)}
      style={style}
    >
      {kind === "inline" && children == null ? <SkeletonBlock /> : children}
    </Element>
  );
}
