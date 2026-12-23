import { answer } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

test("aliases, column order, reversed chains, cards and confirmed filter-only close act on matching IDs", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/connections");
  const count = page.getByTestId("connection-count"),
    filter = page.getByTestId("connection-filter");
  await expect(count).toHaveAttribute("data-count", "10000");
  await filter.fill(hostOf(9876));
  const row = page.locator(`[data-connection-id="${idOf(9876)}"]`);
  await row.click();
  const details = page.getByRole("dialog");
  await expect(details.getByRole("button", { name: "Smart 降权" })).toHaveCount(0);
  await details.getByRole("button", { name: "添加来源标签", exact: true }).click();
  await details.getByRole("textbox", { name: "来源标签", exact: true }).fill("Office phone");
  await details.getByRole("button", { name: "保存来源标签", exact: true }).click();
  await expect(details.getByRole("button", { name: "编辑来源标签", exact: true })).toBeVisible();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json()).sourceLabels
          ?.primary?.["192.0.2.77"],
    )
    .toBe("Office phone");
  await page.keyboard.press("Escape");
  const button = page.getByRole("button", { name: "列设置", exact: true });
  await button.click();
  await page.getByRole("checkbox", { name: "来源", exact: true }).check();
  await page.getByText("更多显示选项", { exact: true }).click();
  await page.getByRole("checkbox", { name: "反向显示代理链" }).check();
  await expect(row).toContainText("Replay B → LAB");
  const manager = page.getByRole("dialog"),
    handle = manager.getByRole("button", { name: "拖动主机" }),
    announcement = manager.getByRole("status");
  await handle.scrollIntoViewIfNeeded();
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(announcement).toContainText("over droppable area host");
  await page.keyboard.press("ArrowDown");
  await expect(announcement).toContainText("over droppable area down");
  await page.keyboard.press("Space");
  const headers = page.locator("[data-column]"),
    host = manager.getByRole("checkbox", { name: "主机", exact: true });
  await expect(headers.first()).toHaveAttribute("data-column", "down");
  await expect(headers.nth(1)).toHaveAttribute("data-column", "host");
  await host.uncheck();
  await expect(page.locator('[data-column="host"]')).toHaveCount(0);
  await expect(manager.locator("[data-managed-column]").nth(1)).toHaveAttribute(
    "data-managed-column",
    "host",
  );
  await host.check();
  await expect(headers.nth(1)).toHaveAttribute("data-column", "host");
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await expect(row).toContainText("Office phone");
  await filter.fill("Office phone");
  await expect(page.getByText("50 条匹配")).toBeVisible();
  await page.getByRole("button", { name: "更多连接操作" }).click();
  await page.getByRole("menuitem", { name: "分组卡片" }).click();
  await expect(page.locator("[data-connection-id]").first()).toContainText("Office phone");
  await page.getByRole("button", { name: "切换到表格" }).click();
  await page.reload();
  await expect(page.locator("[data-column]").first()).toHaveAttribute("data-column", "down");
  await filter.fill("host-0987");
  await expect(page.getByText("10 条匹配")).toBeVisible();
  const closeMatches = page.getByRole("button", { name: "断开匹配项" });
  await closeMatches.click();
  await answer(page, false);
  expect(lab.replay.size).toBe(10000);
  await closeMatches.click();
  await answer(page, true);
  await expect(count).toHaveAttribute("data-count", "9990");
  expect(lab.replay.requests.get("DELETE /connections")).toBeUndefined();
  for (let index = 9870; index < 9880; index++)
    expect(lab.replay.requests.get(`DELETE /connections/${idOf(index)}`)).toBe(1);
  await page.getByRole("button", { name: "已关闭" }).click();
  await expect(count).toHaveAttribute("data-count", "10");
  await page.getByRole("button", { name: "活跃", exact: true }).click();
  await filter.fill("");
  await page.getByRole("button", { name: "关闭全部" }).click();
  await answer(page, true);
  await expect(count).toHaveAttribute("data-count", "0");
  await page.getByRole("button", { name: "已关闭" }).click();
  await expect(count).toHaveAttribute("data-count", "1000");
  await button.click();
  await page.getByRole("button", { name: "恢复默认", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await expect(headers.first()).toHaveAttribute("data-column", "host");
  await expect(headers.nth(1)).toHaveAttribute("data-column", "down");
  await evidence(info, "connection-controls", {
    persistedReorderedColumns: true,
    hiddenColumnKeptPosition: true,
    restoredDefaultOrder: true,
    reversedObservedChain: "Replay B → LAB",
    matchingDeviceAliasCount: 50,
    canceledRequestLeftUnchanged: true,
    closedMatchingIDs: 10,
    unrelatedRemaining: 9990,
    historyAfterCloseAll: 1000,
  });
});

test("log hide/show uses compiled expressions, rejects invalid new patterns, card rows stay virtualized", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/logs");
  const logs = page.locator("[data-log-id]");
  await expect(logs.first()).toBeVisible();
  await page.getByRole("button", { name: "隐藏规则" }).click();
  const pattern = page.getByLabel("隐藏日志正则"),
    apply = page.getByRole("button", { name: "应用隐藏规则" });
  await pattern.fill("RoUtE-(B|C)$");
  await apply.click();
  await expect(logs.filter({ hasText: "route-B" })).toHaveCount(0);
  await expect(logs.filter({ hasText: "route-A" }).first()).toBeVisible();
  await pattern.fill("[");
  await apply.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(logs.filter({ hasText: "route-B" })).toHaveCount(0);
  await page.reload();
  await expect(logs.first()).toBeVisible();
  await expect(logs.filter({ hasText: "route-B" })).toHaveCount(0);
  await page.getByRole("button", { name: "隐藏规则" }).click();
  await expect(pattern).toHaveValue("RoUtE-(B|C)$");
  await page.getByRole("checkbox", { name: "隐藏匹配日志" }).uncheck();
  await expect(logs.filter({ hasText: "route-B" }).first()).toBeVisible();
  await page.getByRole("button", { name: "切换到卡片" }).click();
  await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "1000");
  const mounted = await logs.count();
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(100);
  await evidence(info, "log-controls", {
    caseInsensitiveRegex: true,
    invalidExpressionRejected: true,
    oldRulePersisted: true,
    removingHideShowsRows: true,
    retained: 1000,
    mountedCardRows: mounted,
  });
});
