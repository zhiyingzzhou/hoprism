import { readFile } from "node:fs/promises";
import { answer, pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("shared preferences, reordered dashboard, remapped shortcuts and confirmed JSON replacement", async ({
  page,
  browser,
  lab,
}, info) => {
  await openPage(page, lab, "/settings?tab=preferences");
  await page.getByText("个性化与快捷键", { exact: true }).click();
  await pick(page.getByLabel("界面字体"), "自定义");
  await page.getByLabel("本机字体").fill("invalid!");
  await pick(page.getByLabel("界面字体"), "等宽");
  await pick(page.getByRole("combobox", { name: "Alt + 1", exact: true }), "订阅");
  await page.getByRole("checkbox", { name: "下载速度", exact: true }).uncheck();
  const moveConnections = page.getByRole("button", { name: "上移活跃连接" });
  await moveConnections.click();
  await moveConnections.click();
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  const snapshot = async () => (await page.request.get(`${lab.origin}/api/settings`)).json();
  await expect.poll(async () => (await snapshot()).font).toBe("mono");
  await expect(page.locator("html")).toHaveAttribute("data-font", "mono");
  await page.keyboard.press("Alt+1");
  await expect(page).toHaveURL(/\/profile$/);
  const independent = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  try {
    const second = await independent.newPage();
    await openPage(second, lab, "/");
    await expect(second.getByRole("heading", { name: "活跃连接", exact: true })).toBeVisible();
    await expect(second.locator("html")).toHaveAttribute("data-font", "mono");
    await expect(second.getByRole("heading", { name: "下载速度", exact: true })).toHaveCount(0);
    await expect(second.locator("[data-traffic-metric] h2").first()).toHaveText("活跃连接");
  } finally {
    await independent.close();
  }
  await page.goto(`${lab.origin}/settings?tab=preferences`);
  await page.getByText("从托管 URL 导入设置", { exact: true }).click();
  await page.getByLabel("本站 JSON 地址").fill("/policy.json");
  let document = { theme: "dark", logLimit: 88 };
  let downloads = 0;
  await page.route("**/policy.json", async (route) => {
    downloads++;
    expect(route.request().headers().cookie).toBeUndefined();
    await route.fulfill({ json: document });
  });
  await page.getByRole("checkbox", { name: "下次打开面板时检查此文件" }).check();
  await page.getByRole("button", { name: "读取设置文件" }).click();
  await answer(page, true);
  await expect.poll(async () => (await snapshot()).logLimit).toBe(88);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("hoprism.autoSettingsUrl")))
    .toBe("/policy.json");
  document = { theme: "dark", logLimit: 142 };
  await page.reload();
  await expect.poll(() => downloads).toBe(2);
  await answer(page, false);
  expect((await snapshot()).logLimit).toBe(88);
  await page.getByText("从托管 URL 导入设置", { exact: true }).click();
  document = { theme: "not-a-theme" };
  await page.getByRole("button", { name: "读取设置文件" }).click();
  await expect(page.getByRole("alert").first()).toContainText("无效");
  expect((await snapshot()).logLimit).toBe(88);
  await evidence(info, "settings-import", {
    independentSessions: true,
    remappedShortcut: true,
    visibleFirstTile: "活跃连接",
    hostnamePolicy: "same-origin",
    fileRequestCookies: false,
    acceptedImport: 88,
    rejectedAutomaticOverwrite: true,
    rejectedInvalidType: true,
  });
});

test("settings JSON restores existing icon references and reports a missing image before replacing preferences", async ({
  page,
  lab,
}) => {
  const settings = `${lab.origin}/api/settings`;
  const uploaded = await page.request.patch(settings, {
    multipart: {
      edit: JSON.stringify({
        backendId: "primary",
        group: "__proto__",
        settings: { theme: "dark" },
      }),
      file: {
        name: "group.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="6"/></svg>',
        ),
      },
    },
  });
  expect(uploaded.status()).toBe(204);
  await openPage(page, lab, "/settings?tab=preferences");
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出设置" }).click();
  const file = await readFile(await (await downloading).path());
  const mappings = JSON.parse(file).proxyGroupIcons.primary;
  expect(Object.hasOwn(mappings, "__proto__")).toBe(true);
  expect(Object.getOwnPropertyDescriptor(mappings, "__proto__")?.value).toMatch(
    /^\/api\/group-icons\/[0-9a-f]{64}$/,
  );
  const restoreJSON = async () => {
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "导入设置", exact: true }).click();
    await (await choosing).setFiles({
      name: "settings.json",
      mimeType: "application/json",
      buffer: file,
    });
    const saving = page.waitForResponse(
      (response) => response.url() === settings && response.request().method() === "PUT",
    );
    await answer(page, true);
    return (await saving).status();
  };
  expect(await restoreJSON()).toBe(204);
  const cleared = await page.request.patch(settings, {
    data: { theme: "light", proxyGroupIcons: { primary: { ["__proto__"]: null } } },
  });
  expect(cleared.status()).toBe(204);
  expect(await restoreJSON()).toBe(400);
  await expect(page.getByRole("alert").filter({ hasText: "缺少上传的图标" }).first()).toBeVisible();
  expect((await (await page.request.get(settings)).json()).theme).toBe("light");
});
