import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const tab = (root, name) => root.getByRole("tab", { name, exact: true });
const logRow = (page, payload) => page.locator("[data-log-id]").filter({ hasText: payload });

async function geometry(dialog) {
  return dialog.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
    const box = (subject) => {
      const { x, y, width, height } = subject.getBoundingClientRect();
      return { x, y, width, height };
    };
    const style = getComputedStyle(element);
    return {
      viewport: { width: innerWidth, height: innerHeight },
      drawer: box(element),
      header: box(element.querySelector("header")),
      tabs: box(element.querySelector('[role="tablist"]')),
      background: style.backgroundColor,
      radius: style.borderRadius,
      selectedTabBackground: getComputedStyle(
        element.querySelector('[role="tab"][aria-selected="true"]'),
      ).backgroundColor,
      horizontalOverflow:
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function capture(page, info, name) {
  const directory = process.env.HOPRISM_STREAM_DETAIL_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: join(directory, `${info.project.name}-${name}.png`),
    animations: "disabled",
    scale: "css",
  });
}

for (const skin of ["flow", "classic"]) {
  test(`log and connection share the ${skin} drawer, tabs and raw copy`, async ({
    page,
    context,
    lab,
    browser,
    browserName,
    isMobile,
  }, info) => {
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const settings = await page.request.put(`${lab.origin}/api/settings`, {
      data: { skin, theme: "light", logLimit: 5000 },
    });
    expect(settings.ok()).toBe(true);
    if (isMobile) await page.setViewportSize({ width: 390, height: 844 });

    // Chromium can read back the real clipboard. The other engines use a
    // recorder for the Clipboard API argument because their runners lack that permission.
    if (browserName === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: lab.origin,
      });
    } else {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text) => {
              window.testCopiedText = text;
            },
          },
        });
      });
    }
    const clipboard = () =>
      page.evaluate(() => window.testCopiedText ?? navigator.clipboard.readText());
    const message = "详情回放：example.fixture.invalid:443 → Replay A\n保留日志原文";

    await openPage(page, lab, "/logs");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    await page.getByTestId("log-filter").fill("example.fixture.invalid");
    await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
    lab.replay.sendLog(message);
    const row = logRow(page, "保留日志原文");
    await expect(row).toBeVisible();
    const log = page.getByRole("dialog", { name: "日志详情", exact: true });
    const activate = (target) => (isMobile ? target.tap() : target.click());
    await activate(row);
    await expect(log).toBeVisible();
    await expect(log).toHaveClass(/\brecord-inspector\b/);
    await expect(button(log, "关闭详情")).toBeFocused();
    const overview = log.getByRole("tabpanel", { name: "概览", exact: true });
    await expect(overview).toContainText(message);
    await expect(tab(log, "概览")).toHaveAttribute("aria-selected", "true");
    await expect(log.getByText("info", { exact: true })).toBeVisible();
    const logBox = await geometry(log);
    await capture(page, info, `${skin}-logs-overview`);

    await tab(log, "概览").press("ArrowRight");
    await expect(tab(log, "原始数据")).toBeFocused();
    const rawPanel = log.getByRole("tabpanel", {
      name: "原始数据",
      exact: true,
    });
    const logRaw = rawPanel.locator('section[aria-label="原始日志数据"] pre');
    const rawLogText = await logRaw.textContent();
    const rawLog = JSON.parse(rawLogText);
    expect(rawLog).toMatchObject({ type: "info", payload: message });
    expect(rawLog.time).toBeTruthy();
    await expect(button(rawPanel, "刷新快照")).toHaveCount(0);
    await expect.poll(() => geometry(log)).toEqual(logBox);
    await capture(page, info, `${skin}-logs-raw`);
    await activate(button(rawPanel, "复制原始数据"));
    await expect.poll(clipboard).toBe(rawLogText);
    await page.keyboard.press("Escape");
    await expect(log).toBeHidden();
    await expect(row).toBeFocused();

    await row.press("Enter");
    await expect(tab(log, "概览")).toHaveAttribute("aria-selected", "true");
    const overlay = page.locator('[data-slot="dialog-overlay"]');
    if (isMobile) await overlay.tap({ position: { x: 10, y: 10 } });
    else await overlay.click({ position: { x: 10, y: 10 } });
    await expect(log).toBeHidden();
    await expect(row).toBeFocused();
    await row.press("Space");
    await expect(log).toBeVisible();
    await activate(button(log, "关闭详情"));
    await expect(row).toBeFocused();

    lab.replay.replaceConnections(0, 6);
    await openPage(page, lab, "/connections");
    const connectionRow = page.locator('[data-connection-id="conn-00000"] td button[tabindex="0"]');
    await activate(connectionRow);
    const connection = page.getByRole("dialog", {
      name: "连接详情",
      exact: true,
    });
    await expect(connection).toHaveClass(/\brecord-inspector\b/);
    await expect(button(connection, "关闭详情")).toBeFocused();
    await expect(tab(connection, "概览")).toHaveAttribute("aria-selected", "true");
    await expect(button(connection, "添加来源标签")).toBeVisible();
    const connectionBox = await geometry(connection);
    await expect.poll(() => geometry(connection)).toEqual(logBox);
    const { viewport, drawer } = connectionBox;
    expect(drawer.x + drawer.width).toBeCloseTo(viewport.width, 0);
    expect(drawer.y + drawer.height).toBeCloseTo(viewport.height, 0);
    expect(connectionBox.horizontalOverflow).toBeLessThanOrEqual(1);
    if (isMobile) {
      expect(drawer.x).toBe(0);
      expect(drawer.y).toBeGreaterThan(0);
    } else {
      expect(drawer.x).toBeGreaterThan(0);
      expect(drawer.y).toBe(0);
    }
    await capture(page, info, `${skin}-connections-overview`);
    await activate(tab(connection, "原始数据"));
    const connectionRaw = connection.getByRole("tabpanel", {
      name: "原始数据",
      exact: true,
    });
    const rawConnectionText = await connectionRaw.locator("pre").textContent();
    expect(JSON.parse(rawConnectionText).id).toBe("conn-00000");
    await expect.poll(() => geometry(connection)).toEqual(connectionBox);
    await capture(page, info, `${skin}-connections-raw`);
    await activate(button(connectionRaw, "复制原始数据"));
    await expect.poll(clipboard).toBe(rawConnectionText);
    await page.keyboard.press("Escape");
    await expect(connection).toBeHidden();
    await expect(connectionRow).toBeFocused();

    expect(pageErrors).toEqual([]);
    await evidence(info, `stream-detail-${skin}`, {
      browser: browser.version(),
      skin,
      layout: connectionBox,
      sameGeometryAcrossRoutesAndTabs: true,
      copyVerification:
        browserName === "chromium" ? "native clipboard readback" : "Clipboard API write argument",
      openAndClose: ["pointer", "Enter", "Space", "Escape", "overlay", "close button"],
      focusRestored: true,
    });
  });
}

