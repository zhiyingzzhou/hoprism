import { CircleAlert } from "lucide-react";
import {
  type ComponentPropsWithoutRef,
  type ReactNode,
  useCallback,
  useId,
  useMemo,
  useState,
} from "react";
import { FieldControlContext, useFormValidation } from "@/lib/form-validation";
import { cn } from "@/lib/utils";

export function FieldError({
  id,
  children,
  className,
}: {
  id?: string;
  children?: ReactNode;
  className?: string;
}) {
  if (!children) return null;
  return (
    <p
      id={id}
      data-slot="field-error"
      role="alert"
      className={cn(
        "flex items-start gap-1.5 text-xs leading-relaxed font-medium text-destructive-text",
        className,
      )}
    >
      <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

export function Field({
  label,
  labelAction,
  name,
  hint,
  error,
  required,
  htmlFor,
  staticLabel = false,
  layout = "inline",
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"div"> & {
  label: ReactNode;
  labelAction?: ReactNode;
  name?: string;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  htmlFor?: string;
  staticLabel?: boolean;
  layout?: "inline" | "stacked";
}) {
  const inline = layout === "inline";
  const fieldId = useId();
  const [explicitId, setExplicitId] = useState<string | undefined>(undefined);
  const registerId = useCallback((id: string | undefined) => {
    setExplicitId(id);
  }, []);
  const validation = useFormValidation();
  const resolvedError = error ?? validation?.errors[fieldId];
  const invalid = Boolean(resolvedError);
  const controlId = htmlFor ?? explicitId ?? `${fieldId}-control`;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = invalid ? `${fieldId}-error` : undefined;

  const contextValue = useMemo(
    () => ({
      fieldId,
      controlId,
      invalid,
      errorId,
      hintId,
      registerId,
    }),
    [fieldId, controlId, invalid, errorId, hintId, registerId],
  );

  const labelClass = "min-w-0 cursor-pointer";
  const labelInner = (
    <>
      <span
        className={cn(
          inline ? "text-sm font-medium" : "text-xs font-medium text-muted-foreground",
          invalid && "text-destructive-text",
        )}
      >
        {label}
      </span>
      {inline && hint && (
        <span id={hintId} className="block text-xs text-muted-foreground">
          {hint}
        </span>
      )}
    </>
  );
  const fieldLabel = staticLabel ? (
    <span data-slot="field-label" data-required={required ? "true" : undefined} className="min-w-0">
      {labelInner}
    </span>
  ) : (
    <label
      htmlFor={controlId}
      data-slot="field-label"
      data-required={required ? "true" : undefined}
      className={labelClass}
    >
      {labelInner}
    </label>
  );
  return (
    <div
      {...props}
      data-slot="field"
      data-field-id={fieldId}
      data-field-name={name}
      data-field-label={typeof label === "string" ? label : undefined}
      data-invalid={invalid ? "true" : undefined}
      className={cn(
        "grid min-w-0",
        inline
          ? "grid-cols-[minmax(0,1fr)_auto] items-center gap-x-(--form-gap) gap-y-1.5 py-2"
          : "content-start gap-(--field-gap)",
        className,
      )}
    >
      {labelAction ? (
        <div className="flex min-w-0 items-center gap-1">
          {fieldLabel}
          {labelAction}
        </div>
      ) : (
        fieldLabel
      )}
      <FieldControlContext.Provider value={contextValue}>{children}</FieldControlContext.Provider>
      {!inline && hint && (
        <p
          id={hintId}
          data-slot="field-hint"
          className="text-xs leading-relaxed text-muted-foreground"
        >
          {hint}
        </p>
      )}
      <FieldError id={errorId} className={inline ? "col-span-full" : undefined}>
        {resolvedError}
      </FieldError>
    </div>
  );
}
