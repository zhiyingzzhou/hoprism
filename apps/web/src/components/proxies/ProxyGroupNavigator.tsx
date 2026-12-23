import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import { useI18n } from "@/i18n";
import { useMediaQuery } from "@/lib/useMediaQuery";

export const DEFAULT_HOVER_DELAY = 280;
const alphabet = Array.from("#ABCDEFGHIJKLMNOPQRSTUVWXYZ");
type Props = {
  proxyGroupNames: string[];
  onGroupLocation: (name: string) => void;
  enableHoverJump?: boolean;
  hoverDelay?: number;
};

export function ProxyGroupNavigator({
  proxyGroupNames,
  onGroupLocation,
  enableHoverJump = true,
  hoverDelay = DEFAULT_HOVER_DELAY,
}: Props) {
  const { t } = useI18n();
  const compact = useMediaQuery("(max-width:767.98px)");
  const groups = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const name of proxyGroupNames) {
      const initial = Array.from(name.trimStart())[0];
      if (!initial) continue;
      const letter = /^[a-z]$/i.test(initial) ? initial.toUpperCase() : "#";
      const candidates = grouped.get(letter);
      if (candidates) candidates.push(name);
      else grouped.set(letter, [name]);
    }
    return grouped;
  }, [proxyGroupNames]);
  const [openLetter, setOpenLetter] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returningFocus = useRef<HTMLElement | null>(null);
  const suppressFocusHover = useRef(false);
  const cancelHover = useCallback(() => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!enableHoverJump || groups.size === 0) cancelHover();
    return cancelHover;
  }, [enableHoverJump, groups, cancelHover]);
  const hover = (name?: string) => {
    cancelHover();
    if (enableHoverJump && name && !openLetter) {
      timer.current = setTimeout(() => onGroupLocation(name), Math.max(0, hoverDelay));
    }
  };
  const jump = (name: string) => {
    cancelHover();
    suppressFocusHover.current = true;
    setOpenLetter(null);
    onGroupLocation(name);
  };
  const entries = compact
    ? proxyGroupNames.map((name) => ({ label: Array.from(name)[0] ?? "#", names: [name] }))
    : alphabet.map((label) => ({ label, names: groups.get(label) ?? [] }));

  return (
    <nav
      className="proxy-group-nav"
      aria-label={t("ui.proxyNav.ariaLabel")}
      data-compact={compact || undefined}
    >
      {entries.map(({ label, names }) => {
        const firstName = names[0];
        const single = names.length === 1 && firstName !== undefined;
        const description = single
          ? firstName
          : names.length
            ? t("ui.proxyNav.groupCount", { letter: label, count: names.length })
            : undefined;
        const trigger = (
          <Button
            key={compact ? (firstName ?? label) : label}
            type="button"
            variant="plain"
            disabled={!names.length}
            data-tooltip-content={description}
            aria-label={
              single
                ? t("ui.proxyNav.jumpToGroup", { name: firstName })
                : t("ui.proxyNav.jumpByLetter", { letter: label })
            }
            onClick={() => {
              cancelHover();
              if (single) jump(firstName);
            }}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse" && firstName !== undefined) hover(firstName);
            }}
            onPointerLeave={cancelHover}
            onBlur={cancelHover}
          >
            {label}
          </Button>
        );
        if (names.length <= 1) return trigger;
        return (
          <DropdownMenu
            key={compact ? (firstName ?? label) : label}
            open={openLetter === label}
            onOpenChange={(next) => {
              if (!next) {
                suppressFocusHover.current = true;
                returningFocus.current = document.activeElement as HTMLElement | null;
              }
              setOpenLetter(next ? label : null);
            }}
          >
            <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
            <DropdownMenuContent side="left" align="center">
              {(groups.get(label) ?? []).map((name) => (
                <DropdownMenuItem
                  key={name}
                  aria-label={t("ui.proxyNav.jumpToGroup", { name })}
                  onSelect={() => jump(name)}
                >
                  {name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      })}
    </nav>
  );
}
