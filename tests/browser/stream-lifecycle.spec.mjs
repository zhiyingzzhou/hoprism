import { evidence, expect, openPage, test } from "./fixture.mjs";

const streamPath = /\/api\/backends\/[^/]+\/stream\/[^/]+$/;

async function controlFrames(page, topic) {
  await page.addInitScript((topic) => {
    const Native = window.WebSocket;
    const sockets = new Map();
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        const path = new URL(this.url).pathname.split("/");
        if (path.at(-2) !== "stream" || path.at(-1) !== topic) return;
        sockets.set(path.at(-3), this);
        this.addEventListener(
          "message",
          (event) => {
            if (event.isTrusted) event.stopImmediatePropagation();
          },
          { capture: true },
        );
      }
    };
    window.testStream = {
      ready: (backend) => sockets.get(backend)?.readyState === Native.OPEN,
      send: (backend, frame) =>
        sockets
          .get(backend)
          .dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) })),
    };
  }, topic);
}

async function waitForStream(page, backend = "primary") {
  await expect.poll(() => page.evaluate((id) => window.testStream.ready(id), backend)).toBe(true);
}

function sendLogs(page, backend, first, last) {
  return page.evaluate(
    ({ backend, first, last }) => {
      for (let index = first; index <= last; index++) {
        window.testStream.send(backend, {
          type: "info",
          payload: `${backend}-entry-${index}`,
        });
      }
    },
    { backend, first, last },
  );
}

test("overview shares sidebar sockets and releases the final subscriber", async ({
  page,
  lab,
}, info) => {
  test.skip(info.project.name !== "desktop", "The desktop sidebar stays open");
  const opened = new Map(),
    live = new Map();
  page.on("websocket", (socket) => {
    const path = new URL(socket.url()).pathname;
    if (!streamPath.test(path)) return;
    const topic = path.split("/").at(-1);
    opened.set(topic, (opened.get(topic) ?? 0) + 1);
    live.set(topic, (live.get(topic) ?? 0) + 1);
    socket.on("close", () => live.set(topic, live.get(topic) - 1));
  });
  await openPage(page, lab, "/");
  await expect.poll(() => lab.replay.stats.connections.sent).toBeGreaterThan(2);
  expect(Object.fromEntries(live)).toEqual({
    traffic: 1,
    memory: 1,
    connections: 1,
  });
  await page.getByRole("navigation").getByRole("link", { name: "日志", exact: true }).click();
  await expect(page.getByTestId("log-count")).toBeAttached();
  await expect.poll(() => live.get("connections")).toBe(0);
  expect(opened.get("traffic")).toBe(1);
  expect(opened.get("memory")).toBe(1);
  await page.goto("about:blank");
  await expect
    .poll(() => ["memory", "connections"].every((topic) => lab.replay.stats[topic].active === 0))
    .toBe(true);
  expect(lab.replay.stats.logs.active).toBe(1);
  expect(lab.replay.stats.traffic.active).toBe(1);
  await evidence(info, "stream-tab-lifecycle", {
    socketsOnOverview: 3,
    sidebarReused: true,
    onDemandUpstreamsReleased: true,
    backgroundLogsCollectorActive: true,
  });
});

