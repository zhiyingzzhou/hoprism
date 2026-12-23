import { answer, pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const control = (page) => page.getByRole("switch", { name: "虚拟网卡模式", exact: true });
const getState = async (page, lab) =>
  (await page.request.get(`${lab.origin}/api/backends/primary/tun`)).json();

test("TUN status follows the panel language even while the new explanation is loading", async ({
  page,
  lab,
}) => {
  const english = Promise.withResolvers();
  await page.route("**/api/backends/primary/tun", async (route) => {
    if (route.request().headers()["accept-language"] === "en-US") await english.promise;
    await route.continue();
  });
  try {
    await openPage(page, lab, "/settings");
    const chineseNote = page.getByText(/未提供设备和权限检查结果/);
    await expect(chineseNote).toBeVisible();
    await pick(page.getByRole("combobox", { name: "界面语言" }), "English");
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    expect(await chineseNote.isVisible()).toBe(false);
  } finally {
    english.resolve();
  }
  const toggle = page.getByRole("switch", { name: "TUN Mode" });
  await expect(toggle).toHaveAccessibleDescription(/TUN device capabilities/);
  await toggle.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(toggle).toBeChecked();
  await pick(page.getByRole("combobox", { name: "Language" }), "简体中文");
  await expect(control(page)).toHaveAccessibleDescription(/已开启/);
  await expect(control(page)).toBeChecked();
});

test("a remote controller without a device report stays unknown, requires confirmation and verifies its new state", async ({
  page,
  lab,
}, info) => {
  const writes = () => lab.replay.requests.get("PATCH /configs") ?? 0;
  await openPage(page, lab, "/settings");
  const toggle = control(page);
  await expect(page.getByRole("button", { name: "虚拟网卡设置" })).toHaveCount(0);
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAccessibleDescription(/未提供设备和权限检查结果/);
  await toggle.click();
  await answer(page, false);
  expect(writes()).toBe(0);
  await toggle.click();
  await answer(page, true);
  await expect(toggle).toBeChecked();
  expect(writes()).toBe(1);
  await openPage(page, lab, "/settings?tab=core");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await answer(page, true);
  await expect(toggle).not.toBeChecked();
  expect(writes()).toBe(2);
  await evidence(info, "remote-tun", {
    unknownNotBlocked: true,
    cancelWrites: 0,
    explicitWrites: 2,
    acrossPages: true,
  });
});

test.describe("isolated Linux TUN", () => {
  test.skip(
    process.env.HOPRISM_DOCKER_TUN_TEST !== "1",
    "Requires local Docker with TUN available in an isolated container",
  );
  test.use({ realEngine: true, dockerTun: true });
  test("the settings gear edits the same running device, detects stale editors and keeps cancel read-only", async ({
    page,
    lab,
    context,
  }, info) => {
    test.setTimeout(100000);
    const current = async () => (await lab.engine("/configs")).tun;
    const before = await current();
    const exported = () =>
      page.request.get(`${lab.origin}/api/backends/primary/export/config.yaml`);
    expect((await exported()).status()).toBe(200);
    const open = async (tab) => {
      await tab.getByRole("button", { name: "虚拟网卡设置", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "虚拟网卡模式", exact: true });
      await expect(dialog.getByLabel("最大传输单元", { exact: true })).toBeEnabled();
      return dialog;
    };
    await openPage(page, lab, "/settings");
    let dialog = await open(page);
    await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
    await dialog.getByLabel("最大传输单元", { exact: true }).fill("1399");
    await dialog.getByRole("button", { name: "取消" }).click();
    expect(await current()).toEqual(before);
    if (info.project.name === "desktop")
      await expect(page.getByRole("button", { name: "虚拟网卡设置", exact: true })).toBeFocused();
    dialog = await open(page);
    await dialog
      .getByRole("group", { name: "TUN 模式堆栈" })
      .getByRole("button", { name: "Mixed" })
      .click();
    await dialog
      .getByRole("group", { name: "DNS 模式" })
      .getByRole("button", { name: "原生", exact: true })
      .click();
    await dialog.getByLabel("最大传输单元", { exact: true }).fill("1400");
    await dialog.getByRole("switch", { name: "严格路由" }).click();
    await dialog
      .getByRole("textbox", { name: "DNS 劫持", exact: true })
      .fill("any:53, tcp://[::1]:53");
    const routes = dialog.getByRole("textbox", { name: "排除自定义网段", exact: true });
    const autoRoute = dialog.getByRole("switch", { name: "自动设置全局路由", exact: true });
    await expect(routes).toBeDisabled();
    await autoRoute.click();
    await routes.fill("fd00::/8");
    await routes.press("Enter");
    await routes.fill("invalid");
    await dialog.getByRole("button", { name: "新建" }).click();
    await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "删除 invalid" }).click();
    await dialog.getByRole("button", { name: "高级", exact: true }).click();
    await expect(routes).toHaveValue("fd00::/8");
    await routes.fill("fd00::/8\n10.0.0.0/8");
    await dialog.getByRole("button", { name: "可视化", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "删除 10.0.0.0/8" })).toBeVisible();
    await autoRoute.click();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await current()).toMatchObject({
      enable: false,
      mtu: 1400,
      stack: "Mixed",
      "dns-mode": "native",
      "strict-route": true,
      "dns-hijack": ["any:53", "tcp://[::1]:53"],
      "route-exclude-address": ["10.0.0.0/8", "fd00::/8"],
    });
    const firstExport = await exported();
    expect(firstExport.status(), firstExport.ok() ? "" : await firstExport.text()).toBe(200);
    expect(await firstExport.text()).toMatch(/^\s*mtu:\s*1400$/m);
    await control(page).click();
    await answer(page, true);
    await expect(control(page)).toBeChecked();
    expect(await lab.tun.hasInterface()).toBe(true);
    const second = await context.newPage();
    await openPage(second, lab, "/settings?tab=core");
    const stale = await open(second);
    await stale.getByLabel("最大传输单元", { exact: true }).fill("1480");
    dialog = await open(page);
    await dialog.getByLabel("最大传输单元", { exact: true }).fill("1420");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    await stale.getByRole("button", { name: "保存", exact: true }).click();
    await expect(stale.getByRole("alert")).toContainText("参数已变化");
    await expect(stale.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
    await stale.getByRole("button", { name: "重新读取" }).click();
    await expect(stale.getByLabel("最大传输单元", { exact: true })).toHaveValue("1420");
    await stale.getByRole("button", { name: "重置为默认值" }).click();
    await expect(stale.getByLabel("最大传输单元", { exact: true })).toHaveValue("1500");
    await expect(
      stale.getByRole("switch", { name: "自动设置全局路由", exact: true }),
    ).toBeChecked();
    await stale.getByRole("button", { name: "取消" }).click();
    await second.close();
    expect(await current()).toMatchObject({
      enable: true,
      device: "hptest0",
      mtu: 1420,
      "auto-route": false,
      "strict-route": true,
    });
    expect(await lab.tun.hasInterface()).toBe(true);
    const finalExport = await exported();
    expect(finalExport.status(), finalExport.ok() ? "" : await finalExport.text()).toBe(200);
    const payload = await finalExport.text();
    expect(payload).toMatch(/^\s*mtu:\s*1420$/m);
    expect(payload).toMatch(/tun:\n(?:[^\n]+\n)*?\s+enable:\s*true/m);
    dialog = await open(page);
    await dialog.getByRole("button", { name: "重置为默认值" }).click();
    await expect(dialog.getByRole("textbox", { name: "虚拟网卡名称" })).toHaveValue("");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    const preset = await current();
    expect(preset).toMatchObject({
      enable: true,
      stack: "Mips",
      mtu: 1500,
      "auto-route": true,
      "auto-detect-interface": true,
    });
    expect(preset.device).toBeTruthy();
    expect(preset.device).not.toBe("hptest0");
    expect(await lab.tun.hasInterface(preset.device)).toBe(true);
    dialog = await open(page);
    await expect(dialog.getByRole("textbox", { name: "虚拟网卡名称" })).toHaveValue(preset.device);
    await dialog.getByRole("button", { name: "取消" }).click();
    await evidence(info, "tun-settings", {
      version: (await lab.engine("/version")).version,
      disabledAndEnabledWrites: true,
      staleRevisionRejected: true,
      cancelPreservedRuntime: true,
      interfaceVerified: true,
      exportVerified: true,
      resetAssignedDevice: true,
    });
  });
  test("three views report actual remote capabilities, diagnose a failed enable, and create/remove a real TUN interface", async ({
    page,
    lab,
  }, info) => {
    test.setTimeout(110000);
    await lab.tun.replace(false, false);
    const toggle = control(page),
      api = `${lab.origin}/api/backends/primary/tun`;
    const writes = [];
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url() === api) writes.push(request);
    });
    for (const path of ["/settings", "/", "/settings?tab=core"]) {
      await openPage(page, lab, path);
      await expect(toggle).toBeEnabled();
      await expect(toggle).toHaveAccessibleDescription(/未提供设备和权限检查结果/);
    }
    expect(writes).toHaveLength(0);
    for (const [device, netAdmin] of [
      [false, false],
      [true, false],
      [false, true],
    ]) {
      if (device || netAdmin) await lab.tun.replace(device, netAdmin);
      expect((await getState(page, lab)).availability).toBe("unknown");
      const blocked = await page.request.put(api, { data: { enable: true } });
      expect(blocked.status()).toBe(409);
      expect(await lab.tun.hasInterface()).toBe(false);
    }
    await lab.tun.replace(true, true);
    await expect(toggle).toBeEnabled();
    expect(await lab.tun.hasInterface()).toBe(false);
    expect(writes).toHaveLength(0);
    await toggle.click();
    await answer(page, false);
    expect(writes).toHaveLength(0);
    await toggle.click();
    await answer(page, true);
    await expect(toggle).toBeChecked();
    expect((await lab.engine("/configs")).tun.enable).toBe(true);
    expect(await lab.tun.hasInterface()).toBe(true);
    await openPage(page, lab, "/settings");
    await expect(toggle).toBeChecked();
    await toggle.click();
    await answer(page, true);
    await expect(toggle).not.toBeChecked();
    expect((await lab.engine("/configs")).tun.enable).toBe(false);
    expect(await lab.tun.hasInterface()).toBe(false);
    expect(writes).toHaveLength(2);
    expect((await getState(page, lab)).availability).toBe("unknown");
    await lab.tun.replace(false, false);
    await expect(toggle).toHaveAccessibleDescription(/未提供设备和权限检查结果/);
    const failure = page.waitForResponse(
      (result) => result.url() === api && result.request().method() === "PUT",
    );
    await toggle.click();
    await answer(page, true);
    expect((await failure).status()).toBe(409);
    await expect(toggle).toHaveAccessibleDescription(/开启未生效/);
    await expect(toggle).not.toBeChecked();
    expect(await lab.tun.hasInterface()).toBe(false);
    await evidence(info, "docker-tun", {
      kernel: (await lab.engine("/version")).version,
      isolatedBridge: true,
      autoRoute: false,
      pages: 3,
      missingBothRejected: true,
      missingDeviceRejected: true,
      missingCapabilityRejected: true,
      writesBeforeConsent: 0,
      realInterfaceCreated: true,
      realInterfaceRemoved: true,
      unknownActualFailureDetected: true,
    });
  });
});
