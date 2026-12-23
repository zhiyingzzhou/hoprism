import type * as React from "react";
import { cn } from "@/lib/utils";

const tagTone = {
  muted: "bg-card text-muted-foreground ring-1 ring-border ring-inset",
  soft: "bg-muted text-muted-foreground",
  primary: "bg-highlight-soft text-primary-text",
  upload: "bg-upload/10 text-upload-text",
  download: "bg-download/10 text-download-text",
  success: "bg-success/12 text-success-text",
  danger: "bg-destructive/12 text-destructive-text",
  warning: "bg-warning/15 text-warning-foreground",
} as const;

const tagSize = {
  default: "min-h-5 rounded-full px-2 py-0.5 text-2xs leading-4",
  compact: "min-h-4 rounded-xs px-1 py-0 text-3xs leading-snug",
} as const;

export function Tag({
  banner,
  tone = "muted",
  size = "default",
  className,
  ...props
}: React.ComponentProps<"span"> & {
  tone?: keyof typeof tagTone;
  size?: keyof typeof tagSize;
  banner?: boolean;
}) {
  return (
    <span
      {...props}
      data-slot="tag"
      data-tone={tone}
      data-size={size}
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 font-medium forced-colors:border forced-colors:border-[ButtonText]",
        banner
          ? cn(
              tagSize[size],
              "font-mono tabular-nums text-inherit bg-(--brand-overlay) ring-current/25 ring-1 ring-inset",
            )
          : cn(tagSize[size], tagTone[tone]),
        className,
      )}
    />
  );
}
