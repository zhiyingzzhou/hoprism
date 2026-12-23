import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Uses an isolated managed controller");

async function emptyGeometry(frame) {
  return frame.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const header = element
      .closest(".page-shell")
      .querySelector(".page-head")
      .getBoundingClientRect();
    const heading = element.querySelector("h2").getBoundingClientRect();
    const actions = element.lastElementChild.getBoundingClientRect();
    const viewport = element.closest('[data-slot="scroll-area-viewport"]');
    const scope = viewport.getBoundingClientRect();
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      ordered:
        rect.top >= header.bottom && heading.bottom <= actions.top && actions.bottom <= rect.bottom,
      centerOffset: Math.abs((scope.left + scope.right - rect.left - rect.right) / 2),
      overflow: viewport.scrollWidth - viewport.clientWidth,
      surface: getComputedStyle(element).backgroundColor,
    };
  });
}

test("a remote configuration takes precedence over an empty subscription library", async ({
  page,
  lab,
}, info) => {
  const ungroupedConfig = { "proxy-groups": [], rules: ["MATCH,DIRECT"] };
  await openPage(page, lab, "/proxies");
  await expect(page.locator('[data-proxy-header="LAB"]').first()).toBeVisible();
  await lab.reloadEngine({ ...ungroupedConfig, proxies: [{ name: "Office", type: "direct" }] });
  await page.reload();
  const ungrouped = page.getByRole("region", { name: "暂无代理组" });
  await expect(ungrouped.getByText("已读取到节点。")).toBeVisible();
  await expect(page.getByRole("heading", { name: "尚未导入订阅" })).toHaveCount(0);
  await lab.reloadEngine(ungroupedConfig);
  await page.getByRole("button", { name: "重新读取" }).click();
  const guide = page.getByRole("region", { name: "尚未导入订阅" });
  const profiles = guide.getByRole("link", { name: "前往订阅" });
  const layouts = [];
  for (const skin of ["flow", "classic"]) {
    for (const theme of ["light", "dark"]) {
      const saved = await page.request.patch(`${lab.origin}/api/settings`, {
        data: { skin, theme },
      });
      await expect(saved).toBeOK();
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(profiles).toHaveAttribute("href", "/profile");
      await expect(guide.locator("a,button")).toHaveCount(1);
      await expect(guide.getByRole("list")).toHaveCount(0);
      await profiles.focus();
      await expect(profiles).toBeFocused();
      await expect(profiles).toBeInViewport({ ratio: 1 });
      const box = await emptyGeometry(guide);
      expect(box).toMatchObject({ ordered: true, overflow: 0 });
      expect(box.centerOffset).toBeLessThanOrEqual(1);
      expect(box.surface).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
      layouts.push({ skin, theme, ...box });
      if (process.env.HOPRISM_EVIDENCE_DIR)
        await info.attach(`proxy-empty-${skin}-${theme}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
    }
  }
  await evidence(info, "standalone-proxy-empty", { viewport: page.viewportSize(), layouts });
});

test("proxy page distinguishes the library, real groups, and a controller read failure", async ({
  page,
  lab,
}, info) => {
  const scope = `${lab.origin}/api/backends/primary`;
  const controllerError = `隔离测试：控制器断开 ${"long-controller-name.".repeat(12)}invalid`;
  let mode = "empty";
  let releaseHeldProxies = null;
  const writes = [];
  await page.route(`${scope}/core`, async (route) => {
    const { op } = route.request().postDataJSON();
    if (op === "proxies" && mode === "hold-until-click") {
      await new Promise((resolve) => {
        const prev = releaseHeldProxies;
        releaseHeldProxies = () => {
          prev?.();
          resolve();
        };
      });
    }
    if (op === "proxies" && mode === "offline")
      return route.fulfill({ status: 502, json: { message: controllerError } });
    if (op === "proxies" && mode === "empty") return route.fulfill({ json: { proxies: {} } });
    if (["restart", "select", "unfix", "patch"].includes(op)) writes.push(op);
    return route.continue();
  });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  await openPage(page, lab, "/proxies");
  await expect(heading("尚未导入订阅")).toBeVisible();
  await page.getByRole("link", { name: "前往订阅" }).click();
  await expect(page.getByRole("heading", { name: "订阅", exact: true })).toBeVisible();
  const imported = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
    headers: lab.sourceHeaders,
    data: {
      name: "Available",
      content: JSON.stringify({
        hosts: { "preview-office.test": "192.0.2.47" },
        proxies: [{ name: "Office", type: "direct" }],
        "proxy-groups": [{ name: "Local policy", type: "select", proxies: ["DIRECT", "Office"] }],
        rules: ["MATCH,Local policy"],
      }),
      interval: 0,
      url: "",
      override: "",
    },
  });
  expect(imported.status()).toBe(201);
  let finishReading;
  const readingState = new Promise((resolve) => {
    finishReading = resolve;
  });
  await page.route(
    `${scope}/state`,
    async (route) => {
      await readingState;
      await route.continue();
    },
    { times: 1 },
  );
  await openPage(page, lab, "/proxies");
  const loading = page.getByRole("status", { name: "正在读取订阅" });
  let placeholder;
  try {
    await expect(loading).toBeVisible();
    await expect(heading("尚未激活订阅")).toHaveCount(0);
    placeholder = await loading.locator('[data-shape="rect"]').boundingBox();
  } finally {
    finishReading();
  }
  const inactive = page.getByRole("region", { name: "尚未激活订阅" });
  const activate = inactive.getByRole("link", { name: "前往订阅" });
  await expect(activate).toBeVisible();
  const resolved = await activate.boundingBox();
  for (const dimension of ["x", "y", "width", "height"])
    expect(
      Math.abs(resolved[dimension] - placeholder[dimension]),
      `subscription action ${dimension} after loading`,
    ).toBeLessThanOrEqual(1);
  await activate.click();
  await page.getByRole("button", { name: "Available", exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(`${scope}/state`)).json()).profile)
    .toBe((await imported.json()).id);
  const menu = page.getByRole("menu");
  const measureMenu = () =>
    menu.evaluate((list) => {
      const first = list.querySelector('[role="menuitem"]');
      const style = getComputedStyle(first);
      return {
        width: list.offsetWidth,
        rowHeight: first.offsetHeight,
        lineHeight: style.lineHeight,
        padding: style.padding,
      };
    });
  await page.getByRole("button", { name: "Available 菜单" }).click();
  const subscriptionMenu = await measureMenu();
  await page.keyboard.press("Escape");
  await openPage(page, lab, "/proxies");
  const missing = page.getByRole("region", { name: "暂无代理信息" });
  await expect(missing).toBeVisible();
  const more = missing.getByRole("button", { name: "更多操作" });
  const item = (name) => menu.getByRole("menuitem", { name, exact: true });
  await expect(missing.getByRole("list")).toHaveCount(0);
  await expect(menu).toHaveCount(0);
  if (info.project.name === "mobile") {
    await page.setViewportSize({ width: 320, height: 470 });
    await more.scrollIntoViewIfNeeded();
    await expect(more).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  const anchor = await more.boundingBox();
  await more.press("Enter");
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await expect(item("前往订阅")).toBeFocused();
  await expect(item("查看日志")).toBeVisible();
  expect(await measureMenu()).toEqual(subscriptionMenu);
  await expect(menu).toBeInViewport({ ratio: 1 });
  if (info.project.name === "desktop") {
    const popup = await menu.boundingBox();
    expect(popup.x + popup.width).toBeCloseTo(anchor.x + anchor.width, 0);
    expect(popup.y).toBeGreaterThanOrEqual(anchor.y + anchor.height);
  }
  await page.keyboard.press("End");
  await expect(item("重启内核")).toBeFocused();
  await page.keyboard.press("Enter");
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("重启当前内核");
  await confirmation.getByRole("button", { name: "取消" }).press("Enter");
  await expect(more).toBeFocused();
  expect(writes).toEqual([]);
  mode = "offline";
  await page.getByRole("button", { name: "重新读取" }).click();
  const failed = page.getByRole("region", { name: "读取代理信息失败" });
  const reason = failed.getByRole("alert");
  await expect(reason).toHaveText(controllerError);
  await expect(page.getByText(controllerError, { exact: true })).toHaveCount(1);
  const errorBox = await emptyGeometry(failed);
  expect(errorBox.overflow).toBe(0);
  const fitsCard = await reason.evaluate((element) => {
    const bounds = element.closest("section").getBoundingClientRect();
    return [...element.getClientRects()].every(
      (line) => line.left >= bounds.left && line.right <= bounds.right + 1,
    );
  });
  expect(fitsCard, "long controller errors wrap inside the card").toBe(true);
  if (process.env.HOPRISM_EVIDENCE_DIR)
    await info.attach("proxy-error-wrap", {
      body: await failed.screenshot(),
      contentType: "image/png",
    });
  const errorMenu = failed.getByRole("button", { name: "更多操作" });
  await errorMenu.press("Enter");
  await expect(menu.getByRole("menuitem")).toHaveCount(2);
  await expect(item("检查后端")).toBeVisible();
  await expect(item("查看日志")).toHaveAttribute("href", "/logs");
  await page.keyboard.press("Escape");
  await expect(errorMenu).toBeFocused();
  await errorMenu.press("Enter");
  await item("查看日志").click();
  await expect(page).toHaveURL(`${lab.origin}/logs`);
  await page.goBack();
  await expect(failed).toBeVisible();
  const reloadBtn = failed.getByRole("button", { name: "重新读取" });
  await expect(reloadBtn).toBeVisible();
  mode = "hold-until-click";
  try {
    await reloadBtn.click();
  } finally {
    mode = "real";
    releaseHeldProxies?.();
    releaseHeldProxies = null;
  }
  await expect(page.locator('[data-proxy-header="Local policy"]').first()).toBeVisible();
  await openPage(page, lab, "/settings");
  const openPreview = async (label) => {
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${scope}/runtime-profile`),
      page.getByRole("button", { name: label, exact: true }).click(),
    ]);
    expect(response.ok()).toBe(true);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(response.request().headers()["x-hoprism-source"]).toBeTruthy();
    return response.json();
  };
  const displayed = await openPreview("当前配置");
  expect(displayed).toContain("preview-office.test");
  expect(displayed).toContain("name: Office");
  expect(displayed).not.toContain("secret:");
  expect(displayed).not.toContain("now:");
  const editor = page.getByRole("dialog", { name: "当前配置" });
  await expect(editor.locator(".view-lines")).toContainText("preview-office.test");
  await expect(editor.getByRole("button", { name: "保存" })).toHaveCount(0);
  await editor.getByRole("button", { name: "关闭" }).click();
  await openPage(page, lab, "/profile");
  expect(await openPreview("查看运行时订阅")).toBe(displayed);
  await expect(editor.locator(".view-lines")).toContainText("preview-office.test");
  await editor.getByRole("button", { name: "关闭" }).click();
  expect(writes).toEqual([]);
  await evidence(info, "aligned-recovery", {
    libraryStates: 3,
    delayedStateChecked: true,
    controllerFailureSimulated: true,
    realGroupAfterRetry: true,
    settingsUsesReadOnlyMonaco: true,
    settingsAndSubscriptionsShowSameVerifiedYaml: true,
    noSelectionOrRestart: true,
  });
});

