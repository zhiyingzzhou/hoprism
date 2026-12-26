import { answer } from "./controls.mjs";
import { evidence, expect, openPage, test, useClosedNavigationDrawer } from "./fixture.mjs";

const inventory = /\/api\/backends$/;
const core = /\/api\/backends\/primary\/core$/;
const marker = "Replacement controller group";

async function prepareProxyPage(page, request, lab) {
  const next = await lab.newReplayBackend();
  next.core.proxies[marker] = { ...next.core.proxies.LAB, name: marker };
  expect(
    (
      await request.patch(`${lab.origin}/api/settings`, {
        data: { collapse_navbar: true },
      })
    ).ok(),
  ).toBe(true);
  await openPage(page, lab, "/proxies");
  await expect(page.getByRole("button", { name: "LAB", exact: true })).toBeVisible();
  return next;
}

async function replacePrimary(request, lab, next) {
  const response = await request.put(`${lab.origin}/api/backends/primary`, {
    data: {
      name: "Replacement laboratory",
      kind: "mihomo",
      url: next.core.url,
      secret: next.credential,
    },
  });
  expect(response.status()).toBe(204);
}

async function resumePage(page) {
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
}

async function expandMembers(page) {
  const group = page.getByRole("button", { name: "LAB", exact: true });
  if ((await group.getAttribute("aria-expanded")) !== "true") await group.click();
  return page.locator('[data-group="LAB"] [data-member="Replay B"]');
}

test("a saved controller change overtakes an already running inventory refresh", async ({
  page,
  context,
  request,
  lab,
}, info) => {
  const next = await prepareProxyPage(page, request, lab);
  const editor = await context.newPage();
  await openPage(editor, lab, "/settings?tab=backends");
  await editor.getByRole("button", { name: "编辑", exact: true }).click();
  const form = editor.getByRole("dialog", { name: "编辑控制器" });
  await form.getByLabel("控制器地址").fill(next.core.url);
  await form.getByLabel("控制密钥").fill(next.credential);

  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  const settled = Promise.withResolvers();
  let reads = 0;
  let firstRead;
  const finish = (entry) => {
    if (entry === firstRead) settled.resolve();
  };
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);
  await page.route(inventory, async (route) => {
    if (++reads > 1) return route.continue();
    firstRead = route.request();
    const original = await route.fetch();
    held.resolve((await original.json())[0].sourceVersion);
    await release.promise;
    await route.fulfill({ response: original });
  });
  try {
    await resumePage(page);
    const oldVersion = await held.promise;
    expect(oldVersion).toBeTruthy();
    await form.getByRole("button", { name: "保存后端" }).click();
    await expect(form).toBeHidden();
    const list = await (await request.get(`${lab.origin}/api/backends`)).json();
    expect(list[0].sourceVersion).not.toBe(oldVersion);
  } finally {
    release.resolve();
  }
  await settled.promise;
  await expect(page.getByRole("button", { name: marker, exact: true })).toBeVisible({
    timeout: 6_000,
  });
  expect(reads).toBeGreaterThan(1);
  await evidence(info, "source-inflight-inventory", {
    tabs: 2,
    preChangeReadInFlight: true,
    notificationRefreshedGroupWithoutPolling: true,
  });
});

test("a confirmed retired source blocks repeated choices during an inventory outage and recovers without browser storage", async ({
  page,
  request,
  lab,
}, info) => {
  await useClosedNavigationDrawer(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Fixture storage permission denied", "SecurityError");
      },
    });
  });
  const next = await prepareProxyPage(page, request, lab);
  const member = await expandMembers(page);
  const choices = [];
  page.on("request", (entry) => {
    if (core.test(entry.url()) && entry.postDataJSON()?.op === "select")
      choices.push(entry.headers()["x-hoprism-source"]);
  });
  let unavailable = true;
  await page.route(inventory, (route) =>
    unavailable
      ? route.fulfill({
          status: 503,
          json: { message: "Fixture inventory offline" },
        })
      : route.continue(),
  );
  await replacePrimary(request, lab, next);
  const denied = page.waitForResponse(
    (response) => core.test(response.url()) && response.request().postDataJSON()?.op === "select",
  );
  const outage = page.waitForResponse(
    (response) => inventory.test(response.url()) && response.status() === 503,
  );
  await member.click();
  const failure = await denied;
  expect(failure.status()).toBe(409);
  expect((await failure.json()).controller.reason).toBe("source_changed");
  await (await outage).finished();
  const blocked = page
    .locator('[data-slot="recovery-card"]')
    .filter({ hasText: "暂时无法读取控制器列表，请稍后重试。" });
  await expect(blocked).toBeVisible();
  await expect(member).toBeHidden();
  expect(choices.length).toBe(1);
  unavailable = false;
  await blocked.getByRole("button", { name: "重新读取控制器" }).click();
  await expect(page.getByRole("button", { name: marker, exact: true })).toBeVisible();
  const current = await expandMembers(page);
  await current.click();
  await expect.poll(() => next.core.proxies.LAB.now).toBe("Replay B");
  expect(choices.length).toBe(2);
  expect(choices[0]).toBeTruthy();
  expect(choices[1]).not.toBe(choices[0]);
  expect(lab.replay.requests.get("PUT /proxies/LAB") ?? 0).toBe(0);
  expect(next.core.requests.get("PUT /proxies/LAB")).toBe(1);
  await evidence(info, "source-inventory-outage", {
    deniedBrowserStorage: true,
    retiredChoiceStatus: failure.status(),
    staleControlsHiddenDuringOutage: true,
    subsequentRetiredRequests: 0,
    appliedChoicesAfterRecovery: 1,
  });
});

