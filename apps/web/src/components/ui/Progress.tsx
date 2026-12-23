import { Progress as ProgressPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

function Progress({
  className,
  value,
  striped = false,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root> & { striped?: boolean }) {
  const progress =
    typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={progress}
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-full bg-hatch",
        !striped && "classic:bg-(--progress-track) classic:bg-none",
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          "h-full w-full flex-1 rounded-full bg-highlight transition-transform",
          !striped && "classic:bg-(image:--progress-fill)",
        )}
        style={{ transform: `translateX(-${100 - (progress ?? 0)}%)` }}
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
