import { pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const themePath = "/settings?tab=preferences&section=theme";
const dialog = (page) => page.getByRole("dialog", { name: "编辑自定义 CSS" });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const toggle = (page) => page.getByRole("switch", { name: "启用本机自定义 CSS" });
const marker = (page) =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--device-css-test").trim(),
  );

async function edit(page, source) {
  await button(page, "编辑 CSS").click();
  await pressEditorShortcut(dialog(page).getByRole("textbox"), "a");
  await page.keyboard.insertText(source);
}

async function failNextCssWrite(page) {
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "hoprism.deviceCss") {
        Storage.prototype.setItem = original;
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
}

for (const [skin, theme] of [
  ["classic", "light"],
  ["flow", "dark"],
]) {
  test(`local CSS in ${skin} uses the shared editor, survives cold start and resets across tabs`, async ({
    page,
    context,
    lab,
  }, info) => {
    const shared = `${lab.origin}/api/settings`;
    const preferences = { skin, theme };
    expect((await page.request.put(shared, { data: preferences })).ok()).toBe(true);
    const document = await page.goto(lab.origin + themePath);
    const csp = document.headers()["content-security-policy"];
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("style-src 'self' 'unsafe-inline';");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(toggle(page)).toBeDisabled();
    expect(
      await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .some((entry) => entry.name.includes("/ConfigCode-")),
      ),
    ).toBe(false);

    await edit(page, ":root{--device-css-test:cancelled}");
    await button(dialog(page), "取消").click();
    await expect(toggle(page)).toBeDisabled();
    expect(await marker(page)).toBe("");
    await edit(page, ":root{--device-css-test:local}");
    await button(dialog(page), "格式化文档").click();
    await expect(dialog(page).locator(".view-lines")).toContainText("--device-css-test: local;");
    await button(dialog(page), "保存").click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(toggle(page)).not.toBeChecked();
    expect(await marker(page)).toBe("");
    await toggle(page).click();
    await expect.poll(() => marker(page)).toBe("local");

    const cold = await context.newPage();
    await cold.route(/\/assets\/index-[\w-]+\.js$/, (route) => route.abort());
    await cold.goto(lab.origin + themePath);
    await expect(cold.locator(".boot-placeholder")).toBeAttached();
    expect(await marker(cold)).toBe("local");
    await toggle(page).click();
    await expect.poll(() => marker(cold)).toBe("");
    await toggle(page).click();
    await expect.poll(() => marker(cold)).toBe("local");

    await button(page, "编辑 CSS").click();
    await button(dialog(page), "重置为默认值").click();
    await button(dialog(page), "保存").click();
    await expect(toggle(page)).toBeDisabled();
    await expect.poll(() => marker(cold)).toBe("");
    await page.reload();
    await expect(toggle(page)).toBeDisabled();
    expect(await marker(page)).toBe("");
    expect(await (await page.request.get(shared)).json()).toEqual(preferences);
    await evidence(info, `device-css-${skin}`, {
      skin,
      theme,
      coldStartWithoutReact: true,
      persistedOnDeviceOnly: true,
    });
  });
}

