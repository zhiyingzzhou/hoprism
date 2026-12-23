import { type ComponentProps, type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./Select";

type Option<T extends string = string> = T | { value: T; label: string; disabled?: boolean };
const keyOf = <T extends string>(option: Option<T>): T =>
  typeof option === "string" ? option : option.value;
const labelOf = <T extends string>(option: Option<T>): string =>
  typeof option === "string" ? option : option.label;

export function Choice<T extends string = string>({
  options,
  value,
  defaultValue,
  onValueChange,
  name,
  disabled,
  size = "sm",
  className,
  triggerIcon,
  contentClassName,
  ...trigger
}: {
  options: readonly Option<T>[];
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  triggerIcon?: ReactNode;
  "data-tooltip-content"?: string;
  contentClassName?: string;
} & Pick<
  ComponentProps<typeof SelectTrigger>,
  | "id"
  | "aria-label"
  | "aria-labelledby"
  | "aria-describedby"
  | "autoFocus"
  | "disabled"
  | "className"
  | "name"
  | "size"
  | "shape"
  | "surface"
>) {
  const [local, setLocal] = useState<T | undefined>(defaultValue);
  const selected = options.find((option) => keyOf(option) === (value ?? local)) ?? options[0];
  const current = selected === undefined ? "" : keyOf(selected);
  return (
    <>
      <Select
        disabled={disabled || !options.length}
        value={`:${current}`}
        onValueChange={(key) => {
          const next = key.slice(1) as T;
          if (value === undefined) setLocal(next);
          onValueChange?.(next);
        }}
      >
        <SelectTrigger
          size={size}
          className={cn("min-w-0 max-w-full", size === "default" && "w-full", className)}
          {...trigger}
        >
          {triggerIcon}
          <SelectValue>{selected === undefined ? "—" : labelOf(selected)}</SelectValue>
        </SelectTrigger>
        <SelectContent
          className={contentClassName}
          position="popper"
          align="start"
          collisionPadding={8}
        >
          {options.map((option) => (
            <SelectItem
              key={keyOf(option)}
              value={`:${keyOf(option)}`}
              disabled={typeof option !== "string" && option.disabled}
            >
              {labelOf(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {name && <input type="hidden" name={name} value={current} disabled={disabled} />}
    </>
  );
}