test("log bursts retain the configured history and discard a replaced backend", async ({
  page,
  lab,
}, info) => {
  const secondary = await lab.newReplayBackend();
  const response = await page.request.post(`${lab.origin}/api/backends`, {
    data: {
      name: "Another stream",
      kind: "mihomo",
      url: secondary.core.url,
      secret: secondary.credential,
    },
  });
  expect(response.ok()).toBe(true);
  expect(
    (
      await page.request.patch(`${lab.origin}/api/settings`, {
        data: { logLimit: 5000 },
      })
    ).ok(),
  ).toBe(true);
  await controlFrames(page, "logs");
  await openPage(page, lab, "/logs");
  const count = page.getByTestId("log-count");
  await expect(count).toHaveAttribute("data-count", "0");
  await waitForStream(page);
  await sendLogs(page, "primary", 1, 6500);
  await expect(count).toHaveAttribute("data-count", "5000");
  await expect(page.getByText("primary-entry-6500", { exact: true })).toBeVisible();
  const filter = page.getByTestId("log-filter");
  await filter.fill("primary-entry-1501");
  await expect(page.getByText("primary-entry-1501", { exact: true })).toBeVisible();
  await filter.fill("primary-entry-1500");
  await expect(page.getByText("没有匹配的结果")).toBeVisible();
  const viewport = page.getByRole("region", { name: "日志列表" });
  const emptyHeight = await viewport.locator(".panel-empty").evaluate((el) => el.offsetHeight);
  expect(
    Math.abs(emptyHeight - (await viewport.evaluate((el) => el.clientHeight))),
  ).toBeLessThanOrEqual(1);
  await filter.fill("");
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await page.getByRole("button", { name: "继续", exact: true }).focus();
  await page.keyboard.press("n");
  await expect(page.getByLabel("当前后端")).toHaveText("Another stream");
  await expect(count).toHaveAttribute("data-count", "0");
  const sessions = await (await page.request.get(`${lab.origin}/api/backends`)).json();
  const id = sessions.find((item) => item.name === "Another stream").id;
  await waitForStream(page, id);
  await sendLogs(page, "primary", 8000, 8001);
  await sendLogs(page, id, 1, 2);
  await expect(count).toHaveAttribute("data-count", "2");
  await expect(page.getByText(`${id}-entry-2`, { exact: true })).toBeVisible();
  await evidence(info, "stream-log-burst", {
    sameTurnFrames: 6500,
    retained: 5000,
    oldestRetained: 1501,
    newBackendFrames: 2,
  });
});

test("virtual log estimates follow the scroll container as wrapped entries change width", async ({
  page,
  lab,
}, info) => {
  await controlFrames(page, "logs");
  await page.setViewportSize({ width: 1440, height: 800 });
  await openPage(page, lab, "/logs");
  await waitForStream(page);
  await sendLogs(page, "primary", 1, 999);
  await page.evaluate(() =>
    window.testStream.send("primary", { type: "info", payload: "last log ".repeat(50) }),
  );
  await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "1000");
  const list = page.locator(".log-results .stream-list");
  const first = list.locator('[data-index="0"]');
  const last = list.locator('[data-index="999"]');
  const total = () => list.evaluate((el) => el.scrollHeight);
  const observations = [];
  for (const [width, pitch] of [
    [1440, 40],
    [600, 56],
    [320, 56],
    [1440, 40],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    if (observations.length) {
      // The long tail row is off screen. Its measurement at the previous width must be gone.
      await expect.poll(total).toBe(1000 * pitch);
    }
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(last).toBeInViewport();
    const tailHeight = await last.evaluate((el) => el.offsetHeight);
    expect(tailHeight).toBeGreaterThan(pitch);
    await expect.poll(total).toBe(999 * pitch + tailHeight);
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(() =>
        list.evaluate((el) =>
          Math.abs(
            el.querySelector('[data-index="999"]').getBoundingClientRect().bottom -
              el.getBoundingClientRect().top -
              el.clientHeight,
          ),
        ),
      )
      .toBeLessThanOrEqual(1);
    observations.push({ width, pitch, tailHeight, total: await total() });
    await list.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(first).toBeInViewport();
    await expect(last).toHaveCount(0);
  }
  expect(observations[2].tailHeight).toBeGreaterThan(observations[1].tailHeight);
  await evidence(info, "log-container-estimates", { measurements: observations });
});

test("idle streams avoid polling and preserve every connection delta in a burst", async ({
  page,
  lab,
}, info) => {
  await controlFrames(page, "connections");
  await page.addInitScript(() => {
    const parse = JSON.parse,
      interval = window.setInterval;
    let ticks = 0;
    const parsed = [];
    JSON.parse = (text, reviver) => {
      const value = parse(text, reviver);
      if (value?.fixtureSnapshot !== undefined) parsed.push(value.fixtureSnapshot);
      return value;
    };
    window.setInterval = (callback, delay, ...args) => {
      if (typeof callback !== "function" || (delay !== 80 && delay !== 160))
        return interval(callback, delay, ...args);
      return interval(
        (...args) => {
          ticks++;
          callback(...args);
        },
        delay,
        ...args,
      );
    };
    window.streamMeasurements = { ticks: () => ticks, parsed };
  });
  await openPage(page, lab, "/connections");
  await waitForStream(page);
  const metrics = await page.evaluate(async () => {
    const before = window.streamMeasurements.ticks();
    await new Promise((resolve) => window.setTimeout(resolve, 480));
    const idleTicks = window.streamMeasurements.ticks() - before;
    for (let index = 0; index < 64; index++) {
      window.testStream.send("primary", {
        delta: true,
        reset: index === 0,
        seq: index + 1,
        fixtureSnapshot: index,
        connections: [
          {
            id: `burst-${index}`,
            metadata: { host: `last-${index}.fixture.invalid`, network: "tcp" },
          },
        ],
      });
    }
    return { idleTicks, sent: 64 };
  });
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "64");
  const parsed = await page.evaluate(() => window.streamMeasurements.parsed);
  await evidence(info, "stream-snapshot-burst", {
    ...metrics,
    idleWindowMs: 480,
    parsed,
  });
  expect(parsed).toEqual(Array.from({ length: metrics.sent }, (_, i) => i));
  expect(metrics.idleTicks).toBe(0);
});

