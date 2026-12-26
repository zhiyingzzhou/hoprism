import { LoaderCircle, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type * as React from "react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button, IconBtn } from "@/components/ui/Button";
import { getLastMenuOpener } from "@/components/ui/DropdownMenu";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-(--z-dialog) bg-backdrop motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    />
  );
}

const dialogHeights = {
  command: "h-[calc(min(300px,50dvh)+3.5rem)]",
  short: "h-88",
  form: "h-[32rem]",
  tall: "h-[40rem]",
  workspace: "h-[46rem]",
} as const;

const dialogSizes = {
  sm: "sm:max-w-md",
  md: "sm:max-w-2xl",
  lg: "sm:max-w-4xl",
  fullscreen: "max-w-none sm:max-w-none max-h-none h-dvh w-screen rounded-none p-5",
} as const;

function DialogContent({
  className,
  children,
  showCloseButton = true,
  size = "md",
  drawer = false,
  sheet = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  drawer?: boolean;
  showCloseButton?: boolean;
  size?: keyof typeof dialogSizes;
  sheet?: boolean;
}) {
  const { t } = useI18n();
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={drawer ? "z-(--z-drawer)" : undefined} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          drawer
            ? "fixed z-(--z-drawer) outline-none motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0"
            : "fixed top-1/2 left-1/2 z-(--z-dialog) grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-3xl bg-card p-6 text-foreground shadow-float duration-(--duration-normal) outline-none motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:zoom-out-95 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:zoom-in-95",
          !drawer && dialogSizes[size],
          showCloseButton && "[&>[data-slot=dialog-header]]:pe-8",
          drawer
            ? undefined
            : size === "fullscreen"
              ? "flex flex-col gap-3 overflow-hidden"
              : sheet
                ? "flex max-h-[min(88dvh,46rem)] flex-col gap-3 overflow-hidden"
                : "max-h-[calc(100dvh-2rem)] overflow-y-auto",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close asChild>
            <IconBtn
              bare
              data-slot="dialog-close"
              label={t("ui.dialog.close")}
              className="absolute top-4 right-4"
            >
              <XIcon aria-hidden />
            </IconBtn>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex min-w-0 shrink-0 flex-col gap-2 text-start wrap-anywhere", className)}
      {...props}
    />
  );
}

