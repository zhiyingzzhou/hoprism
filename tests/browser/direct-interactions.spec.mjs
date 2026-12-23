import { pick, setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("group and provider searches keep separate scopes; hiding and measuring never switch nodes", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/proxies");
  const group = page.getByRole("button", { name: "LAB", exact: true }),
    filter = page.getByLabel("筛选节点或代理组");
  const rows = page.locator("[data-member]");
  await expect(group).toBeVisible();
  const display = page.getByRole("button", { name: "显示选项" });
  await expect(display).toHaveAttribute("aria-expanded", "false");
  await expect(filter).toBeHidden();
  await setExpanded(display);
  await pick(page.getByRole("combobox", { name: "测速方式", exact: true }), "内核批量");
  await filter.fill("Replay B$");
  await expect(group).toHaveCount(0);
  await page.getByLabel("切换代理搜索模式").click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute("data-member", "Replay B");
  await filter.fill("[");
  await expect(page.getByRole("alert")).toContainText("无效的正则表达式");
  await filter.fill("");
  await group.click();
  await group.click({ button: "right" });
  await expect.poll(() => lab.replay.requests.get("GET /group/LAB/delay")).toBe(1);
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await page.getByLabel("过滤节点", { exact: true }).click();
  const memberSearch = page.getByLabel("组内过滤节点");
  await memberSearch.fill("delay>30");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute("data-member", "Replay B");
  await memberSearch.fill("type=shadowsocks");
  await expect(rows).toHaveCount(2);
  await memberSearch.fill("replay");
  await page.getByRole("button", { name: "区分大小写" }).click();
  await expect(rows).toHaveCount(0);
  await memberSearch.fill("Repla");
  await page.getByRole("button", { name: "全词匹配" }).click();
  await expect(rows).toHaveCount(0);
  await memberSearch.fill("Replay");
  await expect(rows).toHaveCount(2);
  await page.getByRole("button", { name: "使用正则表达式" }).click();
  await memberSearch.fill("^Replay B$");
  await expect(rows).toHaveCount(1);
  await page.getByLabel("清空节点过滤").click();
  await expect(rows).toHaveCount(3);
  await filter.focus();
  await page.keyboard.type("h2");
  await expect(filter).toHaveValue("h2");
  await expect(page).toHaveURL(/\/proxies$/);
  await filter.fill("");
  await filter.blur();
  await page.keyboard.press("h");
  await page.getByLabel("隐藏代理组 LAB").click();
  await expect(page.getByLabel("显示代理组 LAB")).toBeVisible();
  await page.keyboard.press("h");
  await expect(group).toHaveCount(0);
  await page.reload();
  await expect(display).toHaveAttribute("aria-expanded", "false");
  await setExpanded(display);
  await expect(page.getByLabel("切换代理搜索模式")).toHaveAttribute("aria-pressed", "true");
  await expect(group).toHaveCount(0);
  await filter.fill("Replay");
  await expect(group).toBeVisible();
  await filter.fill("");
  await filter.blur();
  await page.keyboard.press("h");
  await page.getByLabel("显示代理组 LAB").click();
  await expect(page.getByLabel("隐藏代理组 LAB")).toBeVisible();
  await page.keyboard.press("h");
  await expect(group).toBeVisible();
  await page.getByRole("button", { name: "代理集合", exact: true }).click();
  await page.getByRole("button", { name: "节点与健康检查" }).click();
  const dialog = page.getByRole("dialog"),
    sourceFilter = dialog.getByLabel("筛选代理集合");
  await sourceFilter.fill("Replay B$");
  await expect(dialog.getByRole("button", { name: /Replay B ·/ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Replay A ·/ })).toHaveCount(0);
  await dialog.getByLabel("切换代理集合搜索模式").click();
  await expect(dialog.getByRole("heading", { name: "Replay provider" })).toHaveCount(0);
  await sourceFilter.fill("^Replay pro");
  await expect(dialog.getByRole("heading", { name: "Replay provider" })).toBeVisible();
  expect(lab.replay.proxies.LAB.now).toBe("Replay A");
  await evidence(info, "proxy-search-controls", {
    scopes: ["group", "node", "provider", "provider member"],
    matchers: ["type", "delay", "case", "word", "regex"],
    hiddenSurvivedReload: true,
    groupDelayRequests: 1,
    selection: "Replay A",
  });
});