test("the log drawer retains its selected record when the live list evicts the opener", async ({
  page,
  lab,
}, info) => {
  const settings = await page.request.put(`${lab.origin}/api/settings`, {
    data: { logLimit: 5000 },
  });
  expect(settings.ok()).toBe(true);
  await openPage(page, lab, "/logs");
  await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
  const filter = page.getByTestId("log-filter");
  await filter.fill("drawer-lifecycle");
  const original = "drawer-lifecycle: original selection";
  lab.replay.sendLog(original);
  const row = logRow(page, original);
  await row.press("Enter");
  const dialog = page.getByRole("dialog", { name: "日志详情", exact: true });
  await tab(dialog, "原始数据").click();
  const raw = dialog.locator('section[aria-label="原始日志数据"] pre');
  const selected = await raw.textContent();
  expect(JSON.parse(selected).payload).toBe(original);
  for (let index = 0; index < 5000; index++)
    lab.replay.sendLog("drawer-lifecycle: incoming record");
  await expect(row).toHaveCount(0);
  await expect(raw).toHaveText(selected);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(filter).toBeFocused();
  await expect(logRow(page, "incoming record").first()).toBeVisible();
  await evidence(info, "stream-detail-live-eviction", {
    selectedPayloadStable: true,
    openerEvicted: true,
    focusRestoredToLogFilter: true,
  });
});
