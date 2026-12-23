import { Fragment, type KeyboardEvent, type MouseEvent, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  recordMenuOpener,
} from "@/components/ui/DropdownMenu";
import { useI18n } from "@/i18n";

export type ProfileAction = {
  label: string;
  run: () => void;
  disabled?: boolean;
  destructive?: boolean;
  separatorBefore?: boolean;
};
type Position = { left: number; top: number };

export function useProfileMenu() {
  const [position, setPosition] = useState<Position | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const rememberOpener = (element: HTMLElement | null) => {
    openerRef.current = element;
    recordMenuOpener(element);
  };
  const fromButton = (element: HTMLElement) => {
    rememberOpener(element);
    const { left, bottom } = element.getBoundingClientRect();
    setPosition({ left, top: bottom });
  };
  return {
    position,
    openerRef,
    close: () => setPosition(null),
    fromButton,
    onContextMenu(event: MouseEvent) {
      event.preventDefault();
      const actionBtn =
        event.currentTarget.querySelector<HTMLElement>(".profile-title-action") ??
        (event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
      actionBtn?.focus({ preventScroll: true });
      rememberOpener(actionBtn);
      setPosition({ left: event.clientX, top: event.clientY });
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        fromButton(event.currentTarget);
      }
    },
  };
}

export function ProfileMenu({
  menu,
  actions,
}: {
  menu: ReturnType<typeof useProfileMenu>;
  actions: ProfileAction[];
}) {
  const { t } = useI18n();
  if (!menu.position) return null;
  return (
    <DropdownMenu
      open
      onOpenChange={(open) => {
        if (!open) menu.close();
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden
          style={{
            position: "fixed",
            left: menu.position.left,
            top: menu.position.top,
            width: 1,
            height: 1,
            pointerEvents: "none",
          }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const opener = menu.openerRef.current;
          queueMicrotask(() => {
            if (
              opener?.isConnected &&
              !document.querySelector(
                '[data-slot="dialog-content"], [data-slot="alert-dialog-content"]',
              )
            ) {
              opener.focus({ preventScroll: true });
            }
          });
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          menu.close();
        }}
      >
        {actions.map((action) => (
          <Fragment key={action.label}>
            {action.separatorBefore && <DropdownMenuSeparator />}
            <DropdownMenuItem
              disabled={action.disabled}
              variant={
                action.destructive || action.label === t("ui.profiles.delete")
                  ? "destructive"
                  : "default"
              }
              onSelect={() => {
                recordMenuOpener(menu.openerRef.current);
                menu.close();
                action.run();
              }}
            >
              {action.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
