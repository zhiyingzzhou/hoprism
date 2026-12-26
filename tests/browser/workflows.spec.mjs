import { pick, setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

async function navigate(page, name, path) {
  const menu = page.getByRole("button", { name: "打开导航" });
  if (await menu.isVisible()) await menu.click();
  await page
    .getByRole("link", { name: new RegExp(name) })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`${path.replaceAll("/", "\\/")}$`));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

test("direct desktop/mobile navigation, filter, fields, disconnect, closed history, logs", async ({
  page,
  lab,
}, info) => {
  const errors = [],
    actions = [];
  page.on("pageerror", (error) => errors.push(error.message));
  expect((await page.request.get(`${lab.origin}/api/backends`)).status()).toBe(200);
  await page.goto(`${lab.origin}/connections`);
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
  actions.push("open a direct link without a session; real connection snapshot");
  const width = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(width.scroll).toBeLessThanOrEqual(width.viewport + 2);

  const host = hostOf(9876),
    row = page.locator(`[data-connection-id="${idOf(9876)}"]`);
  await page.getByTestId("connection-filter").fill(host);
  await expect(row).toContainText(host);
  await page.getByRole("button", { name: "列设置", exact: true }).click();
  await page.getByRole("checkbox", { name: "进程" }).uncheck();
  await expect(page.locator('[data-column="process"]')).toHaveCount(0);
  await page.getByRole("checkbox", { name: "进程" }).check();
  await expect(row).toContainText("replay");
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  actions.push("search; toggle real table column; observe process in filtered row");

  await row.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Replay B");
  await dialog.getByRole("button", { name: "关闭连接" }).click();
  await expect.poll(() => lab.replay.requests.get(`DELETE /connections/${idOf(9876)}`)).toBe(1);
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "9999");
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "已关闭", exact: true }).click();
  await expect(row).toContainText(host);
  actions.push(
    "individual disconnect at upstream; subsequent stream update; closed history retains matching row",
  );

  await navigate(page, "日志", "/logs");
  await page.getByTestId("log-filter").fill("route-B");
  await pick(page.getByLabel("日志级别"), "WARN");
  await page.getByRole("button", { name: "按时间倒序", exact: true }).click();
  await expect(page.getByRole("button", { name: "按时间正序", exact: true })).toBeVisible();
  await expect(page.locator(".log-payload mark").first()).toHaveText("route-B");
  const visibleLog = page.locator('[data-log-id][data-index="0"]');
  await expect(visibleLog).toContainText("warning");
  await expect(visibleLog).toContainText("route-B");
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  const resume = page.getByRole("button", { name: "继续", exact: true });
  await expect(resume).toBeVisible();
  const frozenId = Number(await visibleLog.getAttribute("data-log-id")),
    frames = lab.replay.stats.logs.sent;
  expect(frozenId).toBeGreaterThan(0);
  await expect.poll(() => lab.replay.stats.logs.sent).toBeGreaterThan(frames + 35);
  await expect(visibleLog).toHaveAttribute("data-log-id", String(frozenId));
  await resume.click();
  await expect
    .poll(async () => Number(await visibleLog.getAttribute("data-log-id")))
    .toBeGreaterThan(frozenId);
  actions.push(
    "real log stream, keyword and severity together; pause and resume rendering while upstream continues",
  );
  expect(errors).toEqual([]);
  await evidence(info, "operations", {
    viewport: page.viewportSize(),
    actions,
    pageErrors: errors,
  });
});

test("settings persist across reload and DNS queries reach the selected controller", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/settings?tab=preferences");
  await pick(page.getByLabel("主题模式"), "深色");
  await page.getByLabel("日志保留条数").fill("120");
  await page.getByRole("button", { name: "保存设置" }).click();
  await expect
    .poll(
      async () => (await (await page.request.get(`${lab.origin}/api/settings`)).json()).logLimit,
    )
    .toBe(120);
  await page.reload();
  await expect(page.getByLabel("主题模式")).toHaveText("深色");
  await expect(page.getByLabel("日志保留条数")).toHaveValue("120");
  await page.getByRole("button", { name: "DNS 诊断" }).click();
  await page.getByLabel("域名", { exact: true }).fill("fixture.invalid");
  await page.getByRole("button", { name: "查询 DNS" }).click();
  await expect.poll(() => lab.replay.requests.get("GET /dns/query")).toBe(1);
  await expect(page.getByText(/198\.51\.100\.9/).first()).toBeVisible();
  await navigate(page, "日志", "/logs");
  await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "120");
  await evidence(info, "preferences", {
    theme: "dark",
    persistedLogLimit: 120,
    returnedDnsAnswer: "198.51.100.9",
  });
});