test("full traffic snapshots coalesce to the newest frame in a burst", async ({ page, lab }) => {
  await controlFrames(page, "traffic");
  await openPage(page, lab, "/");
  await waitForStream(page);
  const parsed = await page.evaluate(async () => {
    const parse = JSON.parse;
    const seen = [];
    JSON.parse = (text, reviver) => {
      const frame = parse(text, reviver);
      if (frame?.fixtureSnapshot !== undefined) seen.push(frame.fixtureSnapshot);
      return frame;
    };
    try {
      for (let i = 0; i < 64; i++)
        window.testStream.send("primary", { fixtureSnapshot: i, up: i, down: 0 });
      await new Promise((resolve) => setTimeout(resolve, 160));
      return seen;
    } finally {
      JSON.parse = parse;
    }
  });
  expect(parsed).toEqual([63]);
});

async function navigate(page, name, path) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const menu = page.getByRole("button", { name: "打开导航" });
  if (await menu.isVisible()) await menu.click();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name, exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`${path.replaceAll("/", "\\/")}$`));
}

test("background log collector replays history before /logs is opened, resumes across routes without duplicates, and persists clear", async ({
  page,
  lab,
}, info) => {
  lab.replay.stopAutomaticLogs();
  await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
  expect(
    (
      await page.request.delete(`${lab.origin}/api/backends/primary/logs`, {
        headers: lab.sourceHeaders,
      })
    ).ok(),
  ).toBe(true);
  await openPage(page, lab, "/");

  lab.replay.sendLog("bg-before-visit-1");
  lab.replay.sendLog("bg-before-visit-2");

  // Wait briefly for Go collector to ingest the frames while the user is still on Overview.
  await expect.poll(() => lab.replay.stats.logs.sent).toBeGreaterThanOrEqual(2);

  await navigate(page, "日志", "/logs");
  await expect(page.getByText("bg-before-visit-1", { exact: true })).toBeVisible();
  await expect(page.getByText("bg-before-visit-2", { exact: true })).toBeVisible();
  const count = page.getByTestId("log-count");
  await expect(count).toHaveAttribute("data-count", "2");

  // Navigate away to Proxies while new logs arrive, then return to Logs.
  await navigate(page, "代理", "/proxies");
  lab.replay.sendLog("bg-while-away-3");
  await expect.poll(() => lab.replay.stats.logs.sent).toBeGreaterThanOrEqual(3);

  await navigate(page, "日志", "/logs");
  await expect(count).toHaveAttribute("data-count", "3");
  await expect(page.getByText("bg-while-away-3", { exact: true })).toBeVisible();
  await expect(page.getByText("bg-before-visit-1", { exact: true })).toHaveCount(1);

  // Pausing freezes the rendered count and shows incoming background delta.
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  lab.replay.sendLog("bg-while-paused-4");
  await expect(count).toContainText("后台新增 1 条");
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect(count).toHaveAttribute("data-count", "4");
  await expect(page.getByText("bg-while-paused-4", { exact: true })).toBeVisible();

  // Clear logs and reload the page: cleared entries must not replay.
  const clearDone = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/backends/primary/logs") &&
      response.request().method() === "DELETE",
  );
  await page.getByRole("button", { name: "清除", exact: true }).click();
  expect((await clearDone).status()).toBe(204);
  await expect(count).toHaveAttribute("data-count", "0");

  await page.reload();
  await expect(page.getByText("后台持续缓冲最近日志，内核有新输出时将自动显示。")).toBeVisible();
  await expect(count).toHaveAttribute("data-count", "0");

  lab.replay.sendLog("bg-after-clear-5");
  await expect(page.getByText("bg-after-clear-5", { exact: true })).toBeVisible();
  await expect(count).toHaveAttribute("data-count", "1");

  // Scroll away from tail with enough logs and verify jump-to-latest pill restores tail cleanly.
  for (let i = 0; i < 40; i++) lab.replay.sendLog(`bg-scroll-${i}`);
  await expect(count).toHaveAttribute("data-count", "41");
  const scroller = page.locator(".logs-page .stream-list");
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  const jump = page.getByRole("button", { name: "回到底部", exact: true });
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(jump).toBeHidden();

  await evidence(info, "background-logs-replay-resume-clear", {
    replayedBeforeFirstVisit: 2,
    resumedAcrossNavigation: 3,
    pausedDeltaShown: true,
    clearedAcrossReload: true,
    postClearLive: 1,
    jumpToLatestRestored: true,
  });
});

