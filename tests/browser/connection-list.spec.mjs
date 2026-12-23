import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true, trackedEngine: true });
test("Connection list and detail reflect two real sockets; row close leaves the unrelated socket open", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/connections");
  await Promise.all([lab.tracked.open(0), lab.tracked.open(1)]);
  const count = page.getByTestId("connection-count");
  await expect(count).toHaveAttribute("data-count", "2");
  await page.getByRole("button", { name: "切换到列表" }).click();
  const list = page.getByLabel("连接列表", { exact: true });
  await expect(list.locator("[data-connection-id]")).toHaveCount(2);
  const sockets = async () => (await lab.engine("/connections")).connections ?? [],
    original = await sockets(),
    target = original[0],
    peer = original[1],
    row = list.locator(`[data-connection-id="${target.id}"]`);
  await expect(row.locator(".connection-row-content")).toContainText(
    `:${target.metadata.destinationPort}`,
  );
  await row.locator(".connection-row-content").click();
  const details = page.getByRole("dialog", { name: "连接详情" });
  await expect(details.getByText("目标端口", { exact: true })).toBeVisible();
  await expect(details.getByText(target.metadata.destinationPort, { exact: true })).toBeVisible();
  await expect(details.getByRole("button", { name: "关闭连接" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await row.getByRole("button", { name: "关闭连接" }).click();
  await expect.poll(async () => (await sockets()).map((item) => item.id)).toEqual([peer.id]);
  await expect(count).toHaveAttribute("data-count", "1");
  await page.getByRole("button", { name: "已关闭", exact: true }).click();
  await expect(list.locator("[data-connection-id]")).toHaveCount(1);
  await expect(list.getByRole("button", { name: "关闭连接" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "切换到表格" })).toBeVisible();
  await evidence(info, "connection-list", {
    realSockets: 2,
    closed: 1,
    unrelatedStillOpen: 1,
    detailDestinationPort: target.metadata.destinationPort,
    persistedLayout: true,
    historyCloseHidden: true,
  });
});
