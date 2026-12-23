import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/Collapsible";

export function Disclosure({
  title,
  children,
  open,
  onOpenChange,
  defaultOpen,
  disabled,
  actions,
  variant = "plain",
  contentClassName,
  className,
  triggerId,
}: {
  title: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (value: boolean) => void;
  defaultOpen?: boolean;
  disabled?: boolean;
  actions?: ReactNode;
  variant?: "plain" | "inset";
  contentClassName?: string;
  className?: string;
  triggerId?: string;
}) {
  return (
    <Collapsible
      open={open}
      disabled={disabled}
      onOpenChange={onOpenChange}
      defaultOpen={defaultOpen}
      className={cn(variant === "inset" && "surface-inset p-3.5", className)}
    >
      <div className={cn("flex flex-wrap items-center gap-2", actions && "justify-between")}>
        <CollapsibleTrigger
          id={triggerId}
          focus="inset"
          className={cn(
            "group inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-lg px-2 text-start text-sm font-medium wrap-anywhere select-none transition-colors hover:bg-muted",
            variant === "inset" && "flex-1",
          )}
        >
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-data-[state=open]:rotate-90"
          />
          {title}
        </CollapsibleTrigger>
        {actions}
      </div>
      <CollapsibleContent className={cn("pt-2.5", contentClassName)}>{children}</CollapsibleContent>
    </Collapsible>
  );
}
