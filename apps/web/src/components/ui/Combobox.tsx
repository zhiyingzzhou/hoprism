import { Command } from "cmdk";
import { Check, ChevronDown, Search, X } from "lucide-react";
import * as React from "react";
import { FieldTrigger, IconBtn } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { useI18n } from "@/i18n";
import {
  FieldControlContext,
  mergeDescribedBy,
  useFieldControl,
  useFormValidation,
} from "@/lib/form-validation";
import { cn } from "@/lib/utils";
import { Tag } from "./Badge";

function ComboboxSearch({ onKeyDown }: Pick<React.ComponentProps<"input">, "onKeyDown">) {
  const { t } = useI18n();
  return (
    <div className="input-shell field-surface mb-1 flex h-9 items-center gap-2 rounded-lg px-2.5">
      <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <FieldControlContext.Provider value={null}>
        <Command.Input asChild placeholder={t("ui.combobox.searchPlaceholder")}>
          <Input variant="inline" className="text-xs" onKeyDown={onKeyDown} />
        </Command.Input>
      </FieldControlContext.Provider>
    </div>
  );
}

export function Combobox({
  id,
  ref,
  options,
  value,
  onChange,
  getLabel = (v) => v,
  placeholder,
  emptyText,
  clearable = false,
  disabled = false,
  className,
}: {
  id?: string;
  ref?: React.Ref<HTMLButtonElement>;
  options: string[];
  value: string;
  onChange: (value: string) => void;
  getLabel?: (value: string) => string;
  placeholder?: string;
  emptyText?: string;
  clearable?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const resolvedPlaceholder = placeholder ?? t("ui.combobox.placeholder");
  const resolvedEmptyText = emptyText ?? t("ui.common.noOptions");
  const [open, setOpen] = React.useState(false);
  const field = useFieldControl();
  const validation = useFormValidation();
  const registerId = field?.registerId;
  React.useLayoutEffect(() => {
    registerId?.(id);
    return () => registerId?.(undefined);
  }, [registerId, id]);
  const commitChange = (next: string) => {
    if (field) validation?.clearFieldError(field.fieldId);
    onChange(next);
  };
  const describedBy = mergeDescribedBy(field?.errorId, field?.hintId);
  const showClear = Boolean(clearable && value && !disabled);
  return (
    <div className="relative flex w-full items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <FieldTrigger
            ref={ref}
            id={id ?? field?.controlId}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-invalid={field?.invalid ? "true" : undefined}
            aria-describedby={describedBy}
            data-field-id={field?.fieldId}
            disabled={disabled}
            className={cn(showClear && "pr-12", !value && "text-muted-foreground", className)}
          >
            <span className="truncate">{value ? getLabel(value) : resolvedPlaceholder}</span>
            <ChevronDown className="ml-2 size-4 shrink-0 opacity-50" aria-hidden />
          </FieldTrigger>
        </PopoverTrigger>
        <PopoverContent
          collisionPadding={8}
          className="w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) p-1.5"
          align="start"
        >
          <Command className="flex max-h-[calc(var(--radix-popover-content-available-height)-0.875rem)] w-full flex-col overflow-hidden">
            <ComboboxSearch />
            <Command.List className="max-h-56 overflow-y-auto">
              <Command.Empty className="py-4 text-center text-xs text-muted-foreground">
                {resolvedEmptyText}
              </Command.Empty>
              {options.map((opt) => {
                const label = getLabel(opt);
                const selected = value === opt;
                return (
                  <Command.Item
                    key={opt}
                    value={`${label} ${opt}`}
                    onSelect={() => {
                      commitChange(opt);
                      setOpen(false);
                    }}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm select-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                  >
                    <span className="truncate">{label}</span>
                    {selected && (
                      <Check className="size-4 shrink-0 text-primary-text" aria-hidden />
                    )}
                  </Command.Item>
                );
              })}
            </Command.List>
          </Command>
        </PopoverContent>
      </Popover>
      {showClear && (
        <IconBtn
          bare
          size="inline"
          focus="inset"
          label={t("ui.combobox.clear")}
          className="absolute right-8 hover:bg-transparent"
          onClick={() => commitChange("")}
        >
          <X aria-hidden />
        </IconBtn>
      )}
    </div>
  );
}

export function MultiCombobox({
  id,
  options,
  value,
  onChange,
  getLabel = (v) => v,
  placeholder,
  emptyText,
  disabled = false,
  className,
}: {
  id?: string;
  options: string[];
  value: string[];
  onChange: (value: string[]) => void;
  getLabel?: (value: string) => string;
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const resolvedPlaceholder = placeholder ?? t("ui.combobox.multiPlaceholder");
  const resolvedEmptyText = emptyText ?? t("ui.common.noOptions");
  const [open, setOpen] = React.useState(false);
  const field = useFieldControl();
  const validation = useFormValidation();
  const registerId = field?.registerId;
  React.useLayoutEffect(() => {
    registerId?.(id);
    return () => registerId?.(undefined);
  }, [registerId, id]);
  const describedBy = mergeDescribedBy(field?.errorId, field?.hintId);
  const selected = React.useMemo(() => new Set(value), [value]);
  const commitChange = (next: string[]) => {
    if (field) validation?.clearFieldError(field.fieldId);
    onChange(next);
  };
  const toggle = (item: string) => {
    if (selected.has(item)) commitChange(value.filter((v) => v !== item));
    else commitChange([...value, item]);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="input-shell field-surface relative flex min-h-10 w-full items-center gap-2 rounded-xl px-3 py-1.5">
        <span className="flex min-w-0 flex-1 flex-wrap gap-1 pe-6 text-start text-sm">
          {value.length ? (
            value.map((item) => (
              <Tag key={item} className="relative z-(--z-content)">
                <span className="max-w-48 truncate">{getLabel(item)}</span>
                <IconBtn
                  bare
                  size="inline"
                  disabled={disabled}
                  className="size-6 hover:bg-accent"
                  label={t("ui.combobox.remove", { name: getLabel(item) })}
                  onClick={() => toggle(item)}
                >
                  <X className="size-3" aria-hidden />
                </IconBtn>
              </Tag>
            ))
          ) : (
            <span className="truncate text-muted-foreground">{resolvedPlaceholder}</span>
          )}
        </span>
        <PopoverTrigger asChild>
          <FieldTrigger
            id={id ?? field?.controlId}
            role="combobox"
            aria-label={field || id ? undefined : resolvedPlaceholder}
            aria-expanded={open}
            aria-invalid={field?.invalid || undefined}
            aria-describedby={describedBy}
            data-field-id={field?.fieldId}
            disabled={disabled}
            className={cn("absolute inset-0 h-full justify-end border-0 bg-transparent", className)}
          >
            <span className="sr-only">{value.map(getLabel).join(", ")}</span>
            <ChevronDown className="size-4 shrink-0 opacity-50" aria-hidden />
          </FieldTrigger>
        </PopoverTrigger>
      </div>
      <PopoverContent
        collisionPadding={8}
        className="w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) p-1.5"
        align="start"
      >
        <Command className="flex max-h-[calc(var(--radix-popover-content-available-height)-0.875rem)] w-full flex-col overflow-hidden">
          <ComboboxSearch
            onKeyDown={(event) => {
              if (
                event.key === "Backspace" &&
                event.currentTarget.value === "" &&
                value.length > 0
              ) {
                event.preventDefault();
                commitChange(value.slice(0, -1));
              }
            }}
          />
          <Command.List className="max-h-56 overflow-y-auto">
            <Command.Empty className="py-4 text-center text-xs text-muted-foreground">
              {resolvedEmptyText}
            </Command.Empty>
            {options.map((opt) => {
              const label = getLabel(opt);
              const isSelected = selected.has(opt);
              return (
                <Command.Item
                  key={opt}
                  value={`${label} ${opt}`}
                  onSelect={() => toggle(opt)}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm select-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                >
                  <span className="truncate">{label}</span>
                  {isSelected && (
                    <Check className="size-4 shrink-0 text-primary-text" aria-hidden />
                  )}
                </Command.Item>
              );
            })}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
