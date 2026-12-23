import { evidence, expect, openPage, test } from "./fixture.mjs";
import { reconnectPwa } from "./pwa-network.mjs";

test.use({ serviceWorkers: "allow" });

test("PWA manifest, install icons, offline shell and no private API responses in Cache Storage", async ({
  page,
  context,
  lab,
}, info) => {
  expect(
    (
      await page.request.put(`${lab.origin}/api/settings`, {
        data: { skin: "flow", theme: "dark" },
      })
    ).ok(),
  ).toBe(true);
  await page.emulateMedia({ colorScheme: "light" });
  await openPage(page, lab, "/profiles");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  const resources = await page.evaluate(async () => {
    const manifestPath = document.querySelector("link[rel=manifest]").getAttribute("href");
    const manifest = await (await fetch(manifestPath)).json();
    const icons = await Promise.all(
      manifest.icons.map(async (icon) => {
        const response = await fetch(icon.src),
          blob = await response.blob();
        if (blob.type === "image/svg+xml") {
          const url = URL.createObjectURL(blob);
          try {
            const img = new Image();
            img.src = url;
            await img.decode();
            return [img.naturalWidth, img.naturalHeight, response.status];
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        const bitmap = await createImageBitmap(blob);
        return [bitmap.width, bitmap.height, response.status];
      }),
    );
    await fetch("/api/backends");
    await fetch("/api/settings");
    await fetch("/api/backends/primary/profiles");
    const names = await caches.keys();
    const shell = new DOMParser().parseFromString(await (await fetch("/")).text(), "text/html");
    const assets = [
      ...shell.querySelectorAll("script[src],link[rel=stylesheet],link[rel=modulepreload]"),
    ].map(
      (element) =>
        new URL(element.getAttribute("src") || element.getAttribute("href"), location.origin)
          .pathname,
    );
    const paths = (
      await Promise.all(
        names.map(async (name) =>
          (await (await caches.open(name)).keys()).map((req) => new URL(req.url).pathname),
        ),
      )
    ).flat();
    const loaded = performance
      .getEntriesByType("resource")
      .map((entry) => new URL(entry.name).pathname);
    const deferred =
      /\/(?:ConfigCode-|editor\.worker-|RouteAtlas-|world-land-|NetworkInsights-|TrafficChart-)/;
    const eagerHeavyAssets = [
      ...new Set([...paths, ...loaded].filter((path) => deferred.test(path))),
    ];
    const brand = {
      manifestPath,
      favicon: document.querySelector("link[rel=icon]").getAttribute("href"),
      touchIcon: document.querySelector("link[rel=apple-touch-icon]").getAttribute("href"),
      shellLogo: shell.querySelector(".logo-mark").getAttribute("src"),
      pageLogo: document.querySelector(".logo-mark").getAttribute("src"),
    };
    return { brand, manifest, icons, paths, assets, eagerHeavyAssets };
  });
  expect(resources.manifest).toMatchObject({
    name: "Hoprism",
    short_name: "Hoprism",
    display: "standalone",
  });
  expect(resources.icons).toEqual([
    [512, 512, 200],
    [192, 192, 200],
    [512, 512, 200],
    [512, 512, 200],
  ]);
  const { brand, manifest } = resources;
  expect(brand.pageLogo).toBe(brand.shellLogo);
  expect(brand.favicon).toBe(brand.pageLogo);
  expect(brand.touchIcon).toMatch(/^\/assets\/hoprism-[a-f0-9]{16}\/apple-touch-icon\.png$/);
  const brandPaths = [
    brand.pageLogo,
    brand.touchIcon,
    brand.manifestPath,
    ...manifest.icons.map((icon) => icon.src),
  ];
  for (const path of brandPaths) {
    expect(path).toMatch(/^\/assets\/hoprism-[a-f0-9]{16}\//);
    expect(resources.paths).toContain(path);
  }
  expect(resources.paths).not.toContain("/");
  expect(resources.paths).toContain("/offline.html");
  expect(resources.paths.some((path) => path.startsWith("/menu/"))).toBe(true);
  expect(resources.paths.some((path) => path.startsWith("/assets/"))).toBe(true);
  expect(resources.paths).toEqual(expect.arrayContaining(resources.assets));
  expect(resources.paths.some((path) => path.startsWith("/api/"))).toBe(false);
  expect(resources.eagerHeavyAssets).toEqual([]);
  const chrome = "#0b0d11";
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", chrome);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("hoprism.shellTheme")))
    .toBe("dark");
  await context.setOffline(true);
  const response = await page.goto(`${lab.origin}/settings`);
  expect(response.ok()).toBe(true);
  expect(response.fromServiceWorker()).toBe(true);
  await expect(page.locator("html")).toHaveAttribute("data-skin", "flow");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", chrome);
  const reconnect = page.getByRole("button", { name: "重新连接", exact: true });
  await expect(reconnect).toBeVisible();
  const offlineDocument = await page.evaluateHandle(() => document);
  await reconnectPwa(page);
  await expect(reconnect).toBeHidden();
  await expect(page.getByLabel("主题模式")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/settings");
  expect(await page.evaluate((original) => document === original, offlineDocument)).toBe(true);
  await evidence(info, "pwa", {
    display: "standalone",
    iconDimensions: resources.icons.map((icon) => icon[0]),
    serviceWorkerDeliveredOfflineShell: true,
    offlineAfterFirstVisit: true,
    precachedEntrypointAssets: resources.assets.length,
    heavyAssetsOnFirstProfileVisit: resources.eagerHeavyAssets.length,
    displayedConnectionErrorWhileOffline: true,
    apiAbsentFromCache: true,
    recoveredOnline: true,
    cacheEntries: resources.paths.length,
  });
});
