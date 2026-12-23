import { useSyncExternalStore } from "react";
import type { NoticeLevel } from "@/lib/queries/context";

export type ToastMessage = { message: string; level: NoticeLevel };

let currentToast: ToastMessage | null = null;
let dismissTimer: number | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function dismissNotice() {
  if (dismissTimer !== undefined) {
    window.clearTimeout(dismissTimer);
    dismissTimer = undefined;
  }
  if (!currentToast) return;
  currentToast = null;
  emit();
}

export function showNotice(message: string, level: NoticeLevel = "success") {
  if (dismissTimer !== undefined) {
    window.clearTimeout(dismissTimer);
    dismissTimer = undefined;
  }
  currentToast = message ? { message, level } : null;
  if (currentToast) {
    dismissTimer = window.setTimeout(dismissNotice, 4500);
  }
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return currentToast;
}

export function useToast() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
