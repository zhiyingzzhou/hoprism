import { pick, pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, freePort, openPage, test } from "./fixture.mjs";
import { heldTraffic } from "./held-traffic.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires a bound real core");

async function applyImportedCard(page) {
  const card = page.locator("[data-profile-id]").first();
  await expect(card).toHaveAttribute("aria-current", "false");
  await card.getByRole("heading").getByRole("button").click();
  await expect(card).toHaveAttribute("aria-current", "true");
  return card;
}
test("2.5.10 navigation, typed remote options and editor changes survive refresh", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/profile");
  const opener = page.getByRole("button", { name: "打开导航" });
  const useDrawer = info.project.name === "mobile";
  if (useDrawer) await opener.click();
  const links = page.getByRole("navigation", { name: "主导航" }).getByRole("link");
  await expect(links).toHaveCount(8);
  const paths = await links.evaluateAll((items) => items.map((item) => item.getAttribute("href")));
  expect(paths).toEqual([
    "/",
    "/proxies",
    "/profile",
    "/connections",
    "/rules",
    "/logs",
    "/unlock",
    "/settings",
  ]);
  if (useDrawer) await page.keyboard.press("Escape");
  const modal = page.getByRole("dialog");
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const more = modal.getByRole("button", { name: "更多选项", exact: true });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(modal.locator("form label")).toHaveText([
    "类型",
    "名称",
    "描述",
    "订阅链接",
    "更新间隔",
    "允许自动更新",
    "用户代理",
    "HTTP 请求超时",
    "使用系统代理更新",
    "使用内核代理更新",
    "允许无效证书（危险）",
  ]);
  await expect(modal.getByRole("combobox", { name: "类型" })).toHaveText("远程");
  await expect(modal.getByText("秒", { exact: true })).toBeVisible();
  await expect(modal.getByText("分钟", { exact: true })).toBeVisible();
  await modal.getByRole("spinbutton", { name: "更新间隔" }).fill("30");
  await expect(modal.getByText(/建议使用默认值 1440 分钟/)).toBeVisible();
  const system = modal.getByRole("switch", { name: "使用系统代理更新" }),
    kernel = modal.getByRole("switch", { name: "使用内核代理更新" });
  await system.click();
  await kernel.click();
  await expect(kernel).toBeChecked();
  await expect(system).not.toBeChecked();
  await expect(modal.getByRole("switch", { name: "允许自动更新" })).toBeChecked();
  await modal.getByRole("button", { name: "取消" }).click();
  const body = (domain) =>
    JSON.stringify({
      proxies: [{ name: "Fixture", type: "direct" }],
      "proxy-groups": [{ name: "SELECT", type: "select", proxies: ["Fixture", "DIRECT"] }],
      rules: [`DOMAIN,${domain},DIRECT`, "MATCH,SELECT"],
    });
  const source = lab.publishSource(body("first.invalid"));
  await page.getByLabel("订阅文件链接").fill(source.url);
  await page.getByRole("button", { name: "导入", exact: true }).click();
  const card = await applyImportedCard(page);
  const profile = await card.getAttribute("data-profile-id");
  const openMenu = async (name) => {
    if (info.project.name === "desktop") await card.click({ button: "right" });
    else await card.getByRole("button", { name: /菜单$/ }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await openMenu("编辑规则");
  await pick(modal.getByLabel("规则类型"), "匹配完整域名 (DOMAIN)");
  await modal.getByLabel("规则内容").fill("preserve.invalid");
  await pick(modal.getByLabel("代理策略"), "拦截请求 (REJECT)");
  await modal.getByRole("button", { name: "添加前置规则" }).click();
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  await expect(modal).not.toBeVisible();
  source.replace(body("second.invalid"));
  const refreshed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith(`/profiles/${profile}/refresh`) &&
      response.request().method() === "POST",
  );
  await card.getByRole("button", { name: /^刷新 / }).click();
  expect((await refreshed).ok()).toBe(true);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("first.invalid");
  await expect(await lab.publish({ profile, group: "", hops: [] })).toBeOK();
  await expect
    .poll(async () => (await lab.engine("/rules")).rules.slice(0, 2).map((item) => item.payload))
    .toEqual(["preserve.invalid", "second.invalid"]);
  const globalScript = page.getByRole("button", {
    name: "全局扩展脚本",
    exact: false,
  });
  if (info.project.name === "desktop") {
    await globalScript.click();
    await expect(modal).not.toBeVisible();
    await globalScript.dblclick();
  } else await globalScript.tap();
  await modal.getByRole("textbox").fill("not valid JavaScript: ??");
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  await expect(modal.getByRole("alert")).toBeVisible();
  expect((await lab.engine("/rules")).rules[0].payload).toBe("preserve.invalid");
  await modal.getByRole("button", { name: "取消" }).click();
  let unlockChecksStarted = 0;
  await page.route("**/api/backends/primary/unlock", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    unlockChecksStarted++;
    return route.abort();
  });
  const checkAll = page.getByRole("button", { name: "测试全部", exact: true });
  const pendingChecks = page.getByText("待检测", { exact: true });
  expect(await lab.engine("/configs")).toMatchObject({ port: 0, "mixed-port": 0 });
  await page.goto(`${lab.origin}/unlock`);
  await expect(page.getByRole("heading", { name: "解锁测试" })).toBeVisible();
  const emptyTests = page.getByRole("region", { name: "暂无解锁测试项目" });
  await expect(
    emptyTests.getByText("开启 HTTP 或混合代理端口后即可测试。", { exact: true }),
  ).toBeVisible();
  await expect(emptyTests.locator("code")).toHaveCount(0);
  await expect(emptyTests.getByRole("link", { name: "查看日志" })).toHaveAttribute("href", "/logs");
  await expect(pendingChecks).toHaveCount(0);
  await expect(checkAll).toBeDisabled();

  await emptyTests.getByRole("link", { name: "前往端口设置" }).click();
  const mixedInput = page.getByRole("spinbutton", { name: "混合代理端口" });
  await expect(mixedInput).toBeFocused();
  const mixedPort = await freePort();
  await mixedInput.fill(String(mixedPort));
  await page.getByRole("button", { name: "应用端口" }).click();
  await expect(page.getByText("运行设置已更新", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "应用端口" })).toBeDisabled();
  expect((await lab.engine("/configs"))["mixed-port"]).toBe(mixedPort);
  const traffic = await heldTraffic();
  try {
    await traffic.open(0, mixedPort);
  } finally {
    await traffic.stop();
  }

  await page.goBack();
  await expect(pendingChecks).toHaveCount(13);
  await expect(checkAll).toBeEnabled();
  const serviceChecks = page.getByRole("button", { name: /^测试 / });
  await expect(serviceChecks).toHaveCount(13);
  for (const service of await serviceChecks.all()) await expect(service).toBeEnabled();
  expect(unlockChecksStarted).toBe(0);
  await evidence(info, "profile-fields", {
    navigation: paths.length,
    exactOrderedFields: 11,
    exclusiveDownloadProxy: true,
    quickImport: true,
    durableRuleAfterRefresh: true,
    invalidScriptRejected: true,
    unlockDisabledWithoutHTTPListener: true,
    localMihomoProxyForwarded: true,
    unlockListCount: 13,
    externalChecksStarted: unlockChecksStarted > 0,
  });
});

