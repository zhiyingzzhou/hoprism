import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { controlTabKeys, settledScrollTop } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const longName = `实验室主控制器 · ${"LongControllerName".repeat(4)}`;

for (const skin of ["flow", "classic"]) {
  test.describe(skin, () => {
    test("short windows keep every navigation link reachable with traffic expanded", async ({
      page,
      lab,
      browserName,
    }, info) => {
      const mobile = info.project.name === "mobile";
      await page.setViewportSize({ width: mobile ? 640 : 1040, height: 350 });
      expect(
        (await page.request.patch(`${lab.origin}/api/settings`, { data: { skin } })).ok(),
      ).toBe(true);
      await openPage(page, lab, "/rules");
      await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
      await expect(page.getByRole("button", { name: "刷新规则" })).toBeVisible();
      if (mobile) await page.getByRole("button", { name: "打开导航" }).click();
      const traffic = page.getByRole("button", { name: "实时状态" });
      if ((await traffic.getAttribute("aria-expanded")) !== "true") await traffic.click();
      const links = page.getByRole("navigation", { name: "主导航" }).getByRole("link");
      await expect(links).toHaveCount(8);
      const graph = page.getByRole("button", { name: "切换流量图样式" });
      await expect(graph).toBeVisible();
      const entry = page.getByRole("button", { name: mobile ? "关闭导航" : "快捷导航" });
      const viewport = page.locator(".sidebar-nav-scroll");
      const { next, previous } = controlTabKeys(browserName);
      const pageOffsets = () =>
        page.evaluate(() =>
          [
            document.scrollingElement,
            ...document.querySelectorAll(
              'main.content, main.content [data-slot="scroll-area-viewport"]',
            ),
          ].map((node) => [node.scrollLeft, node.scrollTop]),
        );
      const walk = async (controls, key) => {
        for (const control of controls) {
          await page.keyboard.press(key);
          if (await viewport.evaluate((node) => node === document.activeElement)) {
            await expect(viewport).toBeInViewport({ ratio: 0.98 });
            await page.keyboard.press(key);
          }
          await expect(control).toBeFocused();
          await expect(control).toBeInViewport({ ratio: 0.98 });
        }
      };
      const update = viewport.getByRole("button", { name: "版本与更新" });
      const controls = [...(await links.all()), update, traffic, graph];
      const pageBefore = await pageOffsets();
      await entry.focus();
      await walk(controls, next);
      const scrollWindow = await viewport.evaluate((element) => ({
        top: element.scrollTop,
        viewportHeight: element.clientHeight,
        contentHeight: element.scrollHeight,
      }));
      expect(scrollWindow.top).toBeGreaterThan(0);
      await walk([...controls.slice(0, -1).reverse(), entry], previous);
      expect(await pageOffsets()).toEqual(pageBefore);
      await evidence(info, `short-window-scroll-${skin}`, {
        ...scrollWindow,
        visitedInBothDirections: controls.length,
        pageScroll: pageBefore,
      });
      if (mobile) await page.getByRole("button", { name: "关闭导航" }).click();
      await expect(page.getByRole("combobox", { name: "当前后端" })).toBeInViewport();
    });
  });
}

async function openWithLongName(page, lab) {
  const extra = await lab.newReplayBackend();
  const response = await page.request.post(`${lab.origin}/api/backends`, {
    data: { kind: "mihomo", name: longName, url: extra.core.url, secret: extra.credential },
  });
  expect(response.ok()).toBe(true);
  const backends = await (await page.request.get(`${lab.origin}/api/backends`)).json();
  const { id } = backends.find((backend) => backend.name === longName);
  await page.addInitScript((value) => localStorage.setItem("hoprism.backend", value), id);
  await openPage(page, lab, "/rules");
  await expect(page.getByRole("combobox", { name: "当前后端" })).toHaveText(longName);
  await expect(page.locator("[data-rule-index]").first()).toBeVisible();
}

async function capture(page, info, name) {
  const directory = process.env.HOPRISM_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: join(directory, `${info.project.name}-${name}.png`),
    animations: "disabled",
    scale: "css",
  });
}

async function toolsBounds(page) {
  return page.locator(".topbar").evaluate((bar) => {
    const box = (element) => {
      const { left, right, width } = element.getBoundingClientRect();
      return { left, right, width };
    };
    const measured = [...bar.querySelectorAll("button, .hoprism-logo")]
      .filter((element) => element.getBoundingClientRect().width)
      .map(box);
    return { bar: box(bar), measured };
  });
}

