import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "allow" });

const route = "/profiles";
const lazyPath = (release) => `/assets/fixture-lazy-${release}.js`;
const tag = (release) => `"fixture-shell-${release}"`;

function shell(release) {
  return `<!doctype html><meta charset="utf-8"><h1>Shell ${release}</h1>
    <button>Load route module</button><output></output>
    <script type="module">
      document.querySelector('button').onclick = async () => {
        const output = document.querySelector('output');
        try { output.value = (await import(${JSON.stringify(lazyPath(release))})).default; }
        catch { output.value = 'Missing route module'; }
        output.dataset.settled = 'true';
      };
    </script>`;
}

const testWithRelease = test.extend({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature requires object destructuring
  release: async ({}, use) => {
    const dist = resolve(
      process.env.HOPRISM_WEB_DIST ||
        fileURLToPath(new URL("../../apps/web/dist/", import.meta.url)),
    );
    const worker = await readFile(resolve(dist, "sw.js"), "utf8");
    const firstWorker = worker.replace(
      /const cacheName\s*=\s*["']hoprism-shell-[^"']+["']/,
      'const cacheName = "hoprism-shell-pwa-fixture-v1"',
    );
    expect(firstWorker, "the built worker has a versioned shell cache").not.toBe(worker);
    let release = "v1";
    let workerSource = firstWorker;
    const documents = [],
      modules = [],
      workerReads = [];
    const server = createServer(async (request, response) => {
      const pathname = new URL(request.url, "http://127.0.0.1").pathname;
      const send = (status, body, type = "text/plain", headers = {}) => {
        response.writeHead(status, {
          "Content-Type": type,
          "Cache-Control": "no-store",
          ...headers,
        });
        response.end(body);
      };
      if (pathname === "/fixture")
        return send(
          200,
          `<!doctype html><a href="${route}" target="_blank">Open profiles</a>`,
          "text/html",
        );
      if (pathname === "/sw.js") {
        workerReads.push(workerSource === firstWorker ? "v1" : "v2");
        return send(200, workerSource, "application/javascript");
      }
      if (
        pathname === "/" ||
        pathname === "/offline.html" ||
        pathname === route ||
        pathname === "/offline-profile"
      ) {
        const validator = request.headers["if-none-match"] ?? null;
        const status = validator === tag(release) ? 304 : 200;
        if (pathname === route) documents.push({ release, validator, status });
        return send(status, status === 304 ? undefined : shell(release), "text/html", {
          ETag: tag(release),
          "Cache-Control": release === "v1" ? "public, max-age=3600" : "no-cache",
        });
      }
      if (pathname === lazyPath("v1") || pathname === lazyPath("v2")) {
        const status = pathname === lazyPath(release) ? 200 : 404;
        modules.push({ pathname, status });
        return send(
          status,
          status === 200 ? `export default 'Route ${release}'` : "",
          "application/javascript",
        );
      }
      const file = resolve(dist, `.${pathname}`);
      if (!file.startsWith(`${dist}${sep}`)) return send(404, "");
      try {
        send(200, await readFile(file), "application/octet-stream", {
          "Cache-Control": "public, max-age=3600",
        });
      } catch {
        send(404, "");
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      await use({
        origin: `http://127.0.0.1:${server.address().port}`,
        documents,
        modules,
        workerReads,
        publish(updateWorker) {
          release = "v2";
          if (updateWorker) workerSource = worker;
        },
      });
    } finally {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
  },
});

async function openProfiles(page) {
  const url = new URL(route, page.url()).href;
  const [tab, navigation] = await Promise.all([
    page.waitForEvent("popup"),
    page
      .context()
      .waitForEvent(
        "response",
        (response) => response.url() === url && response.request().isNavigationRequest(),
      ),
    page.getByRole("link", { name: "Open profiles" }).click(),
  ]);
  expect(navigation.fromServiceWorker()).toBe(true);
  await tab.waitForLoadState("domcontentloaded");
  return tab;
}

for (const updateWorker of [false, true]) {
  testWithRelease(
    `first navigation after release revalidates the shell (${updateWorker ? "activated replacement" : "unchanged worker script"})`,
    async ({ page, context, release }) => {
      await page.goto(`${release.origin}/fixture`);
      await page.evaluate(() =>
        navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }),
      );
      const cacheKeys = () => page.evaluate(() => caches.keys());
      await expect
        .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
        .toBe("activated");
      const previousKeys = await cacheKeys();
      expect(previousKeys).toEqual(["hoprism-shell-pwa-fixture-v1"]);
      const previousController = await page.evaluateHandle(
        () => navigator.serviceWorker.controller,
      );
      const first = await openProfiles(page);
      await expect(first.getByRole("heading")).toHaveText("Shell v1");
      await first.getByRole("button", { name: "Load route module" }).click();
      await expect(first.locator("output")).toHaveText("Route v1");
      await first.close();

      const cached = await page.evaluate(async (path) => {
        const response = await fetch(path, { cache: "only-if-cached", mode: "same-origin" });
        return {
          status: response.status,
          hasV1: (await response.text()).includes("<h1>Shell v1</h1>"),
        };
      }, route);
      expect(cached, "the previous HTML remains fresh in HTTP cache").toEqual({
        status: 200,
        hasV1: true,
      });
      expect(release.documents).toEqual([{ release: "v1", validator: null, status: 200 }]);

      release.publish(updateWorker);
      if (updateWorker) {
        await page.evaluate(async () => {
          const registration = await navigator.serviceWorker.ready;
          await registration.update();
        });
        expect(release.workerReads, "the server delivered the new worker script").toContain("v2");
      }
      const controllerState = () =>
        page.evaluate(async (previous) => {
          const registration = await navigator.serviceWorker.getRegistration();
          const controller = navigator.serviceWorker.controller;
          return {
            state: controller?.state,
            retained: controller === previous,
            waiting: registration?.waiting?.state ?? null,
          };
        }, previousController);
      const expectedState = {
        state: "activated",
        retained: !updateWorker,
        waiting: null,
      };
      await expect.poll(controllerState).toEqual(expectedState);
      if (updateWorker) {
        expect(await cacheKeys()).toHaveLength(1);
        expect(await cacheKeys()).not.toContain(previousKeys[0]);
      }

      const destination = await openProfiles(page);
      await destination.getByRole("button", { name: "Load route module" }).click();
      const output = destination.locator("output");
      await expect(output).toHaveAttribute("data-settled", "true");
      const online = {
        shell: await destination.getByRole("heading").textContent(),
        module: await output.textContent(),
        documentRequests: release.documents.slice(1),
        moduleRequests: release.modules,
      };

      expect(await controllerState()).toEqual(expectedState);
      if (updateWorker) {
        await destination.close();
        await page.close();
      }
      await context.setOffline(true);
      const reopened = updateWorker ? await context.newPage() : destination;
      const offline = await reopened.goto(`${release.origin}/offline-profile`);
      expect(offline?.ok()).toBe(true);
      expect(offline?.fromServiceWorker()).toBe(true);
      await expect(reopened.getByRole("heading")).toHaveText(`Shell ${updateWorker ? "v2" : "v1"}`);
      const offlineKeys = await reopened.evaluate(() => caches.keys());
      expect(offlineKeys).toHaveLength(1);
      if (updateWorker) expect(offlineKeys).not.toContain(previousKeys[0]);
      else expect(offlineKeys).toEqual(previousKeys);

      expect(
        online,
        "one ordinary navigation must validate stale HTML and load the current dynamic module",
      ).toEqual({
        shell: "Shell v2",
        module: "Route v2",
        documentRequests: [{ release: "v2", validator: tag("v1"), status: 200 }],
        moduleRequests: [
          { pathname: lazyPath("v1"), status: 200 },
          { pathname: lazyPath("v2"), status: 200 },
        ],
      });
    },
  );
}
