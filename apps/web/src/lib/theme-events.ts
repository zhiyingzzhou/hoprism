const listeners = new Set<() => void>();

export function subscribeThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyThemeChange() {
  for (const listener of listeners) {
    listener();
  }
}
