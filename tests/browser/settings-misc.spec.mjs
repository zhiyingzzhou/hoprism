import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const modeCleanupLabel = "切换代理模式后关闭此实例的全部连接";

test("settings search matches displayed latency labels and existing terms", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const timeoutLabel = "测速超时（毫秒）";
  const search = page.getByRole("searchbox", { name: "搜索设置", exact: true });
  const results = page.getByRole("list", { name: "设置搜索结果" });
  const misc = results.getByRole("button", { name: "杂项设置", exact: true });
  const latency = results.getByRole("button", { name: "测速设置", exact: true });
  for (const term of [timeoutLabel, "测速超时", "自动延迟检测间隔（分钟）", "URL 超时"]) {
    await search.fill(term);
    await expect(misc).toBeVisible();
    await expect(latency).toBeVisible();
  }

  await search.fill("测速超时");
  await misc.click();
  const dialog = page.getByRole("dialog", { name: "杂项设置" });
  await expect(dialog.getByRole("spinbutton", { name: timeoutLabel, exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await latency.click();
  await expect(page).toHaveURL(`${lab.origin}/settings?tab=preferences&section=latency`);
  await expect(page.getByRole("spinbutton", { name: timeoutLabel, exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "测速 URL", exact: true })).toBeFocused();
});

test("miscellaneous settings share proxy controls and preserve other preferences", async ({
  page,
  lab,
}) => {
  const settings = `${lab.origin}/api/settings`;
  const saved = async () => (await page.request.get(settings)).json();
  expect((await page.request.patch(settings, { data: { proxy_layout_column: 6 } })).ok()).toBe(
    true,
  );
  const initial = await saved();
  await openPage(page, lab, "/settings");
  const open = page.getByRole("button", { name: "杂项设置", exact: true });
  const dialog = page.getByRole("dialog", { name: "杂项设置" });
  await open.click();
  const automatic = dialog.getByRole("checkbox", { name: "自动延迟检测" });
  const interval = dialog.getByRole("spinbutton", { name: "自动延迟检测间隔（分钟）" });
  const cleanup = dialog.getByRole("checkbox", { name: "切换节点后关闭旧节点连接" });
  const modeCleanup = dialog.getByRole("checkbox", { name: modeCleanupLabel });
  const columns = dialog.getByRole("combobox", { name: "节点列数" });
  const timeout = dialog.getByRole("spinbutton", { name: "测速超时（毫秒）" });
  await expect(columns).toHaveText("自动");
  await expect(automatic).toHaveAccessibleDescription("首页可见时，定时测量当前节点。");
  await expect(interval).toBeDisabled();
  await expect(modeCleanup).not.toBeChecked();
  await automatic.check();
  await interval.fill("8");
  await modeCleanup.check();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
  expect(await saved()).toEqual(initial);
  await expect(open).toBeFocused();

  await open.click();
  await expect(automatic).not.toBeChecked();
  await expect(modeCleanup).not.toBeChecked();
  await timeout.fill("100");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("500–20000");
  await expect(timeout).toBeFocused();
  expect(await saved()).toEqual(initial);
  await automatic.check();
  await interval.fill("3");
  await timeout.fill("6800");
  await dialog.getByRole("textbox", { name: "测速 URL" }).fill("https://example.org/test");
  await dialog.getByRole("spinbutton", { name: "日志保留条数" }).fill("125");
  await cleanup.check();
  await pick(columns, "3");
  expect((await page.request.patch(settings, { data: { shortcuts: false } })).ok()).toBe(true);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(saved).toMatchObject({
    shortcuts: false,
    logLimit: 125,
    testUrl: "https://example.org/test",
    testTimeout: 6800,
    proxy_layout_column: 3,
    auto_close_connection: true,
    enable_auto_delay_detection: true,
    auto_delay_detection_interval_minutes: 3,
  });

  await openPage(page, lab, "/proxies");
  await page.getByRole("button", { name: "显示选项" }).click();
  const options = page.getByRole("complementary", { name: "搜索与显示选项" });
  const proxyColumns = options.getByRole("combobox", { name: "节点列数" });
  await expect(proxyColumns).toHaveText("3");
  await expect(options.getByRole("checkbox", { name: "切换节点后关闭旧节点连接" })).toBeChecked();
  await pick(proxyColumns, "2");
  await expect.poll(async () => (await saved()).proxy_layout_column).toBe(2);
  await openPage(page, lab, "/settings");
  await page.getByRole("searchbox", { name: "搜索设置" }).fill("节点列数");
  await open.click();
  await expect(columns).toHaveText("2");
  await modeCleanup.check();
  await pick(columns, "自动");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(saved).toMatchObject({
    proxy_layout_column: 6,
    auto_close_connection: true,
    auto_close_connection_on_mode_change: true,
  });
  expect((await page.request.patch(settings, { data: { proxy_layout_column: 0 } })).ok()).toBe(
    true,
  );
  await page.reload();
  await open.click();
  await expect(columns).toHaveText("自动");
  await expect(modeCleanup).toBeChecked();
  await expect(cleanup).toBeChecked();
});

test("a failed mode cleanup shows the confirmed mode and a warning", async ({ page, lab }) => {
  const settings = await page.request.patch(`${lab.origin}/api/settings`, {
    data: {
      auto_close_connection_on_mode_change: true,
      keyboardShortcuts: { "mode:direct": "Shift+D" },
    },
  });
  expect(settings.status()).toBe(204);
  lab.replay.replaceConnections(0, 2);
  lab.replay.failures.set("DELETE /connections", 503);
  await openPage(page, lab, "/settings?tab=core");
  const mode = page.getByRole("combobox", { name: "运行模式" });
  await expect(mode).toHaveText("rule");
  const warning = page
    .getByRole("status")
    .filter({ hasText: "代理模式已切换，但未能关闭此实例的全部连接。" });
  const closeNotice = () => warning.getByRole("button", { name: "关闭通知" }).click();
  await pick(mode, "global");
  await expect(mode).toHaveText("global");
  await expect(warning).toBeVisible();
  await closeNotice();
  await page.getByRole("heading", { name: "设置", exact: true }).click();
  await page.keyboard.press("Shift+d");
  await expect(mode).toHaveText("direct");
  await expect(warning).toBeVisible();
  expect(lab.replay.requests.get("DELETE /connections")).toBe(2);
  expect(lab.replay.size).toBe(2);
});

test.describe("proxy mode cleanup on an isolated controller", () => {
  test.use({ realEngine: true, trackedEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for real, locally generated proxy traffic");

  test("only confirmed mode changes close real connections when enabled", async ({
    page,
    lab,
  }, info) => {
    const settings = `${lab.origin}/api/settings`;
    const initial = await page.request.patch(settings, {
      data: { auto_close_connection: true, keyboardShortcuts: { "mode:rule": "Shift+J" } },
    });
    expect(initial.status()).toBe(204);
    const connectionIDs = async () =>
      (await lab.engine("/connections")).connections?.map(({ id }) => id).sort() ?? [];
    const openConnections = async () => {
      await Promise.all([lab.tracked.open(0), lab.tracked.open(1)]);
      await expect.poll(async () => (await connectionIDs()).length).toBe(2);
      return connectionIDs();
    };
    const expectClosed = async (mode) => {
      await expect.poll(async () => (await lab.engine("/configs")).mode).toBe(mode);
      await expect.poll(connectionIDs).toEqual([]);
    };
    const modeButton = (name) =>
      page.getByRole("group", { name: "代理模式" }).getByRole("button", { name, exact: true });

    await page.route("**/api/backends/*/ip-info", (route) => route.abort());
    await openPage(page, lab, "/");
    const existing = await openConnections();
    await modeButton("直连").click();
    await expect(modeButton("直连")).toHaveAttribute("aria-pressed", "true");
    expect(await connectionIDs()).toEqual(existing);

    await openPage(page, lab, "/settings");
    await page.getByRole("button", { name: "杂项设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "杂项设置" });
    await expect(dialog.getByRole("checkbox", { name: "切换节点后关闭旧节点连接" })).toBeChecked();
    const cleanup = dialog.getByRole("checkbox", { name: modeCleanupLabel });
    await expect(cleanup).not.toBeChecked();
    await cleanup.check();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();

    const patch = async (body) => {
      const response = await page.request.post(`${lab.origin}/api/backends/primary/core`, {
        headers: lab.sourceHeaders,
        data: { op: "patch", body },
      });
      expect(response.status(), await response.text()).toBe(200);
    };
    await patch({ mode: "direct" });
    await patch({ "log-level": "warning" });
    expect(await connectionIDs()).toEqual(existing);

    await openPage(page, lab, "/proxies");
    await modeButton("规则").click();
    await expectClosed("rule");
    await openConnections();

    await openPage(page, lab, "/settings?tab=core");
    await pick(page.getByRole("combobox", { name: "运行模式" }), "direct");
    await expectClosed("direct");
    await openConnections();

    await page.getByRole("button", { name: "快捷导航" }).click();
    const commands = page.getByRole("dialog", { name: "前往工作区" });
    await commands.getByRole("combobox").fill("全局模式");
    await commands.getByRole("option", { name: "全局模式" }).click();
    await expectClosed("global");
    await openConnections();

    await page.getByRole("heading", { name: "设置", exact: true }).click();
    await page.keyboard.press("Shift+j");
    await expectClosed("rule");
    await evidence(info, "proxy-mode-cleanup", {
      core: (await lab.engine("/version")).version,
      heldConnections: existing.length,
      preserved: ["disabled preference", "repeated mode", "other runtime field"],
      clearedFrom: ["proxies", "runtime settings", "command menu", "keyboard shortcut"],
    });
  });
});
