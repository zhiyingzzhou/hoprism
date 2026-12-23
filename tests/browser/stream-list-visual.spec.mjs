import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.beforeEach(async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 760 });
  await page.emulateMedia({ colorScheme: mobile ? "light" : "dark" });
});

async function snapshot(page, info, name, geometry) {
  await evidence(info, `${name}-visual`, geometry);
  const directory = process.env.HOPRISM_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: resolve(directory, `${info.project.name}-${name}-visual.png`),
    animations: "disabled",
    scale: "css",
  });
}

test("connection numeric columns align and available space drives the search row", async ({
  page,
  lab,
}, info) => {
  lab.replay.replaceConnections(0, 14);
  await openPage(page, lab, "/connections");
  const rows = page.locator("[data-connection-id]");
  await expect(rows.first()).toBeVisible();
  const geometry = await page.locator(".connections-page").evaluate((root) => {
    const header = root.querySelector(".page-head"),
      title = header.querySelector("h1").getBoundingClientRect(),
      actions = root.querySelector(".connection-header-actions").getBoundingClientRect(),
      totals = root.querySelector(".connection-totals").getBoundingClientRect(),
      count = root.querySelector("[data-testid=connection-count]").getBoundingClientRect(),
      config = root.querySelector('[aria-label="列设置"]').getBoundingClientRect(),
      search = root.querySelector(".connection-search .panel-filter").getBoundingClientRect(),
      table = root.querySelector(".connection-table"),
      heading = table.querySelector(".connection-head"),
      row = table.querySelector("[data-connection-id]"),
      cells = [...heading.children],
      columnWidth = cells.reduce((sum, cell) => sum + cell.getBoundingClientRect().width, 0);
    const center = (rect) => rect.top + rect.height / 2;
    return {
      titleActionOffset: Math.abs(center(title) - center(actions)),
      totalsBelowTitle: totals.top >= title.bottom,
      tabsMatchConfig: Math.abs(center(count) - center(config)) < 1,
      searchBelowTabs: search.top >= count.bottom,
      extraTableWidth: table.scrollWidth - Math.max(table.clientWidth, columnWidth),
      alignedColumns: cells.every(
        (cell, index) =>
          Math.abs(
            cell.getBoundingClientRect().left - row.children[index].getBoundingClientRect().left,
          ) < 1,
      ),
      numericHeadingAlign: getComputedStyle(heading.querySelector('[data-column="down"] button'))
        .textAlign,
      numericValueAlign: getComputedStyle(row.querySelector('[data-column="down"]')).textAlign,
      dateFits:
        row.querySelector('[data-column="start"]').scrollWidth <=
        row.querySelector('[data-column="start"]').clientWidth,
    };
  });
  expect(geometry.titleActionOffset).toBeLessThan(1);
  expect(geometry.extraTableWidth).toBeLessThanOrEqual(1);
  expect(geometry).toMatchObject({
    alignedColumns: true,
    numericHeadingAlign: "end",
    numericValueAlign: "end",
    dateFits: true,
  });
  if (info.project.name === "mobile") {
    expect(geometry).toMatchObject({
      totalsBelowTitle: true,
      tabsMatchConfig: true,
      searchBelowTabs: true,
    });
  }
  await snapshot(page, info, "connections", geometry);
});

test("rule statistics and selection actions fit without horizontal scrolling", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/rules");
  await expect(
    page.locator(".rule-criterion").getByText("fixture.invalid", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "规则设置" }).click();
  await page.getByLabel("详细列表（命中统计与操作）").check();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "批量操作", exact: true }).click();
  const rows = page.locator("[data-rule-index]");
  await expect(rows.first().getByRole("checkbox")).toBeVisible();
  await expect(rows.first().getByText("17 命中")).toBeInViewport();
  await expect(rows.first().getByRole("button", { name: "停用" })).toBeInViewport({ ratio: 1 });
  await rows.first().getByRole("checkbox").check();
  await expect(page.getByRole("button", { name: "停用所选" })).toBeEnabled();
  await expect
    .poll(() =>
      rows
        .first()
        .evaluate((row) =>
          Math.abs(
            row.nextElementSibling.getBoundingClientRect().top - row.getBoundingClientRect().bottom,
          ),
        ),
    )
    .toBeLessThan(1);
  const geometry = await page.locator(".rules-page .stream-list").evaluate((list) => ({
    viewport: list.clientWidth,
    content: list.scrollWidth,
    rowHeight: list.querySelector("[data-rule-index]").getBoundingClientRect().height,
  }));
  expect(geometry.content).toBe(geometry.viewport);
  await snapshot(page, info, "rules", geometry);
});

