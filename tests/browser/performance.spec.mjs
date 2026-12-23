import { setTimeout as delay } from "node:timers/promises";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { hostOf, idOf } from "./replay-core.mjs";

const snapshotSize = 10_000;
const budgetMs = 200;

async function openFilterWorkload(page, lab) {
  const frames = [],
    sends = new Map();
  const stopObserving = lab.replay.observeConnectionSends((upload, timestamp) =>
    sends.set(upload, timestamp),
  );
  page.once("close", stopObserving);
  const network = await page.context().newCDPSession(page);
  let connectionRequest;
  network.on("Network.webSocketCreated", ({ requestId, url }) => {
    if (new URL(url).pathname.endsWith("/stream/connections")) connectionRequest = requestId;
  });
  network.on("Network.webSocketFrameReceived", ({ requestId, timestamp, response }) => {
    if (requestId === connectionRequest && response.opcode === 1) {
      frames.push({ receivedAt: timestamp * 1000, payload: response.payloadData });
    }
  });
  await network.send("Network.enable");
  const response = await page.goto(`${lab.origin}/connections`);
  expect(response?.ok()).toBe(true);
  expect(
    response.headers()["content-security-policy"],
    "Hoprism production panel response",
  ).toBeTruthy();
  await expect(page.getByTestId("connection-count")).toHaveAttribute(
    "data-count",
    String(snapshotSize),
  );
  const rows = page.locator(".connection-results [data-connection-id]");
  await expect(rows.first()).toBeVisible();
  const initialMountedRows = await rows.count();
  expect(initialMountedRows).toBeLessThan(160);
  await expect.poll(() => frames.length).toBeGreaterThanOrEqual(2);
  return {
    frames,
    sends,
    initialMountedRows,
    totals: page.locator(".connection-totals"),
  };
}

function summarizeSnapshots(frames, sends, startIndex = 0) {
  const byId = new Map();
  let uploadTotal = 0;
  let downloadTotal = 0;
  let orderedIds = [];
  const all = [];
  for (let index = 0; index < frames.length; index++) {
    const { receivedAt, payload } = frames[index];
    const parsed = JSON.parse(payload);
    const wireBytes = Buffer.byteLength(payload, "utf8");
    if (parsed.delta === true) {
      if (typeof parsed.uploadTotal === "number") uploadTotal = parsed.uploadTotal;
      if (typeof parsed.downloadTotal === "number") downloadTotal = parsed.downloadTotal;
      if (parsed.connections === null) {
        byId.clear();
        orderedIds = [];
      } else {
        if (parsed.reset === true) {
          byId.clear();
          orderedIds = [];
        }
        if (Array.isArray(parsed.connections)) {
          for (const rec of parsed.connections) {
            if (!byId.has(rec.id)) orderedIds.push(rec.id);
            byId.set(rec.id, rec);
          }
        }
        if (parsed.reset !== true && Array.isArray(parsed.updated)) {
          for (const [id, up, down] of parsed.updated) {
            const existing = byId.get(id);
            if (existing) {
              existing.upload = up;
              existing.download = down;
            }
          }
        }
        if (parsed.reset !== true && Array.isArray(parsed.removed)) {
          const removedSet = new Set(parsed.removed);
          for (const id of removedSet) byId.delete(id);
          orderedIds = orderedIds.filter((id) => !removedSet.has(id));
        }
      }
    } else {
      uploadTotal = parsed.uploadTotal;
      downloadTotal = parsed.downloadTotal;
      byId.clear();
      orderedIds = [];
      for (const rec of parsed.connections ?? []) {
        byId.set(rec.id, rec);
        orderedIds.push(rec.id);
      }
    }
    if (index < startIndex) continue;
    const sentAt = sends.get(uploadTotal);
    expect(sentAt, "Match the received snapshot to the replay controller send").toBeDefined();
    const firstRecord = orderedIds.length ? byId.get(orderedIds[0]) : undefined;
    all.push({
      intervalMs: all.length ? receivedAt - frames[index - 1].receivedAt : null,
      sentAt,
      wireBytes,
      isDelta: parsed.delta === true,
      count: byId.size,
      orderedFixtureIds: orderedIds.every((id, offset) => id === idOf(offset)),
      uploadTotal,
      downloadTotal,
      firstUpload: firstRecord?.upload,
      firstDownload: firstRecord?.download,
    });
  }
  return all;
}

