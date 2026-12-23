import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

// Keep probe validation on the isolated resolver and all measurements on the replay core.
const replay = test.extend({ fakeIPFixture: true, productionWeb: false });
replay("accounting and policy probes use only the controller", async ({ page, lab }, info) => {
  const policy = await page.request.put(`${lab.api}/api/workspace`, {
    data: {
      trustedSourceHosts: ["cp.cloudflare.com", "www.youtube.com", "github.com", "www.baidu.com"],
    },
  });
  expect(policy.status(), await policy.text()).toBe(204);
  const errors = [];
  const external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== lab.origin) external.push(request.url());
  });

  await openPage(page, lab, "/");
  await page.getByRole("button", { name: "网络诊断", exact: true }).click();
  const ruleCard = page
    .getByRole("heading", { name: "规则计数" })
    .locator("xpath=ancestor::section[1]");
  await expect(ruleCard).toContainText("42");
  await expect(ruleCard.getByRole("listitem").first()).toContainText("Match");
  await pick(page.getByLabel("规则计数类型"), "未命中");
  await expect(ruleCard).toContainText("内核未报告此项计数");
  await expect(page.getByText("没有提供者报告订阅额度")).toBeVisible();
  await pick(page.getByLabel("历史指标"), "内核内存");
  await expect(page.getByRole("img", { name: /内核内存趋势，[1-9].*当前 32 MB/ })).toBeVisible();
  expect(external).toEqual([]);
  expect(lab.replay.requests.get("GET /proxies/LAB/delay")).toBeUndefined();
  await expect(page.getByRole("button", { name: /同意并查询出口 IP/ })).toHaveCount(0);

  await pick(page.getByLabel("连通性测试策略"), "LAB");
  await page.getByRole("button", { name: "测试连通性" }).click();
  await expect(page.getByText("27 ms", { exact: true })).toHaveCount(4);
  expect(lab.replay.requests.get("GET /proxies/LAB/delay")).toBe(4);
  expect(await lab.sourceRequests()).toBe(0);
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
  expect(lab.replay.stats.memory.peak).toBe(1);
  expect(lab.replay.stats.connections.peak).toBe(1);
  await evidence(info, "network-insights", {
    boundary: "built web + isolated DNS + local replay; zero direct browser external requests",
    hits: 42,
    missingMissCounter: "unavailable",
    policyProbes: 4,
    sharedMemoryAndConnectionUpstreams: true,
    externalCalls: 0,
  });
});

test("flat land map and region labels are local assets and work without WebGL", async ({
  page,
  lab,
}, info) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      return String(kind).includes("webgl") ? null : getContext.call(this, kind, ...args);
    };
  });
  await openPage(page, lab, "/");
  await page.getByRole("button", { name: "拓扑 / 地球" }).click();
  await page.getByRole("button", { name: "地球", exact: true }).click();
  await expect(page.getByText("WebGL 不可用，已切换为地区列表")).toBeVisible();
  await page.getByRole("button", { name: "2D", exact: true }).click();
  const map = page.getByRole("img", { name: /二维地区分布，2 个地区/ });
  await expect(map).toBeVisible();
  const outline = await map.locator("image").getAttribute("href");
  expect(outline).toMatch(/^\/assets\/world-land-[^/]+\.svg$/);
  const resource = await page.request.get(lab.origin + outline);
  expect(resource.ok()).toBe(true);
  expect(await resource.text()).toContain("Natural Earth");
  await expect(map.locator("circle")).toHaveCount(2);
  await expect(map.locator("text")).toHaveCount(0);
  await page.getByRole("button", { name: "显示地区标签" }).click();
  await expect(map.locator("text")).toHaveText(["DE", "JP"]);
  for (const code of ["DE", "JP"])
    await expect(page.getByRole("listitem").filter({ hasText: code })).toContainText("5000");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await evidence(info, "flat-map", {
    boundary: "production web + real API + local 10k replay; WebGL deliberately unavailable",
    sameOriginLand: true,
    realRegionalCounts: { DE: 5000, JP: 5000 },
    labeledOnlyWhenEnabled: true,
    noHorizontalOverflow: true,
  });
  if (process.env.HOPRISM_EVIDENCE_DIR) {
    const screenshot = await page.locator('section[aria-label="路由地图"]').screenshot();
    await writeFile(
      join(process.env.HOPRISM_EVIDENCE_DIR, `${info.project.name}-flat-map.png`),
      screenshot,
    );
  }
  await page.getByRole("button", { name: "隐藏地区标签" }).click();
  await expect(map.locator("text")).toHaveCount(0);
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await expect(page.getByText("WebGL 不可用，已切换为地区列表")).toBeVisible();
});