function expectOrdered({ bar, measured }) {
  let edge = bar.left;
  for (const item of measured) {
    expect(item.left, JSON.stringify(measured)).toBeGreaterThanOrEqual(edge - 0.5);
    expect(item.right).toBeLessThanOrEqual(bar.right + 0.5);
    edge = item.right;
  }
}

async function switchBack(page) {
  const picker = page.getByRole("combobox", { name: "当前后端" });
  await picker.click();
  const menu = page.getByRole("listbox");
  const longOption = menu.getByRole("option", { name: longName });
  await expect(longOption).toBeVisible();
  expect(await menu.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(await longOption.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.getByRole("option", { name: "Replay laboratory", exact: true }).click();
  await expect(picker).toHaveText("Replay laboratory");
}

test("expanded and collapsed rails keep web tools inside their own column", async ({
  page,
  lab,
}, info) => {
  test.skip(info.project.name !== "desktop");
  await openWithLongName(page, lab);
  const rail = page.locator(".workspace-rail"),
    nav = page.getByRole("navigation", { name: "主导航" });
  const picker = rail.getByRole("combobox", { name: "当前后端" });
  await expect(picker).toHaveCSS("align-items", "center");
  const wide = await rail.boundingBox();
  expectOrdered(await toolsBounds(page));
  await page.keyboard.press("b");
  await expect(rail.getByRole("button", { name: "展开导航栏" })).toBeVisible();
  await expect.poll(async () => (await rail.boundingBox()).width).toBeLessThanOrEqual(76);
  const compact = await rail.boundingBox();
  expect(compact.width).toBeLessThan(wide.width);
  const link = nav.getByRole("link", { name: "规则", exact: true });
  await expect(link).toHaveAttribute("aria-current", "page");
  await expect(link).toBeInViewport({ ratio: 1 });
  await expect(rail.getByRole("button", { name: "快捷导航" })).toBeVisible();
  await expect(picker).toHaveAccessibleDescription(longName);
  const collapsed = await toolsBounds(page);
  expectOrdered(collapsed);
  expect(collapsed.bar.right).toBeLessThanOrEqual(compact.x + compact.width);
  await capture(page, info, "collapsed-rail");
  await switchBack(page);
  await evidence(info, "shell-rail", { wide, compact, collapsed });
});

test("320px toolbar, long names and the navigation drawer stay operable", async ({
  page,
  lab,
}, info) => {
  test.skip(info.project.name !== "mobile");
  await page.setViewportSize({ width: 320, height: 640 });
  await openWithLongName(page, lab);
  const narrow = await toolsBounds(page);
  await capture(page, info, "320px-shell");
  expectOrdered(narrow);
  const widths = [360, 393, 760];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 640 });
    expectOrdered(await toolsBounds(page));
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await switchBack(page);
  const opener = page.getByRole("button", { name: "打开导航" });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "主导航" });
  await expect(dialog.getByRole("link")).toHaveCount(8);
  await expect(dialog.getByLabel("实时流量")).toContainText(/B\/s/);
  await capture(page, info, "320px-drawer");
  const firstItem = dialog.locator(".the-menu li").first();
  await firstItem.click({ button: "right" });
  await dialog.getByRole("menuitem", { name: "解锁菜单排序" }).click();
  await expect(dialog.getByText("菜单排序模式")).toBeVisible();
  await firstItem.click({ button: "right" });
  await dialog.getByRole("menuitem", { name: "锁定菜单排序" }).click();
  await expect(dialog.getByText("菜单排序模式")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await dialog.getByRole("link", { name: "规则", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await opener.click();
  await dialog.getByRole("link", { name: "日志", exact: true }).click();
  await expect(page).toHaveURL(/\/logs$/);
  await expect(dialog).toHaveCount(0);
  await evidence(info, "shell-narrow", {
    narrow,
    widths: [320, ...widths],
    drawerMenuUsable: true,
    currentLinkDismisses: true,
    escapeRestoresFocus: true,
  });
});

test("collapsing a filtered proxy page preserves its active group, scroll and traffic subscription", async ({
  page,
  lab,
}, info) => {
  test.skip(info.project.name !== "desktop");
  const groups = Array.from(
    { length: 80 },
    (_, index) => `演练组 ${index.toString().padStart(2, "0")}`,
  );
  for (const name of groups)
    lab.replay.proxies[name] = {
      name,
      type: "Selector",
      now: "Replay A",
      all: ["Replay A", "Replay B"],
    };
  await openPage(page, lab, "/proxies");
  await page.getByRole("button", { name: "显示选项" }).click();
  const filter = page.getByRole("textbox", { name: "筛选节点或代理组" });
  await filter.fill("演练组");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "前往工作区" })).toHaveCount(0);
  const group = page.getByRole("button", { name: groups[0], exact: true }).first();
  await expect(group).toBeVisible();
  if ((await group.getAttribute("aria-expanded")) !== "true") await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "true");
  const list = page.locator(".proxy-list-scroll");
  await list.evaluate((el) => {
    el.scrollTop = Math.min(420, el.scrollHeight - el.clientHeight);
  });
  const scroll = await settledScrollTop(list);
  expect(scroll).toBeGreaterThan(100);
  await expect.poll(() => lab.replay.stats.traffic.active).toBe(1);
  const opened = lab.replay.stats.traffic.opened;
  const active = page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "代理", exact: true });
  await page.getByRole("button", { name: "收起导航栏" }).click();
  const summary = page.getByRole("group", { name: "实时流量摘要" });
  await expect(summary).toContainText("KB/s");
  await active.focus();
  await expect(page.getByRole("tooltip")).toContainText("代理");
  await expect(filter).toHaveValue("演练组");
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(scroll);
  await page.getByRole("button", { name: "展开导航栏" }).click();
  await expect(active).toHaveAttribute("aria-current", "page");
  await expect(filter).toHaveValue("演练组");
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(scroll);
  expect(lab.replay.stats.traffic.opened).toBe(opened);
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(group).toHaveAttribute("aria-expanded", "true");
});