test("log rows reflow for long messages and restore their positions after switching views", async ({
  page,
  lab,
}, info) => {
  for (const skin of ["classic", "flow"]) {
    expect((await page.request.put(`${lab.origin}/api/settings`, { data: { skin } })).ok()).toBe(
      true,
    );
    await openPage(page, lab, "/logs");
    await expect(page.locator(".logs-page .stream-info")).toContainText("实时流已连接");
    const short = "Density fixture";
    await page.getByTestId("log-filter").fill(short);
    const payloads = [short, `${short} ${"long value ".repeat(32)}`, short];
    for (const payload of payloads) lab.replay.sendLog(payload);
    const rows = page.locator("[data-log-id]");
    await expect(rows.locator(".log-payload")).toHaveText(payloads);
    await page.evaluate(() => document.fonts.ready);
    const sizes = () =>
      rows.evaluateAll((nodes) => {
        const boxes = nodes.map((node) => node.getBoundingClientRect());
        return {
          short: boxes[0].height,
          wrapped: boxes[1].height,
          gap: Math.max(...boxes.slice(1).map((box, i) => Math.abs(box.top - boxes[i].bottom))),
        };
      });
    // The deferred filter and virtual row measurement can commit in different frames.
    // Check the height and the positions from the same layout before switching views.
    let list;
    await expect(async () => {
      list = await sizes();
      expect(list.wrapped).toBeGreaterThan(list.short);
      expect(list.gap).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 5000 });
    await page.getByRole("button", { name: "切换到卡片" }).click();
    await expect(rows.first()).toHaveClass(/log-card/);
    let card;
    await expect(async () => {
      card = await sizes();
      expect(card.wrapped).toBe(card.short);
      expect(card.gap).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 5000 });
    await snapshot(page, info, `log-card-density-${skin}`, { list, card });
    await page.getByRole("button", { name: "切换到列表" }).click();
    await expect.poll(sizes).toEqual(list);
  }
});

test("log level and populated filter stay in one row and long lines wrap", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/logs");
  const filter = page.getByTestId("log-filter");
  await expect(page.locator("[data-log-id]").first()).toBeVisible();
  await filter.fill("fixture");
  lab.replay.sendLog(`fixture ${"VeryLongHostNameWithoutSeparators".repeat(10)}.invalid`);
  lab.replay.sendLog("fixture next line");
  const row = page.locator("[data-log-id]").filter({ hasText: "VeryLongHostName" });
  await expect(row).toBeVisible();
  await expect(row.locator("mark")).toHaveText("fixture");
  await expect(page.getByText("fixture next line", { exact: true })).toBeVisible();
  const geometry = await row.evaluate((log) => {
    const page = log.closest(".logs-page"),
      search = page.querySelector(".log-search"),
      filterControl = search.querySelector(".panel-filter").getBoundingClientRect(),
      select = search.querySelector('[role="combobox"]').getBoundingClientRect(),
      payload = log.querySelector(".log-payload"),
      message = payload.getBoundingClientRect(),
      metadata = log.querySelector(".log-meta").getBoundingClientRect();
    return {
      selectRowOffset: Math.abs(select.top - filterControl.top),
      messageBelowMetadata: message.top >= metadata.bottom - 1,
      wrapped: message.height > parseFloat(getComputedStyle(payload).lineHeight),
      horizontalOverflow: payload.scrollWidth - payload.clientWidth,
    };
  });
  expect(geometry.selectRowOffset).toBeLessThan(1);
  expect(geometry.messageBelowMetadata).toBe(true);
  expect(geometry.wrapped).toBe(true);
  expect(geometry.horizontalOverflow).toBe(0);
  await page.getByRole("button", { name: "隐藏规则", exact: true }).click();
  await expect(page.getByRole("button", { name: "导出当前结果" })).toBeVisible();
  await expect(page.getByLabel("隐藏日志正则")).toBeVisible();
  await snapshot(page, info, "logs", geometry);
});
