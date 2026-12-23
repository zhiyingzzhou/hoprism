import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

export function InsetList({ className, ...props }: ComponentPropsWithoutRef<"ul">) {
  return (
    <ul
      {...props}
      className={cn("surface-inset divide-y divide-border/60 overflow-hidden", className)}
    />
  );
}

export function InsetListItem({ className, ...props }: ComponentPropsWithoutRef<"li">) {
  return (
    <li
      {...props}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-surface",
        className,
      )}
    />
  );
}
