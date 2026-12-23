import { type ComponentProps, useLayoutEffect } from "react";
import { mergeDescribedBy, useFieldControl } from "@/lib/form-validation";
import { cn } from "@/lib/utils";

function Textarea({
  className,
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  ...props
}: ComponentProps<"textarea">) {
  const field = useFieldControl();
  const registerId = field?.registerId;
  useLayoutEffect(() => {
    registerId?.(id);
    return () => registerId?.(undefined);
  }, [registerId, id]);

  return (
    <textarea
      {...props}
      id={id ?? field?.controlId}
      data-slot="textarea"
      data-field-id={field?.fieldId}
      aria-invalid={ariaInvalid ?? (field?.invalid ? true : undefined)}
      aria-describedby={mergeDescribedBy(
        ariaDescribedBy,
        !ariaDescribedBy ? field?.hintId : undefined,
        field?.errorId,
      )}
      className={cn(
        "field-control field-surface flex field-sizing-content min-h-16 w-full min-w-0 rounded-xl px-3 py-2 text-base transition-colors placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
        className,
      )}
    />
  );
}

export { Textarea };
