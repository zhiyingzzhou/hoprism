import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

const rootSlot = '[data-slot="scroll-area"]';
const thumbSlot = '[data-slot="scroll-area-thumb"]';

function results(page, name, rowSelector) {
  const viewport = page
    .getByRole("region", { name, exact: true })
    .and(page.locator('[data-slot="scroll-area-viewport"]'));
  const root = page.locator(rootSlot).filter({ has: viewport }).last();
  const track = (orientation) =>
    root.locator(`[data-slot="scroll-area-scrollbar"][data-orientation="${orientation}"]`);
  return { viewport, root, rows: viewport.locator(rowSelector), track };
}

function geometry(viewport) {
  return viewport.evaluate((element) => ({
    x: element.scrollLeft,
    y: element.scrollTop,
    maxX: element.scrollWidth - element.clientWidth,
    maxY: element.scrollHeight - element.clientHeight,
  }));
}

async function dragThumb(page, track, axis, fraction) {
  const thumb = track.locator(thumbSlot);
  await track.hover();
  await expect(thumb).toBeVisible();
  const [box, rail] = await Promise.all([thumb.boundingBox(), track.boundingBox()]);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const dx = axis === "x" ? (rail.width - box.width) * fraction : 0;
  const dy = axis === "y" ? (rail.height - box.height) * fraction : 0;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
}

async function assertSharedViewport({ viewport, track }) {
  await expect(viewport).toHaveCount(1);
  await expect(track("vertical")).toHaveCount(1);
  const native = await viewport.evaluate((element) => {
    const style = getComputedStyle(element);
    const pseudo = CSS.supports("selector(::-webkit-scrollbar)")
      ? getComputedStyle(element, "::-webkit-scrollbar").display
      : "";
    return {
      suppressed: style.scrollbarWidth === "none" || pseudo === "none",
      verticalGutter:
        element.offsetWidth -
        element.clientWidth -
        parseFloat(style.borderLeftWidth) -
        parseFloat(style.borderRightWidth),
      horizontalGutter:
        element.offsetHeight -
        element.clientHeight -
        parseFloat(style.borderTopWidth) -
        parseFloat(style.borderBottomWidth),
    };
  });
  expect(native).toEqual({ suppressed: true, verticalGutter: 0, horizontalGutter: 0 });
  await expect(viewport).toHaveAttribute("tabindex", "0");
  await viewport.focus();
  await expect(viewport).toBeFocused();
}

async function assertEnd(viewport) {
  await expect
    .poll(async () => {
      const { y, maxY } = await geometry(viewport);
      return Math.abs(maxY - y);
    })
    .toBeLessThanOrEqual(1);
}

async function screenshot(page, info, name) {
  const directory = process.env.HOPRISM_SCROLL_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: resolve(directory, `${info.project.name}-${name}.png`),
    scale: "css",
  });
}

async function touchScroll(page, viewport, dx, dy) {
  const session = await page.context().newCDPSession(page);
  try {
    const box = await viewport.boundingBox();
    const point = (step) => ({
      x: box.x + box.width * 0.68 + (dx * step) / 6,
      y: box.y + box.height * 0.48 + (dy * step) / 6,
    });
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
    for (let step = 1; step <= 6; step++) {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [point(step)],
      });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await session.detach();
  }
}

