import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

async function layout(card) {
  return card.evaluate(async (element) => {
    // The compact summary can mount before the rail and picker finish resizing.
    // Read both edges in the same frame, even with reduced motion enabled.
    const drawer = element.closest('[role="dialog"]');
    const boundary = drawer ?? element.closest(".workspace-rail").querySelector(".backend-select");
    const targets = drawer ? [drawer] : [element.closest(".shell"), boundary];
    await Promise.all(
      targets.flatMap((node) => node.getAnimations().map((animation) => animation.finished)),
    );
    const card = element.getBoundingClientRect();
    const bounds = boundary.getBoundingClientRect();
    const viewport = element.closest(".sidebar-nav-scroll");
    const clip = viewport.getBoundingClientRect();
    return {
      footerGap: (drawer ? bounds.bottom : bounds.top) - card.bottom,
      card: {
        left: card.left,
        top: card.top,
        width: card.width,
        height: card.height,
        bottom: card.bottom,
      },
      clearance: {
        left: card.left - clip.left,
        right: clip.right - card.right,
        bottom: clip.bottom - card.bottom,
      },
      scrollTop: viewport.scrollTop,
      maxScroll: viewport.scrollHeight - viewport.clientHeight,
      horizontalOverflow: viewport.scrollWidth - viewport.clientWidth,
    };
  });
}

async function captureClosedCard(page, info, skin, metrics) {
  const directory = process.env.HOPRISM_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: join(directory, `${info.project.name}-live-status-closed-${skin}.png`),
    scale: "css",
    clip: {
      x: Math.max(0, Math.floor(metrics.card.left - 12)),
      y: Math.floor(metrics.card.top - 8),
      width: Math.ceil(metrics.card.width + 24),
      height: Math.ceil(metrics.card.height + 16),
    },
  });
}

for (const [skin, theme] of [
  ["classic", "light"],
  ["flow", "dark"],
]) {
  test(`live status keeps its complete edge and scrolls to the last control in ${skin}`, async ({
    page,
    lab,
  }, info) => {
    const narrow = info.project.name === "mobile";
    const width = narrow ? 320 : 1040;
    await page.setViewportSize({ width, height: 760 });
    const response = await page.request.patch(`${lab.origin}/api/settings`, {
      data: { skin, theme },
    });
    await expect(response).toBeOK();
    await openPage(page, lab, "/rules");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    if (narrow) await page.getByRole("button", { name: "打开导航" }).click();
    const sidebar = narrow
      ? page.getByRole("dialog", { name: "主导航" })
      : page.locator(".workspace-rail");
    const picker = page.getByRole("combobox", { name: "当前后端" });
    const traffic = sidebar.getByLabel("实时流量", { exact: true });
    const toggle = traffic.getByRole("button", { name: "实时状态", exact: true });
    const graph = traffic.getByRole("button", { name: "切换流量图样式" });
    const viewport = sidebar.locator(".sidebar-nav-scroll");
    const states = {};

    await expect(traffic).toContainText(/B\/s/);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle.locator(".status-dot")).toBeVisible();
    states.expanded = await layout(traffic);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(graph).toHaveCount(0);
    await expect(toggle.locator(".status-dot")).toBeVisible();
    states.closed = await layout(traffic);
    await captureClosedCard(page, info, skin, states.closed);

    if (!narrow) {
      await sidebar.getByRole("button", { name: "收起导航栏" }).click();
      const summary = sidebar.getByRole("group", { name: "实时流量摘要" });
      await expect(summary).toContainText(/B\/s/);
      states.compact = await layout(summary);
      expect(states.compact.card.width).toBeLessThan(states.closed.card.width);
      await sidebar.getByRole("button", { name: "展开导航栏" }).click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
    }

    await page.setViewportSize({ width, height: 250 });
    const lastLink = sidebar.getByRole("navigation", { name: "主导航" }).getByRole("link").last();
    await lastLink.scrollIntoViewIfNeeded();
    await expect(lastLink).toBeInViewport({ ratio: 0.98 });
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle).toBeInViewport({ ratio: 0.98 });
    await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await graph.scrollIntoViewIfNeeded();
    await expect(graph).toBeInViewport({ ratio: 0.98 });
    await graph.click();
    await expect(graph.locator("canvas")).toBeVisible();
    await viewport.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    states.shortExpanded = await layout(traffic);
    expect(states.shortExpanded.maxScroll).toBeGreaterThan(0);
    expect(
      Math.abs(states.shortExpanded.maxScroll - states.shortExpanded.scrollTop),
    ).toBeLessThanOrEqual(1);
    await toggle.scrollIntoViewIfNeeded();
    await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await viewport.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    states.shortClosed = await layout(traffic);
    await expect(toggle).toBeInViewport({ ratio: 0.98 });
    if (narrow) await sidebar.getByRole("button", { name: "关闭导航" }).click();
    await expect(picker).toBeInViewport({ ratio: 0.98 });

    await evidence(info, `live-status-clearance-${skin}`, {
      viewport: page.viewportSize(),
      states,
    });
    const { footerGap } = states.expanded;
    expect(footerGap).toBeGreaterThan(0);
    for (const [state, metrics] of Object.entries(states)) {
      expect
        .soft(Math.abs(metrics.footerGap - footerGap), `${state} footer gap`)
        .toBeLessThanOrEqual(1);
      expect
        .soft(Math.min(...Object.values(metrics.clearance)), `${state} clearance`)
        .toBeGreaterThan(0);
      expect
        .soft(metrics.horizontalOverflow, `${state} horizontal overflow`)
        .toBeLessThanOrEqual(1);
    }
  });
}

