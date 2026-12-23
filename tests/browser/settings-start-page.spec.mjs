import { controlTabKeys, pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("startup preference affects a bare cold entry and respects navigation and deep links", async ({
  page,
  browser,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const search = page.getByRole("searchbox", { name: "搜索设置" });
  await search.fill("启动");
  const choice = page.getByRole("combobox", { name: "启动页面" });
  await choice.click();
  await expect(page.getByRole("option")).toHaveText([
    "首页",
    "代理",
    "订阅",
    "连接",
    "规则",
    "日志",
    "测试",
    "设置",
  ]);
  await page.keyboard.press("Escape");
  await pick(choice, "日志");
  await expect(choice).toHaveText("日志");
  const otherBrowser = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  try {
    const firstVisit = await otherBrowser.newPage();
    await openPage(firstVisit, lab, "/");
    await expect(firstVisit).toHaveURL(`${lab.origin}/logs`);
  } finally {
    await otherBrowser.close();
  }
  await openPage(page, lab, "/");
  await expect(page).toHaveURL(`${lab.origin}/logs`);
  await page.keyboard.press("Alt+1");
  await expect(page).toHaveURL(`${lab.origin}/`);
  await page.keyboard.press("Alt+2");
  await expect(page).toHaveURL(`${lab.origin}/proxies`);
  await page.goBack();
  await expect(page).toHaveURL(`${lab.origin}/`);
  for (const path of ["/?from=bookmark", "/#overview", "/settings?tab=dns"]) {
    await openPage(page, lab, path);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page).toHaveURL(lab.origin + path);
  }
});

test("a controller that acknowledges a runtime edit without applying it keeps the observed value", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const toggle = page.getByRole("switch", { name: "局域网连接" });
  await expect(toggle).toBeEnabled();
  const initial = await toggle.isChecked();
  let writes = 0;
  await page.route("**/api/backends/primary/core", async (route) => {
    if (route.request().postDataJSON()?.op !== "patch") return route.continue();
    writes++;
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await toggle.click();
  await expect(page.getByRole("alert")).toContainText("内核返回的 allow-lan 与提交值不同");
  await expect(toggle).toHaveAttribute("aria-checked", String(initial));
  expect(writes).toBe(1);
});

const logLevelHelp = "仅影响内核的日志输出。面板的实时日志可单独筛选。";
const explanations = [
  ["DNS 覆写说明", "DNS 覆写开关按订阅独立保存，仅对对应订阅生效。"],
  [
    "统一延迟说明",
    "开启统一延迟时，会进行两次延迟测试，以消除连接握手等带来的不同类型节点的延迟差异。",
  ],
  ["日志等级说明", logLevelHelp],
];

test.describe("Mihomo settings gears", () => {
  test.use({ realEngine: true, trackedEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Requires a local Mihomo executable");

  test("TUN and PAC settings support keyboard access and restore focus on close", async ({
    page,
    lab,
    isMobile,
    browser,
    browserName,
  }, info) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
    await openPage(page, lab, "/settings");
    const before = await lab.engine("/configs");
    const { next: tab, previous: reverseTab } = controlTabKeys(browserName);
    const tooltip = page.getByRole("tooltip");
    const heading = page.getByRole("heading", { name: "设置", exact: true });
    const gears = [
      {
        action: "虚拟网卡设置",
        title: "虚拟网卡模式",
        help: /TUN（虚拟网卡）模式接管内核所在网络的流量，启用时无须打开系统代理/,
        previous: page.getByRole("button", { name: "自定义设置页", exact: true }),
        next: page.getByRole("button", { name: "重新检测虚拟网卡", exact: true }),
      },
      {
        action: "代理自动配置（PAC）",
        title: "代理自动配置（PAC）",
        previous: page.getByRole("switch", { name: "虚拟网卡模式", exact: true }),
        next: page.getByRole("button", { name: "内核监听", exact: true }),
      },
    ];
    for (const { action, title, help, previous, next } of gears) {
      const gear = page.getByRole("button", { name: action, exact: true });
      if (isMobile) {
        await gear.tap();
      } else {
        if (help) {
          await gear.hover();
          await expect(tooltip).toHaveText(help);
          await expect(gear).toHaveAccessibleDescription(help);
          await page.keyboard.press("Escape");
          await expect(tooltip).toBeHidden();
        }
        await heading.hover();
        for (const [neighbor, key] of [
          [previous, tab],
          [next, reverseTab],
        ]) {
          await expect(neighbor).toBeEnabled();
          await neighbor.focus();
          await expect(neighbor).toBeFocused();
          await page.keyboard.press(key);
          await expect(gear).toBeFocused();
          if (help) {
            await expect(tooltip).toHaveText(help);
            await expect(gear).toHaveAccessibleDescription(help);
            await page.keyboard.press("Escape");
            await expect(tooltip).toBeHidden();
            await expect(gear).toBeFocused();
          }
        }
        await page.keyboard.press("Enter");
      }
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      if (action === "虚拟网卡设置") {
        await expect(
          dialog
            .getByRole("group", { name: "TUN 模式堆栈" })
            .getByRole("button", { name: "System", exact: true }),
        ).toBeVisible();
        await expect(
          dialog.getByRole("spinbutton", { name: "最大传输单元", exact: true }),
        ).toBeVisible();
      } else {
        await expect(dialog.getByText(/PAC URL 填入设备的自动代理设置/)).toBeVisible();
        await expect(
          dialog.getByRole("textbox", { name: "PAC 代理地址", exact: true }),
        ).toBeVisible();
      }
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await expect(dialog).toBeHidden();
      if (!isMobile) await expect(gear).toBeFocused();
    }
    expect(await lab.engine("/configs")).toEqual(before);
    if (!isMobile)
      await evidence(info, "gear-keyboard", {
        browser: browser.version(),
        core: (await lab.engine("/version")).version,
        platform: process.platform,
        keys: { next: tab, previous: reverseTab, dismiss: "Escape", open: "Enter" },
        gears: gears.map(({ action }) => action),
        tunHelpAccessible: true,
        focusKeptAfterTooltipDismissal: true,
        focusRestoredAfterDialogClose: true,
        configurationPreserved: true,
      });
  });
});

test.describe("Mihomo log level", () => {
  test.use({ realEngine: true, trackedEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Requires a local Mihomo executable");

  test("Silent still delivers new connection events to the panel log stream", async ({
    page,
    lab,
  }, info) => {
    await openPage(page, lab, "/settings");
    const level = page.getByRole("combobox", { name: "日志等级" });
    await pick(level, "Silent");
    await expect(level).toHaveText("Silent");
    expect((await lab.engine("/configs"))["log-level"]).toBe("silent");

    await openPage(page, lab, "/logs");
    await expect(page.getByText("实时流已连接", { exact: true })).toBeVisible();
    await lab.tracked.open(0);
    const connection = page
      .locator("[data-log-id]")
      .filter({ hasText: `127.0.0.1:${lab.tracked.ports[0]}` });
    await expect(connection.filter({ hasText: /info/i }).first()).toBeVisible();
    await evidence(info, "silent-live-logs", {
      core: (await lab.engine("/version")).version,
      confirmedLevel: "silent",
      receivedEvent: "info",
    });
  });
});

test("setting explanations open on hover and keyboard focus and close on leave or Escape", async ({
  page,
  lab,
  browserName,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  await openPage(page, lab, "/settings");
  const tooltip = page.getByRole("tooltip");
  const heading = page.getByRole("heading", { name: "设置", exact: true });
  const readTooltipStyle = () =>
    tooltip.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        backgroundColor: cs.backgroundColor,
        color: cs.color,
        borderRadius: cs.borderRadius,
        fontSize: cs.fontSize,
        zIndex: cs.zIndex,
      };
    });
  let helpStyle = null;
  for (const [name, text] of explanations) {
    const trigger = page.getByRole("button", { name });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.hover();
    await expect(tooltip).toHaveCount(1);
    await expect(tooltip).toBeVisible();
    await tooltip.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
    await expect(tooltip).toHaveText(text);
    await expect(trigger).toHaveAttribute("aria-describedby", await tooltip.getAttribute("id"));
    if (!isMobile) {
      const triggerBox = await trigger.boundingBox();
      const tipBox = await tooltip.boundingBox();
      expect(triggerBox && tipBox).toBeTruthy();
      expect(tipBox.y + tipBox.height).toBeLessThanOrEqual(triggerBox.y + 1);
      expect(
        Math.abs(tipBox.x + tipBox.width / 2 - (triggerBox.x + triggerBox.width / 2)),
      ).toBeLessThanOrEqual(2);
      helpStyle ??= await readTooltipStyle();
    }
    await heading.hover();
    await expect(tooltip).toBeHidden();
  }

  if (!isMobile) {
    const panelTrigger = page.getByRole("button", { name: "内核监听", exact: true });
    await panelTrigger.scrollIntoViewIfNeeded();
    await panelTrigger.hover();
    await expect(tooltip).toHaveCount(1);
    await expect(tooltip).toBeVisible();
    await tooltip.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
    await expect(tooltip).toHaveText("内核监听");
    const tipId = await tooltip.getAttribute("id");
    expect(tipId).toBeTruthy();
    await expect(panelTrigger).toHaveAttribute("aria-describedby", new RegExp(`\\b${tipId}\\b`));
    const triggerBox = await panelTrigger.boundingBox();
    const tipBox = await tooltip.boundingBox();
    expect(triggerBox && tipBox).toBeTruthy();
    expect(tipBox.y + tipBox.height).toBeLessThanOrEqual(triggerBox.y + 1);
    expect(
      Math.abs(tipBox.x + tipBox.width / 2 - (triggerBox.x + triggerBox.width / 2)),
    ).toBeLessThanOrEqual(2);
    expect(await readTooltipStyle()).toEqual(helpStyle);
    await heading.hover();
    await expect(tooltip).toBeHidden();
  }

  await page.getByRole("combobox", { name: "日志等级" }).focus();
  await page.keyboard.press(controlTabKeys(browserName).previous);
  const trigger = page.getByRole("button", { name: "日志等级说明" });
  await expect(trigger).toBeFocused();
  await expect(tooltip).toHaveText(logLevelHelp);
  await page.keyboard.press("Escape");
  await expect(tooltip).toBeHidden();
  await expect(trigger).toBeFocused();
});

test.describe("settings with touch input", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 720 } });

  test("setting explanations open by tap and close when tapping outside", async ({ page, lab }) => {
    await openPage(page, lab, "/settings");
    const tooltip = page.getByRole("tooltip");
    const search = page.getByRole("searchbox", { name: "搜索设置" });
    for (const [name, text] of explanations) {
      await page.getByRole("button", { name }).tap();
      await expect(tooltip).toHaveText(text);
      await search.tap();
      await expect(tooltip).toBeHidden();
    }
  });
});