test("remap, clear and reset key bindings; cycle real backend choices without intercepting text", async ({
  page,
  lab,
}, info) => {
  const extra = await lab.newReplayBackend();
  const response = await page.request.post(`${lab.origin}/api/backends`, {
    data: {
      name: "Other core",
      url: extra.core.url,
      secret: extra.credential,
      kind: "mihomo",
    },
  });
  expect(response.ok()).toBe(true);
  await openPage(page, lab, "/profile");
  await expect(page.getByRole("button", { name: "新建", exact: true })).toBeVisible();
  const current = page.getByLabel("当前后端");
  await page.keyboard.press("n");
  await expect(current).toHaveText("Other core");
  await page.keyboard.press("p");
  await expect(current).toHaveText("Replay laboratory");
  await page.keyboard.press("8");
  await page.getByRole("searchbox").fill("热键");
  await page.getByRole("button", { name: /热键设置/ }).click();
  const hotkeys = page.getByRole("dialog", { name: "热键设置", exact: true });
  const binding = hotkeys.getByLabel("订阅快捷键", { exact: true });
  await binding.press("2");
  await expect(hotkeys.getByRole("alert")).toContainText("快捷键重复");
  await binding.press("Backspace");
  await expect(binding).toHaveValue("");
  await binding.press("Shift+y");
  await expect(binding).toHaveValue("Shift+Y");
  await hotkeys.getByRole("button", { name: "保存", exact: true }).click();
  await expect(hotkeys).toBeHidden();
  const read = async () => (await page.request.get(`${lab.origin}/api/settings`)).json();
  await expect.poll(async () => (await read()).keyboardShortcuts?.["page:3"]).toBe("Shift+Y");
  await page.reload();
  await page.getByRole("heading", { name: "设置", exact: true }).click();
  await page.keyboard.press("Shift+y");
  await expect(page).toHaveURL(/\/profile$/);
  await page.getByLabel("订阅文件链接").press("n");
  await expect(current).toHaveText("Replay laboratory");
  await expect(page.getByLabel("订阅文件链接")).toHaveValue("n");
  await page.getByLabel("订阅文件链接").blur();
  await page.keyboard.press("b");
  if (info.project.name === "mobile") {
    await expect(page.getByLabel("关闭导航")).toBeVisible();
    await page.keyboard.press("b");
    await expect(page.getByLabel("关闭导航")).toHaveCount(0);
  } else await expect(page.locator(".shell")).toHaveClass(/rail-small/);
  await page.keyboard.press("8");
  await page.getByRole("searchbox").fill("热键");
  await page.getByRole("button", { name: /热键设置/ }).click();
  await hotkeys.getByRole("button", { name: "重置订阅快捷键", exact: true }).click();
  await expect(binding).toHaveValue("3");
  await evidence(info, "keyboard-controls", {
    backendCycle: true,
    modifierBindingSurvivedReload: true,
    sidebarToggle: true,
    conflictDetected: true,
    clearAndReset: true,
    noTypingHijack: true,
  });
});

test.describe("actual server-side subscription imports", () => {
  test.use({ realEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for real-core acceptance");
  test("mixed file drop continues after a bad file and preserves current config; a homepage is opened only on request", async ({
    page,
    lab,
  }, info) => {
    const config = (name) =>
      JSON.stringify({
        proxies: [],
        "proxy-groups": [{ name, type: "select", proxies: ["DIRECT"] }],
        rules: [`MATCH,${name}`],
      });
    const home = lab.publishSource("subscription home", 200, {
        "Content-Type": "text/plain",
      }),
      source = lab.publishSource(config("Original"), 200, {
        "Profile-Web-Page-Url": home.url,
      });
    const lastRuleTarget = async () => (await lab.engine("/rules")).rules.at(-1).proxy;
    const bootTarget = await lastRuleTarget();
    await openPage(page, lab, "/profile");
    await page.getByLabel("订阅文件链接").fill(source.url);
    await page.getByRole("button", { name: "导入", exact: true }).click();
    const cards = page.locator("[data-profile-id]");
    const selected = page.locator('[data-profile-id][aria-current="true"]');
    await expect(cards).toHaveCount(1);
    await expect(selected).toHaveCount(0);
    expect(await lastRuleTarget()).toBe(bootTarget);
    await cards.click();
    await expect(selected).toHaveCount(1);
    await expect.poll(lastRuleTarget).toBe("Original");
    const id = await selected.getAttribute("data-profile-id");
    const drop = await page.evaluateHandle(
      (files) => {
        const transfer = new DataTransfer();
        for (const [name, body] of files) transfer.items.add(new File([body], name));
        return transfer;
      },
      [
        ["ignored.txt", "x"],
        ["first.yaml", config("First")],
        ["unreadable.yaml", "["],
        ["second.yml", config("Second")],
      ],
    );
    await page.locator("section.page-shell").dispatchEvent("drop", { dataTransfer: drop });
    await drop.dispose();
    await expect(cards).toHaveCount(3);
    await expect(page.getByRole("alert")).toContainText("ignored.txt");
    await expect(page.getByRole("alert")).toContainText("unreadable.yaml");
    await expect(selected).toHaveAttribute("data-profile-id", id);
    expect(await lastRuleTarget()).toBe("Original");
    expect(home.requests).toBe(0);
    const menu = async (card) => {
      if (info.project.name === "desktop") await card.click({ button: "right" });
      else await card.getByRole("button", { name: /菜单$/ }).click();
    };
    await menu(selected);
    const opened = page.context().waitForEvent("page");
    await page.getByRole("menuitem", { name: "首页", exact: true }).click();
    const tab = await opened;
    await tab.waitForURL(home.url);
    await expect(tab.locator("body")).toContainText("subscription home");
    expect(await tab.evaluate(() => window.opener === null)).toBe(true);
    await tab.close();
    await menu(page.locator("[data-profile-id]").filter({ hasText: "second.yml" }));
    await expect(page.getByRole("menuitem", { name: "首页", exact: true })).toHaveCount(0);
    await evidence(info, "mixed-file-import", {
      valid: 2,
      rejected: 2,
      firstImportKeptBootConfig: true,
      originalActiveAndRuleUnchanged: true,
      advertisedHomepageOpenedOnDemand: true,
      localProfileHasNoHomepage: true,
      core: (await lab.engine("/version")).version,
    });
  });
});