test("proxy selection, single/group/provider latency, provider updates and persisted folders", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/proxies");
  await setExpanded(page.getByRole("button", { name: "显示选项" }));
  await pick(page.getByRole("combobox", { name: "测速方式", exact: true }), "内核批量");
  await page.getByRole("button", { name: "显示选项" }).click();
  const head = page.locator('[data-proxy-header="LAB"]'),
    group = page.locator('[data-group="LAB"]');
  await setExpanded(head.getByRole("button", { name: "LAB", exact: true }));
  await expect(group.locator('[data-member="Replay B"] small')).toHaveText([
    "Shadowsocks",
    "UDP",
    "TFO",
    "SMUX",
  ]);
  await expect(group.getByRole("button", { name: "测试 DIRECT" })).toHaveCount(0);
  await group.getByRole("button", { name: /^Replay B\s+Shadowsocks/i }).click();
  await expect.poll(() => lab.replay.proxies.LAB.now).toBe("Replay B");
  await group.getByRole("button", { name: "测试 Replay B" }).click();
  await expect(group.getByRole("button", { name: "测试 Replay B" })).toHaveText("27");
  await head.getByRole("button", { name: "延迟测试", exact: true }).click();
  await expect(group.getByRole("button", { name: "测试 Replay B" })).toHaveText("35");
  await page.getByRole("button", { name: "代理集合", exact: true }).click();
  const provider = page.locator('[data-provider="Replay provider"]');
  await page.getByRole("button", { name: "节点与健康检查" }).click();
  await provider.getByRole("button", { name: "健康检查", exact: true }).click();
  await provider.getByRole("button", { name: "更新订阅", exact: true }).click();
  await provider.getByRole("button", { name: /个节点$/ }).click();
  await provider.getByRole("button", { name: /^Replay A ·/ }).click();
  await expect(provider.getByRole("button", { name: /^Replay A ·/ })).toContainText("31 ms");
  for (const path of [
    "GET /providers/proxies/Replay provider/healthcheck",
    "PUT /providers/proxies/Replay provider",
    "GET /providers/proxies/Replay provider/Replay A/healthcheck",
  ])
    expect(lab.replay.requests.get(path)).toBe(1);
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "显示选项" }).click();
  await page.getByRole("button", { name: "文件夹", exact: true }).click();
  await page.getByPlaceholder("新文件夹名称").fill("Workspace");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  const membership = page.getByRole("checkbox", { name: "LAB", exact: true });
  await membership.click();
  await expect(membership).toBeChecked();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json()).folders.Workspace,
    )
    .toEqual(["LAB"]);
  await page.reload();
  await setExpanded(page.getByRole("button", { name: "显示选项" }));
  await pick(page.getByRole("combobox", { name: "文件夹", exact: true }), "Workspace");
  await expect(head).toBeVisible();
  await expect(page.getByRole("heading", { name: "GLOBAL", exact: true })).toHaveCount(0);
  await evidence(info, "proxies", {
    selected: lab.replay.proxies.LAB.now,
    nodeDelayMs: 27,
    groupMemberDelayMs: 35,
    providerMemberDelayMs: 31,
    healthcheck: true,
    providerUpdate: true,
    persistedFolder: ["LAB"],
  });
});

test("rule search, disable/enable and provider refresh reach the controller through keyboard navigation", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/profiles");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.keyboard.press("Control+k");
  const menu = page.getByRole("dialog");
  await expect(menu).toBeVisible();
  await menu.getByPlaceholder("搜索页面或操作…").fill("规则");
  await menu.getByRole("option", { name: "规则", exact: true }).click();
  await page.getByLabel("筛选规则").fill("fixture.invalid");
  await expect(
    page.locator(".rule-criterion").getByText("fixture.invalid", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "规则设置" }).click();
  const ruleDialog = page.getByRole("dialog", { name: "规则设置", exact: true });
  const ruleTitleBox = await ruleDialog
    .getByRole("heading", { name: "规则设置", exact: true })
    .boundingBox();
  const firstRuleLabelBox = await ruleDialog.locator("label").first().boundingBox();
  expect(ruleTitleBox && firstRuleLabelBox).toBeTruthy();
  expect(Math.abs(firstRuleLabelBox.x - ruleTitleBox.x)).toBeLessThanOrEqual(2);
  await expect(
    ruleDialog
      .locator('[data-slot="dialog-footer"]')
      .getByRole("button", { name: "关闭", exact: true }),
  ).toBeVisible();
  await page.getByLabel("详细列表（命中统计与操作）").check();
  await ruleDialog
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await expect(page.getByText("17 命中")).toBeVisible();
  await page.getByRole("button", { name: "停用" }).click();
  await page.getByRole("button", { name: "启用" }).click();
  await expect.poll(() => lab.replay.requests.get("PATCH /rules/disable")).toBe(2);
  await page.getByLabel("筛选规则").fill("");
  await page.getByRole("button", { name: "规则集合", exact: true }).click();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(() => lab.replay.requests.get("PUT /providers/rules/Replay rules")).toBe(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Alt+8");
  await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
  await evidence(info, "rules", {
    observedHits: 17,
    stateTransitions: ["disabled", "enabled"],
    refreshed: "Replay rules",
    shortcuts: ["Ctrl+K", "Alt+8"],
  });
});
