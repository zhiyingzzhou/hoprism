import { CaseSensitive, Regex, Search, WholeWord, X } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { IconBtn } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { SearchOptions } from "@/views/proxies/search";

const controls = [
  ["matchCase", "ui.filter.matchCase", CaseSensitive],
  ["wholeWord", "ui.filter.wholeWord", WholeWord],
  ["regex", "ui.filter.regex", Regex],
] as const;

type SearchInputProps = Omit<ComponentProps<"input">, "size" | "value" | "onChange"> & {
  inputRef?: Ref<HTMLInputElement>;
  value: string;
  onChangeText: (text: string) => void;
  clearLabel?: string;
  onClear?: () => void;
  leadingIcon?: boolean;
  size?: "default" | "sm";
  surface?: "field" | "tool";
  trailing?: ReactNode;
  wrapperClassName?: string;
};

export function searchInputShellClassName(
  surface: "field" | "tool" = "field",
  size: "default" | "sm" = "default",
) {
  return cn(
    "input-shell panel-filter flex min-w-0 items-center rounded-full transition-colors",
    surface === "tool" ? "tool-surface" : "field-surface",
    size === "sm"
      ? "h-8 gap-1.5 pr-1 pl-3"
      : "h-10 gap-(--search-gap,0.5rem) pr-(--search-end,0.375rem) pl-(--search-start,1rem)",
  );
}

export function SearchInput({
  inputRef,
  value,
  onChangeText,
  clearLabel,
  onClear,
  leadingIcon = true,
  size = "default",
  surface = "field",
  trailing,
  wrapperClassName,
  className,
  type = "text",
  maxLength = 256,
  ...props
}: SearchInputProps) {
  const { t } = useI18n();
  const resolvedClearLabel = clearLabel ?? t("ui.filter.clear");
  const iconButtonSize = size === "sm" ? "size-6" : "size-(--search-action-size,1.75rem)";
  return (
    <div className={cn(searchInputShellClassName(surface, size), wrapperClassName)}>
      {leadingIcon && (
        <Search className="search-leading-icon size-4 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <Input
        variant="inline"
        type={type}
        className={cn(
          "min-w-0 flex-1",
          type === "search" && "[&::-webkit-search-cancel-button]:appearance-none",
          className,
        )}
        ref={inputRef}
        value={value}
        maxLength={maxLength}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChangeText(event.target.value)}
        {...props}
      />
      <div className="flex shrink-0 items-center">
        {value && (
          <IconBtn
            bare
            label={resolvedClearLabel}
            className={iconButtonSize}
            onClick={() => {
              onChangeText("");
              onClear?.();
            }}
          >
            <X aria-hidden />
          </IconBtn>
        )}
        {trailing}
      </div>
    </div>
  );
}

type Props = {
  inputRef?: Ref<HTMLInputElement>;
  label?: string;
  placeholder?: string;
  clearLabel?: string;
  testId?: string;
  leadingIcon?: boolean;
  text: string;
  changeText: (text: string) => void;
  options: SearchOptions;
  setOptions: (options: SearchOptions) => void;
  valid: boolean;
};

export function FilterInput({
  inputRef,
  text,
  changeText,
  options,
  setOptions,
  valid,
  label,
  placeholder,
  clearLabel,
  testId,
  leadingIcon = true,
}: Props) {
  const { t } = useI18n();
  const resolvedLabel = label ?? t("ui.filter.label");
  const resolvedPlaceholder = placeholder ?? t("ui.filter.placeholder");
  return (
    <SearchInput
      inputRef={inputRef}
      value={text}
      onChangeText={changeText}
      leadingIcon={leadingIcon}
      clearLabel={clearLabel}
      aria-label={resolvedLabel}
      placeholder={resolvedPlaceholder}
      aria-invalid={!valid}
      data-testid={testId}
      trailing={controls.map(([key, nameKey, Icon]) => (
        <IconBtn
          bare
          key={key}
          label={t(nameKey)}
          className="size-(--search-action-size,1.75rem)"
          active={!!options[key]}
          aria-pressed={!!options[key]}
          onClick={() => setOptions({ ...options, [key]: !options[key] })}
        >
          <Icon />
        </IconBtn>
      ))}
    />
  );
}