test("browser offline/online reconnects with since resume and classic dark borders use dark tokens", async ({
  page,
  context,
  lab,
}, info) => {
  lab.replay.stopAutomaticLogs();
  expect(
    (
      await page.request.put(`${lab.origin}/api/settings`, {
        data: { skin: "classic", theme: "dark" },
      })
    ).ok(),
  ).toBe(true);

  await openPage(page, lab, "/logs");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "classic");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByText("实时流已连接", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "0");

  for (let i = 0; i < 40; i++) lab.replay.sendLog(`offline-seed-${i}`);
  const count = page.getByTestId("log-count");
  await expect(count).toHaveAttribute("data-count", "40");

  // Scroll up to reveal jump-to-latest pill and verify Classic dark border tokens.
  const scroller = page.locator(".logs-page .stream-list");
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  const jump = page.getByRole("button", { name: "回到底部", exact: true });
  await expect(jump).toBeVisible();
  const borders = await page.evaluate(() => {
    const rootBorder = getComputedStyle(document.documentElement)
      .getPropertyValue("--border")
      .trim();
    const jumpEl = document.querySelector(".log-jump-latest");
    const rowEl = document.querySelector(".log-entry");
    const probe = document.createElement("div");
    probe.style.borderColor = "oklch(1 0 0 / 9%)";
    document.body.appendChild(probe);
    const expectedJump = getComputedStyle(probe).borderTopColor;
    probe.remove();
    const lightProbe = document.createElement("div");
    lightProbe.style.borderColor = "oklch(0.915 0.006 264)";
    document.body.appendChild(lightProbe);
    const lightBorder = getComputedStyle(lightProbe).borderTopColor;
    lightProbe.remove();
    return {
      rootBorder,
      expectedJump,
      lightBorder,
      jumpBorder: jumpEl ? getComputedStyle(jumpEl).borderTopColor : "",
      rowBorder: rowEl ? getComputedStyle(rowEl).borderBottomColor : "",
    };
  });
  expect(borders.jumpBorder).toBe(borders.expectedJump);
  expect(borders.jumpBorder).not.toBe(borders.lightBorder);
  expect(borders.rowBorder).not.toBe("");
  await jump.click();

  // Simulate browser offline: status updates promptly while retaining all 40 entries.
  await context.setOffline(true);
  await expect(page.locator(".logs-page .stream-info")).toContainText("数据流已断开，正在重连");
  await expect(count).toHaveAttribute("data-count", "40");

  // Emit logs on the server while browser is offline.
  lab.replay.sendLog("offline-missed-41");
  lab.replay.sendLog("offline-missed-42");
  await expect.poll(() => lab.replay.stats.logs.sent).toBeGreaterThanOrEqual(42);

  // Restore network: store reconnects immediately with since and delivers missed entries without duplicates.
  await context.setOffline(false);
  await expect(page.getByText("实时流已连接", { exact: true })).toBeVisible();
  await expect(page.getByText("offline-missed-41", { exact: true })).toBeVisible();
  await expect(page.getByText("offline-missed-42", { exact: true })).toBeVisible();
  await expect(count).toHaveAttribute("data-count", "42");
  await page.getByTestId("log-filter").fill("offline-seed-0");
  await expect(page.getByText("offline-seed-0", { exact: true })).toHaveCount(1);

  await evidence(info, "offline-resume-and-classic-dark-borders", borders);
});

