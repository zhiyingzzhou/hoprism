import { evidence, expect, openPage, test, useBootstrapFallback } from "./fixture.mjs";

const preferences = "/settings?tab=preferences&section=import";

async function expectReadableNotice(notice) {
  const white = "rgb(255, 255, 255)";
  await expect(notice.locator('[data-slot="notice-message"]')).toHaveCSS("color", white);
  await expect(notice.locator('[data-slot="notice-icon"] svg')).toHaveCSS("color", white);
  await expect(notice.getByRole("button").locator("svg")).toHaveCSS("color", white);
  const alignment = await notice.evaluate((element) => {
    const center = (rect) => rect.top + rect.height / 2;
    const containerRect = element.getBoundingClientRect();
    const iconRect = element.querySelector('[data-slot="notice-icon"]').getBoundingClientRect();
    const messageRect = element
      .querySelector('[data-slot="notice-message"]')
      .getBoundingClientRect();
    const closeRect = element.querySelector("button").getBoundingClientRect();
    const containerCenter = center(containerRect);
    const iconCenter = center(iconRect);
    const messageCenter = center(messageRect);
    const closeCenter = center(closeRect);
    return {
      iconDrift: Math.abs(iconCenter - containerCenter),
      messageDrift: Math.abs(messageCenter - containerCenter),
      closeDrift: Math.abs(closeCenter - containerCenter),
      iconMessageDrift: Math.abs(messageCenter - iconCenter),
    };
  });
  expect(alignment.iconDrift).toBeLessThanOrEqual(1.5);
  expect(alignment.messageDrift).toBeLessThanOrEqual(1.5);
  expect(alignment.closeDrift).toBeLessThanOrEqual(1.5);
  expect(alignment.iconMessageDrift).toBeLessThanOrEqual(1.5);
  const contrast = await notice.evaluate((element) => {
    const pixel = document.createElement("canvas").getContext("2d");
    pixel.fillStyle = getComputedStyle(element).backgroundColor;
    pixel.fillRect(0, 0, 1, 1);
    const rgba = [...pixel.getImageData(0, 0, 1, 1).data];
    if (rgba[3] !== 255) throw Error("Expected an opaque notification surface");
    const [r, g, b] = rgba.slice(0, 3).map((channel) => {
      const s = channel / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 1.05 / (0.05 + 0.2126 * r + 0.7152 * g + 0.0722 * b);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  return Number(contrast.toFixed(2));
}

test("settings import errors have one announcement and filled notices keep white text and icons across skins", async ({
  page,
  lab,
}, info) => {
  const results = [];
  await page.route("**/absent.json", (route) => route.fulfill({ status: 404 }));
  for (const skin of ["classic", "flow"]) {
    for (const theme of ["light", "dark"]) {
      const response = await page.request.put(`${lab.origin}/api/settings`, {
        data: { skin, theme },
      });
      expect(response.ok()).toBe(true);
      await openPage(page, lab, preferences);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const address = page.getByLabel("本站 JSON 地址");
      const read = page.getByRole("button", { name: "读取设置文件" });
      await expect(address).toHaveValue("");
      await expect(read).toBeDisabled();
      await address.fill("/absent.json");
      await read.click();
      const missing = page.getByText(/找不到托管设置文件/);
      await expect(missing).toHaveCount(1);
      const error = page.getByRole("alert").filter({ hasText: /HTTP 404/ });
      const failureContrast = await expectReadableNotice(error);
      await error.getByRole("button", { name: "关闭通知" }).click();
      await expect(missing).toHaveCount(0);
      await expect(address).toHaveValue("/absent.json");

      await page.getByRole("button", { name: "保存设置", exact: true }).click();
      const saved = page.getByRole("status").filter({ hasText: "偏好已同步到服务器" });
      results.push({
        skin,
        theme,
        failureContrast,
        successContrast: await expectReadableNotice(saved),
      });
    }
  }
  await evidence(info, "notice-contrast", { results });
});

test("failed settings loads keep one retryable page error", async ({ page, lab }) => {
  await useBootstrapFallback(page);
  let offline = true;
  await page.route("**/api/settings", (route) =>
    offline
      ? route.fulfill({ status: 503, json: { message: "共享设置暂不可用" } })
      : route.continue(),
  );
  await openPage(page, lab, preferences);
  await expect(page.getByRole("alert")).toHaveText("共享设置暂不可用");
  await expect(page.locator(".panel-notice")).toHaveCount(0);
  offline = false;
  await page.getByRole("button", { name: "重新读取设置" }).click();
  await expect(page.getByLabel("日志保留条数")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("website edit retains the draft, reports validation locally and reports failed writes once", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/");
  await page.getByRole("button", { name: "新建测试" }).click();
  const form = page.getByRole("dialog");
  await form.getByRole("button", { name: "保存" }).click();
  await expect(form.getByRole("alert")).toHaveCount(2);
  await expect(form.getByRole("alert").first()).toBeVisible();
  await expect(page.locator(".panel-notice")).toHaveCount(0);
  const name = form.getByLabel("名称");
  await name.fill("通知测试");
  await form.getByLabel("测试地址").fill("https://example.test/");
  await page.route("**/api/settings", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 503, json: { message: "服务暂不可写" } })
      : route.continue(),
  );
  await form.getByRole("button", { name: "保存" }).click();
  const notice = page.getByRole("alert").filter({ hasText: "服务暂不可写" });
  await expect(notice).toBeVisible();
  await expect(page.getByText("服务暂不可写", { exact: true })).toHaveCount(1);
  await notice.getByRole("button", { name: "关闭通知" }).click();
  await expect(name).toHaveValue("通知测试");
});
