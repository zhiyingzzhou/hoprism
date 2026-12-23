import { answer, setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

for (const restriction of ["denied", "quota"]) {
  test(`server-backed controls work with browser storage ${restriction}`, async ({
    page,
    lab,
  }, info) => {
    await page.addInitScript((mode) => {
      if (mode === "denied") {
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("Storage is unavailable", "SecurityError");
          },
        });
      } else {
        Storage.prototype.setItem = () => {
          throw new DOMException("Storage is full", "QuotaExceededError");
        };
      }
    }, restriction);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openPage(page, lab, "/proxies");
    await setExpanded(page.getByRole("button", { name: "显示选项", exact: true }));
    const toggle = page.getByRole("checkbox", { name: "双列显示代理组" });
    await toggle.click();
    await expect(toggle).toBeChecked();
    await openPage(page, lab, "/settings?tab=preferences");
    await page.getByText("从托管 URL 导入设置", { exact: true }).click();
    await page.getByLabel("本站 JSON 地址").fill("/fixture-settings.json");
    await page.route("**/fixture-settings.json", (route) =>
      route.fulfill({ json: { logLimit: 86 } }),
    );
    const automatic = page.getByRole("checkbox", {
      name: "下次打开面板时检查此文件",
    });
    await automatic.click();
    await page.getByRole("button", { name: "读取设置文件" }).click();
    await answer(page, true);
    await expect(
      page.getByText("已导入设置，浏览器未能保存自动检查", { exact: true }),
    ).toBeVisible();
    await expect(automatic).not.toBeChecked();
    await page.reload();
    await expect(page.getByLabel("日志保留条数")).toHaveValue("86");
    expect(errors).toEqual([]);
    await evidence(info, `storage-${restriction}`, {
      proxiesUsable: true,
      serverPreferenceSurvivedReload: true,
      unavailableDeviceSaveReported: true,
      uncaughtErrors: errors.length,
    });
  });
}