function expectLiveSnapshots(snapshots, totalsBefore, totalsAfter) {
  expect(
    snapshots.length,
    "Connection snapshots received during the measurement",
  ).toBeGreaterThanOrEqual(3);
  expect(totalsAfter, "Rendered connection totals changed during the measurement").not.toBe(
    totalsBefore,
  );
  // A busy renderer can deliver consecutive callbacks late and then back-to-back.
  // Check the 1 Hz rate over the sample, and check every counter for dropped frames.
  const intervals = snapshots.length - 1;
  const sendMs = (snapshots.at(-1).sentAt - snapshots[0].sentAt) / intervals;
  const receiveMs = snapshots.reduce((sum, frame) => sum + (frame.intervalMs ?? 0), 0) / intervals;
  for (const meanMs of [sendMs, receiveMs]) {
    expect(meanMs).toBeGreaterThanOrEqual(700);
    expect(meanMs).toBeLessThanOrEqual(1300);
  }
  for (const [index, frame] of snapshots.entries()) {
    expect(frame.count).toBe(snapshotSize);
    expect(frame.orderedFixtureIds).toBe(true);
    if (frame.isDelta) {
      expect(frame.wireBytes).toBeLessThan(500_000);
    }
    if (index === 0) continue;
    const previous = snapshots[index - 1];
    expect(frame.uploadTotal - previous.uploadTotal).toBe(24_000);
    expect(frame.downloadTotal - previous.downloadTotal).toBe(98_000);
    expect(frame.firstUpload - previous.firstUpload).toBe(7);
    expect(frame.firstDownload - previous.firstDownload).toBe(43);
  }
}