test("connections share a two-axis scrollbar with the 10,000-row virtual table", async ({
  page,
  lab,
  isMobile,
  browser,
  browserName,
}, info) => {
  if (!isMobile) await page.setViewportSize({ width: 960, height: 820 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await openPage(page, lab, "/connections");
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
  const area = results(page, "连接表格", "[data-connection-id]");
  const { viewport, rows, track } = area;
  const first = viewport.locator(`[data-connection-id="${idOf(0)}"]`);
  const last = viewport.locator(`[data-connection-id="${idOf(9999)}"]`);
  await expect(first).toBeInViewport();
  await assertSharedViewport(area);
  await expect(track("horizontal")).toHaveCount(1);
  const initial = { mounted: await rows.count(), ...(await geometry(viewport)) };
  expect(initial.mounted).toBeLessThan(100);
  expect(initial.maxX).toBeGreaterThan(0);

  if (isMobile) {
    await touchScroll(page, viewport, 0, -160);
    await expect.poll(async () => (await geometry(viewport)).y).toBeGreaterThan(80);
    await touchScroll(page, viewport, -160, 0);
  } else {
    await dragThumb(page, track("vertical"), "y", 0.45);
    await expect
      .poll(async () => {
        const { y, maxY } = await geometry(viewport);
        return y / maxY;
      })
      .toBeGreaterThan(0.35);
    await expect(first).toHaveCount(0);
    await dragThumb(page, track("horizontal"), "x", 0.75);
  }
  await expect.poll(async () => (await geometry(viewport)).x).toBeGreaterThan(0);
  const intermediate = {
    mounted: await rows.count(),
    firstId: await rows.first().getAttribute("data-connection-id"),
    ...(await geometry(viewport)),
  };
  if (!isMobile) expect(Number(intermediate.firstId.slice(5))).toBeGreaterThan(3000);
  expect(intermediate.mounted).toBeGreaterThan(0);
  expect(intermediate.mounted).toBeLessThan(100);
  const columnAlignment = await viewport.evaluate((element) => {
    const header = element.querySelector('.connection-head [data-column="host"]');
    const cell = element.querySelector('[data-connection-id] [data-column="host"]');
    return Math.abs(header.getBoundingClientRect().left - cell.getBoundingClientRect().left);
  });
  expect(columnAlignment).toBeLessThanOrEqual(1);

  await viewport.press("End");
  await assertEnd(viewport);
  await expect(last).toBeInViewport();
  await expect(last).toContainText(hostOf(9999));
  const tail = { mounted: await rows.count(), ...(await geometry(viewport)) };
  expect(tail.mounted).toBeLessThan(100);
  const thumb = track("vertical").locator(thumbSlot);
  const light = await thumb.evaluate((element) => getComputedStyle(element).backgroundColor);
  await screenshot(page, info, "connections-light");
  const sent = lab.replay.stats.connections.sent;
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(() => thumb.evaluate((element) => getComputedStyle(element).backgroundColor))
    .not.toBe(light);
  await expect.poll(() => lab.replay.stats.connections.sent).toBeGreaterThan(sent);
  await expect(last).toBeInViewport();
  expect(await geometry(viewport)).toEqual({
    x: tail.x,
    y: tail.y,
    maxX: tail.maxX,
    maxY: tail.maxY,
  });
  await screenshot(page, info, "connections-dark");

  const reducedMotion = await thumb.evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      style.transitionProperty === "none" ||
      style.transitionDuration.split(",").every((duration) => parseFloat(duration) <= 0.001)
    );
  });
  expect(reducedMotion).toBe(true);
  if (browserName === "chromium" && !isMobile) {
    await page.emulateMedia({ forcedColors: "active" });
    await expect(track("vertical")).toBeVisible();
    const palette = await thumb.evaluate((element) => {
      const style = getComputedStyle(element);
      return { fill: style.backgroundColor, border: style.borderTopColor };
    });
    expect(palette.fill).not.toBe(palette.border);
    await screenshot(page, info, "connections-forced-colors");
  }
  await viewport.press("Home");
  await expect.poll(async () => (await geometry(viewport)).y).toBe(0);
  await expect(first).toBeInViewport();
  await evidence(info, "connection-scroll-area", {
    browser: browser.version(),
    viewport: page.viewportSize(),
    count: 10000,
    initial,
    intermediate,
    tail,
    columnAlignment,
    motion: "reduce",
    interaction: isMobile ? "touch and keyboard" : "thumb drag and keyboard",
  });
});

