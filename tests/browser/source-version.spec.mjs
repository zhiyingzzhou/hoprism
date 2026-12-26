import { pick } from "./controls.mjs";
import {
  evidence,
  expect,
  openPage,
  test,
  useBootstrapFallback,
  useClosedNavigationDrawer,
} from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

const inventory = /\/api\/backends$/;
const controller = (lab) => `${lab.origin}/api/backends/primary`;
const inputFor = (next) => ({
  name: "Replay laboratory",
  kind: "mihomo",
  url: next.core.url,
  secret: next.credential,
});

async function versionOf(request, lab) {
  const response = await request.get(`${lab.origin}/api/backends`);
  expect(response.ok()).toBe(true);
  return (await response.json()).find((backend) => backend.id === "primary").sourceVersion;
}

async function holdInventory(page) {
  const gate = Promise.withResolvers();
  await page.route(inventory, async (route) => {
    await gate.promise;
    await route.continue();
  });
  return gate.resolve;
}

async function observeLogSockets(page) {
  await page.addInitScript(() => {
    const Native = WebSocket;
    window.fixtureLogSockets = [];
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        const url = new URL(this.url);
        if (!url.pathname.endsWith("/stream/logs")) return;
        const observation = {
          version: url.searchParams.get("sourceVersion"),
          close: null,
        };
        window.fixtureLogSockets.push(observation);
        this.addEventListener("close", (event) => {
          observation.close = event.code;
        });
      }
    };
  });
}