test("filtered close reports partial and upstream failures without replaying deletes", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/connections");
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
  await page.getByTestId("connection-filter").fill("host-0987");
  await expect(page.getByText("10 条匹配")).toBeVisible();
  const calls = [];
  await page.route(core, async (route) => {
    const { op } = route.request().postDataJSON();
    if (op !== "closeBatch" && op !== "close") return route.continue();
    calls.push(op);
    return calls.length === 1
      ? route.fulfill({ json: { closed: 7, missing: 1, failed: 2 } })
      : route.fulfill({ status: 500, json: { detail: "控制器断开失败" } });
  });
  for (const message of ["已断开 7 条，1 条已不存在，2 条失败", "控制器断开失败"]) {
    await page.getByRole("button", { name: "断开匹配项" }).click();
    await answer(page, true);
    await expect(page.getByText(message)).toBeVisible();
  }
  expect(calls).toEqual(["closeBatch", "closeBatch"]);
});

test("a confirmed filtered close stops dispatching queued IDs after controller replacement", async ({
  page,
  request,
  lab,
}, info) => {
  const next = await lab.newReplayBackend();
  await openPage(page, lab, "/connections");
  const count = page.getByTestId("connection-count");
  const filter = page.getByTestId("connection-filter");
  await expect(count).toHaveAttribute("data-count", "10000");
  await filter.fill("host-0987");
  await expect(page.getByText("10 条匹配")).toBeVisible();

  const wave = Promise.withResolvers();
  const release = Promise.withResolvers();
  const sent = [];
  const rejected = [];
  const cancelled = [];
  page.on("requestfailed", (request) => {
    if (core.test(request.url()) && request.postDataJSON()?.op === "close")
      cancelled.push(request.failure()?.errorText);
  });
  // A response can arrive before the browser aborts its body. Count terminal events only.
  page.on("requestfinished", async (request) => {
    if (core.test(request.url()) && request.postDataJSON()?.op === "close")
      rejected.push((await request.response()).status());
  });
  await page.route(core, async (route) => {
    const operation = route.request().postDataJSON();
    // Simulate a legacy controller to exercise the bounded per-ID queue.
    if (operation.op === "closeBatch") {
      expect(operation.body.ids).toHaveLength(10);
      return route.fulfill({ status: 400, json: { code: "CORE_UNSUPPORTED_OP" } });
    }
    if (operation.op !== "close") return route.continue();
    sent.push(operation.name);
    if (sent.length === 4) wave.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: "断开匹配项" }).click();
    await answer(page, true);
    await wave.promise;
    await replacePrimary(request, lab, next);
  } finally {
    release.resolve();
  }
  await expect.poll(() => rejected.length + cancelled.length).toBe(4);
  await expect.poll(() => next.core.stats.connections.sent).toBeGreaterThan(0);
  await expect(filter).toHaveValue("");
  await expect(count).toHaveAttribute("data-count", "10000");
  expect(sent).toHaveLength(4);
  expect(new Set(sent).size).toBe(4);
  for (const error of cancelled) expect(error).toMatch(/ERR_ABORTED/);
  for (const status of rejected) expect(status).toBe(409);
  // Browser cancellation may win the race against a 409. Exercise the server
  // independently with the same retired source and a matching connection ID.
  const stale = await request.post(`${lab.origin}/api/backends/primary/core`, {
    headers: lab.sourceHeaders,
    data: { op: "close", name: sent[0] },
  });
  expect(stale.status()).toBe(409);
  expect(lab.replay.size).toBe(10000);
  expect(next.core.size).toBe(10000);
  await evidence(info, "source-batch-retirement", {
    confirmedMatchingIds: 10,
    issuedBeforeReplacement: sent.length,
    rejectedByPanel: rejected.length,
    cancelledByBrowser: cancelled.length,
    undispatched: 10 - sent.length,
    deletedOnEitherController: 0,
  });
});
