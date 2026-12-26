import { pick, setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true, providerEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN to run actual proxy and rule provider reloads");

test("real Mihomo proxy and rule provider refresh; health-check, provider-member delay, group delay and runtime mode", async ({
  page,
  lab,
}, info) => {
  const { testEndpoint, nodeSource, ruleSource } = lab.providerLab;
  await openPage(page, lab, "/settings?tab=preferences");
  await page.getByLabel("测速 URL").fill(testEndpoint.url);
  await page.getByRole("button", { name: "保存设置" }).click();
  await expect
    .poll(async () => (await (await page.request.get(`${lab.origin}/api/settings`)).json()).testUrl)
    .toBe(testEndpoint.url);
  await page.getByRole("button", { name: "内核运行" }).click();
  await pick(page.getByLabel("运行模式"), "global");
  await expect.poll(async () => (await lab.engine("/configs")).mode).toBe("global");
  await pick(page.getByLabel("运行模式"), "rule");
  await expect.poll(async () => (await lab.engine("/configs")).mode).toBe("rule");
  await page.goto(`${lab.origin}/proxies`);
  await page.getByRole("button", { name: "代理集合", exact: true }).click();
  const provider = page.locator('[data-provider="Fixture nodes"]');
  await page.getByRole("button", { name: "节点与健康检查" }).click();
  await provider.getByRole("button", { name: /个节点$/ }).click();
  await expect(provider.getByRole("button", { name: /Local direct A/ })).toBeVisible();
  nodeSource.replace(
    JSON.stringify({
      proxies: [
        { name: "Local direct A", type: "direct" },
        { name: "Local direct B", type: "direct" },
      ],
    }),
  );
  const beforeNodes = nodeSource.requests;
  await provider.getByRole("button", { name: "更新订阅", exact: true }).click();
  await expect.poll(() => nodeSource.requests).toBeGreaterThan(beforeNodes);
  await expect(provider.getByRole("button", { name: /Local direct B/ })).toBeVisible();
  await expect
    .poll(async () =>
      (await lab.engine("/providers/proxies/Fixture%20nodes")).proxies.map((node) => node.name),
    )
    .toContain("Local direct B");
  // Mihomo can coalesce a health check with the one triggered by refresh.
  const refreshed = testEndpoint.requests;
  await expect(async () => {
    await provider.getByRole("button", { name: "健康检查" }).click();
    await expect.poll(() => testEndpoint.requests, { timeout: 1500 }).toBeGreaterThan(refreshed);
  }).toPass({ timeout: 10000 });
  let before = testEndpoint.requests;
  await provider.getByRole("button", { name: /Local direct B/ }).click();
  await expect.poll(() => testEndpoint.requests).toBeGreaterThan(before);
  await expect(provider.getByRole("button", { name: /Local direct B/ })).toHaveText(/\d+ ms/);
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  const head = page.locator('[data-proxy-header="LAB"]'),
    group = page.locator('[data-group="LAB"]');
  await setExpanded(head.getByRole("button", { name: "LAB", exact: true }));
  await group.getByRole("button", { name: /^Local direct B\b/i }).click();
  await expect.poll(async () => (await lab.engine("/proxies/LAB")).now).toBe("Local direct B");
  before = testEndpoint.requests;
  await head.getByRole("button", { name: "延迟测试", exact: true }).click();
  await expect.poll(() => testEndpoint.requests).toBeGreaterThan(before);
  const override = lab.publishSource("", 204);
  await head.getByRole("button", { name: "延迟测试链接" }).click();
  const custom = head.getByLabel("代理组独立测速 URL");
  await custom.fill(override.url);
  await custom.press("Tab");
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json())
          .groupTestUrlsByScope?.[JSON.stringify(["primary", ""])]?.LAB,
    )
    .toBe(override.url);
  await group.getByRole("button", { name: "测试 Local direct B" }).click();
  await expect.poll(() => override.requests).toBeGreaterThan(0);
  await head.getByRole("button", { name: "过滤节点", exact: true }).click();
  await head.getByRole("textbox", { name: "组内过滤节点" }).fill("Local direct A");
  await expect(group.locator("[data-member]")).toHaveCount(1);
  await head.getByRole("button", { name: "当前节点", exact: true }).click();
  await expect(group.locator('[data-member="Local direct B"]')).toBeFocused();
  expect((await lab.engine("/proxies/LAB")).now).toBe("Local direct B");
  await head.getByRole("button", { name: "隐藏节点细节" }).click();
  await expect(group.locator('[data-member="Local direct B"] small')).toHaveCount(0);
  await head.getByRole("button", { name: "展示节点细节" }).click();
  await expect(
    group.locator('[data-member="Local direct B"] small').filter({ hasText: /^Direct$/ }),
  ).toContainText("Direct");
  await page.goto(`${lab.origin}/rules`);
  await page.getByRole("button", { name: "规则集合" }).click();
  const ruleRow = page.locator('[data-rule-provider="Fixture rules"]');
  await expect(ruleRow.getByLabel("1 条")).toBeVisible();
  ruleSource.replace("payload:\n  - 'updated.fixture.invalid'\n  - 'additional.fixture.invalid'\n");
  const beforeRules = ruleSource.requests;
  await ruleRow.getByRole("button", { name: "更新" }).click();
  await expect.poll(() => ruleSource.requests).toBeGreaterThan(beforeRules);
  await expect(ruleRow.getByLabel("2 条")).toBeVisible();
  expect((await lab.engine("/providers/rules")).providers["Fixture rules"].ruleCount).toBe(2);
  await evidence(info, "real-providers", {
    version: (await lab.engine("/version")).version,
    proxyProviderChanged: ["Local direct A", "Local direct B"],
    realSelectedProxy: "Local direct B",
    ruleProviderCount: 2,
    timingDestination: "temporary loopback HTTP 204 only",
    localLatencyRequests: testEndpoint.requests,
    singleNodeUsedGroupOverride: override.requests > 0,
    locatedWithoutChangingChoice: true,
    runtimeModeTransitions: ["rule", "global", "rule"],
  });
});
