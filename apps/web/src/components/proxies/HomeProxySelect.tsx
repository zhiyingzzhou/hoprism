import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown } from "lucide-react";
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";

type ProxyOptions = {
  count: number;
  selected: number;
  disabled: (index: number) => boolean;
  render: (index: number) => ReactNode;
};

function enabledIndex(items: ProxyOptions, start: number, step: number) {
  for (let index = start; index >= 0 && index < items.count; index += step) {
    if (!items.disabled(index)) return index;
  }
  return -1;
}

function VirtualProxyOptions({
  items,
  id,
  labelId,
}: {
  items: ProxyOptions;
  id: string;
  labelId: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: items.count,
    getScrollElement: () => listRef.current,
    estimateSize: () => 42,
    overscan: 6,
  });
  const [target, setTarget] = useState(() =>
    items.selected >= 0 && !items.disabled(items.selected)
      ? items.selected
      : enabledIndex(items, 0, 1),
  );
  // A keyboard jump can land outside the mounted range. Keep the target until
  // the virtualizer has rendered that row, including on the first portal mount.
  useLayoutEffect(() => {
    if (target < 0 || target >= items.count) return;
    virtual.scrollToIndex(target, { align: "auto" });
    const option = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${target}"] [role="option"]`,
    );
    if (!option) return;
    const focus = requestAnimationFrame(() => {
      option.focus({ preventScroll: true });
      setTarget(-1);
    });
    return () => cancelAnimationFrame(focus);
  });
  return (
    <div
      ref={listRef}
      id={id}
      role="listbox"
      aria-labelledby={labelId}
      className="max-h-[min(480px,calc(var(--radix-popover-content-available-height,492px)-12px))] overflow-y-auto outline-none"
      onKeyDown={(event) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const current = Number(
          (event.target as HTMLElement).closest<HTMLElement>("[data-index]")?.dataset.index ?? -1,
        );
        const step = event.key === "ArrowUp" || event.key === "End" ? -1 : 1;
        const start =
          event.key === "Home" ? 0 : event.key === "End" ? items.count - 1 : current + step;
        setTarget(enabledIndex(items, start, step));
      }}
    >
      <div className="relative" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            className="absolute top-0 left-0 grid w-full pb-0.5"
            style={{ height: row.size, transform: `translateY(${row.start}px)` }}
          >
            {items.render(row.index)}
          </div>
        ))}
      </div>
    </div>
  );
}

export function HomeProxySelect({
  label,
  displayValue,
  open,
  disabled,
  keepOpenRef,
  onOpenChange,
  children,
  items,
}: {
  label: string;
  displayValue: ReactNode;
  open: boolean;
  disabled: boolean;
  keepOpenRef: RefObject<HTMLElement | null>;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
  items?: ProxyOptions;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const valueId = `${id}-value`;
  const listboxId = `${id}-listbox`;
  const anchorRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <div className="home-node-field">
        <span id={labelId}>{label}</span>
        <PopoverTrigger asChild>
          <Button
            ref={anchorRef}
            variant="plain"
            type="button"
            role="combobox"
            aria-labelledby={`${labelId} ${valueId}`}
            aria-haspopup="listbox"
            aria-controls={open ? listboxId : undefined}
            aria-expanded={open}
            disabled={disabled}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                onOpenChange(true);
              }
            }}
          >
            <div id={valueId} className="min-w-0 flex-1">
              {displayValue}
            </div>
            <ChevronDown size={15} aria-hidden className={open ? "rotate-180" : undefined} />
          </Button>
        </PopoverTrigger>
      </div>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) max-h-[min(500px,var(--radix-popover-content-available-height))] overflow-y-auto p-1"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const list = listRef.current;
          const option =
            list?.querySelector<HTMLElement>('[aria-selected="true"]') ??
            list?.querySelector<HTMLElement>('[role="option"]');
          option?.focus({ preventScroll: true });
          option?.scrollIntoView({ block: "nearest" });
        }}
        onInteractOutside={(event) => {
          if (event.target instanceof Node && keepOpenRef.current?.contains(event.target)) {
            event.preventDefault();
          }
        }}
        onEscapeKeyDown={() => {
          anchorRef.current?.focus({ preventScroll: true });
        }}
      >
        {open &&
          (items ? (
            <VirtualProxyOptions items={items} id={listboxId} labelId={labelId} />
          ) : (
            <div
              ref={listRef}
              id={listboxId}
              role="listbox"
              onKeyDown={(event) => {
                const options = Array.from(
                  event.currentTarget.querySelectorAll<HTMLElement>(
                    '[role="option"]:not(:disabled):not([aria-disabled="true"])',
                  ),
                );
                if (!options.length) return;
                const index = options.indexOf(document.activeElement as HTMLElement);
                let next: number;
                switch (event.key) {
                  case "ArrowDown":
                    next = Math.min(options.length - 1, index + 1);
                    break;
                  case "ArrowUp":
                    next = Math.max(0, index - 1);
                    break;
                  case "Home":
                    next = 0;
                    break;
                  case "End":
                    next = options.length - 1;
                    break;
                  default:
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                options[next]?.focus({ preventScroll: true });
                options[next]?.scrollIntoView({ block: "nearest" });
              }}
              aria-labelledby={labelId}
              className="grid gap-0.5 outline-none"
            >
              {children}
            </div>
          ))}
      </PopoverContent>
    </Popover>
  );
}
