import { readFile } from "node:fs/promises";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

test("10k live connections rotate, drain, and refill while the searchable closed history stays bounded", async ({
  page,
  lab,
}, info) => {
  let state = null;
  const waiters = [];
  const notifyWaiters = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]()) waiters.splice(i, 1);
    }
  };
  const applyWirePayload = (payload) => {
    const parsed = JSON.parse(payload);
    if (parsed.delta === true) {
      if (parsed.connections === null) {
        state = null;
      } else {
        if (parsed.reset === true || state === null) {
          state = { byId: new Map(), order: [] };
        }
        if (Array.isArray(parsed.connections)) {
          for (const rec of parsed.connections) {
            if (!state.byId.has(rec.id)) state.order.push(rec.id);
            state.byId.set(rec.id, rec);
          }
        }
        if (parsed.reset !== true && Array.isArray(parsed.removed)) {
          const removedSet = new Set(parsed.removed);
          for (const id of removedSet) state.byId.delete(id);
          state.order = state.order.filter((id) => !removedSet.has(id));
        }
      }
    } else if (parsed.connections === null) {
      state = null;
    } else if (Array.isArray(parsed.connections)) {
      const byId = new Map();
      const order = [];
      for (const rec of parsed.connections) {
        byId.set(rec.id, rec);
        order.push(rec.id);
      }
      state = { byId, order };
    }
    notifyWaiters();
  };
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname.endsWith("/stream/connections")) {
      socket.on("framereceived", ({ payload }) => applyWirePayload(payload));
    }
  });
  await openPage(page, lab, "/connections");
  const active = page.getByRole("button", { name: "活跃", exact: true });
  const closed = page.getByRole("button", { name: "已关闭", exact: true });
  const filter = page.getByTestId("connection-filter");
  const rows = page.locator("[data-connection-id]");
  const phases = [];

  async function observe(first, count, closedCount) {
    const matches = () =>
      count === 0
        ? state === null
        : state !== null && state.order.length === count && state.order[0] === idOf(first);
    if (phases.length) lab.replay.replaceConnections(first, count);
    if (!matches()) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for first=${first} count=${count}`)),
          15_000,
        );
        waiters.push(() => {
          if (!matches()) return false;
          clearTimeout(timer);
          resolve();
          return true;
        });
      });
    }
    const ids = new Set(state ? state.order : []);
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
