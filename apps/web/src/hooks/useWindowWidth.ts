import { useSyncExternalStore } from "react";

let currentWidth = 0;
let raf = 0;
const listeners = new Set<() => void>();

function readWidth() {
  return typeof document === "undefined" ? 0 : document.body.clientWidth;
}

function handleResize() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const next = readWidth();
    if (next !== currentWidth) {
      currentWidth = next;
      for (const listener of listeners) listener();
    }
  });
}

function subscribe(listener: () => void) {
  if (listeners.size === 0 && typeof window !== "undefined") {
    currentWidth = readWidth();
    window.addEventListener("resize", handleResize);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      window.removeEventListener("resize", handleResize);
    }
  };
}

function getSnapshot() {
  if (currentWidth === 0) currentWidth = readWidth();
  return currentWidth;
}

function getServerSnapshot() {
  return 0;
}

export const useWindowWidth = () => {
  const width = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { width };
};
