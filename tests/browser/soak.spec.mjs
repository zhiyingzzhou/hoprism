import { setTimeout as delay } from "node:timers/promises";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const longRun = process.env.HOPRISM_FULL_SOAK === "1";
test("bounded logs under continued upstream traffic", async ({ page, browser, lab }, info) => {
  const budget = 1000,
    duration = longRun ? 30 * 60_000 : 15_000;
  test.setTimeout(duration + 100_000);
  await openPage(page, lab, "/logs");
  const retained = page.getByTestId("log-count");
  await expect(retained).toBeVisible();
  await expect(retained).toHaveAttribute("data-count", String(budget), { timeout: 45_000 });
  const checkpoints = [],
    cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const start = performance.now(),
    startedAt = new Date().toISOString();
  if (longRun) console.log("[hoprism] wall-clock soak started after cap saturation:", startedAt);
  const interval = longRun ? 30_000 : 2500;
  for (let offset = 0; offset <= duration; offset += interval) {
    const remaining = Math.ceil(start + offset - performance.now());
    if (remaining > 0) await delay(remaining);
    const rendered = await retained.evaluate((count) => {
      const rows = Array.from(document.querySelectorAll("[data-log-id]"));
      return {
        retained: Number(count.getAttribute("data-count")),
        mountedRows: rows.length,
        latestVisible: Math.max(
          0,
          ...rows.map((row) => Number(row.textContent.match(/REPLAYLOG-(\d+)/)?.[1] || 0)),
        ),
      };
    });
    const { metrics } = await cdp.send("Performance.getMetrics");
    const checkpoint = {
      elapsedSeconds: +((performance.now() - start) / 1000).toFixed(3),
      ...rendered,
      emitted: lab.replay.emittedLogs,
      upstream: { ...lab.replay.stats.logs },
      heapBytes: metrics.find((item) => item.name === "JSHeapUsedSize")?.value,
    };
    const previous = checkpoints.at(-1);
    checkpoints.push(checkpoint);
    if (longRun) console.log("[hoprism] retention checkpoint:", JSON.stringify(checkpoint));
    expect(checkpoint.retained).toBe(budget);
    expect(checkpoint.mountedRows).toBeGreaterThan(0);
    expect(checkpoint.mountedRows).toBeLessThan(100);
    expect(checkpoint.latestVisible).toBeGreaterThan(0);
    expect(checkpoint.latestVisible).toBeLessThanOrEqual(checkpoint.emitted);
    expect(checkpoint.upstream).toMatchObject({ active: 1, opened: 1, peak: 1 });
    if (previous) {
      expect(checkpoint.latestVisible).toBeGreaterThan(previous.latestVisible);
      expect(checkpoint.upstream.sent).toBeGreaterThan(previous.upstream.sent);
    }
  }
  const elapsedSeconds = (performance.now() - start) / 1000,
    endedAt = new Date().toISOString();
  const last = checkpoints.at(-1),
    first = checkpoints[0];
  expect(elapsedSeconds).toBeGreaterThanOrEqual(duration / 1000);
  expect(last.latestVisible).toBeGreaterThan(first.latestVisible + budget);
  expect(last.emitted).toBeGreaterThan(first.emitted + budget);

  await page.getByRole("button", { name: "暂停", exact: true }).click();
  const filter = page.getByTestId("log-filter");
  const marker = (sequence) => `REPLAYLOG-${String(sequence).padStart(9, "0")}`;
  await filter.fill(marker(last.latestVisible));
  await expect(
    page.locator("[data-log-id]").filter({ hasText: marker(last.latestVisible) }),
  ).toBeVisible();
  await filter.fill(marker(first.latestVisible));
  await expect(page.getByText("没有匹配的结果", { exact: true })).toBeVisible();
  await expect(retained).toHaveAttribute("data-count", String(budget));

  await evidence(info, longRun ? "retention-30m" : "retention-smoke", {
    mode: longRun
      ? "30 minutes of wall-clock time, no fake clocks"
      : "15-second wall-clock smoke; NOT the 30-minute acceptance",
    elapsedSeconds,
    startedAt,
    endedAt,
    configuredCap: budget,
    browser: browser.version(),
    checkpoints,
    eviction: { firstSequenceAbsent: first.latestVisible, lastSequenceFound: last.latestVisible },
  });
});
