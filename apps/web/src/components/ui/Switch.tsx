import { Switch as SwitchPrimitive } from "radix-ui";
import { type ComponentProps, useLayoutEffect } from "react";
import { mergeDescribedBy, useFieldControl, useFormValidation } from "@/lib/form-validation";
import { cn } from "@/lib/utils";

function Switch({
  className,
  size = "default",
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  ...props
}: ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default";
}) {
  const field = useFieldControl();
  const validation = useFormValidation();
  const registerId = field?.registerId;
  useLayoutEffect(() => {
    registerId?.(id);
    return () => registerId?.(undefined);
  }, [registerId, id]);

  return (
    <SwitchPrimitive.Root
      {...props}
      id={id ?? field?.controlId}
      onCheckedChange={(checked) => {
        if (field) validation?.clearFieldError(field.fieldId);
        props.onCheckedChange?.(checked);
      }}
      data-slot="switch"
      data-size={size}
      data-field-id={field?.fieldId}
      aria-invalid={ariaInvalid ?? (field?.invalid ? true : undefined)}
      aria-describedby={mergeDescribedBy(
        ariaDescribedBy,
        !ariaDescribedBy ? field?.hintId : undefined,
        field?.errorId,
      )}
      className={cn(
        "peer group/switch inline-flex shrink-0 items-center rounded-full border-2 border-transparent shadow-xs transition-[color,background-color,border-color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-5 data-[size=default]:w-9 data-[size=sm]:h-3.5 data-[size=sm]:w-6 data-[state=checked]:bg-primary data-[state=unchecked]:bg-(--control-track) aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 forced-colors:border-[ButtonText]",
        className,
      )}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block rounded-full bg-(--control-thumb) ring-0 transition-transform group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-2.5 group-data-[size=default]/switch:data-[state=checked]:translate-x-4 group-data-[size=sm]/switch:data-[state=checked]:translate-x-2.5 data-[state=unchecked]:translate-x-0 data-[state=checked]:bg-primary-foreground",
        )}
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
