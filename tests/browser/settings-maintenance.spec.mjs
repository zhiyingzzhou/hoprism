import { answer } from "./controls.mjs";
import { expect, openPage, test } from "./fixture.mjs";

test("an upgrade refreshes the original settings page after the controller restarts", async ({
  page,
  lab,
}) => {
  const before = "v1.19.33";
  const after = "v1.19.34";
  let upgrading = false;
  let versionReads = 0;
  let configReads = 0;
  const unavailable = { status: 502, json: { message: "管理服务未能连接控制器" } };
  await page.route(`${lab.origin}/api/backends/primary/core`, async (route) => {
    const { op } = route.request().postDataJSON();
    if (op === "upgradeCore") {
      upgrading = true;
      return route.fulfill({ json: { status: "ok" } });
    }
    if (op === "version") {
      if (!upgrading || ++versionReads === 1) return route.fulfill({ json: { version: before } });
      if (versionReads === 2) return route.fulfill(unavailable);
      return route.fulfill({ json: { version: after } });
    }
    if (op === "config" && upgrading) {
      if (++configReads === 1) return route.fulfill(unavailable);
      const response = await route.fetch();
      return route.fulfill({
        response,
        json: { ...(await response.json()), "log-level": "debug" },
      });
    }
    return route.continue();
  });

  await openPage(page, lab, "/settings?tab=core");
  const version = page.getByRole("main").getByText(before, { exact: true });
  await expect(version).toBeVisible();
  const documentStart = await page.evaluateHandle(() => document);
  await page.getByRole("button", { name: "Clash 内核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Clash 内核" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "升级内核", exact: true }).click();
  await answer(page, true);
  await expect(dialog.getByText(after, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("main").getByText(after, { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "日志等级", exact: true })).toHaveText("Debug");
  await expect(page.getByRole("checkbox", { name: "IPv6", exact: true })).toBeEnabled();
  expect(versionReads).toBeGreaterThanOrEqual(4);
  expect(configReads).toBeGreaterThanOrEqual(2);
  expect(await page.evaluate((original) => document === original, documentStart)).toBe(true);
});

test("Clash 内核 dialog switches from release to alpha and refreshes version", async ({
  page,
  lab,
}) => {
  const before = "v1.19.33";
  const after = "alpha-c0e43eb";
  let currentVersion = before;
  const upgradeQueries = [];

  await page.route(`${lab.origin}/api/backends/primary/core`, async (route) => {
    const payload = route.request().postDataJSON();
    if (payload?.op === "version") {
      return route.fulfill({ json: { version: currentVersion } });
    }
    if (payload?.op === "upgradeCore") {
      upgradeQueries.push(payload.query ?? {});
      currentVersion = after;
      return route.fulfill({ json: { status: "ok" } });
    }
    return route.continue();
  });

  await openPage(page, lab, "/settings");
  const entry = page.getByRole("button", { name: "Clash 内核", exact: true });
  await expect(entry).toContainText(before);
  await entry.click();

  const dialog = page.getByRole("dialog", { name: "Clash 内核" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(before, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Mihomo\s+稳定正式通道/ })).toHaveAttribute(
    "aria-current",
    "true",
  );

  await dialog.getByRole("button", { name: /Mihomo Alpha/ }).click();
  await answer(page, true);

  await expect(dialog.getByText(after, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Mihomo Alpha/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  expect(upgradeQueries).toEqual([{ channel: "alpha" }]);
});

test("Clash 内核 dialog supports force=true reinstall with unchanged version", async ({
  page,
  lab,
}) => {
  const version = "v1.19.34";
  const upgradeQueries = [];

  await page.route(`${lab.origin}/api/backends/primary/core`, async (route) => {
    const payload = route.request().postDataJSON();
    if (payload?.op === "version") {
      return route.fulfill({ json: { version } });
    }
    if (payload?.op === "upgradeCore") {
      upgradeQueries.push(payload.query ?? {});
      return route.fulfill({ json: { status: "ok" } });
    }
    return route.continue();
  });

  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "Clash 内核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Clash 内核" });
  await dialog.getByRole("checkbox", { name: /强制重新安装/ }).check();
  await dialog.getByRole("button", { name: "升级内核", exact: true }).click();
  await answer(page, true);

  await expect(page.getByText(`已重新安装内核，当前版本 ${version}`)).toBeVisible();
  expect(upgradeQueries).toEqual([{ force: "true" }]);
});

test("Clash 内核 dialog recovers when upgrade request drops on core restart", async ({
  page,
  lab,
}) => {
  const before = "v1.19.33";
  const after = "v1.19.35";
  let upgraded = false;
  let versionReadsAfterUpgrade = 0;

  await page.route(`${lab.origin}/api/backends/primary/core`, async (route) => {
    const payload = route.request().postDataJSON();
    if (payload?.op === "upgradeCore") {
      upgraded = true;
      return route.fulfill({
        status: 502,
        contentType: "application/problem+json",
        json: {
          detail: "升级请求连接中断，内核可能正在重启或控制器不可达。",
          controller: { reason: "unreachable" },
        },
      });
    }
    if (payload?.op === "version") {
      if (!upgraded) return route.fulfill({ json: { version: before } });
      if (++versionReadsAfterUpgrade === 1) {
        return route.fulfill({
          status: 502,
          contentType: "application/problem+json",
          json: {
            detail: "管理服务未能连接控制器",
            controller: { reason: "unreachable" },
          },
        });
      }
      return route.fulfill({ json: { version: after } });
    }
    return route.continue();
  });

  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "Clash 内核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Clash 内核" });
  await dialog.getByRole("button", { name: "升级内核", exact: true }).click();
  await answer(page, true);

  await expect(dialog.getByText(after, { exact: true })).toBeVisible();
  await expect(page.getByText(`内核已升级至 ${after}`)).toBeVisible();
});

