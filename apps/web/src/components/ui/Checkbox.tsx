import { CheckIcon } from "lucide-react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { type ComponentProps, useLayoutEffect } from "react";
import { mergeDescribedBy, useFieldControl, useFormValidation } from "@/lib/form-validation";
import { cn } from "@/lib/utils";

function Checkbox({
  className,
  onCheckedChange,
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  ...props
}: Omit<ComponentProps<typeof CheckboxPrimitive.Root>, "onCheckedChange"> & {
  onCheckedChange?: (checked: boolean) => void;
}) {
  const field = useFieldControl();
  const validation = useFormValidation();
  const registerId = field?.registerId;
  useLayoutEffect(() => {
    registerId?.(id);
    return () => registerId?.(undefined);
  }, [registerId, id]);

  return (
    <CheckboxPrimitive.Root
      {...props}
      id={id ?? field?.controlId}
      data-slot="checkbox"
      data-field-id={field?.fieldId}
      aria-invalid={ariaInvalid ?? (field?.invalid ? true : undefined)}
      aria-describedby={mergeDescribedBy(
        ariaDescribedBy,
        !ariaDescribedBy ? field?.hintId : undefined,
        field?.errorId,
      )}
      onCheckedChange={(state) => {
        if (field) validation?.clearFieldError(field.fieldId);
        onCheckedChange?.(state === true);
      }}
      className={cn(
        "peer size-4 shrink-0 rounded-xs border border-(--control-track) bg-card shadow-xs transition-shadow outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground",
        className,
      )}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none"
      >
        <CheckIcon className="size-3.5" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