test("self-hosted Monaco, actual script console, automatic backup, website editor and real website probe", async ({
  page,
  lab,
}, info) => {
  const bundles = [];
  page.on("request", (request) => bundles.push(request.url()));
  await openPage(page, lab, "/profile");
  const modal = page.getByRole("dialog");
  const source = lab.publishSource('proxies: []\nproxy-groups: []\nrules: ["MATCH,DIRECT"]');
  await page.getByLabel("订阅文件链接").fill(source.url);
  await page.getByRole("button", { name: "导入", exact: true }).click();
  await applyImportedCard(page);
  expect(bundles.some((address) => /assets\/ConfigCode-.*\.js/.test(address))).toBe(false);
  const script = page.getByRole("button", {
    name: "全局扩展脚本",
    exact: false,
  });
  if (info.project.name === "mobile") await script.tap();
  else await script.dblclick();
  await expect(modal.locator(".monaco-editor")).toBeVisible();
  const scriptInput = modal.getByRole("textbox");
  await pressEditorShortcut(scriptInput, "a");
  await page.keyboard.insertText(
    'function main(config){console.info("manual fixture");return config}',
  );
  await modal.getByRole("button", { name: "格式化文档" }).click();
  await expect(modal.locator(".view-lines")).toContainText("console.info");
  const initialBounds = await modal.boundingBox();
  await modal.getByRole("button", { name: "最大化" }).click();
  await expect.poll(() => modal.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() });
  expect(await page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await modal.getByRole("button", { name: "还原" }).click();
  await expect.poll(() => modal.boundingBox()).toEqual(initialBounds);
  await expect(modal.locator(".view-lines")).toContainText("console.info");
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  await expect(modal).not.toBeVisible();
  const savedScript = (
    await (await page.request.get(`${lab.origin}/api/backends/primary/enhancements`)).json()
  ).script;
  expect(savedScript.match(/function main/g), savedScript).toHaveLength(1);
  expect(savedScript).toContain('\n  console.info("manual fixture");');
  await page.getByRole("button", { name: "脚本控制台输出" }).click();
  await expect(modal.getByText("manual fixture", { exact: true })).toBeVisible();
  await modal.getByRole("button", { name: "关闭", exact: true }).click();
  const backups = await (await page.request.get(`${lab.origin}/api/panel-snapshots`)).json();
  expect(backups.some((item) => item.id.startsWith("auto-"))).toBe(true);
  await page.goto(`${lab.origin}/`);
  await page.getByRole("button", { name: "新建测试" }).click();
  const labels = await modal.locator(".form-fields label").allTextContents();
  expect(labels).toEqual(["名称", "图标", "测试地址"]);
  const check = lab.publishSource("", 204);
  await modal.getByLabel("名称").fill("Local fixture");
  await modal.getByLabel("测试地址").fill(check.url);
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  await expect(modal).not.toBeVisible();
  const badge = page.getByRole("button", {
    name: "测试 Local fixture",
    exact: true,
  });
  await badge.click();
  await expect(badge).toHaveText(/\d+ ms/);
  expect(check.requests).toBeGreaterThan(0);
  const site = page.getByRole("article").filter({ has: badge });
  await site.click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
  await modal.getByLabel("名称").fill("Edited fixture");
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  await page.reload();
  await expect(page.getByText("Edited fixture", { exact: true })).toBeVisible();
  expect(bundles.some((address) => /assets\/ConfigCode-.*\.js/.test(address))).toBe(true);
  await evidence(info, "editor-actions", {
    core: (await lab.engine("/version")).version,
    lazyLocalMonaco: true,
    formattedJavaScript: true,
    viewportExpansionRestoredWithDraft: true,
    browserFullscreenRequested: false,
    scriptConsole: "manual fixture",
    autoBackupAfterGlobalChange: true,
    siteFields: labels,
    localHttp204Reached: true,
    renamedSitePersisted: true,
  });
});

