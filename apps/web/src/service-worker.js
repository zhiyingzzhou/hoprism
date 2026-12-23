const cacheName = "hoprism-shell-__HOPRISM_ENTRY__";
const shellFiles = __HOPRISM_SHELL_FILES__;
const assetsPath = __HOPRISM_ASSETS__;
const protectedPaths = new Set(shellFiles);
const runtimeLimit = 90;
const previousLimit = protectedPaths.size + runtimeLimit;
const previousSearch = "?previous";

function isChunk(url) {
  return (
    url.origin === self.location.origin && !url.search && /-[\w-]{8,}\.(js|css)$/.test(url.pathname)
  );
}
async function previousCaches() {
  const keys = await caches.keys();
  return keys.filter((key) => key.startsWith("hoprism-shell-") && key !== cacheName);
}

async function migrateChunks(previous, current, existing) {
  const oldCache = await caches.open(previous);
  const chunks = (await oldCache.keys()).filter((request) => {
    const url = new URL(request.url);
    return isChunk(url) && !protectedPaths.has(url.pathname);
  });
  for (const request of chunks.slice(-previousLimit)) {
    const key = request.url + previousSearch;
    if (existing?.has(key)) continue;
    const response = await oldCache.match(request, { ignoreVary: true });
    // The next release only inherits this release's own chunks.
    if (response) await current.put(key, response);
  }
}
let trimming;
let trimAgain;

async function trim(cache) {
  do {
    trimAgain = false;
    const keys = await cache.keys();
    const previous = [];
    const runtime = [];
    for (const key of keys) {
      const url = new URL(key.url);
      if (url.search === previousSearch) previous.push(key);
      else if (!protectedPaths.has(url.pathname)) runtime.push(key);
    }
    const expired = [...previous.slice(0, -previousLimit), ...runtime.slice(0, -runtimeLimit)];
    await Promise.all(expired.map((key) => cache.delete(key)));
  } while (trimAgain);
}

function isCacheableResponse(response, allowHtml = false) {
  if (!response.ok || response.redirected) return false;
  if (/private|no-store/i.test(response.headers.get("Cache-Control") ?? "")) return false;
  if (!allowHtml && /\btext\/html\b/i.test(response.headers.get("Content-Type") ?? ""))
    return false;
  return true;
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      const batchSize = 8;
      for (let i = 0; i < shellFiles.length; i += batchSize) {
        await Promise.all(
          shellFiles.slice(i, i + batchSize).map(async (path) => {
            const req = new Request(path, {
              credentials: "omit",
              cache: path.startsWith(assetsPath) ? "default" : "reload",
            });
            const response = await fetch(req);
            if (!isCacheableResponse(response, path === "/offline.html"))
              throw new Error(`Uncacheable shell resource ${path}`);
            await cache.put(req, response);
          }),
        );
      }
      // Prepare both generations before taking over. A full cache must not
      // prevent installation once the new offline shell is complete.
      for (const key of await previousCaches()) {
        await migrateChunks(key, cache).catch(() => {});
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const current = await caches.open(cacheName);
      const existing = new Set((await current.keys()).map((request) => request.url));
      for (const key of await previousCaches()) {
        // A page may have loaded another route while installation was in progress.
        await migrateChunks(key, current, existing).catch(() => {});
        await caches.delete(key);
      }
      await trim(current);
      await self.clients.claim();
    })(),
  );
});

// Keep an overlapping navigation and its initial module requests on one worker.
// Only extend the event lifetime. The document response can stream immediately.
let lastShellRequest = 0;
async function finishNavigation() {
  const deadline = performance.now() + 4000;
  while (true) {
    const remaining = Math.min(deadline, lastShellRequest + 400) - performance.now();
    if (remaining <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname === "/metrics" ||
    url.pathname.startsWith("/api")
  )
    return;
  if (
    request.mode === "navigate" ||
    request.destination === "script" ||
    request.destination === "style"
  )
    lastShellRequest = performance.now();
  if (request.mode === "navigate") {
    if (self.registration.installing) event.waitUntil(finishNavigation());
    event.respondWith(
      fetch(request, { cache: "no-cache" }).catch(
        async () =>
          (await (await caches.open(cacheName)).match("/offline.html")) || Response.error(),
      ),
    );
    return;
  }
  if (!url.pathname.startsWith(assetsPath) && !protectedPaths.has(url.pathname) && !isChunk(url))
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName).catch(() => undefined);
      const cached = await cache
        ?.match(request, {
          ignoreSearch: isChunk(url),
          ignoreVary: url.pathname.startsWith(assetsPath) || isChunk(url),
        })
        .catch(() => undefined);
      if (cached) return cached;
      const response = await fetch(request);
      if (
        cache &&
        isCacheableResponse(response, false) &&
        url.pathname.startsWith(assetsPath) &&
        !url.search
      ) {
        const copy = response.clone();
        event.waitUntil(
          (async () => {
            try {
              await cache.put(request, copy);
              trimAgain = true;
              trimming ??= trim(cache).finally(() => {
                trimming = undefined;
              });
              await trimming;
            } catch {}
          })(),
        );
      }
      return response;
    })(),
  );
});