test("switching between log list and card views preserves logical scroll position", async ({
  page,
  lab,
}, info) => {
  await controlFrames(page, "logs");
  await openPage(page, lab, "/logs");
  await waitForStream(page);

  await page.evaluate(() => {
    for (let index = 0; index < 1000; index++) {
      const wrappedMiddle = index >= 395 && index <= 405;
      const wrappedTail = index >= 995;
      const payload =
        wrappedMiddle || wrappedTail
          ? `entry-${index} ${"wrapped-segment ".repeat(24)}`
          : `entry-${index}`;
      window.testStream.send("primary", { type: "info", payload });
    }
  });
  await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "1000");

  const scroller = page.locator(".logs-page .stream-list");
  const bottomRow = scroller.locator('[data-index="999"]');
  const topRow = scroller.locator('[data-index="0"]');
  const jumpBottom = page.getByRole("button", { name: "回到底部", exact: true });
  const jumpTop = page.getByRole("button", { name: "回到顶部", exact: true });

  const bottomGap = (index) =>
    scroller.evaluate((el, idx) => {
      const row = el.querySelector(`[data-index="${idx}"]`);
      if (!row) return Number.POSITIVE_INFINITY;
      return Math.abs(row.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom);
    }, index);

  const topGapById = (logId) =>
    scroller.evaluate((el, id) => {
      const row = el.querySelector(`[data-log-id="${id}"]`);
      if (!row) return Number.POSITIVE_INFINITY;
      return Math.abs(row.getBoundingClientRect().top - el.getBoundingClientRect().top);
    }, logId);

  const scrollRowToTop = async (index) => {
    await scroller.evaluate((el, idx) => {
      const pitch =
        Number.parseFloat(getComputedStyle(el).getPropertyValue("--log-list-height")) || 40;
      el.scrollTop = idx * pitch;
    }, index);
    const target = scroller.locator(`[data-index="${index}"]`);
    await expect(target).toBeAttached();
    const id = await target.getAttribute("data-log-id");
    await expect
      .poll(() =>
        scroller.evaluate(async (el, logId) => {
          const row = el.querySelector(`[data-log-id="${logId}"]`);
          if (!row) return Number.POSITIVE_INFINITY;
          const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
          if (Math.abs(delta) > 1) el.scrollTop += delta;
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const settled = el.querySelector(`[data-log-id="${logId}"]`);
          if (!settled) return Number.POSITIVE_INFINITY;
          return Math.abs(settled.getBoundingClientRect().top - el.getBoundingClientRect().top);
        }, id),
      )
      .toBeLessThanOrEqual(2);
    return id;
  };

  // 1. Ascending live at bottom: list -> card -> list keeps tail pinned and follows new logs.
  await expect(bottomRow).toBeVisible();
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "切换到卡片", exact: true }).click();
  await expect(bottomRow).toHaveClass(/log-card/);
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);
  await expect(jumpBottom).toBeHidden();

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(bottomRow).toHaveClass(/log-item/);
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);
  await expect(jumpBottom).toBeHidden();

  await page.evaluate(() => {
    window.testStream.send("primary", { type: "info", payload: "live-tail-check" });
  });
  await expect(bottomRow).toContainText("live-tail-check");
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);

  // 2. Ascending paused at bottom: list -> card -> list keeps tail pinned without drifting.
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await page.getByRole("button", { name: "切换到卡片", exact: true }).click();
  await expect(bottomRow).toHaveClass(/log-card/);
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);
  await expect(jumpBottom).toBeHidden();

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(bottomRow).toHaveClass(/log-item/);
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);
  await expect(jumpBottom).toBeHidden();
  await page.getByRole("button", { name: "继续", exact: true }).click();

  // 3. Ascending middle position: same log ID stays anchored at top across list <-> card.
  const ascAnchorId = await scrollRowToTop(400);
  await expect(jumpBottom).toBeVisible();

  await page.getByRole("button", { name: "切换到卡片", exact: true }).click();
  await expect(scroller.locator(`[data-log-id="${ascAnchorId}"]`)).toHaveClass(/log-card/);
  await expect.poll(() => topGapById(ascAnchorId)).toBeLessThanOrEqual(4);
  await expect(jumpBottom).toBeVisible();

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(scroller.locator(`[data-log-id="${ascAnchorId}"]`)).toHaveClass(/log-item/);
  await expect.poll(() => topGapById(ascAnchorId)).toBeLessThanOrEqual(4);
  await expect(jumpBottom).toBeVisible();

  // 4. Descending order: top, middle, and bottom stay anchored across list <-> card.
  await page.getByRole("button", { name: "按时间倒序", exact: true }).click();
  await expect(topRow).toBeVisible();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "切换到卡片", exact: true }).click();
  await expect(topRow).toHaveClass(/log-card/);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);
  await expect(jumpTop).toBeHidden();

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(topRow).toHaveClass(/log-item/);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);
  await expect(jumpTop).toBeHidden();

  const descAnchorId = await scrollRowToTop(400);
  await expect(jumpTop).toBeVisible();

  await page.getByRole("button", { name: "切换到卡片", exact: true }).click();
  await expect(scroller.locator(`[data-log-id="${descAnchorId}"]`)).toHaveClass(/log-card/);
  await expect.poll(() => topGapById(descAnchorId)).toBeLessThanOrEqual(4);
  await expect(jumpTop).toBeVisible();

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(scroller.locator(`[data-log-id="${descAnchorId}"]`)).toHaveClass(/log-item/);
  await expect.poll(() => topGapById(descAnchorId)).toBeLessThanOrEqual(4);
  await expect(jumpTop).toBeVisible();

  // Scroll to oldest entry at bottom in descending order.
  for (let pass = 0; pass < 3; pass++) {
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(bottomRow).toBeAttached();
  }
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "切换到卡片", exact: true }).click();
  await expect(bottomRow).toHaveClass(/log-card/);
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(bottomRow).toHaveClass(/log-item/);
  await expect.poll(() => bottomGap(999)).toBeLessThanOrEqual(2);

  await evidence(info, "log-view-switch-scroll-preservation", {
    ascAnchorId,
    descAnchorId,
  });
});