test("URLTest restores auto or its previous pin; GLOBAL and unified delay read back from Mihomo", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/profile");
  const health = lab.publishSource("", 204);
  const source = lab.publishSource(
    JSON.stringify({
      proxies: [
        { name: "Auto-A", type: "http", server: "127.0.0.1", port: 43101 },
        { name: "Auto-B", type: "http", server: "127.0.0.1", port: 43102 },
      ],
      "proxy-groups": [
        {
          name: "AutoFixture",
          type: "url-test",
          proxies: ["Auto-A", "Auto-B"],
          url: health.url,
          interval: 3600,
        },
        {
          name: "LAB",
          type: "select",
          proxies: ["DIRECT", "Auto-A", "Auto-B"],
        },
      ],
      rules: ["MATCH,LAB"],
    }),
  );
  await page.getByLabel("订阅文件链接").fill(source.url);
  await page.getByRole("button", { name: "导入", exact: true }).click();
  const card = await applyImportedCard(page);
  const profile = await card.getAttribute("data-profile-id"),
    hops = ["Auto-A", "Auto-B"].map((node) => ({ profile, node }));
  const base = `${lab.origin}/api/backends/primary/`;
  async function operation(op, body, name) {
    const reply = await page.request.post(`${base}core`, {
      headers: lab.sourceHeaders,
      data: { op, body, name },
    });
    expect(reply.ok(), await reply.text()).toBe(true);
  }
  async function choose(group, path) {
    const reply = await lab.publish({ profile, group, hops: path });
    expect(reply.ok(), await reply.text()).toBe(true);
  }
  for (const previous of ["", "Auto-A"]) {
    if (previous) await operation("select", { name: previous }, "AutoFixture");
    expect((await lab.engine("/proxies/AutoFixture")).fixed || "").toBe(previous);
    await choose("AutoFixture", hops);
    expect((await lab.engine("/proxies/AutoFixture")).fixed).toContain("Auto-B");
    await choose("", []);
    expect((await lab.engine("/proxies/AutoFixture")).fixed || "").toBe(previous);
  }
  const profileURL = `${base}profiles/${profile}`;
  const saveConfig = async (fields) => {
    const subscription = await (
      await page.request.get(profileURL, { headers: lab.sourceHeaders })
    ).json();
    const runtime = Object.assign(JSON.parse(subscription.content), fields);
    await expect(
      await page.request.put(profileURL, {
        headers: lab.sourceHeaders,
        data: { ...subscription, content: JSON.stringify(runtime) },
      }),
    ).toBeOK();
  };
  await saveConfig({ mode: "global" });
  await choose("", []);
  await operation("select", { name: "LAB" }, "GLOBAL");
  await choose("GLOBAL", hops);
  expect((await lab.engine("/configs")).mode).toBe("global");
  expect((await lab.engine("/proxies/GLOBAL")).now).toContain("Auto-B");
  await choose("", []);
  expect((await lab.engine("/proxies/GLOBAL")).now).toBe("LAB");
  for (const enabled of [true, false]) {
    const before = (await lab.engine("/configs"))["unified-delay"];
    await saveConfig({ "unified-delay": enabled });
    expect((await lab.engine("/configs"))["unified-delay"]).toBe(before);
    await choose("", []);
    expect((await lab.engine("/configs"))["unified-delay"]).toBe(enabled);
    expect((await lab.engine("/proxies/GLOBAL")).now).toBe("LAB");
  }
  await evidence(info, "proxy-group-modes", {
    core: (await lab.engine("/version")).version,
    restoredAuto: true,
    restoredPin: "Auto-A",
    builtinGlobalMode: "global",
    restoredGlobal: "LAB",
    unifiedDelay: [true, false],
  });
});
