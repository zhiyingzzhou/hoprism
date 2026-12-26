import { mkdtemp, readFile, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { evidence, expect, projectDir, test } from "./fixture.mjs";
import { reconnectPwa } from "./pwa-network.mjs";

const alternate = process.env.HOPRISM_ALTERNATE_WEB_DIST;
const current = resolve(process.env.HOPRISM_WEB_DIST || join(projectDir, "apps/web/dist"));
const scenario =
  "an installed panel opens subscriptions and reopens offline across a deployment and rollback";
const roundTrips = Number(process.env.HOPRISM_PWA_ROUND_TRIPS ?? 1);

if (!alternate && process.env.GITHUB_ACTIONS === "true") {
  throw new Error(
    "PWA deployment setup requires HOPRISM_ALTERNATE_WEB_DIST in GitHub Actions. Build the current source with a second asset directory.",
  );
}
if (!Number.isSafeInteger(roundTrips) || roundTrips < 1) {
  throw new Error("HOPRISM_PWA_ROUND_TRIPS must be a positive integer.");
}

if (alternate) {
  const deployment = test.extend({
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature requires object destructuring
    webDirectory: async ({}, use) => {
      const directory = await mkdtemp(join(tmpdir(), "hoprism-deployment-"));
      try {
        const site = join(directory, "site");
        await symlink(resolve(alternate), site, "dir");
        await use(site);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  });
  deployment.use({ realEngine: true, serviceWorkers: "allow" });

  deployment(scenario, async ({ lab, webDirectory, page, context, browserName }, info) => {
    const singleRoundTimeout = info.timeout;
    deployment.setTimeout(singleRoundTimeout * roundTrips);
    const route = `${lab.origin}/profile`;
    const oldResponse = await page.goto(route);
    expect(oldResponse.headers()["cache-control"]).toBe("no-cache, private");
    const vary = (await oldResponse.headerValues("vary")).flatMap((value) =>
      value.toLowerCase().split(/,\s*/),
    );
    expect(vary).toEqual(expect.arrayContaining(["cookie", "accept-language"]));
    const input = { name: "订阅文件链接" };
    await expect(page.getByRole("textbox", input)).toBeVisible();
    const entry = (tab) => tab.locator('script[type="module"][src]').first().getAttribute("src");
    const scriptDigest = (tab, path) =>
      tab.evaluate(async (url) => {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(`Failed to load ${url}: ${response.status}`);
        const digest = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
        return Array.from(new Uint8Array(digest));
      }, path);

    const dataIdentity = async (preferredId) => {
      const response = await context.request.get(`${lab.origin}/api/backends`);
      expect(
        response.ok(),
        "Read the current panel and backend binding before or after switching builds",
      ).toBe(true);
      const generation = response.headers()["x-hoprism-generation"];
      expect(
        Boolean(generation?.trim()),
        "The panel must return a nonempty X-Hoprism-Generation",
      ).toBe(true);
      const backends = await response.json();
      const backend = backends.find((item) => item.id === preferredId) ?? backends[0];
      expect(
        Boolean(backend?.id?.trim() && backend.sourceVersion?.trim()),
        "The selected backend must have an ID and source version",
      ).toBe(true);
      return { generation, id: backend.id, sourceVersion: backend.sourceVersion };
    };

    const verifyRelease = async (previousTab, webBuild) => {
      await expect
        .poll(() => previousTab.evaluate(() => navigator.serviceWorker.controller?.state))
        .toBe("activated");
      const oldController = await previousTab.evaluateHandle(
        () => navigator.serviceWorker.controller,
      );
      const oldCaches = await previousTab.evaluate(() => caches.keys());
      const oldEntry = await entry(previousTab);
      const oldDigest = await scriptDigest(previousTab, oldEntry);
      const newHTML = await readFile(join(webBuild, "index.html"), "utf8");
      expect(
        newHTML,
        "the two builds must reference different application entry URLs",
      ).not.toContain(oldEntry);
      const preferredId = await previousTab.evaluate(() => localStorage.getItem("hoprism.backend"));
      const before = await dataIdentity(preferredId);
      await symlink(webBuild, `${webDirectory}.next`, "dir");
      await rename(`${webDirectory}.next`, webDirectory);
      await lab.restartApi();
      const after = await dataIdentity(preferredId);
      expect(
        after.generation === before.generation,
        "Deploy and rollback must preserve the panel installation generation",
      ).toBe(true);
      expect(
        after.id === before.id && after.sourceVersion === before.sourceVersion,
        "Deploy and rollback must preserve the selected backend binding",
      ).toBe(true);
      const served = await context.request.get(route);
      const servedHTML = await served.text();
      expect(servedHTML.match(/<head>[\s\S]*?<\/head>/)?.[0]).toBe(
        newHTML.match(/<head>[\s\S]*?<\/head>/)?.[0],
      );
      expect(servedHTML).toContain('data-boot-surface="workspace"');

      // Keep the update installing through the second tab's initial requests. Chromium 159
      // can restart the outgoing worker if a request arrives as it stops (crbug.com/565375480).
      const release = Promise.withResolvers();
      const offlineShell = `${lab.origin}/offline.html`;
      const hold = async (request) => {
        await release.promise;
        await request.fallback();
      };
      if (browserName === "chromium") await context.route(offlineShell, hold);
      let next, navigation;
      try {
        await previousTab.evaluate(async () => (await navigator.serviceWorker.ready).update());
        next = await context.newPage();
        navigation = await next.goto(route);
        expect(navigation.fromServiceWorker()).toBe(true);
        // Firefox's protocol tries to decompress a worker's decoded gzip body twice.
        if (browserName === "firefox" && navigation.headers()["content-encoding"] === "gzip") {
          expect(served.headers().etag).toBeTruthy();
          expect(navigation.headers().etag).toBe(served.headers().etag);
          expect(servedHTML).toContain(`src="${await entry(next)}"`);
        } else {
          expect(await navigation.text()).toBe(servedHTML);
        }
        await expect(next.getByRole("textbox", input)).toBeVisible();
        await expect(previousTab.getByRole("textbox", input)).toBeVisible();
        if (browserName === "chromium") {
          const state = await previousTab.evaluate(
            async () => (await navigator.serviceWorker.ready).installing?.state,
          );
          expect(state).toBe("installing");
        }
      } finally {
        release.resolve();
        if (browserName === "chromium") await context.unroute(offlineShell, hold);
      }
      const newEntry = await entry(next);
      expect(newEntry).not.toBe(oldEntry);
      await expect
        .poll(() =>
          previousTab.evaluate(async (controller) => {
            const registration = await navigator.serviceWorker.ready;
            return {
              installing: registration.installing?.state ?? null,
              waiting: registration.waiting?.state ?? null,
              active: registration.active?.state,
              replaced: navigator.serviceWorker.controller !== controller,
            };
          }, oldController),
        )
        .toEqual({ installing: null, waiting: null, active: "activated", replaced: true });
      await next.close();

      // Stop the origin to prove cache delivery before emulating offline navigation.
      // Firefox can block page fetches before they reach the worker in offline mode.
      await lab.stopApi();
      expect(await scriptDigest(previousTab, oldEntry)).toEqual(oldDigest);
      // Apply WebKit's offline emulation while it still has an active page.
      await context.setOffline(true);
      await previousTab.close();
      const reopened = await context.newPage();
      expect(await reopened.evaluate(() => navigator.onLine)).toBe(false);
      const offline = await reopened.goto(route);
      expect(offline.fromServiceWorker()).toBe(true);
      const offlineHTML =
        browserName === "firefox" && offline.headers()["content-encoding"] === "gzip"
          ? await reopened.evaluate(async () => (await caches.match("/offline.html")).text())
          : await offline.text();
      expect(offlineHTML).toBe(await readFile(join(webBuild, "offline.html"), "utf8"));
      const newCaches = await reopened.evaluate(() => caches.keys());
      expect(oldCaches).toHaveLength(1);
      expect(newCaches).toHaveLength(1);
      expect(newCaches).not.toContain(oldCaches[0]);
      const reconnect = reopened.getByRole("button", { name: "重新连接", exact: true });
      await expect(reconnect).toBeVisible();
      await lab.restartApi();
      await reconnectPwa(reopened);
      await expect(reconnect).toBeHidden();
      await expect(reopened.getByRole("textbox", input)).toBeVisible();
      return {
        reopened,
        receipt: {
          oldEntry,
          newEntry,
          oldCaches,
          newCaches,
          previousTabActivatedUpdate: true,
          previousEntryAvailableOffline: true,
          dataIdentityPreserved: true,
          navigationCacheControl: navigation.headers()["cache-control"],
          firstOnlineNavigationMatchedNewBuild: true,
          offlineReopenMatchedNewBuild: true,
          subscriptionFormRecovered: true,
        },
      };
    };

    let lastTab = page;
    for (let round = 1; round <= roundTrips; round++) {
      lastTab = await deployment.step(
        `Round trip ${round}`,
        async () => {
          const upgraded = await deployment.step("Switch to the candidate build", () =>
            verifyRelease(lastTab, current),
          );
          const reverted = await deployment.step("Roll back on the same origin", () =>
            verifyRelease(upgraded.reopened, resolve(alternate)),
          );
          expect(reverted.receipt.newEntry).toBe(upgraded.receipt.oldEntry);
          expect(reverted.receipt.newCaches).toEqual(upgraded.receipt.oldCaches);
          await evidence(info, "pwa-deployment", {
            round,
            ...upgraded.receipt,
            rollback: reverted.receipt,
          });
          return reverted.reopened;
        },
        { timeout: singleRoundTimeout },
      );
    }
  });
} else {
  test.skip(true, "Set HOPRISM_ALTERNATE_WEB_DIST to run the two-build PWA deployment test.");
  test(scenario, () => {});
}
