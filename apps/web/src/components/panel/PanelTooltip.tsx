import { Info } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconBtn } from "@/components/ui/Button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  tooltipSurfaceClass,
} from "@/components/ui/Tooltip";
import { computeTooltipPosition, parseTooltipSide, type TipCoords } from "@/lib/tooltip-position";
import { cn } from "@/lib/utils";

const HOVER_DELAY = 300;
const RADIX_TOOLTIP_OPEN = "tooltip.open";

type ActiveTip = {
  target: HTMLElement;
  text: string;
};

function computePosition(target: HTMLElement, tip: HTMLElement): TipCoords {
  return computeTooltipPosition(
    target.getBoundingClientRect(),
    tip.getBoundingClientRect(),
    { width: window.innerWidth, height: window.innerHeight },
    parseTooltipSide(target.getAttribute("data-tooltip-side")),
  );
}

export function PanelTooltip({ id }: { id?: string }) {
  const fallbackId = useId();
  const tooltipId = id ?? fallbackId;
  const [active, setActive] = useState<ActiveTip | null>(null);
  const [coords, setCoords] = useState<TipCoords | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const activeTargetRef = useRef<HTMLElement | null>(null);
  const pendingTargetRef = useRef<HTMLElement | null>(null);
  const selfDispatchRef = useRef(false);

  useEffect(() => {
    const clear = () => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
        timerRef.current = undefined;
      }
      pendingTargetRef.current = null;
    };
    const hide = () => {
      if (
        timerRef.current === undefined &&
        activeTargetRef.current === null &&
        pendingTargetRef.current === null
      ) {
        return;
      }
      clear();
      activeTargetRef.current = null;
      setActive(null);
      setCoords(null);
    };
    const activate = (el: HTMLElement, text: string) => {
      if (!el.isConnected || !text) {
        hide();
        return;
      }
      activeTargetRef.current = el;
      setCoords(null);
      setActive({ target: el, text });
      selfDispatchRef.current = true;
      try {
        document.dispatchEvent(new CustomEvent(RADIX_TOOLTIP_OPEN));
      } finally {
        selfDispatchRef.current = false;
      }
    };
    const scheduleShow = (el: HTMLElement, delay: number) => {
      const text = el.getAttribute("data-tooltip-content")?.trim();
      if (!text) {
        hide();
        return;
      }
      if (delay > 0 && (el === activeTargetRef.current || el === pendingTargetRef.current)) {
        return;
      }
      clear();
      if (delay <= 0) {
        activate(el, text);
        return;
      }
      pendingTargetRef.current = el;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = undefined;
        pendingTargetRef.current = null;
        const latest = el.getAttribute("data-tooltip-content")?.trim();
        if (latest) activate(el, latest);
        else hide();
      }, delay);
    };
    const onOver = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === "touch") return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest('[data-slot="tooltip-trigger"]')) {
        hide();
        return;
      }
      const node = target.closest<HTMLElement>("[data-tooltip-content]");
      if (node) scheduleShow(node, HOVER_DELAY);
    };
    const onOut = (event: Event) => {
      const me = event as PointerEvent;
      const related =
        me.relatedTarget instanceof Element
          ? me.relatedTarget.closest<HTMLElement>("[data-tooltip-content]")
          : null;
      if (related && !related.closest('[data-slot="tooltip-trigger"]')) return;
      hide();
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return;
      const node = target.closest<HTMLElement>("[data-tooltip-content]");
      if (node && !node.closest('[data-slot="tooltip-trigger"]')) {
        scheduleShow(node, 0);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && activeTargetRef.current) {
        hide();
      }
    };
    const onResize = () => {
      if (activeTargetRef.current && tipRef.current && activeTargetRef.current.isConnected) {
        setCoords(computePosition(activeTargetRef.current, tipRef.current));
      }
    };
    const onRadixTooltipOpen = () => {
      if (!selfDispatchRef.current) hide();
    };
    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", hide, true);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener(RADIX_TOOLTIP_OPEN, onRadixTooltipOpen);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      clear();
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", hide, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener(RADIX_TOOLTIP_OPEN, onRadixTooltipOpen);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => {
    const target = active?.target;
    if (!target?.isConnected) return;
    const prev = target.getAttribute("aria-describedby") ?? "";
    const tokens = prev.split(/\s+/).filter(Boolean);
    if (!tokens.includes(tooltipId)) {
      target.setAttribute("aria-describedby", [...tokens, tooltipId].join(" "));
    }
    return () => {
      const current = target.getAttribute("aria-describedby") ?? "";
      const next = current.split(/\s+/).filter((token) => token && token !== tooltipId);
      if (next.length) target.setAttribute("aria-describedby", next.join(" "));
      else target.removeAttribute("aria-describedby");
    };
  }, [active, tooltipId]);

  useLayoutEffect(() => {
    if (!active || !tipRef.current) return;
    if (!active.target.isConnected) {
      activeTargetRef.current = null;
      setActive(null);
      return;
    }
    setCoords(computePosition(active.target, tipRef.current));
  }, [active]);

  if (!active || typeof document === "undefined") return null;
  return createPortal(
    <div
      id={tooltipId}
      ref={tipRef}
      role="tooltip"
      data-slot="tooltip-content"
      data-side={coords?.side ?? "top"}
      className={cn(
        tooltipSurfaceClass,
        "pointer-events-none fixed",
        coords &&
          "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:data-[side=top]:slide-in-from-bottom-1 motion-safe:data-[side=bottom]:slide-in-from-top-1 motion-safe:data-[side=left]:slide-in-from-right-1 motion-safe:data-[side=right]:slide-in-from-left-1",
      )}
      style={{
        top: coords?.top ?? -9999,
        left: coords?.left ?? -9999,
        visibility: coords ? "visible" : "hidden",
      }}
    >
      {active.text}
    </div>,
    document.body,
  );
}

