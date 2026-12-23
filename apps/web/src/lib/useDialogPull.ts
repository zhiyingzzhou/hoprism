import { useEffect, useRef, useState } from "react";

const mobile = "(max-width: 767.98px) and (pointer: coarse)";
const controls =
  "button,a,input,textarea,select,label,summary,canvas,[contenteditable=true],[role=button],[role=combobox],[role=slider],[aria-roledescription=sortable],[data-slot=scroll-area-scrollbar],.monaco-editor";

function canStart(target: EventTarget | null, dialog: HTMLElement) {
  if (
    !(target instanceof Element) ||
    target.closest(controls) ||
    target.closest("[role=dialog]") !== dialog ||
    dialog.querySelector("[data-editing-draft]") ||
    window.getSelection()?.isCollapsed === false
  )
    return false;
  for (let element: Element | null = target; element; element = element.parentElement) {
    if (element.scrollTop > 1 && /auto|scroll/.test(getComputedStyle(element).overflowY))
      return false;
    if (element === dialog) break;
  }
  return true;
}

export function useDialogPull(close: () => void) {
  const [dialog, attach] = useState<HTMLElement | null>(null);
  const onClose = useRef(close);
  useEffect(() => {
    onClose.current = close;
  }, [close]);
  useEffect(() => {
    if (!dialog) return;
    let start: { x: number; y: number; id: number; time: number } | undefined;
    let moving = false,
      distance = 0,
      settle: Animation | undefined;
    const reset = () => {
      start = undefined;
      if (moving) dialog.style.removeProperty("transform");
      moving = false;
      distance = 0;
    };
    const cancel = () => {
      if (moving && distance && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        settle = dialog.animate(
          [{ transform: `translateY(${distance}px)` }, { transform: "translateY(0)" }],
          { duration: 250, easing: "ease-out" },
        );
      }
      reset();
    };
    const begin = (event: TouchEvent) => {
      settle?.cancel();
      reset();
      const touch = event.touches[0];
      if (
        !touch ||
        event.touches.length !== 1 ||
        !matchMedia(mobile).matches ||
        !canStart(event.target, dialog)
      )
        return;
      start = {
        x: touch.clientX,
        y: touch.clientY,
        id: touch.identifier,
        time: performance.now(),
      };
    };
    const move = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      if (
        !touch ||
        !event.cancelable ||
        event.touches.length !== 1 ||
        touch.identifier !== start.id
      ) {
        cancel();
        return;
      }
      const horizontal = Math.abs(touch.clientX - start.x),
        vertical = touch.clientY - start.y;
      if (!moving) {
        if (Math.max(horizontal, Math.abs(vertical)) < 10) return;
        if (vertical < 0 || horizontal >= Math.abs(vertical) * 1.2) {
          reset();
          return;
        }
        if (vertical < horizontal * 1.2) return;
        moving = true;
      }
      event.preventDefault();
      distance = Math.max(0, vertical);
      dialog.style.transform = `translateY(${distance}px)`;
    };
    const end = (event: TouchEvent) => {
      if (!start || !moving) {
        reset();
        return;
      }
      const touch = event.changedTouches[0];
      if (!touch || touch.identifier !== start.id || event.touches.length) {
        cancel();
        return;
      }
      distance = Math.max(0, touch.clientY - start.y);
      const threshold = Math.min(120, Math.max(72, dialog.offsetHeight * 0.2));
      if (
        distance >= threshold ||
        (distance >= 48 && distance / Math.max(1, performance.now() - start.time) >= 0.5)
      ) {
        reset();
        onClose.current();
      } else cancel();
    };
    dialog.addEventListener("touchstart", begin, { passive: true });
    dialog.addEventListener("touchmove", move, { passive: false });
    dialog.addEventListener("touchend", end);
    dialog.addEventListener("touchcancel", cancel);
    return () => {
      dialog.removeEventListener("touchstart", begin);
      dialog.removeEventListener("touchmove", move);
      dialog.removeEventListener("touchend", end);
      dialog.removeEventListener("touchcancel", cancel);
      settle?.cancel();
      reset();
    };
  }, [dialog]);
  return attach;
}