async function measureInput(page, scenario) {
  await page.evaluate(({ first, text, count }) => {
    const input = document.querySelector('[data-testid="connection-filter"]');
    const results = document.querySelector(".connection-results");
    const expectedCount = `${count.toLocaleString()} 条匹配`;
    const timeout = performance.now() + 8_000;
    window.hoprismInputPaint = new Promise((resolve, reject) => {
      const handler = (event) => {
        if (event.target !== input || input.value !== text) return;
        document.removeEventListener("input", handler, true);
        if (!event.isTrusted) {
          reject(new Error("Filter timing requires a trusted Chromium input event"));
          return;
        }
        const started = event.timeStamp;
        const valid = () => {
          const displayedCount = document
            .querySelector(".stream-info > span:last-child")
            ?.textContent.trim();
          if (displayedCount !== expectedCount) return false;
          const rows = results.querySelectorAll("[data-connection-id]");
          if (count === 0) {
            const empty = results.querySelector(".panel-empty");
            return (
              rows.length === 0 &&
              empty?.textContent.trim() === "没有匹配的结果" &&
              empty.checkVisibility()
            );
          }
          const row = rows[0];
          if (rows.length > count || rows.length >= 160 || row?.dataset.connectionId !== first)
            return false;
          const { top, bottom, left, right } = row.getBoundingClientRect();
          const viewport = row.closest(".table-window")?.getBoundingClientRect();
          return (
            viewport &&
            row.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
            bottom > viewport.top &&
            top < viewport.bottom &&
            right > viewport.left &&
            left < viewport.right &&
            bottom > 0 &&
            top < innerHeight
          );
        };
        const check = () => {
          if (performance.now() > timeout) {
            reject(new Error(`Timed out waiting for painted filter results: ${text}`));
            return;
          }
          if (valid())
            requestAnimationFrame(() => {
              if (valid()) resolve(performance.now() - started);
              else requestAnimationFrame(check);
            });
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      };
      document.addEventListener("input", handler, true);
    });
  }, scenario);
  await page.getByTestId("connection-filter").fill(scenario.text);
  return page.evaluate(() => window.hoprismInputPaint);
}

const exactSearch = (index) => ({ text: hostOf(index), first: idOf(index), count: 1 });
const mixedSearches = [
  { text: "host-099", count: 100, first: idOf(9900) },
  { text: "lane-9.fixture.invalid", count: 1000, first: idOf(9) },
  { text: "replay b", count: 5000, first: idOf(0) },
  { text: "192.0.2.121", count: 50, first: idOf(120) },
  { text: "absent.fixture.invalid", count: 0, first: null },
  exactSearch(8837),
  { text: "host-", count: 10000, first: idOf(0) },
];
for (const { name, metric, rate, exact } of [
  {
    name: "10k x 1 Hz: exact filter result, mounted rows and P95 input-to-paint",
    metric: "filter-performance",
    rate: 1,
    exact: true,
  },
  {
    name: "broad and empty searches: painted count and first row across 0 to 10000 results",
    metric: "mixed-filter-performance",
    rate: 1,
  },
  {
    name: "narrow viewport with 4x CPU throttling: broad and empty searches during live updates",
    metric: "throttled-filter-performance",
    rate: 4,
  },
]) {
  test(name, async ({ page, browser, lab }, info) => {
    if (rate > 1) {
      await page.setViewportSize({ width: 390, height: 844 });
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setCPUThrottlingRate", { rate });
    }
    const { frames, sends, initialMountedRows, totals } = await openFilterWorkload(page, lab);
    const warmup = exact ? [9801, 5591, 8730].map(exactSearch) : mixedSearches;
    for (const search of warmup) await measureInput(page, search);
    const totalsBefore = await totals.textContent();
    const downstreamBefore = frames.length;
    const samples = [];
    const iterations = exact ? 40 : 42;
    for (let i = 0; i < iterations; i++) {
      const search = exact
        ? exactSearch(1201 + ((i * 991) % 8711))
        : mixedSearches[(i * 3) % mixedSearches.length];
      samples.push({ resultCount: search.count, ms: await measureInput(page, search) });
      await delay([73, 101, 47, 83][i % 4]);
    }
    const downstream = summarizeSnapshots(frames, sends, downstreamBefore);
    const totalsAfter = await totals.textContent();
    const ordered = samples.map((sample) => sample.ms).toSorted((left, right) => left - right);
    const p95 = ordered[Math.ceil(ordered.length * 0.95) - 1];
    await evidence(info, metric, {
      browser: browser.version(),
      viewport: page.viewportSize(),
      cpuThrottleRate: rate,
      initialMountedRows,
      snapshotSize,
      frequencyHz: 1,
      downstream,
      totalsBefore,
      totalsAfter,
      budgetMs,
      p95Ms: +p95.toFixed(2),
      samples: samples.map(({ resultCount, ms }) => ({ resultCount, ms: +ms.toFixed(2) })),
    });
    expectLiveSnapshots(downstream, totalsBefore, totalsAfter);
    // CDP throttling multiplies the host's CPU cost and does not emulate a fixed device.
    if (rate === 1) expect(p95).toBeLessThan(budgetMs);
    else if (p95 >= budgetMs)
      console.warn(
        `::warning::${rate}x CPU filter P95 was ${p95.toFixed(1)} ms (target ${budgetMs} ms)`,
      );
  });
}

test("three concurrently rendering tabs share one real upstream connection stream", async ({
  context,
  page,
  browser,
  lab,
}, info) => {
  const second = await context.newPage(),
    third = await context.newPage();
  const tabs = [page, second, third].map((tab, index) => {
    const target = 101 + index;
    const row = tab.locator(`[data-connection-id="${idOf(target)}"]`);
    return { tab, target, row, upload: row.locator('[data-column="up"]') };
  });
  await Promise.all(
    tabs.map(async ({ tab, target, row }) => {
      await openPage(tab, lab, "/connections");
      await expect(tab.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
      await tab.getByTestId("connection-filter").fill(hostOf(target));
      await expect(row).toBeVisible();
      await expect(tab.locator("[data-connection-id]")).toHaveCount(1);
    }),
  );

  const readUpload = async ({ upload }) => {
    const text = await upload.textContent();
    expect(text).toMatch(/^\d+ B$/);
    return Number.parseInt(text, 10);
  };
  const started = performance.now();
  const checkpoints = [];
  const record = async (openTabs) => {
    const uploadedBytes = await Promise.all(openTabs.map(readUpload));
    const upstream = { ...lab.replay.stats.connections };
    expect(upstream).toMatchObject({ active: 1, opened: 1, peak: 1 });
    checkpoints.push({
      elapsedMs: Math.round(performance.now() - started),
      uploadedBytes,
      upstream,
    });
    return uploadedBytes;
  };

  let previous = await record(tabs);
  for (let sample = 0; sample < 10; sample++) {
    await Promise.all(
      tabs.map((tab, index) =>
        expect
          .poll(() => readUpload(tab), {
            message: `Visible upload counter for ${idOf(tab.target)} did not advance`,
          })
          .toBeGreaterThan(previous[index]),
      ),
    );
    const uploadedBytes = await record(tabs);
    uploadedBytes.forEach((bytes, index) => {
      expect((bytes - previous[index]) % 7).toBe(0);
    });
    previous = uploadedBytes;
  }
  const upstreamWhileOpen = checkpoints.at(-1).upstream;
  expect(upstreamWhileOpen.sent - checkpoints[0].upstream.sent).toBeGreaterThanOrEqual(5);

  await Promise.all([second.close(), page.close()]);
  const survivor = tabs.at(-1);
  const survivorId = idOf(survivor.target),
    postCloseUpload = 900;
  lab.replay.replaceConnections(0, lab.replay.size, (record) =>
    record.id === survivorId ? { ...record, upload: postCloseUpload } : record,
  );
  await expect.poll(() => readUpload(survivor)).toBeGreaterThanOrEqual(postCloseUpload);
  await record([survivor]);
  await third.close();
  await expect.poll(() => lab.replay.stats.connections.active, { timeout: 20_000 }).toBe(0);
  const upstreamAfterLastClose = { ...lab.replay.stats.connections };
  expect(upstreamAfterLastClose).toMatchObject({ active: 0, opened: 1, peak: 1 });
  await evidence(info, "upstream-fanout", {
    downstreamTabs: tabs.length,
    snapshotSize: lab.replay.size,
    frequencyHz: 1,
    browser: browser.version(),
    targets: tabs.map(({ target }) => idOf(target)),
    survivorId,
    postCloseUpload,
    checkpoints,
    upstreamWhileOpen,
    upstreamAfterLastClose,
    activeAfterLastClose: upstreamAfterLastClose.active,
  });
});
