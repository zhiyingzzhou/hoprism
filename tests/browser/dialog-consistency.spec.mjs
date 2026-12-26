import { expect, openPage, test } from "./fixture.mjs";

async function expectDialogFits(dialog) {
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0);
  const title = dialog.locator('[data-slot="dialog-title"]').first();
  await expect(title).toBeInViewport();
  await expect
    .poll(() => dialog.evaluate((root) => root.scrollWidth - root.clientWidth))
    .toBeLessThanOrEqual(1);
  const body = dialog.locator('[data-slot="scroll-area-content"]').first();
  if (await body.isVisible()) {
    const [heading, content] = await Promise.all([title.boundingBox(), body.boundingBox()]);
    expect(content.x).toBeCloseTo(heading.x, 0);
  }
  const footer = dialog.locator('[data-slot="dialog-footer"]');
  if (await footer.isVisible()) await expect(footer).toBeInViewport({ ratio: 1 });
}

async function openDialog(container, trigger, name = trigger) {
  await container.getByRole("button", { name: trigger, exact: true }).first().click();
  const dialog = container.page().getByRole("dialog", { name, exact: true });
  await expectDialogFits(dialog);
  return dialog;
}

async function closeDialog(dialog, buttonName = "关闭") {
  const close = dialog.getByRole("button", { name: buttonName, exact: true }).first();
  if (await close.isVisible()) await close.click();
  else await dialog.press("Escape");
  await expect(dialog).toBeHidden();
}

test("workspace dialogs fit the viewport and keep actions accessible", async ({ page, lab }) => {
  const main = page.getByRole("main");
  await openPage(page, lab, "/settings");
  for (const title of [
    "界面设置",
    "杂项设置",
    "主题设置",
    "热键设置",
    "代理自动配置（PAC）",
    "内核监听",
    "Webhook 通知",
    "操作审计日志",
    "离线 GeoIP 数据库",
    "版本与更新",
    "关于 Hoprism",
  ]) {
    const dialog = await openDialog(main, title);
    await closeDialog(
      dialog,
      title === "杂项设置" || title === "代理自动配置（PAC）" || title === "Webhook 通知"
        ? "取消"
        : "关闭",
    );
  }

  const backup = await openDialog(main, "备份设置");
  const title = await backup.locator('[data-slot="dialog-title"]').boundingBox();
  for (const name of ["本地备份", "WebDAV 备份"]) {
    const section = backup.getByRole("region", { name, exact: true });
    await expect(section).toBeVisible();
    expect((await section.boundingBox()).x, name).toBeCloseTo(title.x, 0);
  }
  for (const [trigger, name] of [
    ["配置发布记录"],
    ["查看记录", "备份记录"],
    ["面板完整备份"],
    ["配置 WebDAV", "WebDAV 设置"],
  ]) {
    const nested = await openDialog(backup, trigger, name);
    await closeDialog(nested);
    await expect(backup).toBeVisible();
  }
  await closeDialog(backup);

  await openPage(page, lab, "/rules");
  for (const title of ["规则设置", "规则集合"]) await closeDialog(await openDialog(main, title));
  await closeDialog(await openDialog(main, "规则匹配诊断", "规则匹配诊断（模拟测试）"));
  for (const [path, title] of [
    ["/proxies", "代理集合"],
    ["/", "首页设置"],
    ["/connections", "列设置"],
  ]) {
    await openPage(page, lab, path);
    await closeDialog(await openDialog(main, title));
  }
});

test("chain proxy headings stay closer to their own nodes", async ({ page, lab }) => {
  const createProfile = async (name, proxies) => {
    const response = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
      data: {
        name,
        url: "",
        interval: 0,
        override: "",
        content: JSON.stringify({
          proxies: proxies.map((node, i) => ({
            name: node,
            type: "http",
            server: "127.0.0.1",
            port: 43200 + i,
          })),
          "proxy-groups": [{ name: "LAB", type: "select", proxies }],
          rules: ["MATCH,LAB"],
        }),
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };

  const a = await createProfile("本地订阅 A", ["Replay A", "Replay B"]);
  await createProfile("本地订阅 B", ["本地节点 B"]);
  await page.route("**/api/backends/primary/state", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, profile: a.id } });
  });

  await openPage(page, lab, "/proxies");
  await page.getByRole("button", { name: "链式代理", exact: true }).click();
  await page.getByRole("button", { name: "我明白，开启", exact: true }).click();

  const candidates = page.getByLabel("链式代理候选节点");
  await candidates.getByRole("button", { name: "展开订阅 本地订阅 B", exact: true }).click();
  await expect(candidates.locator('[data-member="本地节点 B"]')).toBeVisible();

  const previous = await candidates.locator('[data-member="Replay B"]').boundingBox();
  const heading = await candidates
    .getByRole("button", { name: /收起订阅 本地订阅 B/ })
    .boundingBox();
  const next = await candidates.locator('[data-member="本地节点 B"]').boundingBox();
  const gap = next.y - heading.y - heading.height;
  expect(gap).toBeGreaterThan(0);
  expect(heading.y - previous.y - previous.height).toBeGreaterThan(gap);
});