test("phone drawer navigation is independent of the stored desktop rail", async ({
  page,
  lab,
}, info) => {
  test.skip(info.project.name !== "mobile");
  await page.request.patch(`${lab.origin}/api/settings`, { data: { collapse_navbar: true } });
  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, lab, "/");
  const menu = page.getByRole("button", { name: "打开导航" });
  await menu.click();
  const drawer = page.getByRole("dialog", { name: "主导航" });
  await expect(drawer.getByRole("link", { name: "订阅", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await drawer.getByRole("link", { name: "订阅", exact: true }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(drawer).toHaveCount(0);
  expect(
    (await (await page.request.get(`${lab.origin}/api/settings`)).json()).collapse_navbar,
  ).toBe(true);
  for (const width of [768, 1023, 1024, 1100]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole("button", { name: "展开导航栏" })).toBeVisible();
    await expect(menu).toBeHidden();
  }
});

test("command search uses arrow keys, restores focus on cancel and dispatches the real mode and theme actions", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/rules");
  const trigger = page.getByRole("button", { name: "快捷导航" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "前往工作区" });
  const input = dialog.getByRole("combobox");
  await expect(input).toBeFocused();
  await input.fill("不存在此命令");
  await expect(dialog.getByText("没有找到结果")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const rulesSettings = page.getByRole("button", { name: "规则设置" });
  await rulesSettings.focus();
  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(rulesSettings).toBeFocused();
  // Rapid close -> user immediately moves focus -> Control+k must open from the new target without stealing focus back.
  await trigger.click();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await rulesSettings.focus();
  await expect(input).toBeHidden();
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expect(rulesSettings).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(rulesSettings).toBeFocused();
  const toolbar = page.getByRole("group", { name: "工作区工具" });
  const collapse = page.getByRole("button", { name: "收起导航栏" });
  if (page.viewportSize().width <= 760) {
    await expect(toolbar.getByRole("button", { name: "打开导航" })).toBeVisible();
    await expect(collapse).toHaveCount(0);
  } else {
    await collapse.click();
  }
  const compactTrigger = toolbar.getByRole("button", { name: "快捷导航" });
  await compactTrigger.click();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(compactTrigger).toBeFocused();
  await page.keyboard.press("Control+k");
  await input.fill("直连模式");
  await expect(dialog.getByRole("option", { name: "直连模式" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => lab.replay.requests.get("PATCH /configs")).toBe(1);
  await trigger.click();
  await input.fill("深色");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await trigger.click();
  await input.fill("日志");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/logs$/);
});

test("runtime shortcuts use the selected controller and the same TUN confirmation as the switch", async ({
  page,
  lab,
}) => {
  const extra = await lab.newReplayBackend();
  const added = await page.request.post(`${lab.origin}/api/backends`, {
    data: { kind: "mihomo", name: "Shortcut core", url: extra.core.url, secret: extra.credential },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const backends = await (await page.request.get(`${lab.origin}/api/backends`)).json();
  const target = backends.find((backend) => backend.name === "Shortcut core");
  const targetPath = `${lab.origin}/api/backends/${target.id}`;
  const headers = { "X-Hoprism-Source": target.sourceVersion };
  const readTun = async () => (await page.request.get(`${targetPath}/tun`, { headers })).json();
  const publications = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname.endsWith("/state"))
      publications.push(request.url());
  });

  await openPage(page, lab, "/settings?tab=preferences&section=hotkeys");
  await page.getByRole("button", { name: "自定义快捷键" }).click();
  for (const [label, chord] of [
    ["规则模式", "Shift+j"],
    ["全局模式", "Shift+g"],
    ["直连模式", "Shift+d"],
    ["切换服务器虚拟网卡", "Shift+u"],
  ]) {
    const input = page.getByLabel(`${label}快捷键`, { exact: true });
    await expect(input).toHaveValue("");
    await input.press(chord);
  }
  await page.getByRole("button", { name: "保存设置" }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json()).keyboardShortcuts,
    )
    .toMatchObject({
      "mode:rule": "Shift+J",
      "mode:global": "Shift+G",
      "mode:direct": "Shift+D",
      "tun:toggle": "Shift+U",
    });

  await openPage(page, lab, "/settings?tab=core");
  const picker = page.getByRole("combobox", { name: "当前后端" });
  const selectBackend = async (name) => {
    await picker.click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(picker).toHaveText(name);
    await page.getByRole("heading", { name: "设置", exact: true }).click();
  };
  const modeControl = page.getByRole("combobox", { name: "运行模式" });
  const tunControl = page.getByRole("switch", { name: "虚拟网卡模式" });
  const checkModes = async (core) => {
    await expect(modeControl).toHaveText("rule");
    for (const [chord, mode] of [
      ["Shift+g", "global"],
      ["Shift+d", "direct"],
      ["Shift+j", "rule"],
    ]) {
      await page.keyboard.press(chord);
      await expect(modeControl).toHaveText(mode);
    }
    await expect.poll(() => core.requests.get("PATCH /configs")).toBe(3);
  };
  await selectBackend("Shortcut core");
  await checkModes(extra.core);
  expect(lab.replay.requests.get("PATCH /configs")).toBeUndefined();

  await page.keyboard.press("Shift+u");
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("开启服务器 Mihomo 的虚拟网卡");
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirm).toBeHidden();
  expect((await readTun()).enabled).toBe(false);
  expect(extra.core.requests.get("PATCH /configs")).toBe(3);

  for (const [message, enable] of [
    ["开启", true],
    ["关闭", false],
  ]) {
    await page.keyboard.press("Shift+u");
    await expect(confirm).toContainText(`${message}服务器 Mihomo 的虚拟网卡`);
    const write = page.waitForRequest(
      (request) => request.url() === `${targetPath}/tun` && request.method() === "PUT",
    );
    await confirm.getByRole("button", { name: "确认", exact: true }).click();
    expect((await write).postDataJSON()).toEqual({ enable });
    await expect(tunControl).toHaveAttribute("aria-checked", String(enable));
    expect((await readTun()).enabled).toBe(enable);
  }
  expect(extra.core.requests.get("PATCH /configs")).toBe(5);
  for (const kind of ["smart", "refind"]) {
    const instance = await lab.newReplayBackend();
    const response = await page.request.post(`${lab.origin}/api/backends`, {
      data: { kind, name: kind, url: instance.core.url, secret: instance.credential },
    });
    expect(response.ok()).toBe(true);
    await page.reload();
    await selectBackend(kind);
    await checkModes(instance.core);
  }
  expect(lab.replay.requests.get("PATCH /configs")).toBeUndefined();
  expect(publications).toEqual([]);
});
