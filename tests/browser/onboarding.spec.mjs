import { readFile } from "node:fs/promises";
import { pick } from "./controls.mjs";
import { evidence, expect, fillFirstControllerUrl, test } from "./fixture.mjs";

test.use({ freshWorkspace: true, realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for real-core acceptance");

test.describe("没有设置 secret 的内核", () => {
  test.use({ coreHasSecret: false });
  test("管理员只输入控制器地址即可连接", async ({ page, lab }, info) => {
    await page.goto(lab.origin);
    await fillFirstControllerUrl(page, lab.setup.url);
    await expect(page.getByLabel("控制密钥")).toHaveValue("");
    await page.getByRole("button", { name: "连接并进入面板" }).click();
    await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
    const joined = await (await page.request.get(`${lab.origin}/api/backends`)).json();
    expect(joined).toHaveLength(1);
    expect(joined[0]).not.toHaveProperty("secret");
    expect((await lab.engine("/version")).version).toBeTruthy();
    await evidence(info, "address-only", {
      configuredCoreSecret: false,
      blankSecretAccepted: true,
      backendCount: joined.length,
    });
  });
});

test("首次连接真实内核后，新浏览器登录可读订阅，面板重启后保留设置", async ({
  page,
  browser,
  lab,
}, info) => {
  const { origin, setup } = lab;
  const controllers = async () => (await page.request.get(`${origin}/api/backends`)).json();
  await page.goto(origin);
  await expect(page.getByRole("heading", { name: "连接第一个内核" })).toBeVisible();
  expect(await controllers()).toEqual([]);
  const controllerUrl = await fillFirstControllerUrl(page, setup.url);
  const kindChoice = page.getByLabel("后端类型");
  const moreOptions = page.getByRole("button", { name: "更多选项", exact: true });
  const mixedAddress = page.getByRole("textbox", { name: "混合代理地址", exact: true });
  await expect(kindChoice).toBeVisible();
  await pick(kindChoice, "dae");
  await expect(page.getByLabel("dae 用户名")).toBeVisible();
  await expect(moreOptions).toHaveCount(0);
  await expect(mixedAddress).toHaveCount(0);
  for (const kind of ["Honk", "sing-box (reF1nd)"]) {
    await pick(kindChoice, kind);
    await expect(page.getByLabel("dae 用户名")).toHaveCount(0);
    await expect(moreOptions).toHaveCount(0);
    await expect(mixedAddress).toHaveCount(0);
  }
  await pick(kindChoice, "Mihomo Smart");
  await expect(moreOptions).toBeVisible();
  await moreOptions.click();
  await expect(mixedAddress).toHaveValue("");
  await pick(kindChoice, "Mihomo");
  await expect(mixedAddress).toHaveValue("");
  await moreOptions.click();
  await expect(controllerUrl).toHaveValue(setup.url);
  await page.getByLabel("控制密钥").fill("wrong-controller-secret");
  await page.getByLabel("名称", { exact: true }).fill("工作内核");
  await page.getByRole("button", { name: "连接并进入面板" }).click();
  await expect(page.getByRole("alert")).toContainText("内核拒绝凭据");
  expect(await controllers()).toEqual([]);
  await page.getByLabel("控制密钥").fill(setup.secret);
  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.getByRole("status")).toContainText((await lab.engine("/version")).version);
  expect(await controllers()).toEqual([]);
  await page.getByRole("button", { name: "连接并进入面板" }).click();
  await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
  const choose = page.getByLabel("当前后端");
  await pick(choose, "管理后端…");
  await expect(
    page
      .getByRole("heading", { name: "后端管理" })
      .or(page.getByRole("heading", { name: "控制器列表" })),
  ).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: "工作内核" });
  await expect(row).toContainText("允许配置发布");
  await row.getByRole("button", { name: "编辑" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("控制密钥")).toHaveValue("");
  await dialog.getByLabel("名称", { exact: true }).fill("我的服务器");
  await dialog.getByRole("button", { name: "保存后端" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(choose).toHaveText("我的服务器");
  const [source] = await controllers();
  const feed = lab.publishSource("rules: ['MATCH,DIRECT']"),
    importFeed = () =>
      page.request.post(`${origin}/api/backends/${source.id}/profiles`, {
        headers: { "X-Hoprism-Source": source.sourceVersion },
        data: {
          name: "源策略测试",
          url: feed.url,
          content: "",
          override: "",
          interval: 0,
        },
      });
  expect((await importFeed()).status()).toBe(422);
  expect(feed.requests).toBe(0);
  await page.getByText("允许内网订阅源", { exact: true }).click();
  await page.getByLabel("可信源主机").fill("127.0.0.1");
  await page.getByRole("button", { name: "保存订阅源设置" }).click();
  await expect(page.getByRole("status").filter({ hasText: "订阅源设置已保存" })).toBeVisible();
  expect((await importFeed()).status()).toBe(201);
  expect(feed.requests).toBe(1);
  const other = await browser.newContext();
  try {
    const fresh = await other.newPage();
    await fresh.goto(`${origin}/profile`);
    await fresh.getByLabel("用户名", { exact: true }).fill(lab.adminCredentials.username);
    await fresh.getByLabel("密码", { exact: true }).fill(lab.adminCredentials.password);
    await fresh.getByRole("button", { name: "登录控制台", exact: true }).click();
    await expect(fresh.getByRole("button", { name: "源策略测试", exact: true })).toBeVisible();
  } finally {
    await other.close();
  }
  const secretFree = (text) => !text.includes(setup.secret);
  await page.getByRole("button", { name: "面板偏好", exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出设置" }).click();
  expect(secretFree(await readFile(await (await downloaded).path(), "utf8"))).toBe(true);
  expect(
    secretFree(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))),
  ).toBe(true);
  await lab.restartApi();
  await page.reload();
  await expect(choose).toHaveText("我的服务器");
  await pick(choose, "管理后端…");
  await page.getByText("允许内网订阅源", { exact: true }).click();
  await expect(page.getByLabel("可信源主机")).toHaveValue("127.0.0.1");
  await page.getByLabel("可信源主机").fill("");
  await page.getByRole("button", { name: "保存订阅源设置" }).click();
  await expect(page.getByRole("status").filter({ hasText: "订阅源设置已保存" })).toBeVisible();
  expect((await importFeed()).status()).toBe(422);
  expect(feed.requests).toBe(1);
  await evidence(info, "web-setup", {
    engine: (await lab.engine("/version")).version,
    wrongCoreSecretDidNotSave: true,
    probedWithoutSaving: true,
    renamedPrimaryWithWriteOnlySecret: true,
    sourcePolicy: "deny → allow → deny, checked by actual HTTP requests",
    independentBrowserLogin: true,
    restartedWithSameVolume: true,
    noCredentialsInBrowserStoresOrPreferencesExport: true,
  });
});