test("a long log list opens the correct virtual tail and keeps its place while paused", async ({
  page,
  lab,
  isMobile,
  browser,
}, info) => {
  const count = 1600;
  const marker = "Scrollbar fixture";
  const whilePaused = "Log received while paused";
  const received = { matched: 0, paused: 0 };
  lab.replay.stopAutomaticLogs();
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.endsWith("/stream/logs")) return;
    socket.on("framereceived", ({ payload }) => {
      const { payload: message } = JSON.parse(String(payload));
      if (message?.startsWith(marker)) received.matched++;
      if (message === whilePaused) received.paused++;
    });
  });
  expect(
    (
      await page.request.put(`${lab.origin}/api/settings`, {
        data: { logLimit: 5000, theme: "system" },
      })
    ).ok(),
  ).toBe(true);
  await openPage(page, lab, "/logs");
  await page.getByRole("button", { name: "按时间倒序", exact: true }).click();
  await page.getByTestId("log-filter").fill(marker);
  await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
  await expect(page.locator(".logs-page .stream-info")).toContainText("实时流已连接");
  const counter = page.getByTestId("log-count");
  // Keep each burst below the broker's per-subscriber queue (64 frames).
  // A DOM acknowledgement confirms the previous batch drained through the browser.
  const batchSize = 32;
  for (let start = 0; start < count; start += batchSize) {
    const end = Math.min(start + batchSize, count);
    const sentBefore = lab.replay.stats.logs.sent;
    for (let index = start; index < end; index++) lab.replay.sendLog(`${marker} ${index}`);
    expect(
      lab.replay.stats.logs.sent - sentBefore,
      `upstream frames for batch ${start}–${end - 1}`,
    ).toBe(end - start);
    await expect
      .poll(() => received.matched, { message: `browser WebSocket frames through log ${end - 1}` })
      .toBe(end);
    await expect(counter, `rendered logs through ${end - 1}`).toContainText(
      `${end.toLocaleString("zh-CN")} 条匹配`,
    );
  }
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  const area = results(page, "日志列表", "[data-log-id]");
  const { viewport, rows, track } = area;
  const newest = viewport.getByText(`${marker} ${count - 1}`, { exact: true });
  const oldest = viewport.getByText(`${marker} 0`, { exact: true });
  await assertSharedViewport(area);
  // Descending live batches prepend rows and may preserve the previous scroll anchor.
  await viewport.press("Home");
  await expect.poll(async () => (await geometry(viewport)).y).toBe(0);
  await expect(newest).toBeInViewport();
  const initial = { mounted: await rows.count(), ...(await geometry(viewport)) };
  expect(initial.mounted).toBeLessThan(100);
  expect(initial.maxX).toBe(0);
  if (isMobile) {
    await touchScroll(page, viewport, 0, -160);
    await expect.poll(async () => (await geometry(viewport)).y).toBeGreaterThan(80);
  } else {
    await dragThumb(page, track("vertical"), "y", 0.5);
    await expect
      .poll(async () => {
        const { y, maxY } = await geometry(viewport);
        return y / maxY;
      })
      .toBeGreaterThan(0.4);
    await expect
      .poll(async () => Number(await rows.first().getAttribute("data-index")))
      .toBeGreaterThan(500);
  }
  const intermediate = {
    mounted: await rows.count(),
    firstIndex: Number(await rows.first().getAttribute("data-index")),
    ...(await geometry(viewport)),
  };
  if (!isMobile) expect(intermediate.firstIndex).toBeGreaterThan(500);
  expect(intermediate.mounted).toBeGreaterThan(0);
  expect(intermediate.mounted).toBeLessThan(100);
  await viewport.press("End");
  await assertEnd(viewport);
  await expect(oldest).toBeInViewport();
  const tail = { mounted: await rows.count(), ...(await geometry(viewport)) };
  expect(tail.mounted).toBeLessThan(100);
  for (let index = 0; index < 16; index++) lab.replay.sendLog(whilePaused);
  await expect.poll(() => received.paused).toBe(16);
  expect(await geometry(viewport)).toEqual({
    x: tail.x,
    y: tail.y,
    maxX: tail.maxX,
    maxY: tail.maxY,
  });
  await expect(oldest).toBeInViewport();
  await screenshot(page, info, "logs-tail");
  await viewport.press("Home");
  await expect.poll(async () => (await geometry(viewport)).y).toBe(0);
  await expect(newest).toBeInViewport();
  await evidence(info, "log-scroll-area", {
    browser: browser.version(),
    viewport: page.viewportSize(),
    count,
    initial,
    intermediate,
    tail,
    batchSize,
    browserReceivedMatches: received.matched,
    receivedMessagesWhilePaused: received.paused,
    interaction: isMobile ? "touch and keyboard" : "thumb drag and keyboard",
  });
});
