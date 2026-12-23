import type { ComponentType, ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { useFieldControl, useFormValidation } from "@/lib/form-validation";
import { cn } from "@/lib/utils";

type Option<T> = {
  value: T;
  label: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  disabled?: boolean;
};

export const segmentGroupClass = "inline-flex min-w-0 rounded-full bg-muted p-1";
export function segmentClass(active: boolean, size: "sm" | "md") {
  return cn(
    "flex flex-1 items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-[color,background-color,box-shadow] duration-(--duration-normal)",
    size === "sm" ? "h-7 px-3 text-xs" : "h-9 px-4 text-sm",
    active
      ? "bg-primary text-primary-foreground shadow-pop classic:bg-card classic:text-foreground classic:shadow-card forced-colors:outline forced-colors:outline-1 forced-colors:outline-[Highlight]"
      : "text-muted-foreground hover:text-foreground",
  );
}
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = "md",
  wrap = false,
  className,
  itemClassName,
  current,
  disabled = false,
  "aria-label": label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly Option<T>[];
  size?: "sm" | "md";
  wrap?: boolean;
  className?: string;
  itemClassName?: string;
  current?: "page";
  disabled?: boolean;
  "aria-label": string;
}) {
  const field = useFieldControl();
  const validation = useFormValidation();
  return (
    // biome-ignore lint/a11y/useSemanticElements: segmented button group, not a form fieldset
    <div
      role="group"
      aria-label={label}
      className={cn(segmentGroupClass, wrap && "max-w-full flex-wrap rounded-2xl", className)}
    >
      {options.map(({ value: key, label, icon: Icon, disabled: optionDisabled }) => (
        <Button
          key={key}
          type="button"
          variant="plain"
          id={key === value ? field?.controlId : undefined}
          data-field-id={key === value ? field?.fieldId : undefined}
          aria-describedby={field?.errorId}
          aria-invalid={field?.invalid || undefined}
          aria-pressed={key === value}
          aria-current={key === value ? current : undefined}
          disabled={disabled || optionDisabled}
          onClick={() => {
            if (field) validation?.clearFieldError(field.fieldId);
            onChange(key);
          }}
          className={cn(segmentClass(key === value, size), itemClassName)}
        >
          {Icon && (
            <Icon
              className={cn(
                size === "sm" ? "size-3.5" : "size-4",
                key === value && "classic:text-primary-text",
              )}
            />
          )}
          {label}
        </Button>
      ))}
    </div>
  );
}
