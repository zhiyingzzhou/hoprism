import { readFile } from "node:fs/promises";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

test("10k live connections rotate, drain, and refill while the searchable closed history stays bounded", async ({
  page,
  lab,
}, info) => {
  const nextSocket = page.waitForEvent("websocket", (socket) =>
    new URL(socket.url()).pathname.endsWith("/stream/connections"),
  );
  await openPage(page, lab, "/connections");
  const wire = await nextSocket;
  const active = page.getByRole("button", { name: "活跃", exact: true });
  const closed = page.getByRole("button", { name: "已关闭", exact: true });
  const filter = page.getByTestId("connection-filter");
  const rows = page.locator("[data-connection-id]");
  const phases = [];

  async function observe(first, count, closedCount) {
    let ids;
    const incoming = wire.waitForEvent("framereceived", ({ payload }) => {
      const { connections } = JSON.parse(payload);
      if (
        count === 0
          ? connections !== null
          : connections?.length !== count || connections[0]?.id !== idOf(first)
      )
        return false;
      ids = new Set((connections ?? []).map((entry) => entry.id));
      return true;
    });
    if (phases.length) lab.replay.replaceConnections(first, count);
    await incoming;
    expect(ids.size).toBe(count);
    expect([...ids].every((id, offset) => id === idOf(first + offset))).toBe(true);
    await expect(active).toHaveText(`活跃 ${count}`);
    await expect(closed).toHaveText(`已关闭 ${closedCount}`);
    phases.push({ receivedActive: ids.size, displayedClosed: closedCount });
    return ids;
  }

  async function historyIds() {
    await closed.click();
    await filter.fill("");
    await page.getByRole("button", { name: "更多连接操作" }).click();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "导出当前结果" }).click(),
    ]);
    const records = JSON.parse(await readFile(await file.path(), "utf8"));
    const ids = new Set(records.map((entry) => entry.id));
    expect(ids.size).toBe(records.length);
    return ids;
  }

  async function search(tab, index, present) {
    await tab.click();
    await filter.fill(hostOf(index));
    if (present) {
      await expect(rows).toHaveCount(1);
      await expect(rows).toHaveAttribute("data-connection-id", idOf(index));
    } else {
      await expect(page.getByText("没有匹配的结果")).toBeVisible();
      await expect(rows).toHaveCount(0);
    }
  }

  const original = await observe(0, 10_000, 0);
  const rotated = await observe(600, 10_000, 600);
  await search(active, 10_599, true);
  await search(active, 599, false);
  await search(closed, 599, true);
  expect(await historyIds()).toEqual(original.difference(rotated));

  const smaller = await observe(1_600, 9_000, 1000);
  expect(await historyIds()).toEqual(rotated.difference(smaller));
  await search(closed, 599, false);
  await search(closed, 1_599, true);

  await observe(0, 0, 1000);
  const drainedHistory = await historyIds();
  expect(drainedHistory.size).toBe(1000);
  expect(drainedHistory.difference(smaller).size).toBe(0);
  const retained = Number([...drainedHistory][0].slice("conn-".length));
  await search(closed, retained, true);

  await observe(20_000, 10_000, 1000);
  expect(await historyIds()).toEqual(drainedHistory);
  await search(active, retained, false);
  await search(active, 29_999, true);
  await search(closed, 20_000, false);
  await search(closed, retained, true);
  await evidence(info, "connection-churn", {
    phases,
    snapshotsOnOneSocket: true,
    nullSnapshotClosedRemaining: smaller.size,
    retainedAfterRefill: drainedHistory.size,
    comparedExportedHistoryAfterEachChange: true,
    verifiedSearchAcrossBothViews: true,
  });
});
