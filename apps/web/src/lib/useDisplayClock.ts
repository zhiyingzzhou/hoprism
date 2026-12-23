import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let now = Date.now();
let timer: number | undefined;
const snapshot = () => now;
const notifyAll = () => {
  now = Date.now();
  for (const notify of listeners) notify();
};
const startTimer = () => {
  if (timer !== undefined || (typeof document !== "undefined" && document.hidden)) return;
  timer = window.setInterval(notifyAll, 5_000);
};
const stopTimer = () => {
  if (timer === undefined) return;
  window.clearInterval(timer);
  timer = undefined;
};
const handleVisibility = () => {
  if (typeof document === "undefined") return;
  if (document.hidden) {
    stopTimer();
  } else {
    notifyAll();
    startTimer();
  }
};
function subscribe(listener: () => void) {
  const first = listeners.size === 0;
  listeners.add(listener);
  if (first) {
    now = Date.now();
    startTimer();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stopTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    }
  };
}
export function useDisplayClock() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
