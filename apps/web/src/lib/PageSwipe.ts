import { useDrag } from "@use-gesture/react";
import { type RefObject, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

function gestureConflict(target: EventTarget | null, root: HTMLElement) {
  if (
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
    ) ||
    window.getSelection()?.isCollapsed === false
  )
    return true;
  if (document.activeElement?.matches("input:not([type=checkbox]),textarea,[contenteditable=true]"))
    return true;
  for (
    let element = target instanceof Element ? target : null;
    element && element !== root;
    element = element.parentElement
  ) {
    if (
      element.matches(
        "input,textarea,button,a,canvas,[role=slider],[role=combobox],[contenteditable=true],[aria-roledescription=sortable],[data-page-swipe-ignore],.monaco-editor",
      )
    )
      return true;
    if (
      element.scrollWidth > element.clientWidth + 1 &&
      /auto|scroll/.test(getComputedStyle(element).overflowX)
    )
      return true;
  }
  return false;
}

export default function PageSwipe({
  root,
  paths,
  connectionTabs,
}: {
  root: RefObject<HTMLElement | null>;
  paths: string[];
  connectionTabs: boolean;
}) {
  const blocked = useRef(false);
  const location = useLocation(),
    navigate = useNavigate();
  useDrag(
    ({
      first,
      last,
      canceled,
      event,
      xy: [endX, endY],
      initial: [startX, startY],
      velocity: [speed],
      touches,
    }) => {
      if (!root.current) return;
      if (first) blocked.current = gestureConflict(event.target, root.current);
      if (touches > 1) blocked.current = true;
      const horizontal = endX - startX,
        vertical = endY - startY;
      if (
        !last ||
        blocked.current ||
        canceled ||
        Math.abs(horizontal) < Math.max(28, 1.2 * Math.abs(vertical))
      )
        return;
      if (Math.abs(horizontal) < root.current.clientWidth * 0.35 && speed < 0.4) return;
      let destination: string | undefined;
      const params = new URLSearchParams(location.search);
      if (location.pathname === "/settings" && params.has("tab")) {
        if (horizontal > 0) destination = "/settings";
      } else {
        const order = connectionTabs
          ? paths.flatMap((path) =>
              path === "/connections" ? [path, `${path}?view=closed`] : [path],
            )
          : paths;
        const current =
          location.pathname +
          (connectionTabs && location.pathname === "/connections" && params.get("view") === "closed"
            ? "?view=closed"
            : "");
        const index = order.indexOf(current);
        if (index >= 0)
          destination = order[(index + (horizontal < 0 ? 1 : -1) + order.length) % order.length];
        if (location.pathname === "/connections" && destination?.startsWith("/connections")) {
          if (destination.endsWith("closed")) params.set("view", "closed");
          else params.delete("view");
          destination = location.pathname + (params.size ? `?${params}` : "");
        }
      }
      if (destination) {
        navigate(destination);
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
          root.current.animate(
            [
              {
                transform: `translateX(${horizontal < 0 ? 12 : -12}%)`,
                opacity: 0.7,
              },
              { transform: "none", opacity: 1 },
            ],
            { duration: 180, easing: "ease-out" },
          );
      }
    },
    {
      target: root,
      pointer: { touch: true, keys: false },
      axis: "x",
      threshold: 10,
      eventOptions: { passive: true },
    },
  );
  return null;
}