export function HelpButton({
  label,
  children,
  inline,
}: {
  label: string;
  children: string;
  inline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const pinnedRef = useRef(false);
  const wasPinnedOnDownRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openingSelfRef = useRef(false);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const overTriggerRef = useRef(false);
  const overContentRef = useRef(false);

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== undefined) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  };

  const scheduleHoverClose = () => {
    clearCloseTimer();
    if (pinnedRef.current) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = undefined;
      if (!overTriggerRef.current && !overContentRef.current && !pinnedRef.current) {
        setOpen(false);
      }
    }, 150);
  };

  const openTooltip = (pin: boolean) => {
    clearCloseTimer();
    pinnedRef.current = pin;
    openingSelfRef.current = true;
    try {
      document.dispatchEvent(new CustomEvent(RADIX_TOOLTIP_OPEN));
      setOpen(true);
    } finally {
      openingSelfRef.current = false;
    }
  };

  const closeTooltip = () => {
    clearCloseTimer();
    pinnedRef.current = false;
    overContentRef.current = false;
    setOpen(false);
  };

  useEffect(() => {
    const onOtherOpen = () => {
      if (!openingSelfRef.current) {
        if (closeTimerRef.current !== undefined) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = undefined;
        }
        pinnedRef.current = false;
        overContentRef.current = false;
        setOpen(false);
      }
    };
    document.addEventListener(RADIX_TOOLTIP_OPEN, onOtherOpen);
    return () => {
      if (closeTimerRef.current !== undefined) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = undefined;
      }
      document.removeEventListener(RADIX_TOOLTIP_OPEN, onOtherOpen);
    };
  }, []);

  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        if (next) {
          clearCloseTimer();
          openingSelfRef.current = true;
          try {
            setOpen(true);
          } finally {
            openingSelfRef.current = false;
          }
        } else if (!pinnedRef.current) {
          clearCloseTimer();
          overContentRef.current = false;
          setOpen(false);
        }
      }}
    >
      <TooltipTrigger asChild>
        <IconBtn
          ref={triggerRef}
          bare
          size={inline ? "inline" : "compact"}
          className={inline ? "text-inherit" : undefined}
          label={label}
          tooltip={false}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") {
              overTriggerRef.current = true;
              clearCloseTimer();
            }
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== "touch") {
              overTriggerRef.current = false;
              scheduleHoverClose();
            }
          }}
          onPointerDown={() => {
            wasPinnedOnDownRef.current = pinnedRef.current;
          }}
          onClick={(event) => {
            event.preventDefault();
            const wasPinned = event.detail === 0 ? pinnedRef.current : wasPinnedOnDownRef.current;
            wasPinnedOnDownRef.current = false;
            if (wasPinned) closeTooltip();
            else openTooltip(true);
          }}
          onBlur={closeTooltip}
        >
          <Info aria-hidden />
        </IconBtn>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="center"
        onPointerEnter={() => {
          overContentRef.current = true;
          clearCloseTimer();
        }}
        onPointerLeave={() => {
          overContentRef.current = false;
          scheduleHoverClose();
        }}
        onEscapeKeyDown={(event) => {
          event.stopPropagation();
          closeTooltip();
        }}
        onPointerDownOutside={(event) => {
          if (triggerRef.current?.contains(event.target as Node)) {
            event.preventDefault();
            return;
          }
          closeTooltip();
        }}
      >
        {children}
      </TooltipContent>
    </Tooltip>
  );
}
