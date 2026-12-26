import { join } from "node:path";
import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const policy = `policy-${"fixture".repeat(15)}`;
const longPayload = `${"diagnostics.".repeat(13)}example.test`;
const problem = `fixture-unavailable: ${"controller".repeat(15)}`;
const card = (view, title) =>
  view.getByRole("heading", { name: title, exact: true }).locator("xpath=ancestor::section[1]");

test("the diagnostics chunk reserves the history chart and connectivity probe form", async ({
  page,
  lab,
}, info) => {
  const gate = Promise.withResolvers();
  await page.route(/\/assets\/NetworkInsights-[\w-]+\.js$/, async (route) => {
    await gate.promise;
    await route.continue();
  });
  try {
    await openPage(page, lab, "/");
    await page.getByRole("button", { name: "网络诊断", exact: true }).click();
    const view = page.getByRole("region", { name: "网络诊断概览" });
    const boxes = () =>
      view.evaluate((root) => {
        const origin = root.getBoundingClientRect();
        return [...root.querySelectorAll(".insight-metrics, .insight-chart, .insight-actions")].map(
          (node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return { x: x - origin.x, y: y - origin.y, width, height };
          },
        );
      });
    await expect(view.locator(".insight-chart.skeleton-block")).toBeVisible();
    const before = await boxes();
    expect(before).toHaveLength(3);
    gate.resolve();
    await expect(view.getByLabel("连通性测试策略")).toBeVisible();
    const ready = await boxes();
    expect(ready).toHaveLength(before.length);
    for (let i = 0; i < before.length; i++)
      for (const key of ["x", "y", "width", "height"]) {
        expect(Math.abs(before[i][key] - ready[i][key]), `region ${i}, ${key}`).toBeLessThanOrEqual(
          1,
        );
      }
    await evidence(info, "diagnostics-skeleton", { before, ready });
  } finally {
    gate.resolve();
  }
});

test("diagnostic cards reflow without holes or lost details in both themes", async ({
  page,
  lab,
}, info) => {
  const mobile = info.project.name === "mobile";
  const width = mobile ? 320 : 1080;
  await page.setViewportSize({ width, height: mobile ? 760 : 900 });
  lab.replay.proxies[policy] = { ...lab.replay.proxies.LAB, name: policy };
  const provider = `fixture-${"network".repeat(18)}`;
  let mode = "data";
  await page.route("**/api/backends/primary/core", async (route) => {
    const { op } = route.request().postDataJSON();
    if (!["rulesSummary", "providers"].includes(op)) return route.continue();
    if (mode === "error") return route.fulfill({ status: 502, json: { detail: problem } });
    return route.fulfill({
      json:
        op === "rulesSummary"
          ? {
              rulesCount: 7,
              measuredHit: 7,
              totalHit: 28,
              measuredMiss: 0,
              totalMiss: 0,
              topMiss: [],
              topHit: Array.from({ length: 5 }, (_, index) => ({
                index,
                type: "DomainSuffix",
                payload: index === 0 ? longPayload : `example-${index}.test`,
                proxy: "LAB",
                count: 7 - index,
              })),
            }
          : {
              providers: {
                [provider]: { subscriptionInfo: { Upload: 64, Download: 64, Total: 256 } },
              },
            },
    });
  });
  const view = page.getByRole("region", { name: "网络诊断概览" });
  const enter = async () => {
    await openPage(page, lab, "/");
    await page.getByRole("button", { name: "网络诊断", exact: true }).click();
  };
  await enter();
  const ruleCard = card(view, "规则计数");
  await expect(ruleCard.getByRole("listitem")).toHaveCount(5);
  await expect(view.getByRole("progressbar", { name: `${provider} 已用额度` })).toHaveAttribute(
    "aria-valuenow",
    "50",
  );
  await pick(view.getByLabel("连通性测试策略"), policy);
  const observations = {};
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const cards = await Promise.all(
      ["运行历史", "出口连通性", "规则计数", "订阅额度"].map((name) =>
        card(view, name).boundingBox(),
      ),
    );
    const [history, checks, rules, quota] = cards;
    const gap = (previous, next) => Math.round(next.y - previous.y - previous.height);
    const gutters = mobile
      ? [gap(history, checks), gap(checks, rules), gap(rules, quota)]
      : [gap(history, rules), gap(checks, quota)];
    expect(Math.min(...gutters)).toBeGreaterThan(0);
    expect(new Set(gutters).size).toBe(1);
    if (mobile) {
      expect(new Set(cards.map((item) => item.x)).size).toBe(1);
    } else {
      expect(history.y).toBe(checks.y);
      expect(rules.y).toBe(quota.y);
      expect(checks.x).toBeGreaterThan(history.x + history.width);
      expect(quota.x).toBeGreaterThan(rules.x + rules.width);
      expect(Math.abs(history.height - checks.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(rules.height - quota.height)).toBeLessThanOrEqual(1);
    }
    const measured = await view.evaluate((element) => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      clippedDetails: [
        ...element.querySelectorAll(
          ".insight-name, .insight-caption, .insight-results dd, .insight-stat-row",
        ),
      ].some(
        (node) =>
          node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== "inline",
      ),
      clippedHeadings: [...element.querySelectorAll("h2")].some(
        (node) => node.scrollWidth > node.clientWidth + 1,
      ),
      choicesOutsideCard: [...element.querySelectorAll('[role="combobox"]')].some((control) => {
        const host = control.closest(".insight-card").getBoundingClientRect();
        const button = control.getBoundingClientRect();
        return button.right > host.right - 1 || button.left < host.left + 1;
      }),
    }));
    expect(measured.overflow).toBeLessThanOrEqual(1);
    expect(measured.clippedDetails).toBe(false);
    expect(measured.clippedHeadings).toBe(false);
    expect(measured.choicesOutsideCard).toBe(false);
    observations[theme] = {
      columns: new Set(cards.map((item) => item.x)).size,
      gutters,
      ...measured,
    };
    if (process.env.HOPRISM_EVIDENCE_DIR) {
      await evidence(info, `diagnostics-layout-${theme}`, observations[theme]);
      await expect(view.getByRole("img", { name: /活动连接趋势，[1-9]/ })).toBeVisible();
      if (mobile) await view.evaluate((node) => node.scrollIntoView({ block: "start" }));
      await (mobile ? page : view).screenshot({
        path: join(
          process.env.HOPRISM_EVIDENCE_DIR,
          `${info.project.name}-diagnostics-${theme}.png`,
        ),
        animations: "disabled",
      });
    }
  }
  const ruleBeforeHeight = (await ruleCard.boundingBox()).height;
  await pick(view.getByLabel("规则计数类型"), "未命中");
  await expect(ruleCard.getByRole("listitem")).toHaveCount(0);
  await expect(ruleCard).toContainText("内核未报告此项计数");
  const ruleAfterBox = await ruleCard.boundingBox();
  if (mobile) {
    expect(ruleAfterBox.height).toBeLessThan(ruleBeforeHeight);
  } else {
    const quotaBox = await card(view, "订阅额度").boundingBox();
    expect(Math.abs(ruleAfterBox.height - quotaBox.height)).toBeLessThanOrEqual(1);
  }
  mode = "error";
  await enter();
  await expect(ruleCard.getByRole("alert")).toContainText(problem);
  await expect(card(view, "订阅额度").getByRole("alert")).toContainText(problem);
  expect(await view.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await evidence(info, "diagnostics-layout", {
    width,
    observations,
    compactEmpty: true,
    readableError: true,
  });
});