test("collapsed sidebar tooltips open to the right on desktop and hide when expanded", async ({
  page,
  lab,
}, info) => {
  test.skip(info.project.name !== "desktop", "Desktop sidebar rail only");
  await page.setViewportSize({ width: 1040, height: 760 });
  await openPage(page, lab, "/rules");

  const sidebar = page.locator(".workspace-rail");
  const heading = page.getByRole("heading").first();
  const navLink = sidebar.getByRole("navigation", { name: "主导航" }).getByRole("link", {
    name: "代理",
  });
  const tooltip = page.getByRole("tooltip");
  const tooltipSurface = page.locator('[data-slot="tooltip-content"]');

  await sidebar.getByRole("button", { name: "收起导航栏" }).click();
  await heading.hover();
  await expect(tooltip).toBeHidden();

  await navLink.hover();
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toHaveText("代理");
  await expect(tooltipSurface).toBeVisible();
  await expect(tooltipSurface).toHaveAttribute("data-side", "right");
  await tooltipSurface.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  const linkBox = await navLink.boundingBox();
  const linkTipBox = await tooltipSurface.boundingBox();
  expect(linkBox && linkTipBox).toBeTruthy();
  expect(linkTipBox.x).toBeGreaterThanOrEqual(linkBox.x + linkBox.width);
  expect(
    Math.abs(linkTipBox.y + linkTipBox.height / 2 - (linkBox.y + linkBox.height / 2)),
  ).toBeLessThanOrEqual(2);

  await heading.hover();
  await expect(tooltip).toBeHidden();

  const summary = sidebar.getByRole("group", { name: "实时流量摘要" });
  await expect(summary).toContainText(/B\/s/);
  await summary.hover();
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toBeVisible();
  await expect(tooltipSurface).toHaveAttribute("data-side", "right");
  await tooltipSurface.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  const summaryBox = await summary.boundingBox();
  const summaryTipBox = await tooltipSurface.boundingBox();
  expect(summaryBox && summaryTipBox).toBeTruthy();
  expect(summaryTipBox.x).toBeGreaterThanOrEqual(summaryBox.x + summaryBox.width);
  expect(
    Math.abs(summaryTipBox.y + summaryTipBox.height / 2 - (summaryBox.y + summaryBox.height / 2)),
  ).toBeLessThanOrEqual(2);

  await sidebar.getByRole("button", { name: "展开导航栏" }).click();
  await heading.hover();
  await expect(tooltip).toBeHidden();

  await navLink.hover();
  await page.waitForTimeout(400);
  await expect(tooltip).toHaveCount(0);
  await expect(tooltipSurface).toHaveCount(0);
});
