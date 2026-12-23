import { answer, pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("live counters, on-demand chart and globe, path inspection and jump to filtered connections", async ({
  page,
  lab,
}, info) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openPage(page, lab, "/");
  const metrics = page.locator("[data-traffic-metric]");
  await expect(metrics.locator("h2")).toHaveText([
    "上传速度",
    "下载速度",
    "活跃连接",
    "上传量",
    "下载量",
    "内核占用",
  ]);
  await expect(metrics.nth(0)).toContainText(/23\.4\s*KB\/s/);
  await expect(metrics.nth(1)).toContainText(/95\.7\s*KB\/s/);
  await expect(metrics.nth(2)).toContainText("10000");
  await expect(metrics.nth(3)).toContainText(/(?:9\d{2}|1\.\d+)\s*(?:KB|MB)/);
  await expect(metrics.nth(4)).toContainText(/[45]\.\d+\s*MB/);
  await expect(metrics.nth(5)).toContainText(/32\.0\s*MB/);
  await expect(page.getByRole("img", { name: /最近 .* 次流量采样/ })).toBeVisible();
  const canvas = page.locator('canvas[role="img"]');
  await expect
    .poll(() =>
      canvas.evaluate(
        (element) =>
          element.width > 0 &&
          element
            .getContext("2d")
            .getImageData(0, 0, element.width, element.height)
            .data.some((channel) => channel !== 0),
      ),
    )
    .toBe(true);
  await canvas.hover();
  const plot = page.locator(".home-traffic-plot");
  const tooltip = plot.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText("上传");
  await expect(tooltip).toContainText("下载");
  await expect(tooltip).toContainText("KB/s");

  const canvasBox = await canvas.boundingBox();
  const plotBox = await plot.boundingBox();
  expect(canvasBox).not.toBeNull();
  expect(plotBox).not.toBeNull();
  await canvas.hover({
    position: {
      x: Math.max(8, canvasBox.width - 14),
      y: Math.max(8, canvasBox.height - 34),
    },
  });
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveAttribute("data-side", "left");
  const tipMetrics = await tooltip.evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--popover)";
    document.body.appendChild(probe);
    const popoverBg = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const lineCounts = [
      ...el.querySelectorAll(".home-chart-tooltip-series, .home-chart-tooltip-value"),
    ].map((node) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let maxRects = 0;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!text.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        maxRects = Math.max(maxRects, range.getClientRects().length);
      }
      return maxRects;
    });
    return {
      rect: el.getBoundingClientRect(),
      boxShadow: style.boxShadow,
      backgroundColor: style.backgroundColor,
      popoverBg,
      lineCounts,
    };
  });
  expect(tipMetrics.boxShadow).not.toBe("none");
  expect(tipMetrics.backgroundColor).toBe(tipMetrics.popoverBg);
  expect(tipMetrics.lineCounts.every((count) => count === 1)).toBe(true);
  expect(tipMetrics.rect.x).toBeGreaterThanOrEqual(plotBox.x - 1);
  expect(tipMetrics.rect.x + tipMetrics.rect.width).toBeLessThanOrEqual(
    plotBox.x + plotBox.width + 1,
  );
  expect(tipMetrics.rect.y).toBeGreaterThanOrEqual(plotBox.y - 1);
  expect(tipMetrics.rect.y + tipMetrics.rect.height).toBeLessThanOrEqual(
    plotBox.y + plotBox.height + 1,
  );
  await page.mouse.move(0, 0);
  await expect(tooltip).toBeHidden();
  const range = page.getByRole("combobox", { name: "时间范围", exact: true });
  await expect(range).toHaveText("10 分钟");
  for (const minutes of [1, 5, 10]) {
    await pick(range, `${minutes} 分钟`);
    await expect(range).toHaveText(`${minutes} 分钟`);
  }
  const curve = page.getByRole("button", { name: "切换曲线样式" });
  await curve.click();
  await expect(curve).toHaveAttribute("aria-pressed", "false");
  await curve.press("Enter");
  await expect(curve).toHaveAttribute("aria-pressed", "true");
  const chartWasLoaded = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .some((entry) => /\/TrafficChart-[^/]+\.js$/.test(new URL(entry.name).pathname)),
  );
  const atlasWasLoaded = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .some((entry) => /\/RouteAtlas-[^/]+\.js$/.test(new URL(entry.name).pathname)),
  );
  expect(chartWasLoaded).toBe(true);
  expect(atlasWasLoaded).toBe(false);
  await page.getByRole("button", { name: "拓扑 / 地球" }).click();
  const graph = page.getByRole("group", { name: /连接拓扑/ });
  await expect(graph).toBeVisible();
  const paths = page.getByLabel("选择连接路径");
  await pick(paths, 1);
  await page.getByRole("button", { name: "展开路由地图" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "地球" }).click();
  for (const code of ["JP", "DE"])
    await expect(dialog.getByRole("listitem").filter({ hasText: code })).toContainText("5000");
  await dialog.getByRole("button", { name: "暂停", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "继续", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await page.getByRole("button", { name: "拓扑", exact: true }).click();
  await graph
    .getByRole("button", { name: /目标.*host-/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/connections\?q=/);
  const term = new URL(page.url()).searchParams.get("q");
  await expect(page.getByTestId("connection-filter")).toHaveValue(term);
  await expect(page.locator("[data-connection-id]")).toHaveCount(1);
  expect(errors).toEqual([]);
  await evidence(info, "overview", {
    confirmedConnections: 10_000,
    sixOrderedLiveMetrics: true,
    chartRangesMinutes: [10, 1, 5, 10],
    curvePointerAndKeyboard: true,
    globeLoadedOnlyAfterNavigation: true,
    observedRegions: { DE: 5000, JP: 5000 },
    selectedTopologyHost: term,
    filterResults: 1,
    pageErrors: errors,
  });
});

test("create, verify, switch and remove an independent controller without returning its secret", async ({
  page,
  lab,
}, info) => {
  const secondary = await lab.newReplayBackend();
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "后端管理" }).click();
  await page.getByRole("button", { name: "添加后端" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称", { exact: true }).fill("Isolation fixture");
  await dialog.locator("input[type=url]").fill(secondary.core.url);
  await dialog.locator("input[type=password]").fill(secondary.credential);
  await dialog.getByRole("button", { name: "保存后端" }).click();
  await expect(dialog).not.toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: "Isolation fixture" });
  await row.getByRole("button", { name: "测试" }).click();
  await expect.poll(() => secondary.core.requests.get("GET /version")).toBe(2);
  const controllers = await (await page.request.get(`${lab.origin}/api/backends`)).json();
  expect(JSON.stringify(controllers)).not.toContain(secondary.credential);
  await pick(page.getByLabel("当前后端"), "Isolation fixture");
  await page.reload();
  await expect(page.getByLabel("当前后端")).toHaveText("Isolation fixture");
  await page.goto(`${lab.origin}/connections`);
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
  expect(secondary.core.stats.connections.active).toBe(1);
  expect(lab.replay.stats.connections.opened).toBe(0);
  await pick(page.getByLabel("当前后端"), "Replay laboratory");
  await expect.poll(() => lab.replay.stats.connections.active).toBe(1);
  await expect.poll(() => secondary.core.stats.connections.active).toBe(0);
  await page.goto(`${lab.origin}/settings`);
  await page.getByRole("button", { name: "后端管理" }).click();
  await row.getByRole("button", { name: "删除" }).click();
  await answer(page, true);
  await expect(row).toHaveCount(0);
  await evidence(info, "multi-backend", {
    added: true,
    tested: true,
    retainedSelectionOnReload: true,
    upstreamIsolated: true,
    removed: true,
    noReturnedSecret: true,
  });
});
