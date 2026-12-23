import { evidence, expect, openPage, test } from "./fixture.mjs";

test("a missing page asset leaves navigation usable and reload restores the original route", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/proxies");
  const options = page.getByRole("button", { name: "显示选项", exact: true });
  await expect(options).toBeVisible();
  const counts = { documents: 0, failedRequests: 0 };
  const missingAssets = new Set();
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) counts.documents++;
  });
  await page.route(/\/assets\/Logs-[^/]+\.js$/, (route) => {
    counts.failedRequests++;
    missingAssets.add(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404, body: "" });
  });
  const go = async (name) => {
    const menu = page.getByRole("button", { name: "打开导航" });
    if (await menu.isVisible()) await menu.click();
    await page
      .getByRole("navigation", { name: "主导航" })
      .getByRole("link", { name, exact: true })
      .click();
  };
  await go("日志");
  const reload = page.getByRole("button", { name: "重新载入页面" });
  await expect(reload).toBeVisible();
  const firstVisitAttempts = counts.failedRequests;
  expect(firstVisitAttempts).toBeGreaterThanOrEqual(1);
  expect(firstVisitAttempts).toBeLessThanOrEqual(2);
  await go("代理");
  await expect(options).toBeVisible();
  await go("日志");
  await expect(reload).toBeVisible();
  expect(missingAssets.size).toBe(1);
  expect(counts).toEqual({ documents: 0, failedRequests: firstVisitAttempts });
  await page.unroute(/\/assets\/Logs-[^/]+\.js$/);
  await reload.click();
  await expect(page.getByRole("heading", { name: "日志", exact: true })).toBeVisible();
  await expect(page.locator("[data-log-id]").first()).toBeVisible();
  expect(counts.documents).toBe(1);
  await evidence(info, "lazy-route-recovery", {
    missingAssets: missingAssets.size,
    firstVisitAttempts,
    subsequentNavigationRetriedFailedModule: false,
    navigationUsable: true,
    recoveredRoute: "/logs",
    automaticReloads: 0,
    explicitReloads: counts.documents,
  });
});

test("an obsolete chunk automatically reloads the same route once when the entry changes", async ({
  page,
  lab,
}) => {
  let navigations = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++;
  });
  await page.route(`${lab.origin}/`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<script type="module" src="/assets/next-entry.js"></script>',
    }),
  );
  await page.route(/\/assets\/Logs-[^/]+\.js$/, (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  const url = `${lab.origin}/logs?fixture=deploy#test`;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect.poll(() => navigations).toBe(2);
  const retry = page.getByRole("button", { name: "重新载入页面", exact: true });
  await expect(retry).toBeVisible();
  await expect(page).toHaveURL(url);
  await page.unroute(/\/assets\/Logs-[^/]+\.js$/);
  await retry.click();
  await expect(page.getByRole("heading", { name: "日志", exact: true })).toBeVisible();
  expect(navigations).toBe(3);
});

test("the recovery screen stays localized when the initial dictionary is unavailable", async ({
  page,
  lab,
}) => {
  const dictionary = /\/zh-CN-[^/]+\.js$/;
  await page.route(dictionary, (route) => route.fulfill({ status: 404 }));
  await page.goto(`${lab.origin}/proxies`);
  await expect(page.getByRole("heading", { name: "页面加载异常" })).toBeVisible();
  await page.unroute(dictionary);
  await page.getByRole("button", { name: "重新载入页面" }).click();
  await expect(page.getByRole("button", { name: "显示选项", exact: true })).toBeVisible();
});