function DialogBody({
  className,
  children,
  viewportProps,
}: {
  className?: string;
  children: ReactNode;
  viewportProps?: React.ComponentProps<typeof ScrollArea>["viewportProps"];
}) {
  return (
    <ScrollArea
      className="form-dialog-scroll -mx-4"
      viewportClassName="px-4"
      viewportProps={viewportProps}
    >
      <div className={cn("min-w-0 pt-1 pb-3", className)}>{children}</div>
    </ScrollArea>
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex shrink-0 flex-row flex-wrap justify-end gap-2", className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="secondary">{t("common.close")}</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-snug font-semibold tracking-tight", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export const DialogBusyContext = createContext<((busy: boolean) => void) | null>(null);

export function useDialogBusy(busy: boolean) {
  const setBusy = useContext(DialogBusyContext);
  useLayoutEffect(() => {
    if (!setBusy || !busy) return;
    setBusy(true);
    return () => setBusy(false);
  }, [busy, setBusy]);
}

interface FormDialogContentProps {
  title: ReactNode;
  description?: string;
  titleActions?: ReactNode;
  toolbar?: ReactNode;
  footerActions?: ReactNode;
  okBtn?: ReactNode;
  okVariant?: "default" | "destructive";
  cancelBtn?: ReactNode;
  disableOk?: boolean;
  okDisabled?: boolean;
  disableCancel?: boolean;
  contentClassName?: string;
  children?: ReactNode;
  loading?: boolean;
  onOk?: () => void;
  onCancel?: () => void;
}

function FormDialogContent({
  title,
  description,
  titleActions,
  toolbar,
  footerActions,
  children,
  okBtn,
  okVariant = "default",
  cancelBtn,
  contentClassName,
  disableCancel,
  disableOk,
  okDisabled,
  loading,
  onOk,
  onCancel,
}: FormDialogContentProps) {
  useDialogBusy(!!loading);
  const { t } = useI18n();
  return (
    <>
      <DialogHeader
        className={cn(titleActions && "flex-row flex-wrap items-center justify-between gap-2")}
      >
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">
          {description ?? (typeof title === "string" ? title : t("ui.dialog.formTitle"))}
        </DialogDescription>
        {titleActions && <div className="flex flex-wrap items-center gap-2">{titleActions}</div>}
      </DialogHeader>
      {toolbar}
      <DialogBody className={contentClassName}>{children}</DialogBody>
      <DialogFooter className="flex-row shrink-0 flex-wrap justify-end gap-2 pt-2">
        {footerActions}
        {!disableCancel && (
          <Button type="button" disabled={loading} variant="secondary" onClick={onCancel}>
            {cancelBtn}
          </Button>
        )}
        {!disableOk && (
          <Button type="button" variant={okVariant} disabled={loading || okDisabled} onClick={onOk}>
            {loading && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
            {okBtn}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

export function captureFocusedOpener(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    active !== document.documentElement
  ) {
    if (
      active.closest('[data-slot="dropdown-menu-content"]') ||
      active.getAttribute("role") === "menuitem"
    ) {
      return getLastMenuOpener();
    }
    return active.isConnected ? active : null;
  }
  return null;
}

// A nested dialog can receive focus before Radix moves its document Escape listener.
const pendingEscapes = new WeakSet<KeyboardEvent>();

type DialogFrameProps = {
  open: boolean;
  compact?: boolean;
  height?: keyof typeof dialogHeights;
  size?: keyof typeof dialogSizes;
  sheet?: boolean;
  showCloseButton?: boolean;
  className?: string;
  focusFrame?: boolean;
  contentRef?: React.Ref<HTMLDivElement>;
  returnFocusTo?: React.RefObject<HTMLElement | null>;
  onClose?: () => void;
  children: ReactNode;
} & Omit<
  React.ComponentProps<typeof DialogContent>,
  "children" | "size" | "sheet" | "showCloseButton" | "className"
>;

function DialogFrame({
  open,
  onClose,
  compact,
  height,
  size,
  sheet = true,
  showCloseButton = true,
  className,
  focusFrame,
  contentRef,
  returnFocusTo,
  onCloseAutoFocus,
  children,
  ...contentProps
}: DialogFrameProps) {
  const [initialOpener] = useState<HTMLElement | null>(() =>
    open ? captureFocusedOpener() : null,
  );
  const openerRef = useRef<HTMLElement | null>(initialOpener);
  const localContentRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(open);

  const assignContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      localContentRef.current = node;
      if (typeof contentRef === "function") contentRef(node);
      else if (contentRef && "current" in contentRef) {
        (contentRef as { current: HTMLDivElement | null }).current = node;
      }
    },
    [contentRef],
  );

  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = captureFocusedOpener();
    }
    wasOpenRef.current = open;
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose?.();
      }}
    >
      <DialogContent
        ref={assignContentRef}
        showCloseButton={showCloseButton}
        sheet={sheet}
        size={size ?? (compact ? "sm" : "md")}
        className={cn(height && dialogHeights[height], className)}
        onOpenAutoFocus={(event) => {
          if (height === "command" || (!focusFrame && !matchMedia("(pointer: coarse)").matches))
            return;
          event.preventDefault();
          localContentRef.current?.focus({ preventScroll: true });
        }}
        {...contentProps}
        onEscapeKeyDown={(event) => {
          if (localContentRef.current?.ariaHidden === "true") {
            event.preventDefault();
            pendingEscapes.add(event);
          } else contentProps.onEscapeKeyDown?.(event);
        }}
        onKeyDown={(event) => {
          if (
            pendingEscapes.delete(event.nativeEvent) &&
            event.nativeEvent.composedPath().includes(event.currentTarget)
          ) {
            onClose?.();
          } else contentProps.onKeyDown?.(event);
        }}
        onCloseAutoFocus={(event) => {
          if (localContentRef.current && localContentRef.current !== event.target) {
            event.preventDefault();
            return;
          }
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          const target = returnFocusTo?.current ?? openerRef.current;
          openerRef.current = null;
          if (!target?.isConnected) return;
          const active = document.activeElement;
          // Radix can focus the parent frame during a DOM update before this callback runs.
          if (
            !active ||
            active === document.body ||
            active === document.documentElement ||
            active === target.closest('[data-slot="dialog-content"]')
          ) {
            target.focus({ preventScroll: true });
          }
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

function ModalDialog({
  open,
  onClose,
  compact,
  height,
  showCloseButton = true,
  ...content
}: FormDialogContentProps & {
  open: boolean;
  compact?: boolean;
  height?: keyof typeof dialogHeights;
  showCloseButton?: boolean;
  onClose?: () => void;
}) {
  return (
    <DialogFrame
      open={open}
      compact={compact}
      height={height}
      showCloseButton={showCloseButton && !content.loading}
      onClose={onClose}
    >
      <FormDialogContent {...content} />
    </DialogFrame>
  );
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  FormDialogContent,
  ModalDialog,
};