test("settings lists keep their rows separated and fit the viewport", async ({ page, lab }) => {
  const assertInsetList = async (list, expectedCount, label) => {
    await expect(list).toBeVisible();
    const items = list.getByRole("listitem");
    await expect(items).toHaveCount(expectedCount);
    const layout = await list.evaluate((element) => {
      const rows = [...element.children].map((item) => getComputedStyle(item));
      return {
        overflow: element.scrollWidth - element.clientWidth,
        framed: parseFloat(getComputedStyle(element).borderTopWidth) > 0,
        divided: rows
          .slice(1)
          .every(
            (row, index) =>
              parseFloat(row.borderTopWidth) > 0 || parseFloat(rows[index].borderBottomWidth) > 0,
          ),
      };
    });
    expect(layout.overflow, label).toBeLessThanOrEqual(1);
    expect(layout.framed, label).toBe(true);
    expect(layout.divided, label).toBe(true);
  };

  await page.route("**/api/workspace", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        trustedSourceHosts: [],
        fakeIPHosts: ["api-huacloud.dev", "sub.example.com"],
      }),
    });
  });

  await openPage(page, lab, "/settings?tab=backends");
  await page.getByRole("button", { name: /Fake-IP 订阅域名/ }).click();
  await assertInsetList(
    page.getByRole("list", { name: "Fake-IP 订阅域名", exact: true }),
    2,
    "Fake-IP 订阅域名",
  );

  await openPage(page, lab, "/settings?tab=preferences&section=hotkeys");
  await assertInsetList(page.getByRole("list", { name: "概览指标", exact: true }), 6, "概览指标");
});

test("a pending dialog is dismissible and late code cannot reopen it", async ({ page, lab }) => {
  const release = Promise.withResolvers();
  await page.route(/\/assets\/WebhookSettings-[\w-]+\.js$/, async (route) => {
    await release.promise;
    await route.continue();
  });
  await openPage(page, lab, "/settings");
  const trigger = page.getByRole("button", { name: "Webhook 通知", exact: true });
  const dialog = page.getByRole("dialog", { name: "Webhook 通知" });
  await trigger.click();
  try {
    await expect(dialog.getByRole("status")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    release.resolve();
  }
  await trigger.click();
  await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await closeDialog(dialog, "取消");
});

test("the same frame holds the audit toolbar and actions through loading and filtering", async ({
  page,
  lab,
}) => {
  const script = Promise.withResolvers();
  const records = Promise.withResolvers();
  await page.route(/\/assets\/AuditLogsDialog-[\w-]+\.js$/, async (route) => {
    await script.promise;
    await route.continue();
  });
  await page.route("**/api/audit-logs**", async (route) => {
    await records.promise;
    const filtered = new URL(route.request().url()).searchParams.has("action");
    await route.fulfill({
      json: filtered
        ? []
        : Array.from({ length: 30 }, (_, id) => ({
            id,
            action: "profile.activate",
            result: "ok",
            ts: "2026-01-01T12:00:00Z",
          })),
    });
  });
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "操作审计日志", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "操作审计日志" });
  const toolbar = dialog.locator(".panel-filter");
  const geometry = () =>
    Promise.all([
      dialog.boundingBox(),
      dialog.locator('[data-slot="dialog-footer"]').boundingBox(),
    ]);
  try {
    await expect(dialog).toBeVisible();
    const first = await dialog.elementHandle();
    const bounds = await geometry();
    script.resolve();
    await expect(toolbar).toBeVisible();
    const input = await toolbar.boundingBox();
    expect(await geometry()).toEqual(bounds);
    records.resolve();
    await expect(dialog.getByText("profile.activate", { exact: true })).toHaveCount(30);
    await dialog.locator('[data-slot="scroll-area-viewport"]').evaluate((area) => {
      area.scrollTop = area.scrollHeight;
    });
    expect(await toolbar.boundingBox()).toEqual(input);
    expect(await geometry()).toEqual(bounds);
    await toolbar.getByPlaceholder(/按动作过滤/).fill("none");
    await expect(dialog.getByText("暂无审计记录")).toBeVisible();
    expect(await geometry()).toEqual(bounds);
    expect(await toolbar.boundingBox()).toEqual(input);
    expect(await first.evaluate((node) => node.isConnected)).toBe(true);
  } finally {
    script.resolve();
    records.resolve();
  }
});