test("shared preferences cannot supply CSS and a safe URL recovers a hidden interface", async ({
  page,
  context,
  browser,
  lab,
}) => {
  const foreign = ":root{--device-css-test:foreign}";
  expect(
    (
      await page.request.put(`${lab.origin}/api/settings`, {
        data: { css_injection: foreign, deviceCss: { text: foreign, enabled: true } },
      })
    ).ok(),
  ).toBe(true);
  await openPage(page, lab, themePath);
  await expect(toggle(page)).toBeDisabled();
  expect(await marker(page)).toBe("");

  const fresh = await browser.newContext({
    serviceWorkers: "block",
    storageState: await page.context().storageState(),
  });
  try {
    await edit(page, "body{display:none!important}:root{--device-css-test:hidden}");
    await button(dialog(page), "保存").click();
    await toggle(page).click();
    await expect(page.locator("body")).toBeHidden();
    const other = await fresh.newPage();
    await openPage(other, lab, themePath);
    await expect(toggle(other)).toBeDisabled();
    expect(await marker(other)).toBe("");
    const recovery = await context.newPage();
    await openPage(recovery, lab, `${themePath}&safe-style=1`);
    await expect(toggle(recovery)).toBeChecked();
    expect(await marker(recovery)).toBe("");
    await toggle(recovery).click();
    await expect(page.locator("body")).toBeVisible();
    await openPage(page, lab, themePath);
    await expect(toggle(page)).not.toBeChecked();
    await button(page, "编辑 CSS").click();
    await expect(dialog(page).locator(".view-lines")).toContainText("display:none");
  } finally {
    await fresh.close();
  }
});

test("an older editor keeps its draft when another tab saves first", async ({
  page,
  context,
  lab,
}) => {
  const other = await context.newPage();
  await openPage(page, lab, themePath);
  await openPage(other, lab, themePath);
  await edit(page, ":root{--device-css-test:older}");
  await edit(other, ":root{--device-css-test:newer}");
  await button(dialog(other), "保存").click();
  await toggle(other).click();
  await expect.poll(() => marker(page)).toBe("newer");
  await button(dialog(page), "保存").click();
  await expect(dialog(page).getByRole("alert")).toContainText("已在其他标签页修改");
  await expect(dialog(page).locator(".view-lines")).toContainText("older");
  await button(dialog(page), "取消").click();
  await button(page, "编辑 CSS").click();
  await expect(dialog(page).locator(".view-lines")).toContainText("newer");
});

test("a storage write failure preserves the unsaved editor for retry", async ({ page, lab }) => {
  await openPage(page, lab, themePath);
  await edit(page, ":root{--device-css-test:retry}");
  await failNextCssWrite(page);
  await button(dialog(page), "保存").click();
  await expect(dialog(page).getByRole("alert")).toContainText("浏览器未能保存");
  await expect(dialog(page).locator(".view-lines")).toContainText("retry");
  expect(await marker(page)).toBe("");
  await button(dialog(page), "保存").click();
  await expect(dialog(page)).toHaveCount(0);
  await toggle(page).click();
  await expect.poll(() => marker(page)).toBe("retry");
});

test("theme dialog stages device CSS until the outer save and retries without writing shared settings", async ({
  page,
  lab,
}) => {
  const sharedWrites = [];
  page.on("request", (request) => {
    if (
      request.url() === `${lab.origin}/api/settings` &&
      ["PATCH", "PUT"].includes(request.method())
    ) {
      sharedWrites.push(request.method());
    }
  });
  await openPage(page, lab, "/settings");
  const theme = page.getByRole("dialog", { name: "主题设置", exact: true });
  const openTheme = button(page, "主题设置");
  async function stage(value) {
    await openTheme.click();
    await expect(toggle(theme)).toBeDisabled();
    await edit(page, `:root{--device-css-test:${value}}`);
    await button(dialog(page), "保存").click();
    await expect(dialog(page)).toBeHidden();
    await toggle(theme).click();
    expect(await marker(page)).toBe("");
  }
  await stage("discarded");
  await button(theme, "取消").click();
  await expect(theme).toBeHidden();
  await stage("saved");
  await failNextCssWrite(page);
  await button(theme, "保存").click();
  await expect(
    page.getByText("浏览器未能保存自定义 CSS，请检查本地存储权限或空间。", { exact: true }),
  ).toBeVisible();
  await expect(theme).toBeVisible();
  await expect(toggle(theme)).toBeChecked();
  expect(await marker(page)).toBe("");
  await button(theme, "保存").click();
  await expect(theme).toBeHidden();
  await page.reload();
  await expect.poll(() => marker(page)).toBe("saved");
  expect(sharedWrites).toEqual([]);
});