test("server restart resumes logs at the first sequence even after a client clear", async ({
  page,
  lab,
}) => {
  lab.replay.stopAutomaticLogs();
  await openPage(page, lab, "/logs");
  await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
  for (let index = 0; index < 15; index++) lab.replay.sendLog(`before-restart-${index}`);
  await expect(page.getByText("before-restart-14", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "清除", exact: true }).click();
  const count = page.getByTestId("log-count");
  await expect(count).toHaveAttribute("data-count", "0");
  await lab.restartApi();
  await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
  lab.replay.sendLog("first-after-restart");
  await expect(page.getByText("first-after-restart", { exact: true })).toBeVisible();
  await expect(count).toHaveAttribute("data-count", "1");
});

test("descending logs preserve the exact reading position when new entries prepend at the top", async ({
  page,
  lab,
}) => {
  await controlFrames(page, "logs");
  await openPage(page, lab, "/logs");
  await waitForStream(page);
  await sendLogs(page, "primary", 1, 80);
  await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "80");
  await page.getByRole("button", { name: "按时间倒序", exact: true }).click();
  const scroller = page.locator(".logs-page .stream-list");
  await expect(scroller.locator('[data-index="0"]')).toContainText("primary-entry-80");
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);
  await scroller.evaluate((el) => {
    el.scrollTop = 420;
  });
  const topReading = () =>
    scroller.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const hit = [...el.querySelectorAll("[data-log-id]")].find(
        (node) => node.getBoundingClientRect().bottom > box.top + 1,
      );
      return hit
        ? {
            text: hit.querySelector(".log-payload")?.textContent,
            offset: Math.round(hit.getBoundingClientRect().top - box.top),
          }
        : null;
    });
  await expect.poll(topReading).not.toBeNull();
  const before = await topReading();
  await sendLogs(page, "primary", 81, 95);
  await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "95");
  await expect
    .poll(async () => {
      const after = await topReading();
      return after ? { text: after.text, delta: Math.abs(after.offset - before.offset) } : null;
    })
    .toMatchObject({ text: before.text });
  const after = await topReading();
  expect(
    Math.abs(after.offset - before.offset),
    JSON.stringify({ before, after }),
  ).toBeLessThanOrEqual(2);
});
