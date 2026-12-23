import { evidence, expect, openPage, test } from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

test("two open dashboards resubscribe following a controller interruption, keep filter and share the restored upstream", async ({
  page,
  context,
  lab,
}, info) => {
  await openPage(page, lab, "/connections");
  const other = await context.newPage();
  await other.goto(`${lab.origin}/connections`);
  const wanted = hostOf(8503);
  await Promise.all(
    [page, other].map(async (tab) => {
      await expect(tab.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
      await tab.getByTestId("connection-filter").fill(wanted);
      await expect(tab.locator(`[data-connection-id="${idOf(8503)}"]`)).toBeVisible();
    }),
  );
  expect(lab.replay.stats.connections.opened).toBe(1);
  lab.replay.interruptStream("connections");
  await expect.poll(() => lab.replay.stats.connections.opened, { timeout: 20_000 }).toBe(2);
  const fresh = lab.replay.stats.connections.sent;
  await expect.poll(() => lab.replay.stats.connections.sent).toBeGreaterThan(fresh);
  for (const tab of [page, other]) {
    await expect(tab.getByText("实时流已连接", { exact: false })).toBeVisible();
    await expect(tab.getByTestId("connection-filter")).toHaveValue(wanted);
  }
  const row = page.locator(`[data-connection-id="${idOf(8503)}"]`);
  await row.click();
  await page.getByRole("dialog").getByRole("button", { name: "关闭连接" }).click();
  await Promise.all(
    [page, other].map((tab) =>
      expect(tab.getByTestId("connection-count")).toHaveAttribute("data-count", "9999"),
    ),
  );
  const counters = { ...lab.replay.stats.connections };
  expect(counters.active).toBe(1);
  expect(counters.peak).toBe(1);
  expect(counters.opened).toBe(2);
  await evidence(info, "stream-recovery", {
    tabs: 2,
    upstreamsBeforeFailure: 1,
    upstreamsAfterRecovery: 1,
    totalLifetimeStreams: 2,
    upstreamPeak: counters.peak,
    bothTabsReceivedPostReconnectDeletion: true,
  });
});
