import { Eye, EyeOff } from "lucide-react";
import { type ComponentProps, type ReactNode, useLayoutEffect, useState } from "react";
import { useI18n } from "@/i18n";
import { mergeDescribedBy, useFieldControl } from "@/lib/form-validation";
import { cn } from "@/lib/utils";
import { IconBtn } from "./Button";

type Props = ComponentProps<"input"> & { variant?: "field" | "inline" };

export const inputFieldClassName = cn(
  "field-control field-surface h-10 w-full min-w-0 rounded-xl px-3 py-1 text-base transition-colors placeholder:text-muted-foreground md:text-sm",
  "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
  "selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
);

function Input({
  className,
  type,
  variant = "field",
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  ...props
}: Props) {
  const field = useFieldControl();
  const registerId = field?.registerId;
  useLayoutEffect(() => {
    registerId?.(id);
    return () => registerId?.(undefined);
  }, [registerId, id]);

  return (
    <input
      {...props}
      id={id ?? field?.controlId}
      type={type}
      data-slot="input"
      data-field-id={field?.fieldId}
      aria-invalid={ariaInvalid ?? (field?.invalid ? true : undefined)}
      aria-describedby={mergeDescribedBy(
        ariaDescribedBy,
        !ariaDescribedBy ? field?.hintId : undefined,
        field?.errorId,
      )}
      className={cn(
        variant === "inline"
          ? "h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          : inputFieldClassName,
        className,
      )}
    />
  );
}

function InputUnit({
  unit,
  className,
  inputClassName,
  ...props
}: Props & {
  unit: ReactNode;
  inputClassName?: string;
}) {
  return (
    <span className={cn("relative flex items-center", className)}>
      <Input {...props} className={cn("pe-12", inputClassName)} />
      <span className="pointer-events-none absolute end-3 text-xs text-muted-foreground select-none">
        {unit}
      </span>
    </span>
  );
}

function PasswordInput({ className, disabled, ...props }: Omit<Props, "type">) {
  const [visible, setVisible] = useState(false);
  const { t } = useI18n();
  return (
    <span className="relative flex w-full items-center">
      <Input
        {...props}
        disabled={disabled}
        type={visible ? "text" : "password"}
        className={cn("pe-10", className)}
      />
      <IconBtn
        bare
        type="button"
        size="inline"
        disabled={disabled}
        tooltip={false}
        label={visible ? t("auth.hidePassword") : t("auth.showPassword")}
        className="absolute end-1.5 text-muted-foreground hover:text-foreground"
        onClick={() => setVisible((prev) => !prev)}
      >
        {visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
      </IconBtn>
    </span>
  );
}

export { Input, InputUnit, PasswordInput };
