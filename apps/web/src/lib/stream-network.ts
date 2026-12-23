const reconnect = new Set<() => void>();
export const reconnectOptions = { maxReconnectionDelay: 8000, minReconnectionDelay: 800 };
export function reconnectStreams() {
  if (navigator.onLine === false) return;
  for (const resume of reconnect) resume();
}
export function observeStreamNetwork(suspend: () => void, resume: () => void) {
  window.addEventListener("offline", suspend);
  reconnect.add(resume);
  if (reconnect.size === 1) {
    window.addEventListener("online", reconnectStreams);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) reconnectStreams();
    });
  }
}
export function dispatchStream<T>(listeners: Set<T>, deliver: (listener: T) => void) {
  for (const listener of listeners) {
    try {
      deliver(listener);
    } catch (error) {
      console.error(error);
    }
  }
}