test("replacing one ID in a third tab clears mounted histories and rejects a stale connection action", async ({
  page,
  context,
  lab,
}, info) => {
  const next = await lab.newReplayBackend();
  expect(
    (
      await page.request.delete(`${next.core.url}/connections/${idOf(1)}`, {
        headers: { Authorization: `Bearer ${next.credential}` },
      })
    ).ok(),
  ).toBe(true);
  const before = await versionOf(page.request, lab);
  expect(before).toBeTruthy();
  await openPage(page, lab, "/logs");
  await expect(page.locator("[data-log-id]").first()).toBeVisible();
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await page.locator("[data-log-id]").first().click();
  const logDetail = page.getByRole("dialog", { name: "日志详情" });
  await expect(logDetail).toBeVisible();
  const connections = await context.newPage();
  await openPage(connections, lab, "/connections");
  const count = connections.getByTestId("connection-count");
  await expect(count).toHaveAttribute("data-count", "10000");
  await connections.getByTestId("connection-filter").fill(hostOf(0));
  await connections.locator(`[data-connection-id="${idOf(0)}"]`).click();
  const release = await holdInventory(connections);
  const closeStarted = Promise.withResolvers();
  const sendClose = Promise.withResolvers();
  await connections.route(/\/api\/backends\/primary\/core$/, async (route) => {
    if (route.request().postDataJSON()?.op === "close") {
      closeStarted.resolve();
      await sendClose.promise;
    }
    await route.continue();
  });
  try {
    const editor = await context.newPage();
    await openPage(editor, lab, "/settings?tab=backends");
    await connections.getByRole("dialog").getByRole("button", { name: "关闭连接" }).click();
    await closeStarted.promise;
    const status = await editor.evaluate(async (input) => {
      const response = await fetch("/api/backends/primary", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return response.status;
    }, inputFor(next));
    expect(status).toBe(204);
    expect(await versionOf(page.request, lab)).not.toBe(before);
    await expect.poll(() => next.core.stats.logs.sent).toBeGreaterThan(8);
    await expect(logDetail).toBeHidden();
    await expect(page.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
    await expect(connections.getByRole("dialog")).toBeHidden();
    await expect(connections.getByRole("button", { name: "重新读取控制器" })).toBeVisible();
    const denied = connections.waitForResponse(
      (response) =>
        response.url().endsWith("/api/backends/primary/core") &&
        response.request().postDataJSON()?.op === "close",
    );
    sendClose.resolve();
    const response = await denied;
    expect(response.request().headers()["x-hoprism-source"]).toBe(before);
    expect(response.status()).toBe(409);
    expect((await response.json()).controller.reason).toBe("source_changed");
    expect(next.core.requests.get(`DELETE /connections/${idOf(0)}`) ?? 0).toBe(0);
  } finally {
    sendClose.resolve();
    release();
  }
  await expect(count).toHaveAttribute("data-count", "9999");
  await expect(connections.getByRole("dialog")).toBeHidden();
  await expect(connections.getByTestId("connection-filter")).toHaveValue("");
  const closed = connections.getByRole("button", {
    name: "已关闭",
    exact: true,
  });
  await closed.click();
  await expect(closed).toHaveAttribute("aria-pressed", "true");
  await expect(count).toHaveAttribute("data-count", "0");
  await expect
    .poll(() => Object.values(lab.replay.stats).every((stream) => stream.active === 0))
    .toBe(true);
  await evidence(info, "source-replacement", {
    tabs: 3,
    replacedId: "primary",
    newActive: 9999,
    oldClosedRetained: 0,
    oldLogDetailClosed: true,
    oldPauseReleased: true,
    retiredDetailHiddenBeforeInventoryResolved: true,
    staleCloseStatus: 409,
    forwardedStaleDeletes: 0,
  });
});

test("ordinary outages, renaming and unrelated edits preserve a paused log; a replacement missed offline resets it", async ({
  page,
  context,
  request,
  lab,
}, info) => {
  const next = await lab.newReplayBackend();
  const before = await versionOf(request, lab);
  expect(
    (
      await request.patch(`${lab.origin}/api/settings`, {
        data: { collapse_navbar: true },
      })
    ).ok(),
  ).toBe(true);
  await observeLogSockets(page);
  await useClosedNavigationDrawer(page);
  await openPage(page, lab, "/logs");
  const filter = page.getByTestId("log-filter");
  await filter.fill("route-A");
  await expect(page.locator("[data-log-id]").first()).toBeVisible();
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await page.locator("[data-log-id]").first().click();
  const detail = page.getByRole("dialog", { name: "日志详情" });
  await detail.getByRole("tab", { name: "原始数据", exact: true }).click();
  const raw = detail.locator('section[aria-label="原始日志数据"] pre');
  const frozen = await raw.textContent();
  const row = await (await request.get(controller(lab))).json();
  expect(
    (
      await request.put(controller(lab), {
        data: { ...row, name: "Renamed laboratory" },
      })
    ).status(),
  ).toBe(204);
  expect(
    (
      await request.post(`${lab.origin}/api/backends`, {
        data: { ...inputFor(next), name: "Unrelated laboratory" },
      })
    ).status(),
  ).toBe(204);
  expect(await versionOf(request, lab)).toBe(before);
  lab.replay.interruptStream("logs");
  await expect.poll(() => lab.replay.stats.logs.opened).toBeGreaterThan(1);
  await expect(raw).toHaveText(frozen);
  await expect(filter).toHaveValue("route-A");
  const release = await holdInventory(page);
  try {
    await context.setOffline(true);
    lab.replay.interruptStream("logs");
    lab.replay.interruptStream("traffic");
    await expect
      .poll(() => Object.values(lab.replay.stats).every((stream) => stream.active === 0))
      .toBe(true);
    expect((await request.put(controller(lab), { data: inputFor(next) })).status()).toBe(204);
    await context.setOffline(false);
    await expect
      .poll(
        () =>
          page.evaluate(
            (old) =>
              window.fixtureLogSockets.some(
                (entry) => entry.version === old && entry.close === 4009,
              ),
            before,
          ),
        { timeout: 25_000 },
      )
      .toBe(true);
  } finally {
    await context.setOffline(false);
    release();
  }
  await expect.poll(() => next.core.stats.logs.sent).toBeGreaterThan(0);
  await expect(detail).toBeHidden();
  await expect(filter).toHaveValue("");
  const now = await versionOf(request, lab);
  const reopened = await context.newPage();
  await observeLogSockets(reopened);
  await openPage(reopened, lab, "/logs");
  await expect(reopened.locator("[data-log-id]").first()).toBeVisible();
  expect(
    await reopened.evaluate(() => window.fixtureLogSockets.map((entry) => entry.version)),
  ).toEqual([now]);
  await evidence(info, "source-reconnect", {
    renameAndUnrelatedEditPreservedVersion: true,
    transientOutagePreservedDetailAndFilter: true,
    retryUsingOldVersionClosedWith: 4009,
    reopenedUsingNewVersion: true,
  });
});

test("a page without realtime subscribers refreshes its cached proxy inventory after returning from another source", async ({
  page,
  request,
  lab,
}, info) => {
  const next = await lab.newReplayBackend();
  const label = "Second controller group";
  next.core.proxies[label] = { ...next.core.proxies.LAB, name: label };
  expect(
    (
      await request.patch(`${lab.origin}/api/settings`, {
        data: { collapse_navbar: true },
      })
    ).ok(),
  ).toBe(true);
  let sockets = 0;
  await useClosedNavigationDrawer(page);
  page.on("websocket", () => {
    sockets++;
  });
  await openPage(page, lab, "/proxies");
  await expect(page.getByRole("button", { name: "LAB", exact: true })).toBeVisible();
  const group = page.getByRole("button", { name: label, exact: true });
  await expect(group).toHaveCount(0);
  expect((await request.put(controller(lab), { data: inputFor(next) })).status()).toBe(204);
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(group).toBeVisible();
  expect(sockets).toBe(0);
  await evidence(info, "source-static-view", {
    sockets,
    replacedQueryCache: true,
    restoredPageReadsNewGroup: true,
  });
});

test("removing the active controller dismisses its open detail before falling back to the surviving controller", async ({
  page,
  request,
  lab,
}, info) => {
  const secondary = await lab.newReplayBackend();
  const name = "Removable laboratory";
  const response = await request.post(`${lab.origin}/api/backends`, {
    data: { ...inputFor(secondary), name },
  });
  expect(response.status()).toBe(204);
  const backends = await (await request.get(`${lab.origin}/api/backends`)).json();
  const selected = backends.find((entry) => entry.name === name);
  expect(selected?.removable).toBe(true);
  await openPage(page, lab, "/logs");
  const picker = page.getByLabel("当前后端");
  await pick(picker, name);
  await expect(picker).toHaveText(name);
  await expect.poll(() => secondary.core.stats.logs.sent).toBeGreaterThan(0);
  const row = page.locator("[data-log-id]").first();
  await row.click();
  const detail = page.getByRole("dialog", { name: "日志详情" });
  await expect(detail).toBeVisible();
  const release = await holdInventory(page);
  try {
    const removed = await request.delete(
      `${lab.origin}/api/backends/${encodeURIComponent(selected.id)}`,
      { headers: { "X-Hoprism-Source": selected.sourceVersion } },
    );
    expect(removed.status()).toBe(204);
    await expect(page.getByRole("button", { name: "重新读取控制器" })).toBeVisible();
    await expect(detail).toBeHidden();
  } finally {
    release();
  }
  await expect(picker).toHaveText("Replay laboratory");
  await expect(row).toBeVisible();
  await page.reload();
  await expect(picker).toHaveText("Replay laboratory");
  await expect(row).toBeVisible();
  await expect.poll(() => secondary.core.stats.logs.active).toBe(0);
  await evidence(info, "source-removal", {
    openDetailDismissedBeforeInventoryRefresh: true,
    resumedSurvivingController: true,
    restoredAfterReload: true,
    removedUpstreamSubscriptions: secondary.core.stats.logs.active,
  });
});

test("a websocket source change retires its views and retry loop even if the inventory is unavailable and an older read arrives late", async ({
  page,
  request,
  lab,
}, info) => {
  await page.clock.install();
  const next = await lab.newReplayBackend();
  const version = await versionOf(request, lab);
  const opened = [];
  page.on("websocket", (socket) => {
    const url = new URL(socket.url());
    if (url.searchParams.get("sourceVersion") === version) opened.push(url.pathname);
  });
  await openPage(page, lab, "/logs");
  const row = page.locator("[data-log-id]").first();
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await row.click();
  const detail = page.getByRole("dialog", { name: "日志详情" });
  await expect(detail).toBeVisible();
  expect(opened).toContain("/api/backends/primary/stream/logs");
  const oldSocketCount = opened.length;
  const oldRead = Promise.withResolvers();
  const deliverOld = Promise.withResolvers();
  const lateSettled = Promise.withResolvers();
  let reads = 0;
  let unavailable = true;
  await page.route(inventory, async (route) => {
    if (++reads === 1) {
      const original = await route.fetch();
      oldRead.resolve((await original.json())[0].sourceVersion);
      await deliverOld.promise;
      try {
        await route.fulfill({ response: original });
      } finally {
        lateSettled.resolve();
      }
    } else if (unavailable) {
      await route.fulfill({
        status: 503,
        json: { message: "Fixture inventory unavailable" },
      });
    } else {
      await route.continue();
    }
  });
  try {
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    );
    expect(await oldRead.promise).toBe(version);
    expect((await request.put(controller(lab), { data: inputFor(next) })).status()).toBe(204);
    await expect(
      page.getByText("暂时无法读取控制器列表，请稍后重试。", { exact: true }),
    ).toBeVisible();
    await expect(detail).toBeHidden();
    expect(reads).toBeGreaterThanOrEqual(2);
    deliverOld.resolve();
    await lateSettled.promise;
    const retry = page.getByRole("button", { name: "重新读取控制器" });
    await expect(retry).toBeVisible();
    await page.clock.fastForward(2100);
    await expect(retry).toBeVisible();
    await expect(row).toBeHidden();
    expect(opened).toHaveLength(oldSocketCount);
    unavailable = false;
    await retry.click();
    await expect.poll(() => next.core.stats.logs.sent).toBeGreaterThan(0);
    await expect(row).toBeVisible();
    await expect(detail).toBeHidden();
    await expect(page.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
    await evidence(info, "source-rejected-inventory", {
      previousSnapshotHeldAcrossReplacement: true,
      readsIncludingManualRetry: reads,
      detailClosedBeforeInventoryRecovered: true,
      oldSocketRetriesDuringOutage: opened.length - oldSocketCount,
      observationMs: 2100,
      resumedNewControllerLogs: true,
    });
  } finally {
    deliverOld.resolve();
  }
});

test("an older API without source versions remains readable", async ({ page, lab }, info) => {
  await useBootstrapFallback(page);
  await page.route(inventory, async (route) => {
    const response = await route.fetch();
    const list = (await response.json()).map(({ sourceVersion, ...backend }) => backend);
    await route.fulfill({ response, json: list });
  });
  await observeLogSockets(page);
  await openPage(page, lab, "/logs");
  await expect(page.locator("[data-log-id]").first()).toBeVisible();
  const observed = await page.evaluate(() => window.fixtureLogSockets);
  expect(observed.map((entry) => entry.version)).toEqual([null]);
  await evidence(info, "source-legacy", {
    inventoryWithoutVersion: true,
    requestedVersionParameter: false,
    logsReceived: true,
  });
});