for (const skin of ["classic", "flow"]) {
  test(`${skin} settings and explanations fit a 320px viewport in light and dark`, async ({
    page,
    lab,
  }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    const settings = await page.request.patch(`${lab.origin}/api/settings`, {
      data: { skin, theme: "system" },
    });
    expect(settings.ok(), await settings.text()).toBe(true);
    await openPage(page, lab, "/settings");
    const root = page.locator("html");
    const content = page.locator(".settings-home-page .page-scroll");
    const trigger = page.getByRole("button", { name: "日志等级说明" });
    const tooltip = page.getByRole("tooltip");
    await expect(root).toHaveAttribute("data-skin", skin);
    await expect(trigger).toBeVisible();
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(root).toHaveAttribute("data-theme", theme);
      const overflow = await content.evaluate(async (scroll) => {
        await document.fonts.ready;
        const elements = [
          document.documentElement,
          scroll,
          ...scroll.querySelectorAll(".setting-group li"),
        ];
        return elements
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map((element) => element.textContent?.trim().slice(0, 100));
      });
      expect(overflow, `${skin} ${theme} horizontal overflow`).toEqual([]);
      await trigger.click();
      await expect(tooltip).toHaveText(logLevelHelp);
      await expect
        .poll(
          async () => {
            const { x, width } = await tooltip.boundingBox();
            return Math.max(-x, x + width - 320);
          },
          { message: `${skin} ${theme} tooltip extends outside the viewport` },
        )
        .toBeLessThanOrEqual(1);
      await page.keyboard.press("Escape");
      await expect(tooltip).toBeHidden();
    }
  });
}

