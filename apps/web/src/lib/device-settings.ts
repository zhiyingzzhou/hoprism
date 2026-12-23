import { useCallback, useEffect, useRef, useState } from "react";
import { tr } from "../i18n/messages.ts";

export function readDeviceValue(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeDeviceValue(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function readDeviceSetting(key: string): unknown {
  try {
    return JSON.parse(readDeviceValue(key) ?? "null");
  } catch {
    return null;
  }
}
export function useDeviceSetting<T extends object>(
  key: string,
  load: () => T,
  report: (message: string) => void,
) {
  const [state, setState] = useState(load);
  const latest = useRef(state);
  const loadRef = useRef(load);
  loadRef.current = load;
  const activeKey = useRef(key);

  useEffect(() => {
    if (activeKey.current !== key) {
      activeKey.current = key;
      const next = loadRef.current();
      latest.current = next;
      setState(next);
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        const next = loadRef.current();
        latest.current = next;
        setState(next);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  const change = useCallback(
    (edits: Partial<T>) => {
      const next = { ...latest.current, ...edits };
      latest.current = next;
      setState(next);
      if (!writeDeviceValue(key, JSON.stringify(next))) {
        report(tr("app.device.saveDenied"));
      }
    },
    [key, report],
  );
  return [state, change] as const;
}
