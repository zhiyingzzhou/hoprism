import { answer, controlTabKeys } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const widths = [320, 390, 760, 761, 1440, 1188];
const button = (page, name) => page.getByRole("button", { name, exact: true });

async function checkNoticeClearance(page, action, notice) {
  const checks = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 782 });
    await expect(notice).toBeVisible();
    await expect(action).toBeInViewport({ ratio: 1 });
    await action.click({ trial: true });
    const header = await page.locator(".page-head").boundingBox();
    const alert = await notice.boundingBox();
    const gap = alert.y - header.y - header.height;
    expect(gap).toBeGreaterThanOrEqual(0);
    checks.push({ width, gap, hit: true });
  }
  return checks;
}

async function createProfile(page, lab, name, config) {
  const response = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
    headers: lab.sourceHeaders,
    data: { name, url: "", interval: 0, override: "", content: JSON.stringify(config) },
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

test("connection success notice leaves close-all clickable while visible", async ({
  page,
  lab,
  isMobile,
}, info) => {
  await openPage(page, lab, "/connections");
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
  const row = page.locator("[data-connection-id]").first();
  const id = await row.getAttribute("data-connection-id");
  await row.click();
  const detail = page.getByRole("dialog");
  await detail.getByRole("button", { name: "关闭连接", exact: true }).click();
  await expect(detail).toBeHidden();
  await expect.poll(() => lab.replay.requests.get(`DELETE /connections/${id}`)).toBe(1);
  const notice = page.getByRole("status").filter({ hasText: "已发送断开请求" });
  const closeAll = button(page, "关闭全部");
  const checks = await checkNoticeClearance(page, closeAll, notice);
  if (isMobile) {
    await page.setViewportSize({ width: 390, height: 782 });
    await closeAll.tap();
  } else {
    await closeAll.click();
  }
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await answer(page, true);
  await expect.poll(() => lab.replay.requests.get("DELETE /connections")).toBe(1);
  await evidence(info, "connection-notice-toolbar", { checks, closedAll: true });
});

test("short refresh interval describes staging and applying changes", async ({ page, lab }) => {
  await openPage(page, lab, "/profile");
  await button(page, "新建").click();
  const interval = page.getByRole("dialog").getByRole("spinbutton", { name: "更新间隔" });
  await interval.fill("1");
  await expect(interval).toHaveAccessibleDescription(
    /自动刷新会保存订阅草稿。重新应用订阅后，变更才会进入运行配置。.*1440 分钟/,
  );
});

test.describe("active subscriptions and proxy chains", () => {
  test.use({ realEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Requires an isolated managed core");

  test("subscription error notice leaves cancel-select-all clickable while visible", async ({
    page,
    lab,
    isMobile,
  }, info) => {
    const profile = await createProfile(page, lab, "当前订阅", { rules: ["MATCH,DIRECT"] });
    const published = await lab.publish({ profile: profile.id, group: "", hops: [] });
    expect(published.ok(), await published.text()).toBe(true);
    await openPage(page, lab, "/profile");
    await button(page, "批量操作").click();
    await button(page, "全选").click();
    await button(page, "删除选中订阅").click();
    const confirmation = page.getByRole("dialog", { name: "确认删除", exact: true });
    await expect(confirmation).toContainText("当前订阅");
    const [rejected] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url() === `${lab.origin}/api/backends/primary/profiles/delete`,
      ),
      button(confirmation, "确认").click(),
    ]);
    expect(rejected.status()).toBe(409);
    expect((await rejected.json()).code).toBe("PROFILE_IN_USE");
    const notice = page.getByRole("alert").filter({ hasText: "正在使用的订阅不能删除" });
    const cancelAll = button(page, "取消全选");
    const checks = await checkNoticeClearance(page, cancelAll, notice);
    if (isMobile) {
      await page.setViewportSize({ width: 390, height: 782 });
      await cancelAll.tap();
    } else {
      await cancelAll.click();
    }
    await expect(button(page, "全选")).toBeVisible();
    await expect(button(page, "删除选中订阅")).toBeDisabled();
    await expect(notice).toBeVisible();
    await evidence(info, "subscription-notice-toolbar", { checks, cancelledSelection: true });
  });

  test("same-name chain hops identify their sources for touch and keyboard actions", async ({
    page,
    lab,
    browserName,
    isMobile,
  }) => {
    const config = (port) => ({
      proxies: [{ name: "Edge", type: "http", server: "127.0.0.1", port }],
      "proxy-groups": [{ name: "LAB", type: "select", proxies: ["Edge"] }],
      rules: ["MATCH,LAB"],
    });
    const travel = await createProfile(page, lab, "QA 旅行", config(43101));
    await createProfile(page, lab, "QA 工作", config(43102));
    const active = await lab.publish({ profile: travel.id, group: "", hops: [] });
    expect(active.ok(), await active.text()).toBe(true);
    await openPage(page, lab, "/proxies");
    await button(page, "链式代理").click();
    await button(page, "我明白，开启").click();
    const candidates = page.getByLabel("链式代理候选节点");
    const edges = candidates.locator('[data-member="Edge"]');
    if (isMobile) await edges.first().tap();
    else await edges.first().click();
    await button(candidates, "展开订阅 QA 工作").click();
    await expect(edges).toHaveCount(2);
    if (isMobile) await edges.nth(1).tap();
    else await edges.nth(1).click();

    const panel = page.locator(".chain-card");
    const rows = panel.locator(".chain-items > li");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("订阅 QA 旅行");
    await expect(rows.nth(1)).toContainText("订阅 QA 工作");
    const travelGrip = button(rows.nth(0), "拖动 Edge（订阅 QA 旅行），第 1 跳");
    const workGrip = button(rows.nth(1), "拖动 Edge（订阅 QA 工作），第 2 跳");
    await expect(workGrip).toBeVisible();
    await expect(button(rows.nth(0), "移除 Edge（订阅 QA 旅行），第 1 跳")).toBeVisible();
    await expect(button(rows.nth(1), "移除 Edge（订阅 QA 工作），第 2 跳")).toBeVisible();
    await travelGrip.scrollIntoViewIfNeeded();
    await travelGrip.focus();
    await page.keyboard.press("Space");
    await expect(travelGrip).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("status")).toContainText("Edge（订阅 QA 旅行）");
    await page.evaluate(async () => {
      for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
    });
    await page.keyboard.press("ArrowDown");
    await expect(panel.getByRole("status")).toContainText("Edge（订阅 QA 旅行）移至第 2 跳");
    await page.keyboard.press("Space");
    const movedGrip = button(rows.nth(1), "拖动 Edge（订阅 QA 旅行），第 2 跳");
    await expect(button(rows.nth(0), "拖动 Edge（订阅 QA 工作），第 1 跳")).toBeVisible();
    await expect(movedGrip).toBeFocused();
    await page.keyboard.press(controlTabKeys(browserName).next);
    await expect(button(rows.nth(1), "移除 Edge（订阅 QA 旅行），第 2 跳")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(rows).toHaveCount(1);
  });
});
