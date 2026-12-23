import { Command } from "cmdk";
import { Search, XIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { IconBtn } from "./Button";
import { DialogClose, DialogDescription, DialogFrame, DialogTitle } from "./Dialog";
import { Input } from "./Input";

type CommandDialogProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  label: string;
  description: string;
  returnFocusTo?: ComponentProps<typeof DialogFrame>["returnFocusTo"];
  onCloseAutoFocus?: ComponentProps<typeof DialogFrame>["onCloseAutoFocus"];
  children: React.ReactNode;
};

export function CommandDialog({
  open = false,
  onOpenChange,
  label,
  description,
  children,
  returnFocusTo,
  onCloseAutoFocus,
}: CommandDialogProps) {
  return (
    <DialogFrame
      open={open}
      onClose={() => onOpenChange?.(false)}
      sheet={false}
      showCloseButton={false}
      className="gap-0 overflow-hidden p-0"
      returnFocusTo={returnFocusTo}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogTitle className="sr-only">{label}</DialogTitle>
      <DialogDescription className="sr-only">{description}</DialogDescription>
      <Command
        label={label}
        className="flex w-full flex-col overflow-hidden bg-popover text-popover-foreground"
      >
        {children}
      </Command>
    </DialogFrame>
  );
}

export function CommandInput(props: ComponentProps<typeof Command.Input>) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2 px-3 py-2">
      <div className="input-shell field-surface flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full px-3">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <Command.Input {...props} asChild>
          <Input variant="inline" />
        </Command.Input>
      </div>
      <DialogClose asChild>
        <IconBtn bare data-slot="dialog-close" label={t("ui.dialog.close")}>
          <XIcon aria-hidden />
        </IconBtn>
      </DialogClose>
    </div>
  );
}

export function CommandList(props: ComponentProps<typeof Command.List>) {
  return (
    <Command.List
      {...props}
      className={cn("max-h-[min(300px,50dvh)] overflow-x-hidden overflow-y-auto", props.className)}
    />
  );
}

export function CommandGroup(props: ComponentProps<typeof Command.Group>) {
  return (
    <Command.Group
      {...props}
      className={cn(
        "overflow-hidden px-2 py-1 text-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground",
        props.className,
      )}
    />
  );
}

export function CommandItem(props: ComponentProps<typeof Command.Item>) {
  return (
    <Command.Item
      {...props}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-lg px-2.5 py-2 text-sm select-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
        props.className,
      )}
    />
  );
}

export function CommandEmpty(props: ComponentProps<typeof Command.Empty>) {
  return (
    <Command.Empty
      {...props}
      className={cn("py-6 text-center text-sm text-muted-foreground", props.className)}
    />
  );
}