test("Clash 内核 dialog surfaces explicit read-only failure inside the dialog", async ({
  page,
  lab,
}) => {
  const detail =
    "内核所在目录不可写或无替换权限（常见于只读 Docker 容器或受限环境），无法在线自升级；如使用容器部署，请通过更新内核镜像升级。";

  await page.route(`${lab.origin}/api/backends/primary/core`, async (route) => {
    const payload = route.request().postDataJSON();
    if (payload?.op === "version") {
      return route.fulfill({ json: { version: "v1.19.33" } });
    }
    if (payload?.op === "upgradeCore") {
      return route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        json: {
          detail,
          controller: { reason: "http", status: 500 },
        },
      });
    }
    return route.continue();
  });

  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "Clash 内核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Clash 内核" });
  await dialog.getByRole("button", { name: "升级内核", exact: true }).click();
  await answer(page, true);

  await expect(dialog.getByRole("alert")).toContainText("不可写或无替换权限");
});

test("Clash 内核 dialog restarts core and verifies recovery", async ({ page, lab }) => {
  let restarted = false;
  let versionReadsAfterRestart = 0;

  await page.route(`${lab.origin}/api/backends/primary/core`, async (route) => {
    const payload = route.request().postDataJSON();
    if (payload?.op === "restart") {
      restarted = true;
      return route.fulfill({ json: { status: "ok" } });
    }
    if (payload?.op === "version") {
      if (!restarted) return route.fulfill({ json: { version: "v1.19.33" } });
      if (++versionReadsAfterRestart === 1) {
        return route.fulfill({
          status: 502,
          contentType: "application/problem+json",
          json: {
            detail: "管理服务未能连接控制器",
            controller: { reason: "unreachable" },
          },
        });
      }
      return route.fulfill({ json: { version: "v1.19.33" } });
    }
    return route.continue();
  });

  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "Clash 内核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Clash 内核" });
  await dialog.getByRole("button", { name: "重启内核", exact: true }).click();
  await answer(page, true);

  await expect(page.getByText("内核已重启，当前版本 v1.19.33")).toBeVisible();
});

test("Clash 内核 dialog shows live loading state and captures core logs on upgrade failure", async ({
  page,
  lab,
}) => {
  const gate = Promise.withResolvers();
  const detail =
    "内核请求更新源超时（常见于当前出站代理节点不可用或无法访问 GitHub），请切换可用节点或查看内核实时日志后重试。";

  await page.route(`${lab.origin}/api/backends/primary/core`, async (route) => {
    const payload = route.request().postDataJSON();
    if (payload?.op === "version") {
      return route.fulfill({ json: { version: "v1.19.33" } });
    }
    if (payload?.op === "upgradeCore") {
      await gate.promise;
      return route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        json: {
          detail,
          controller: { reason: "http", status: 500 },
        },
      });
    }
    return route.continue();
  });

  await openPage(page, lab, "/settings?tab=core");
  const maintenance = page
    .locator('[data-slot="panel"]')
    .filter({ has: page.getByRole("heading", { name: "维护操作" }) });
  await expect(maintenance.getByRole("button", { name: "升级内核", exact: true })).toHaveCount(0);
  await expect(maintenance.getByRole("combobox", { name: "内核更新通道" })).toHaveCount(0);

  await maintenance.getByRole("button", { name: "Clash 内核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Clash 内核" });
  await expect(dialog).toBeVisible();
  const upgradeBtn = dialog.getByRole("button", { name: "升级内核", exact: true });
  await expect(upgradeBtn).toBeEnabled();
  await upgradeBtn.click();
  await answer(page, true);

  await expect(dialog.getByText("正在从更新源下载并升级内核…")).toBeVisible();
  await expect(upgradeBtn).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "重启内核", exact: true })).toBeDisabled();

  const logBox = dialog.getByRole("log", { name: "内核操作日志" });
  await expect(logBox).toHaveAttribute("data-slot", "scroll-area-viewport");
  await expect(logBox.locator('[data-slot="tag"]').first()).toBeVisible();
  // Once the live stream is visible, keep synthetic traffic from evicting the failure.
  lab.replay.stopAutomaticLogs();
  lab.replay.sendLog("dial PROXY failed: REALITY authentication failed");
  await expect(logBox).toContainText("REALITY authentication failed");
  await expect(dialog.getByRole("button", { name: "复制", exact: true })).toBeVisible();

  gate.resolve();

  await expect(dialog.getByRole("alert")).toContainText("内核请求更新源超时");
  await expect(logBox).toContainText("REALITY authentication failed");
  await expect(dialog.getByRole("link", { name: "查看内核实时日志排查" })).toHaveCount(0);
});