test("a delayed dictionary retries after a network failure and switches labels together", async ({
  page,
  lab,
}) => {
  const release = Promise.withResolvers();
  const dictionary = /\/en-US-[\w-]+\.js$/;
  let attempts = 0;
  await page.route(dictionary, async (route) => {
    attempts += 1;
    if (attempts === 1) return route.abort("failed");
    await release.promise;
    await route.continue();
  });
  try {
    await openPage(page, lab, "/settings");
    const search = page.getByRole("searchbox", { name: "搜索设置" });
    await expect(search).toBeVisible();
    const initial = await search.elementHandle();
    await page.getByRole("button", { name: "主题设置", exact: true }).click();
    const theme = page.getByRole("dialog", { name: "主题设置", exact: true });
    await pick(
      theme.getByRole("combobox", { name: "界面语言 / Language", exact: true }),
      "English",
    );
    await theme.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(() => attempts).toBe(2);
    await expect(theme).toBeHidden();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(search).toBeVisible();
    release.resolve();
    await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
    await expect(page.getByRole("searchbox", { name: "Search settings" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    expect(await initial.evaluate((element) => element.isConnected)).toBe(true);
    await page.getByRole("button", { name: "Theme Settings", exact: true }).click();
    const english = page.getByRole("dialog", { name: "Theme Settings", exact: true });
    await pick(
      english.getByRole("combobox", { name: "Language / 界面语言", exact: true }),
      "简体中文",
    );
    await english.getByRole("button", { name: "Save", exact: true }).click();
    await expect(search).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  } finally {
    release.resolve();
    await page.unroute(dictionary);
  }
});
