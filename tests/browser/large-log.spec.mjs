import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { expect, openPage, test } from "./fixture.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const logRow = (page, text) => page.locator("[data-log-id]").filter({ hasText: text });

async function openLogs(page, lab) {
  lab.replay.stopAutomaticLogs();
  await openPage(page, lab, "/logs");
  await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
  return page.getByRole("dialog", { name: "日志详情" });
}

async function openRaw(detail) {
  await detail.getByRole("tab", { name: "原始数据", exact: true }).click();
  return detail.getByRole("tabpanel", { name: "原始数据", exact: true });
}

test("large log lines show bounded searchable previews and preserve the entire detail and export", async ({
  page,
  context,
  isMobile,
  lab,
}, info) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  const marker = "日志尾部验证";
  const payload = `开头 ${"😀|dense ".repeat(100_000)} ${marker}`;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: lab.origin });
  const detail = await openLogs(page, lab);
  const filter = page.getByTestId("log-filter");
  await filter.fill(marker);
  lab.replay.sendLog(payload);
  const preview = logRow(page, marker).locator(".log-payload");
  await expect(preview.locator("mark")).toHaveText(marker);
  await button(page, "暂停").click();
  expect((await preview.textContent()).length).toBeLessThan(520);
  await filter.fill("dense");
  const matched = logRow(page, "dense");
  const marks = matched.locator("mark");
  await expect(marks.first()).toHaveText("dense");
  expect(await marks.count()).toBeLessThan(100);
  await matched.click();

  const close = button(detail, "关闭详情");
  async function verifyReader(panel) {
    const { overflow, scrolled } = await panel.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return {
        overflow: element.scrollWidth - element.clientWidth,
        scrolled: element.scrollTop > 0,
      };
    });
    expect(overflow).toBeLessThanOrEqual(1);
    expect(scrolled).toBe(true);
    await expect(close).toBeInViewport();
  }
  const overview = detail.getByRole("tabpanel", { name: "概览", exact: true });
  await expect(overview).toContainText("开头");
  await expect(overview).not.toContainText(marker);
  await expect(button(overview, "上一段")).toBeDisabled();
  await button(overview, "下一段").click();
  await expect(overview).not.toContainText("开头");
  await expect(overview).not.toContainText(marker);
  await button(overview, "最后一段").click();
  await expect(button(overview, "下一段")).toBeDisabled();
  await expect(overview).toContainText(marker);
  await button(overview, "第一段").click();
  await expect(overview).toContainText("开头");
  await verifyReader(overview);

  const raw = await openRaw(detail);
  await expect(raw).toContainText("开头");
  await expect(raw).not.toContainText(marker);
  await verifyReader(raw);
  await button(raw, "最后一段").click();
  await expect(raw).toContainText(marker);
  await expect(button(raw, "下一段")).toBeDisabled();
  await raw.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const copy = button(raw, "复制原始数据");
  await expect(copy).toBeInViewport();
  const screenshots = process.env.HOPRISM_STREAM_DETAIL_SCREENSHOTS;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({
      path: join(screenshots, `${info.project.name}-long-log-raw-tail.png`),
      animations: "disabled",
      scale: "css",
    });
  }
  await copy.click();
  await expect(page.getByText("已复制原始数据", { exact: true })).toBeVisible();
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(copied.payload === payload).toBe(true);
  await close.click();
  await expect(matched).toBeFocused();
  await button(page, "隐藏规则").click();
  const downloaded = page.waitForEvent("download");
  await button(page, "导出当前结果").click();
  const exported = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
  // Avoid dumping a megabyte of log data into the test report on failure.
  expect(isDeepStrictEqual(exported, [copied])).toBe(true);
});

test("manual copy selects the entire raw log from the last segment and returns to reading", async ({
  page,
  lab,
}) => {
  const detail = await openLogs(page, lab);
  const payload = `手动复制开头${"x".repeat(20 * 1024)}手动复制末尾`;
  await page.getByTestId("log-filter").fill("手动复制开头");
  lab.replay.sendLog(payload);
  await logRow(page, "手动复制开头").click();
  const raw = await openRaw(detail);
  await button(raw, "最后一段").click();
  await expect(raw).toContainText("手动复制末尾");
  await expect(raw).not.toContainText("手动复制开头");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await button(raw, "复制原始数据").click();
  const manual = raw.getByRole("textbox", { name: "手动复制完整原始数据", exact: true });
  await expect(manual).toBeFocused();
  const fullText = await manual.inputValue();
  expect(JSON.parse(fullText).payload === payload).toBe(true);
  expect(
    await manual.evaluate((input) => [input.readOnly, input.selectionStart, input.selectionEnd]),
  ).toEqual([true, 0, fullText.length]);
  await button(raw, "返回阅读").click();
  await expect(manual).toHaveCount(0);
  await expect(button(raw, "下一段")).toBeEnabled();
  await expect(raw).toContainText("手动复制开头");
});

test("log reading preserves a final emoji or CRLF across a segment boundary", async ({
  page,
  lab,
}) => {
  const detail = await openLogs(page, lab);
  const message = detail.locator(".log-detail-message");
  for (const [prefix, ending] of [
    ["末尾表情", "😀"],
    ["末尾换行", "\r\n"],
  ]) {
    const first = prefix.padEnd(16 * 1024 - 1, "x");
    await page.getByTestId("log-filter").fill(prefix);
    lab.replay.sendLog(first + ending);
    await logRow(page, prefix).click();
    await expect(button(detail, "上一段")).toBeDisabled();
    expect((await message.textContent()) === first).toBe(true);
    await button(detail, "下一段").click();
    await expect(button(detail, "下一段")).toBeDisabled();
    expect(await message.textContent()).toBe(ending);
    await button(detail, "关闭详情").click();
  }
});
