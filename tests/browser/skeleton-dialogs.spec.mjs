import { evidence, expect, openPage, test } from "./fixture.mjs";

async function rows(dialog, selector) {
  const items = await dialog.locator(selector).all();
  return Promise.all(items.map((item) => item.boundingBox()));
}

test("the appearance dialog remains dismissible and reserves every field before its chunk", async ({
  page,
  lab,
}, info) => {
  const gate = Promise.withResolvers();
  await page.route(/\/assets\/(?:layout-viewer|LayoutViewer)-[\w-]+\.js$/, async (route) => {
    await gate.promise;
    await route.continue();
  });
  await openPage(page, lab, "/settings");
  const show = page.getByRole("button", { name: "界面设置", exact: true }),
    dialog = page.getByRole("dialog", { name: "界面设置" });
  try {
    await show.click();
    const status = dialog.getByRole("status", { name: "正在读取界面设置…" });
    await expect(status).toBeVisible();
    await expect(status.locator("button,input,select,[tabindex]")).toHaveCount(0);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await show.click();
    await expect(status).toBeVisible();
    const before = await rows(dialog, "li");
    expect(before).toHaveLength(9);
    const paper = await dialog.elementHandle();
    gate.resolve();
    await expect(dialog.getByRole("switch", { name: "显示流量图" })).toBeVisible();
    expect(await paper.evaluate((node) => node.isConnected)).toBe(true);
    const after = await rows(dialog, "li");
    expect(after).toHaveLength(before.length);
    for (const [index, row] of after.entries())
      for (const key of Object.keys(row))
        expect(Math.abs(before[index][key] - row[key]), `row ${index} ${key}`).toBeLessThanOrEqual(
          1,
        );
    await evidence(info, "skeleton-appearance", { before, after, dismissibleWhilePending: true });
  } finally {
    gate.resolve();
  }
});

test("the script console reserves its output area until a real response", async ({
  page,
  lab,
}, info) => {
  const gate = Promise.withResolvers();
  await page.route("**/api/backends/primary/enhancements/console", async (route) => {
    await gate.promise;
    await route.fulfill({ json: [{ level: "info", message: "Fixture console output" }] });
  });
  try {
    await openPage(page, lab, "/profile");
    await page.getByRole("button", { name: "脚本控制台输出" }).click();
    const dialog = page.getByRole("dialog", { name: "脚本控制台输出" }),
      pending = dialog.getByRole("status", { name: "正在读取脚本输出…" });
    await expect(pending).toBeVisible();
    await expect(pending.locator("hr").first()).toBeVisible();
    await expect(dialog.getByText("暂无内容")).toHaveCount(0);
    const before = await rows(dialog, '[data-slot="scroll-area-viewport"]');
    gate.resolve();
    await expect(dialog.getByText("Fixture console output")).toBeVisible();
    await expect(pending).toHaveCount(0);
    const after = await rows(dialog, '[data-slot="scroll-area-viewport"]');
    expect(after).toEqual(before);
    await evidence(info, "skeleton-console", { before, after });
  } finally {
    gate.resolve();
  }
});
