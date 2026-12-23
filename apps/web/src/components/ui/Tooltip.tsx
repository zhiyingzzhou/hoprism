import { Tooltip as TooltipPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const tooltipSurfaceClass =
  "z-(--z-tooltip) max-w-[min(28rem,90vw)] rounded-md bg-foreground px-2.5 py-1.5 text-start text-xs font-normal leading-snug text-card shadow-float wrap-anywhere forced-colors:border forced-colors:border-[CanvasText]";

export const Tooltip = TooltipPrimitive.Root;

export function TooltipProvider({
  delayDuration = 300,
  skipDelayDuration = 300,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      {...props}
    />
  );
}

export function TooltipTrigger(props: ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

export function TooltipContent({
  className,
  side = "top",
  align = "center",
  sideOffset = 8,
  collisionPadding = 8,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        {...props}
        className={cn(
          tooltipSurfaceClass,
          "pointer-events-auto origin-(--radix-tooltip-content-transform-origin)",
          "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95",
          "motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:zoom-out-95",
          "motion-safe:data-[side=top]:slide-in-from-bottom-1 motion-safe:data-[side=bottom]:slide-in-from-top-1",
          "motion-safe:data-[side=left]:slide-in-from-right-1 motion-safe:data-[side=right]:slide-in-from-left-1",
          className,
        )}
      />
    </TooltipPrimitive.Portal>
  );
}
