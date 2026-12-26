import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, test, useBootstrapFallback } from "./fixture.mjs";

const discoveryPath = "**/api/backends";
const logsChunk = /\/assets\/Logs-[\w-]+\.js$/;
const recovery = (page) => page.locator('[data-slot="recovery-card"]');

async function capture(page, info, name) {
  const directory = process.env.HOPRISM_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: join(directory, `${info.project.name}-${name}.png`),
    scale: "css",
    animations: "disabled",
  });
}

async function verifyRecovery(page, retry, title, skin, theme) {
  await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  const alert = page.getByRole("main").locator('[data-slot="recovery-card"]').getByRole("alert");
  await expect(alert.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(retry).toBeEnabled();
  await expect(retry).toBeInViewport();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
}

for (const skin of ["flow", "classic"]) {
  for (const theme of ["light", "dark"]) {
    test.describe(`${skin} ${theme} recovery`, () => {
      test.beforeEach(async ({ page, lab }) => {
        expect(
          (await page.request.patch(`${lab.origin}/api/settings`, { data: { skin, theme } })).ok(),
        ).toBe(true);
        await page.addInitScript(
          ({ skin, theme }) => {
            localStorage.setItem("hoprism.shellSkin", skin);
            localStorage.setItem("hoprism.shellTheme", theme);
          },
          { skin, theme },
        );
      });

      test("the backend inventory retries in place and opens the requested page", async ({
        page,
        lab,
      }, info) => {
        await useBootstrapFallback(page);
        const initialRead = Promise.withResolvers(),
          retryRead = Promise.withResolvers();
        const path = "/rules";
        let reads = 0;
        const documentLoads = [];
        page.on("request", (request) => {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame())
            documentLoads.push(request.url());
        });
        await page.route(discoveryPath, async (route) => {
          reads++;
          if (reads > 1) {
            await retryRead.promise;
            await route.continue();
            return;
          }
          await initialRead.promise;
          await route.fulfill({
            status: 503,
            json: { message: "Fixture backend inventory offline" },
          });
        });
        try {
          await page.goto(lab.origin + path, { waitUntil: "domcontentloaded" });
          const waiting = page.getByRole("status", { name: "连接管理服务…" });
          await expect(waiting).toBeVisible();
          await expect(recovery(page)).toHaveCount(0);

          initialRead.resolve();
          const retry = recovery(page).getByRole("button", { name: "重新连接", exact: true });
          await verifyRecovery(page, retry, "无法连接管理服务", skin, theme);
          await expect(waiting).toHaveCount(0);
          await expect(
            page.getByText("Fixture backend inventory offline", { exact: false }),
          ).toHaveCount(0);
          await expect(page.getByRole("navigation", { name: "主导航" })).toHaveCount(0);
          expect(reads).toBe(1);
          await capture(page, info, `${skin}-${theme}-backend-inventory-failed`);

          await retry.click();
          await expect(retry).toBeDisabled();
          await expect(retry).toHaveAttribute("aria-busy", "true");
          await expect.poll(() => reads).toBe(2);
          retryRead.resolve();
          await expect(page.getByRole("button", { name: "刷新规则" })).toBeVisible();
          await expect(recovery(page)).toHaveCount(0);
          await expect(page).toHaveURL(lab.origin + path);
          expect(reads).toBe(2);
          expect(documentLoads).toEqual([lab.origin + path]);
          await evidence(info, `${skin}-${theme}-backend-inventory-recovery`, {
            path,
            reads,
            documentLoads: documentLoads.length,
          });
        } finally {
          initialRead.resolve();
          retryRead.resolve();
        }
      });

      test("a failed route asset preserves the shell and reloads the same address", async ({
        page,
        lab,
      }, info) => {
        const path = "/logs?fixture=retry#fixture";
        const documentLoads = [];
        page.on("request", (request) => {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame())
            documentLoads.push(request.url());
        });
        await page.route(logsChunk, (route) => route.fulfill({ status: 404, body: "" }));
        await page.goto(lab.origin + path, { waitUntil: "domcontentloaded" });
        const retry = recovery(page).getByRole("button", { name: "重新载入页面", exact: true });
        await verifyRecovery(page, retry, "页面加载失败", skin, theme);
        if (info.project.name === "mobile")
          await expect(page.getByRole("button", { name: "打开导航", exact: true })).toBeEnabled();
        else await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
        await expect(page).toHaveURL(lab.origin + path);
        expect(documentLoads).toHaveLength(1);
        await capture(page, info, `${skin}-${theme}-route-asset-failed`);

        await page.unroute(logsChunk);
        await retry.click();
        await expect(page.getByRole("heading", { name: "日志", exact: true })).toBeVisible();
        await expect(page.locator("[data-log-id]").first()).toBeVisible();
        await expect(recovery(page)).toHaveCount(0);
        await expect(page).toHaveURL(lab.origin + path);
        expect(documentLoads).toHaveLength(2);
        await evidence(info, `${skin}-${theme}-route-asset-recovery`, {
          path,
          documentLoads: documentLoads.length,
        });
      });
    });
  }
}