test("chain mode distinguishes an empty library from a saved subscription", async ({
  page,
  lab,
}, info) => {
  const resume = Promise.withResolvers();
  await page.route(
    `${lab.origin}/api/backends/primary/profiles`,
    async (route) => {
      await resume.promise;
      await route.continue();
    },
    { times: 1 },
  );
  let skeleton;
  try {
    await openPage(page, lab, "/proxies?chain=1");
    await page.getByRole("button", { name: "我明白，开启" }).click();
    const reading = page.getByRole("status", { name: "正在读取订阅" });
    await expect(reading).toBeVisible();
    await expect(reading.getByRole("link")).toHaveCount(0);
    skeleton = await emptyGeometry(reading.locator(".panel-empty"));
  } finally {
    resume.resolve();
  }
  const empty = page.getByRole("region", { name: "尚未导入订阅" });
  await expect(empty).toBeVisible();
  const resolved = await emptyGeometry(empty);
  expect(resolved).toEqual(skeleton);
  await evidence(info, "chain-empty-loading", {
    viewport: page.viewportSize(),
    skeleton,
    resolved,
  });
  await empty.getByRole("link", { name: "前往订阅" }).press("Enter");
  await expect(page).toHaveURL(`${lab.origin}/profile`);
  const saved = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
    headers: lab.sourceHeaders,
    data: {
      name: "草稿订阅",
      content: "rules: ['MATCH,DIRECT']",
      interval: 0,
      url: "",
      override: "",
    },
  });
  await expect(saved).toBeOK();
  await openPage(page, lab, "/proxies");
  await expect(page.getByRole("heading", { name: "链式代理模式" })).toBeVisible();
  const inactive = page.getByRole("region", { name: "尚未激活订阅" });
  await inactive.getByRole("link", { name: "前往订阅" }).click();
  await expect(page.getByRole("button", { name: "草稿订阅", exact: true })).toBeVisible();
});

test("a remote Smart instance exposes logs in the actions menu when its proxy list is empty", async ({
  page,
  lab,
}) => {
  const instance = await lab.newReplayBackend();
  for (const name of Object.keys(instance.core.proxies)) delete instance.core.proxies[name];
  const saved = await page.request.post(`${lab.origin}/api/backends`, {
    data: {
      name: "远程 Smart",
      kind: "smart",
      url: instance.core.url,
      secret: instance.credential,
    },
  });
  await expect(saved).toBeOK();
  await openPage(page, lab, "/proxies");
  await pick(page.getByRole("combobox", { name: "当前后端" }), "远程 Smart");
  const empty = page.getByRole("region", { name: "暂无代理信息" });
  await expect(empty.getByRole("button", { name: "重新读取", exact: true })).toBeVisible();
  await empty.getByRole("button", { name: "更多操作", exact: true }).press("Enter");
  const logs = page.getByRole("menuitem", { name: "查看日志", exact: true });
  await expect(logs).toHaveAttribute("href", "/logs");
  await logs.press("Enter");
  await expect(page).toHaveURL(`${lab.origin}/logs`);
});
