// Release a waiting worker when rolling back to a build that needs a client message.
function activate(worker: ServiceWorker) {
  if (worker.state === "installed") worker.postMessage({ type: "SKIP_WAITING" });
}

function observeUpdates(registration: ServiceWorkerRegistration) {
  const watch = () => {
    const worker = registration.installing ?? registration.waiting;
    if (!worker) return;
    if (worker.state === "installing") {
      worker.addEventListener("statechange", () => activate(worker), { once: true });
    }
    activate(worker);
  };
  registration.addEventListener("updatefound", watch);
  watch();
}

let workerRegistered = false;

export function registerWorker() {
  if (workerRegistered) return;
  workerRegistered = true;
  const workers = navigator.serviceWorker;
  // A previously installed shell can start while its origin is unreachable.
  // Observe that registration immediately and check again after reconnecting.
  void workers
    .getRegistration()
    .then(async (existing) => {
      const registration =
        existing ?? (await workers.register("/sw.js", { updateViaCache: "none" }));
      observeUpdates(registration);
      const update = () =>
        void registration
          .update()
          .catch((error) => console.error("Service worker update failed", error));
      window.addEventListener("online", update);
      if (existing && navigator.onLine) update();
    })
    .catch((error) => console.error("Service worker registration failed", error));
}

export async function refreshServiceWorker(signal: AbortSignal) {
  if (!("serviceWorker" in navigator) || signal.aborted) return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration || signal.aborted) return;
  await registration.update();
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker || signal.aborted) return;
  await new Promise<void>((resolve) => {
    function finish() {
      signal.removeEventListener("abort", finish);
      worker?.removeEventListener("statechange", check);
      resolve();
    }
    function check() {
      if (!worker || worker.state === "activated" || worker.state === "redundant") finish();
      else activate(worker);
    }
    signal.addEventListener("abort", finish, { once: true });
    worker.addEventListener("statechange", check);
    check();
  });
}
